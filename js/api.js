// ============================================================================
// MathFlow ป.4-6 — v5.1 Ultra-Fast API Client (L1+L2 SWR, 15s Freshness, Dedupe)
// ============================================================================
import { CONFIG } from './config.js?v=3.3';

const TOKEN_KEY = 'mp_teacher_token';
const CACHE_PREFIX = 'mp_cache_v3_';
const REQUEST_TIMEOUT_MS = 28000;
const STALE_TTL_MS = 24 * 60 * 60 * 1000; // 24 ชั่วโมง (แสดงผลทันที <10ms แล้วค่อยซิงก์เบื้องหลัง)
const DEFAULT_FRESH_MS = 15 * 1000;      // 15 วินาที (อัปเดตข้ามเครื่องเร็วขึ้นโดยไม่ยิงถี่เกินไป)

const memCache = new Map();
const inFlight = new Map();

export function getToken() { return localStorage.getItem(TOKEN_KEY) || ''; }
export function setToken(token) { if (token) localStorage.setItem(TOKEN_KEY, token); else localStorage.removeItem(TOKEN_KEY); }
export function clearToken() { localStorage.removeItem(TOKEN_KEY); }

function readCacheEntry(key) {
  if (memCache.has(key)) {
    const entry = memCache.get(key);
    if (Date.now() - entry.ts <= STALE_TTL_MS) return entry;
    memCache.delete(key);
  }
  try {
    const raw = localStorage.getItem(CACHE_PREFIX + key);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !parsed.data) return null;
    if (Date.now() - parsed.ts > STALE_TTL_MS) {
      localStorage.removeItem(CACHE_PREFIX + key);
      return null;
    }
    memCache.set(key, parsed);
    return parsed;
  } catch (_) {
    return null;
  }
}

export function getCachedData(key) {
  const entry = readCacheEntry(key);
  return entry ? entry.data : null;
}

export function isCacheFresh(key, maxAgeMs = DEFAULT_FRESH_MS) {
  const entry = readCacheEntry(key);
  if (!entry) return false;
  return (Date.now() - entry.ts) <= maxAgeMs;
}

export function setCachedData(key, data) {
  const entry = { ts: Date.now(), data };
  memCache.set(key, entry);
  try {
    localStorage.setItem(CACHE_PREFIX + key, JSON.stringify(entry));
  } catch (_) { /* ignore quota */ }
}

export function clearCacheByPrefix(subPrefix) {
  for (const k of Array.from(memCache.keys())) {
    if (k.startsWith(subPrefix)) memCache.delete(k);
  }
  try {
    const full = CACHE_PREFIX + subPrefix;
    Object.keys(localStorage).forEach((k) => {
      if (k.startsWith(full)) {
        localStorage.removeItem(k);
      }
    });
  } catch (_) { /* ignore */ }
}

export function clearAppCache() { clearCacheByPrefix(''); }

const READ_ACTIONS = new Set([
  'get_bootstrap',
  'get_assignments',
  'get_exams_and_queue',
  'get_weekly_class_report',
  'parent_weekly_report'
]);

export async function apiCall(action, payload = {}, { requireAuth = true } = {}) {
  const token = requireAuth ? getToken() : '';
  const bodyStr = JSON.stringify({ action, payload, token });
  const dedupeKey = READ_ACTIONS.has(action) ? `${action}:${bodyStr}` : '';

  if (dedupeKey && inFlight.has(dedupeKey)) {
    return inFlight.get(dedupeKey);
  }

  const fetchOnce = async () => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT_MS);

    let res;
    try {
      res = await fetch(CONFIG.API_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: bodyStr,
        redirect: 'follow',
        signal: ctrl.signal
      });
    } catch (err) {
      if (err && err.name === 'AbortError') throw new Error('การเชื่อมต่อหมดเวลา กรุณาลองใหม่');
      throw new Error('เชื่อมต่ออินเทอร์เน็ตไม่ได้ กรุณาตรวจสอบสัญญาณแล้วลองใหม่');
    } finally {
      clearTimeout(timer);
    }

    if (!res.ok) throw new Error(`เซิร์ฟเวอร์ตอบกลับผิดพลาด (HTTP ${res.status})`);
    let data;
    try {
      data = await res.json();
    } catch (_) {
      throw new Error('รูปแบบข้อมูลจาก Apps Script ไม่ถูกต้อง');
    }

    if (data && data.code === 'UNAUTHORIZED') {
      clearToken();
      clearAppCache();
      window.dispatchEvent(new CustomEvent('mp:unauthorized'));
    }
    return data;
  };

  const run = async () => {
    const maxAttempts = READ_ACTIONS.has(action) ? 2 : 1;
    let lastErr;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      try {
        return await fetchOnce();
      } catch (err) {
        lastErr = err;
        if (attempt + 1 < maxAttempts) {
          await new Promise((r) => setTimeout(r, 900));
        }
      }
    }
    throw lastErr;
  };

  const promise = run();
  if (dedupeKey) {
    inFlight.set(dedupeKey, promise);
    promise.finally(() => inFlight.delete(dedupeKey));
  }
  return promise;
}
