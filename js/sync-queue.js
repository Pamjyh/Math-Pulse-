// ============================================================================
// MathFlow ป.4-6 — v5.11 Persistent Offline Write Queue
// Coalesces failed trail & score writes so nothing is lost on spotty Wi-Fi
// ============================================================================
const QUEUE_KEY = 'mf_sync_queue_v1';
const MAX_QUEUE_ITEMS = 120;

let isFlushing = false;

function readQueue() {
  try {
    const raw = localStorage.getItem(QUEUE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (_) {
    return [];
  }
}

function writeQueue(items) {
  try {
    const trimmed = items.length > MAX_QUEUE_ITEMS ? items.slice(items.length - MAX_QUEUE_ITEMS) : items;
    if (trimmed.length === 0) localStorage.removeItem(QUEUE_KEY);
    else localStorage.setItem(QUEUE_KEY, JSON.stringify(trimmed));
    window.dispatchEvent(new CustomEvent('mf:queue-changed', { detail: { count: trimmed.length } }));
    return trimmed.length;
  } catch (_) {
    return items.length;
  }
}

export function getPendingSyncCount() {
  return readQueue().length;
}

export function enqueueSyncItem(action, payload, dedupeKey = '') {
  if (!action || !payload) return getPendingSyncCount();
  const q = readQueue();
  const key = dedupeKey || `${action}::${Date.now()}::${Math.random().toString(36).slice(2, 6)}`;
  // Coalesce: if same student/action already queued, replace with newer payload at tail
  const filtered = dedupeKey ? q.filter((item) => item.key !== dedupeKey) : q;
  // Also cancel opposite trail action for the same exam+student
  const next = filtered.filter((item) => {
    if (dedupeKey.startsWith('trail:')) {
      const targetSuffix = dedupeKey.slice(6);
      return !(item.key === `trail_del:${targetSuffix}` || item.key === `trail:${targetSuffix}`);
    }
    if (dedupeKey.startsWith('trail_del:')) {
      const targetSuffix = dedupeKey.slice(10);
      return !(item.key === `trail:${targetSuffix}` || item.key === `trail_del:${targetSuffix}`);
    }
    return true;
  });
  next.push({ key, action, payload, ts: Date.now() });
  return writeQueue(next);
}

export async function flushSyncQueue(apiCallFn) {
  if (isFlushing || typeof apiCallFn !== 'function') return { sent: 0, remaining: getPendingSyncCount() };
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return { sent: 0, remaining: getPendingSyncCount() };
  }
  const initial = readQueue();
  if (initial.length === 0) return { sent: 0, remaining: 0 };

  isFlushing = true;
  let sent = 0;
  try {
    let q = readQueue();
    while (q.length > 0) {
      const item = q[0];
      let res;
      try {
        res = await apiCallFn(item.action, item.payload);
      } catch (_) {
        // Network/timeout error: stop draining and preserve remaining queue
        break;
      }
      if (res && res.code === 'UNAUTHORIZED') {
        // Keep queue intact until teacher logs back in
        break;
      }
      if (res && res.ok) {
        sent++;
        // Remove by exact key + ts so newly coalesced writes arriving mid-flush are never dropped
        const fresh = readQueue();
        q = fresh.filter((it) => !(it.key === item.key && it.ts === item.ts));
        writeQueue(q);
      } else {
        // Server rejected (could be LockService timeout or invalid input): retry up to 3 times before dropping
        const fresh = readQueue();
        const idx = fresh.findIndex((it) => it.key === item.key && it.ts === item.ts);
        if (idx >= 0) {
          const nextRetries = (fresh[idx].retries || 0) + 1;
          if (nextRetries >= 3) {
            fresh.splice(idx, 1);
            window.dispatchEvent(new CustomEvent('mf:sync-error', {
              detail: (res && res.error) || 'ส่งรายการค้างไม่สำเร็จหลังลอง 3 ครั้ง'
            }));
          } else {
            fresh[idx] = { ...fresh[idx], retries: nextRetries };
          }
        }
        q = fresh;
        writeQueue(q);
        // Stop draining this cycle to avoid hammering a locked Apps Script
        break;
      }
    }
    return { sent, remaining: getPendingSyncCount() };
  } finally {
    isFlushing = false;
  }
}
