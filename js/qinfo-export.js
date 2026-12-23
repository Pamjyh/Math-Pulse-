// ============================================================================
// MathFlow ป.4-6 — Q-Info Score Export & TSV Clipboard Helper
// ============================================================================
import { downloadCsv } from './csv-utils.js?v=2.4';

/**
 * Resolve latest score record per student for a given exam.
 * mode: 'latest' (default, uses highest attempt_no) | 'initial' (attempt_no === 1)
 */
export function buildExamScoreRows(students, attempts, exam, mode = 'latest') {
  const maxScore = Number(exam.max_score);
  const passPct = Number(exam.pass_percent || 50);
  const byStudent = new Map();

  (attempts || []).forEach((a) => {
    if (a.exam_id !== exam.id) return;
    const attNo = Number(a.attempt_no || 1);
    if (mode === 'initial' && attNo !== 1) return;
    const prev = byStudent.get(a.student_id);
    if (!prev || attNo > Number(prev.attempt_no || 1)) {
      byStudent.set(a.student_id, a);
    }
  });

  const sorted = [...students].sort((a, b) => Number(a.seat_no) - Number(b.seat_no));
  return sorted.map((st) => {
    const rec = byStudent.get(st.id);
    const isAbsent = Boolean(rec && (String(rec.is_absent) === 'true' || rec.is_absent === true));
    const hasScore = Boolean(rec && !isAbsent && rec.score !== '' && rec.score !== null && rec.score !== undefined);
    const score = hasScore ? Number(rec.score) : null;
    const passed = hasScore ? ((score / maxScore) * 100) >= passPct : false;
    let statusLabel = 'ยังไม่กรอก';
    if (isAbsent) statusLabel = 'ขาดสอบ';
    else if (hasScore) statusLabel = passed ? 'ผ่าน' : 'รอแก้';

    return {
      student_id: st.id,
      seat_no: Number(st.seat_no),
      student_code: st.student_code || '',
      full_name: st.full_name || '',
      nickname: st.nickname || '',
      attempt_no: rec ? Number(rec.attempt_no || 1) : 0,
      is_absent: isAbsent,
      has_score: hasScore,
      score,
      passed,
      status_label: statusLabel
    };
  });
}

/**
 * Format rows as tab-separated values for Q-Info / QInfoScores / Excel paste.
 * includeMeta = false -> single score column only (paste directly into QInfoScores extension)
 * includeMeta = true  -> seat_no \t student_code \t full_name \t score \t status
 */
export function formatQInfoTsv(rows, { includeMeta = false, absentValue = '' } = {}) {
  return rows.map((r) => {
    const scoreCell = r.has_score ? String(r.score) : (r.is_absent ? absentValue : '');
    if (!includeMeta) return scoreCell;
    return [r.seat_no, r.student_code, r.full_name, scoreCell, r.status_label].join('\t');
  }).join('\n');
}

export async function copyTextSafely(text) {
  if (navigator.clipboard && window.isSecureContext) {
    await navigator.clipboard.writeText(text);
    return true;
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.position = 'fixed';
  ta.style.left = '-9999px';
  document.body.appendChild(ta);
  ta.select();
  const ok = document.execCommand('copy');
  document.body.removeChild(ta);
  if (!ok) throw new Error('เบราว์เซอร์ไม่อนุญาตให้คัดลอกอัตโนมัติ');
  return true;
}

export function exportExamCsv(exam, classRoomName, initialRows, latestRows) {
  const latestMap = new Map(latestRows.map((r) => [r.student_id, r]));
  const headers = [
    'เลขที่',
    'เลขประจำตัว',
    'ชื่อ-นามสกุล',
    'ชื่อเล่น',
    'คะแนนรอบแรก',
    'คะแนนล่าสุด',
    'รอบล่าสุด',
    'เต็ม',
    'ผลประเมิน'
  ];
  const csvRows = initialRows.map((ir) => {
    const lr = latestMap.get(ir.student_id) || ir;
    const initVal = ir.has_score ? ir.score : (ir.is_absent ? 'ขาดสอบ' : '');
    const latVal = lr.has_score ? lr.score : (lr.is_absent ? 'ขาดสอบ' : '');
    return [
      ir.seat_no,
      ir.student_code,
      ir.full_name,
      ir.nickname,
      initVal,
      latVal,
      lr.attempt_no || '',
      Number(exam.max_score),
      lr.status_label
    ];
  });
  const safeRoom = String(classRoomName || 'class').replace(/[^\u0E00-\u0E7Fa-zA-Z0-9_-]/g, '_');
  const safeTitle = String(exam.title || 'exam').replace(/[^\u0E00-\u0E7Fa-zA-Z0-9_-]/g, '_').slice(0, 32);
  downloadCsv(`MathFlow_QInfo_${safeRoom}_${safeTitle}.csv`, headers, csvRows);
}
