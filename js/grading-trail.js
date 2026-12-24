// ============================================================================
// MathFlow ป.4-6 — Shared Grading Trail (Per-Student Response Audit + Item Analysis)
// Compact localStorage store shared between Rapid Grader & A5 OMR Scanner
// ============================================================================
import { apiCall } from './api.js?v=5.1';
import { downloadCsv } from './csv-utils.js?v=2.4';
import { enqueueSyncItem } from './sync-queue.js?v=5.11';

const TRAIL_PREFIX = 'mf_grading_trail_v1_';
const CHOICES = ['ก', 'ข', 'ค', 'ง'];

function storageKey(examId) {
  return `${TRAIL_PREFIX}${examId || 'default'}`;
}

export function loadExamTrail(examId) {
  if (!examId) return {};
  try {
    const raw = localStorage.getItem(storageKey(examId));
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) ? parsed : {};
  } catch (_) {
    return {};
  }
}

export function saveExamTrail(examId, trailObj) {
  if (!examId) return false;
  try {
    localStorage.setItem(storageKey(examId), JSON.stringify(trailObj || {}));
    return true;
  } catch (_) {
    return false;
  }
}

export function saveStudentTrail(examId, studentId, { responses = [], writtenScore = 0, source = 'rapid', mcCount = 0, syncRemote = true }) {
  if (!examId || !studentId) return { ok: false, trail: {} };
  const trail = loadExamTrail(examId);
  const cleanLen = mcCount > 0 ? mcCount : responses.length;
  const cleanResp = Array.from({ length: cleanLen }, (_, i) => {
    const ch = String(responses[i] || '').trim();
    return CHOICES.includes(ch) ? ch : '';
  });
  const wVal = (writtenScore === null || writtenScore === undefined || String(writtenScore).trim() === '')
    ? null
    : (Number.isFinite(Number(writtenScore)) ? Number(writtenScore) : null);
  trail[studentId] = {
    r: cleanResp,
    w: wVal,
    s: source === 'omr' ? 'omr' : 'rapid',
    t: new Date().toISOString()
  };
  const ok = saveExamTrail(examId, trail);
  if (syncRemote && typeof apiCall === 'function') {
    const payload = { exam_id: examId, student_id: studentId, entry: trail[studentId] };
    const dKey = `trail:${examId}:${studentId}`;
    apiCall('save_student_trail', payload)
      .then((r) => {
        if (!r || !r.ok) {
          if (!r || r.code !== 'UNAUTHORIZED') enqueueSyncItem('save_student_trail', payload, dKey);
          window.dispatchEvent(new CustomEvent('mf:sync-error', { detail: (r && r.error) || 'บันทึกร่องรอยไม่สำเร็จ (เก็บในคิวรอส่งแล้ว)' }));
        }
      })
      .catch(() => {
        enqueueSyncItem('save_student_trail', payload, dKey);
        window.dispatchEvent(new CustomEvent('mf:sync-error', { detail: 'ออฟไลน์ — เก็บร่องรอยไว้ในคิวรอซิงก์อัตโนมัติแล้ว' }));
      });
  }
  return { ok, trail, entry: trail[studentId] };
}

/**
 * Merge remote exam trail entries from Google Sheets into localStorage.
 * Keeps whichever entry has the newer ISO timestamp `t`.
 */
export function mergeRemoteTrail(examId, remoteMap) {
  if (!examId || !remoteMap || typeof remoteMap !== 'object' || Array.isArray(remoteMap)) return false;
  const local = loadExamTrail(examId);
  let changed = false;
  Object.entries(remoteMap).forEach(([stuId, entry]) => {
    if (!stuId || !entry || !Array.isArray(entry.r)) return;
    const localTs = local[stuId] && local[stuId].t ? String(local[stuId].t) : '';
    const remoteTs = entry.t ? String(entry.t) : '';
    if (!local[stuId] || (remoteTs && remoteTs > localTs)) {
      local[stuId] = entry;
      changed = true;
    }
  });
  if (changed) saveExamTrail(examId, local);
  return changed;
}

export function getStudentTrail(examId, studentId, targetMcCount = 0) {
  const trail = loadExamTrail(examId);
  const raw = trail[studentId];
  if (!raw || !Array.isArray(raw.r)) return null;
  const savedLen = raw.r.length;
  const drift = targetMcCount > 0 && savedLen !== targetMcCount;
  const responses = targetMcCount > 0
    ? Array.from({ length: targetMcCount }, (_, i) => (CHOICES.includes(raw.r[i]) ? raw.r[i] : ''))
    : [...raw.r];
  const wSaved = (raw.w === null || raw.w === undefined || String(raw.w).trim() === '')
    ? null
    : (Number.isFinite(Number(raw.w)) ? Number(raw.w) : null);
  return {
    responses,
    writtenScore: wSaved,
    source: raw.s === 'omr' ? 'omr' : 'rapid',
    checkedAt: raw.t || '',
    savedLen,
    drift
  };
}

export function deleteStudentTrail(examId, studentId, { syncRemote = true } = {}) {
  if (!examId || !studentId) return false;
  const trail = loadExamTrail(examId);
  const ok = (studentId in trail) ? (delete trail[studentId], saveExamTrail(examId, trail)) : true;
  if (syncRemote && typeof apiCall === 'function') {
    const payload = { exam_id: examId, student_id: studentId };
    const dKey = `trail_del:${examId}:${studentId}`;
    apiCall('delete_student_trail', payload)
      .then((r) => {
        if (!r || !r.ok) {
          if (!r || r.code !== 'UNAUTHORIZED') enqueueSyncItem('delete_student_trail', payload, dKey);
          window.dispatchEvent(new CustomEvent('mf:sync-error', { detail: (r && r.error) || 'ลบร่องรอยไม่สำเร็จ (เก็บในคิวรอส่งแล้ว)' }));
        }
      })
      .catch(() => {
        enqueueSyncItem('delete_student_trail', payload, dKey);
        window.dispatchEvent(new CustomEvent('mf:sync-error', { detail: 'ออฟไลน์ — เก็บคำสั่งลบร่องรอยไว้ในคิวรอซิงก์แล้ว' }));
      });
  }
  return ok;
}

export function clearExamTrail(examId) {
  if (!examId) return;
  try { localStorage.removeItem(storageKey(examId)); } catch (_) { /* ignore */ }
}

export function formatThaiShortTime(isoStr) {
  if (!isoStr) return '';
  try {
    const d = new Date(isoStr);
    if (isNaN(d.getTime())) return '';
    const dd = String(d.getDate()).padStart(2, '0');
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const hh = String(d.getHours()).padStart(2, '0');
    const mi = String(d.getMinutes()).padStart(2, '0');
    return `${dd}/${mm} ${hh}:${mi}`;
  } catch (_) {
    return '';
  }
}

/**
 * Compute per-question Item Analysis from saved grading trail.
 * Only counts students who have a saved entry; reports blank separately.
 */
export function computeItemAnalysis(trail, answerKey = [], mcCount = 0) {
  const entries = Object.values(trail || {}).filter((e) => e && Array.isArray(e.r));
  const totalGraded = entries.length;
  const count = Math.max(mcCount, answerKey.length);

  const items = [];
  for (let i = 0; i < count; i++) {
    const key = CHOICES.includes(answerKey[i]) ? answerKey[i] : '';
    const dist = { 'ก': 0, 'ข': 0, 'ค': 0, 'ง': 0 };
    let blank = 0;
    let correct = 0;
    let answered = 0;

    entries.forEach((e) => {
      const ch = e.r[i] || '';
      if (CHOICES.includes(ch)) {
        dist[ch]++;
        answered++;
        if (key && ch === key) correct++;
      } else {
        blank++;
      }
    });

    const pctCorrect = (key && answered > 0) ? Math.round((correct / answered) * 100) : null;
    // Find top wrong choice (distractor)
    let topDistractor = '';
    let topDistractorCount = 0;
    CHOICES.forEach((ch) => {
      if (ch !== key && dist[ch] > topDistractorCount) {
        topDistractor = ch;
        topDistractorCount = dist[ch];
      }
    });

    items.push({
      qNo: i + 1,
      key,
      answered,
      blank,
      correct,
      pctCorrect,
      dist,
      topDistractor,
      topDistractorCount,
      needsReview: pctCorrect !== null && pctCorrect < 50
    });
  }

  return { totalGraded, items };
}

export function exportTrailCsv(examTitle, students, trail, answerKey = [], mcCount = 0) {
  const qHeaders = Array.from({ length: mcCount }, (_, i) => `ข้อ ${i + 1}${answerKey[i] ? ` (${answerKey[i]})` : ''}`);
  const headers = ['เลขที่', 'ชื่อ-นามสกุล', 'ชื่อเล่น', ...qHeaders, 'ข้อเขียน', 'แหล่งตรวจ', 'เวลาตรวจ'];
  const sorted = [...students].sort((a, b) => Number(a.seat_no) - Number(b.seat_no));

  const rows = sorted
    .filter((s) => trail && trail[s.id])
    .map((s) => {
      const e = trail[s.id];
      const respCols = Array.from({ length: mcCount }, (_, i) => (e.r && e.r[i]) || '');
      return [
        s.seat_no,
        s.full_name || '',
        s.nickname || '',
        ...respCols,
        (e.w === null || e.w === undefined || String(e.w).trim() === '') ? '' : Number(e.w),
        e.s === 'omr' ? 'สแกน A5' : 'กดเฉลยเร็ว',
        formatThaiShortTime(e.t)
      ];
    });

  const safeTitle = String(examTitle || 'exam').replace(/[^\u0E00-\u0E7Fa-zA-Z0-9_-]/g, '_').slice(0, 32);
  downloadCsv(`MathFlow_Trail_${safeTitle}.csv`, headers, rows);
  return rows.length;
}
