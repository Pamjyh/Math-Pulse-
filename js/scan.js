// ============================================================================
// MathFlow ป.4-6 — Standalone A5 OMR Sheet Generator + Lazy OpenCV.js Scanner
// Zero impact on main app load time (OpenCV.js loads strictly on demand)
// ============================================================================
import { apiCall, clearCacheByPrefix, getToken } from './api.js?v=5.1';
import { downloadCsv } from './csv-utils.js?v=2.4';
import { saveStudentTrail, deleteStudentTrail, getStudentTrail } from './grading-trail.js?v=5.11';
import { enqueueSyncItem, flushSyncQueue, getPendingSyncCount } from './sync-queue.js?v=5.11';
import { escapeHtml, showToast } from './dom-utils.js?v=5.9';
import { normalizeWrittenItems, normalizeDriveUrl } from './rapid-grader.js?v=5.21';

const CHOICES = ['ก', 'ข', 'ค', 'ง'];
const HANDOFF_KEY = 'mf_scan_handoff_v1';
const BATCH_KEY = 'mf_scan_batch_v1';
const OPENCV_URL = 'https://docs.opencv.org/4.9.0/opencv.js';

// Canonical fiducial box coordinates (mm inside 148.5 x 210 A5 card)
// Safe margins: 14.25mm left/right, 15mm top/bottom (>= 12mm requirement)
const CARD_W_MM = 148.5;
const CARD_H_MM = 210;
const BOX_X0 = 14.25;
const BOX_Y0 = 15;
const BOX_W = 120;
const BOX_H = 180;
const WARP_SCALE = 5; // 5 px per mm => 600 x 900 canonical canvas
const WARP_W = BOX_W * WARP_SCALE; // 600
const WARP_H = BOX_H * WARP_SCALE; // 900
const MARKER_SIZE = 8; // 8mm x 8mm black square fiducial centered on corners
const MID_MARKER_SIZE = 4.6; // Optional smaller mid-side markers (v5.16+, backward-compatible)
const MID_MARKER_Y = BOX_H / 2; // 90mm below top corner center

// Auto-steady multi-frame consensus state
const autoScan = {
  active: false,
  continuous: false,
  lastSavedSeat: 0,
  timer: null,
  frames: [], // array of { corners, results, seatNo }
  busy: false
};

const $ = (id) => document.getElementById(id);

/**
 * Shared exact geometry for BOTH printed A5 SVG and OpenCV warped measurement.
 * Returns positions in BOX coordinates (0..120mm, 0..180mm).
 */
function buildSheetLayout(mcCount) {
  const n = Math.max(5, Math.min(50, Math.round(Number(mcCount) || 20)));
  const cols = n <= 17 ? 1 : (n <= 34 ? 2 : 3);
  const rowsPerCol = Math.ceil(n / cols);
  const gridTop = 44; // mm below top marker center
  const gridBottom = 154; // reserves 26mm at bottom for written score box
  const availH = gridBottom - gridTop;
  const rowStep = Math.min(6.4, availH / Math.max(rowsPerCol, 1));
  const colW = cols === 1 ? 66 : (cols === 2 ? 56 : 38);
  const colStartX = cols === 1 ? 27 : (cols === 2 ? 4 : 3);
  const choiceStep = cols === 3 ? 6.8 : 8.8;
  const bubbleR = cols === 1 ? 2.62 : (cols === 2 ? 2.35 : 2.15); // Larger 5.24mm circles for 5–17 item quizzes

  const questions = [];
  for (let i = 0; i < n; i++) {
    const col = Math.floor(i / rowsPerCol);
    const row = i % rowsPerCol;
    const xBase = colStartX + col * colW;
    const y = gridTop + row * rowStep + rowStep / 2;
    const bubbles = CHOICES.map((ch, cIdx) => ({
      choice: ch,
      cx: xBase + 9.5 + cIdx * choiceStep,
      cy: y,
      r: bubbleR
    }));
    questions.push({ qNo: i + 1, labelX: xBase + 4.5, y, bubbles });
  }

  // Row timing marks along right margin (x=112.2..115.4mm):
  // - >1.1mm clear of 3-col rightmost bubbles (111.05mm)
  // - >2.3mm clear of right mid-side marker (starts at 117.7mm)
  const timingMarks = Array.from({ length: rowsPerCol }, (_, r) => ({
    row: r,
    x: 112.2,
    y: gridTop + r * rowStep + rowStep / 2,
    w: 3.2,
    h: 1.5
  }));

  // 6-bit binary seat ID strip (seats 1..63) readable 100% offline
  const seatBits = Array.from({ length: 6 }, (_, b) => ({
    bit: b,
    cx: 82 + b * 5.2,
    cy: 33,
    size: 3.4
  }));

  return { n, cols, rowsPerCol, rowStep, bubbleR, questions, timingMarks, seatBits };
}

function loadInitialState() {
  let handoff = null;
  try {
    const raw = localStorage.getItem(HANDOFF_KEY);
    if (raw) handoff = JSON.parse(raw);
  } catch (_) { /* ignore */ }

  let batch = [];
  try {
    const raw = localStorage.getItem(BATCH_KEY);
    if (raw) batch = JSON.parse(raw);
    if (!Array.isArray(batch)) batch = [];
  } catch (_) { /* ignore */ }

  const cfg = (handoff && handoff.answer_cfg) || {};
  const exam = (handoff && handoff.exam) || null;
  const students = (handoff && Array.isArray(handoff.students)) ? handoff.students : [];
  const writtenItems = normalizeWrittenItems(cfg.written_items) || [];
  const driveUrl = normalizeDriveUrl(cfg.drive_url);

  return {
    exam,
    title: (exam && exam.title) || 'สอบย่อยคณิตศาสตร์',
    roomName: (handoff && handoff.room_name) || 'ป.4/1',
    mcCount: Math.max(5, Math.min(50, Number(cfg.mc_count) || 20)),
    pointsPerQ: Math.max(0.25, Number(cfg.points_per_q) || 1),
    writtenMax: Math.max(0, Number(cfg.written_max) || 5),
    answerKey: Array.isArray(cfg.answer_key) ? cfg.answer_key : [],
    retestTemplates: (cfg.retest_templates && typeof cfg.retest_templates === 'object' && !Array.isArray(cfg.retest_templates)) ? cfg.retest_templates : null,
    writtenItems,
    driveUrl,
    duplexMode: writtenItems.length > 0 ? 'duplex' : 'single',
    printMode: students.length > 0 ? 'roster' : 'blank',
    students,
    batch,
    cvLoaded: false,
    stream: null,
    lastScan: null
  };
}

function formatWrittenText(text) {
  // Escape HTML first so math symbols like <, >, & never break markup or introduce XSS
  const escaped = escapeHtml(String(text || ''));
  return escaped.replace(/\[\[([0-9.a-zA-Zก-๙+\- ]+)\/([0-9.a-zA-Zก-๙+\- ]+)\]\]/g, (_, num, den) =>
    `<span class="a5-frac"><span class="a5-frac-num">${num.trim()}</span><span class="a5-frac-den">${den.trim()}</span></span>`
  );
}

function renderWrittenCardHtml(student = null) {
  if (!student && state.printMode === 'roster' && state.students.length > 0) {
    return '<div class="a5-written-blank" aria-hidden="true"></div>';
  }
  const seatText = student ? `เลขที่ ${escapeHtml(student.seat_no)}` : 'เลขที่ .......';
  const nameText = student ? escapeHtml(`${student.full_name} (${student.nickname})`) : '................................';
  const itemsHtml = state.writtenItems.map((it) => {
    const lineDivs = Array.from({ length: it.lines }, () => '<div class="a5-w-line"></div>').join('');
    const ptsBadge = it.pts > 0 ? ` <span class="a5-w-pts">(${escapeHtml(it.pts)} คะแนน)</span>` : '';
    return `
      <div class="a5-w-item">
        <div class="a5-w-prompt"><strong>${escapeHtml(it.num)}.</strong> ${formatWrittenText(it.text)}${ptsBadge}</div>
        ${lineDivs}
      </div>
    `;
  }).join('');
  return `
    <div class="a5-written-card">
      <div class="a5-written-inner">
        <div class="a5-w-header">
          <div>
            <div class="a5-w-title">ตอนที่ 2 ข้อเขียน — ${escapeHtml(state.title.slice(0, 28))}</div>
            <div class="a5-w-meta" style="text-align:left;">ห้อง ${escapeHtml(state.roomName)} · ${nameText}</div>
          </div>
          <div class="a5-w-meta"><strong>${seatText}</strong><br/>เต็ม ${escapeHtml(state.writtenMax)} คะแนน</div>
        </div>
        ${itemsHtml}
      </div>
      <div class="a5-w-footer">ด้านหลังกระดาษคำตอบ A5 · เขียนคำตอบและวิธีทำให้ชัดเจน</div>
    </div>
  `;
}

const state = loadInitialState();

function getNormalizedKey() {
  const arr = Array.isArray(state.answerKey) ? state.answerKey.slice(0, state.mcCount) : [];
  while (arr.length < state.mcCount) arr.push('');
  return arr;
}

function saveBatch() {
  try {
    localStorage.setItem(BATCH_KEY, JSON.stringify(state.batch));
  } catch (_) { /* ignore quota */ }
}

function renderA5CardSvg(student = null) {
  const layout = buildSheetLayout(state.mcCount);
  const seatNo = student ? Number(student.seat_no) : 0;
  const nameLine = student ? `${student.full_name} (${student.nickname})` : '....................................................';
  const seatLine = student ? String(student.seat_no) : '.......';
  const codeLine = student ? (student.student_code || '') : '............';

  const markerRect = (cx, cy) =>
    `<rect x="${cx - MARKER_SIZE / 2}" y="${cy - MARKER_SIZE / 2}" width="${MARKER_SIZE}" height="${MARKER_SIZE}" fill="#000000"/>`;

  const seatBitsSvg = layout.seatBits.map((sb) => {
    const bitOn = seatNo > 0 && ((seatNo >> (5 - sb.bit)) & 1) === 1;
    return `<rect x="${BOX_X0 + sb.cx - sb.size / 2}" y="${BOX_Y0 + sb.cy - sb.size / 2}" width="${sb.size}" height="${sb.size}" fill="${bitOn ? '#000000' : '#FFFFFF'}" stroke="#000000" stroke-width="0.35"/>`;
  }).join('');

  const headerChoices = [];
  if (layout.questions.length > 0) {
    const seenCols = new Set();
    layout.questions.forEach((q) => {
      const key = q.bubbles[0].cx.toFixed(1);
      if (!seenCols.has(key)) {
        seenCols.add(key);
        q.bubbles.forEach((b) => {
          headerChoices.push(`<text x="${BOX_X0 + b.cx}" y="${BOX_Y0 + 42.5}" font-size="3.1" font-weight="700" text-anchor="middle" fill="#000000">${b.choice}</text>`);
        });
      }
    });
  }

  const bubblesSvg = layout.questions.map((q) => {
    const bHtml = q.bubbles.map((b) => `
      <circle cx="${BOX_X0 + b.cx}" cy="${BOX_Y0 + b.cy}" r="${b.r}" fill="#FFFFFF" stroke="#6B7280" stroke-width="0.30"/>
      <text x="${BOX_X0 + b.cx}" y="${BOX_Y0 + b.cy + 0.85}" font-size="2.2" text-anchor="middle" fill="#D1D5DB">${b.choice}</text>
    `).join('');
    return `
      <text x="${BOX_X0 + q.labelX}" y="${BOX_Y0 + q.y + 1.05}" font-size="3.0" font-weight="600" text-anchor="end" fill="#1F2937">${q.qNo}</text>
      ${bHtml}
    `;
  }).join('');

  const timingMarksSvg = layout.timingMarks.map((tm) =>
    `<rect x="${BOX_X0 + tm.x}" y="${BOX_Y0 + tm.y - tm.h / 2}" width="${tm.w}" height="${tm.h}" fill="#000000"/>`
  ).join('');

  const midMarkerRect = (cx, cy) =>
    `<rect x="${cx - MID_MARKER_SIZE / 2}" y="${cy - MID_MARKER_SIZE / 2}" width="${MID_MARKER_SIZE}" height="${MID_MARKER_SIZE}" fill="#000000"/>`;

  const writtenSvg = state.writtenMax > 0 ? `
    <rect x="${BOX_X0 + 3}" y="${BOX_Y0 + 157}" width="${BOX_W - 6}" height="15" rx="1.5" fill="none" stroke="#000000" stroke-width="0.4"/>
    <text x="${BOX_X0 + 6}" y="${BOX_Y0 + 163}" font-size="3.1" font-weight="700" fill="#000000">ส่วนครูผู้ตรวจ — คะแนนข้อเขียน (เต็ม ${escapeHtml(state.writtenMax)}): ______</text>
    <text x="${BOX_X0 + 6}" y="${BOX_Y0 + 169}" font-size="2.8" fill="#333333">รวมข้อกา + ข้อเขียน: ______ / ${escapeHtml(Number((state.mcCount * state.pointsPerQ + state.writtenMax).toFixed(2)))}</text>
  ` : '';

  return `
    <svg class="a5-svg" viewBox="0 0 ${CARD_W_MM} ${CARD_H_MM}" xmlns="http://www.w3.org/2000/svg" font-family="Anuphan, sans-serif">
      <rect x="0" y="0" width="${CARD_W_MM}" height="${CARD_H_MM}" fill="#FFFFFF"/>
      ${markerRect(BOX_X0, BOX_Y0)}
      ${markerRect(BOX_X0 + BOX_W, BOX_Y0)}
      ${markerRect(BOX_X0, BOX_Y0 + BOX_H)}
      ${markerRect(BOX_X0 + BOX_W, BOX_Y0 + BOX_H)}
      ${midMarkerRect(BOX_X0, BOX_Y0 + MID_MARKER_Y)}
      ${midMarkerRect(BOX_X0 + BOX_W, BOX_Y0 + MID_MARKER_Y)}

      <text x="${BOX_X0 + 3}" y="${BOX_Y0 + 10}" font-size="4.2" font-weight="700" fill="#000000">กระดาษคำตอบ — ${escapeHtml(state.title.slice(0, 32))}</text>
      <text x="${BOX_X0 + 3}" y="${BOX_Y0 + 16}" font-size="3.1" fill="#000000">ห้อง ${escapeHtml(state.roomName)} · ข้อกา ${layout.n} ข้อ (${escapeHtml(state.pointsPerQ)} คะแนน/ข้อ) · ฝนทึบเต็มวง</text>
      <line x1="${BOX_X0 + 3}" y1="${BOX_Y0 + 19}" x2="${BOX_X0 + BOX_W - 3}" y2="${BOX_Y0 + 19}" stroke="#000000" stroke-width="0.35"/>

      <text x="${BOX_X0 + 3}" y="${BOX_Y0 + 26}" font-size="3.2" fill="#000000">ชื่อ-สกุล: ${escapeHtml(nameLine)}</text>
      <text x="${BOX_X0 + 3}" y="${BOX_Y0 + 33.5}" font-size="3.2" fill="#000000">เลขที่: ${escapeHtml(seatLine)}   รหัส: ${escapeHtml(codeLine)}</text>
      <text x="${BOX_X0 + 79}" y="${BOX_Y0 + 29.5}" font-size="2.3" fill="#333333">รหัสเลขที่ (OMR)</text>
      ${seatBitsSvg}
      <line x1="${BOX_X0 + 3}" y1="${BOX_Y0 + 37.5}" x2="${BOX_X0 + BOX_W - 3}" y2="${BOX_Y0 + 37.5}" stroke="#000000" stroke-width="0.3"/>

      ${headerChoices.join('')}
      ${timingMarksSvg}
      ${bubblesSvg}
      ${writtenSvg}
      <text x="${CARD_W_MM / 2}" y="${CARD_H_MM - 5}" font-size="2.3" text-anchor="middle" fill="#666666">MathFlow A5 (100% Scale) · อย่าพับหรือขีดทับสี่เหลี่ยมสีดำทั้ง 4 มุม</text>
    </svg>
  `;
}

function renderPrintPreview() {
  const wrap = $('print-preview-wrap');
  const rosterInfo = $('roster-info');
  const guideBanner = $('duplex-guide-banner');
  if (!wrap) return;

  const list = (state.printMode === 'roster' && state.students.length > 0)
    ? state.students
    : [null, null];

  const isDuplex = state.duplexMode === 'duplex' && state.writtenItems.length > 0;
  const frontSheetCount = Math.ceil(list.length / 2);

  if (rosterInfo) {
    rosterInfo.textContent = state.students.length > 0
      ? `เชื่อมรายชื่อจาก MathFlow แล้ว ${state.students.length} คน (ห้อง ${state.roomName}) — ${isDuplex ? `พิมพ์หน้า-หลัง ${frontSheetCount} แผ่น A4 (${frontSheetCount * 2} หน้า: สลับซ้าย–ขวาอัตโนมัติ)` : `พิมพ์หน้าเดียว ${frontSheetCount} แผ่น A4`}`
      : 'ยังไม่มีรายชื่อที่ส่งมาจากหน้าสอบ — เปิดจากปุ่ม "สแกน A5" ในแท็บสอบ/แก้ เพื่อดึงรายชื่อและเฉลยมาอัตโนมัติ';
  }

  const sheetsHtml = [];
  for (let i = 0; i < list.length; i += 2) {
    const left = list[i] || null;
    const right = list[i + 1] !== undefined ? list[i + 1] : null;
    const isRosterOddBlank = state.printMode === 'roster' && state.students.length > 0 && right === null;
    const frontRightHtml = isRosterOddBlank
      ? '<div class="a5-written-blank" aria-hidden="true"></div>'
      : `<div class="a5-card">${renderA5CardSvg(right)}</div>`;
    // Front A: OMR [ left | right ]
    sheetsHtml.push(`
      <div class="a4-sheet">
        <div class="a5-card">${renderA5CardSvg(left)}</div>
        ${frontRightHtml}
        <div class="a4-cut-line"></div>
      </div>
    `);
    // Back B: Written [ right | left ] so Flip-on-Short-Edge aligns with same student after cutting
    if (isDuplex) {
      sheetsHtml.push(`
        <div class="a4-sheet a4-sheet-back">
          ${renderWrittenCardHtml(right)}
          ${renderWrittenCardHtml(left)}
          <div class="a4-cut-line"></div>
        </div>
      `);
    }
  }
  wrap.innerHTML = sheetsHtml.join('');

  if (guideBanner) {
    if (state.duplexMode === 'duplex' && state.writtenItems.length === 0) {
      guideBanner.classList.remove('hidden');
      guideBanner.innerHTML = '<strong>ยังไม่มีโจทย์ข้อเขียน (<code>written_items</code>):</strong> วาง JSON ที่มี <code>written_items</code> ในปุ่ม “วาง JSON เฉลย” เพื่อพิมพ์ด้านหลัง A5';
    } else if (isDuplex) {
      const updateOverflowBanner = () => {
        const overflown = Array.from(wrap.querySelectorAll('.a5-written-inner')).some((el) => el.scrollHeight > el.clientHeight + 2);
        guideBanner.classList.remove('hidden');
        guideBanner.innerHTML = overflown
          ? '<strong>⚠️ โจทย์ข้อเขียนยาวเกินความสูงกระดาษ A5:</strong> ด้านล่างบางข้ออาจถูกตัด กรุณาลดจำนวนบรรทัด (<code>lines</code>) หรือย่อข้อความใน <code>written_items</code>'
          : '<strong>วิธีพิมพ์หน้า-หลัง A5:</strong> ตั้งค่า <strong>Two-sided = Flip on Short Edge (พลิกตามขอบสั้น)</strong> · Scale <strong>100%</strong> ระบบสลับซ้าย–ขวาให้ตรงชื่อนักเรียนแล้วครับ';
      };
      updateOverflowBanner();
      if (document.fonts && document.fonts.ready) {
        document.fonts.ready.then(() => {
          if (state.duplexMode === 'duplex' && state.writtenItems.length > 0) updateOverflowBanner();
        });
      }
    } else {
      guideBanner.classList.add('hidden');
      guideBanner.textContent = '';
    }
  }
}

function renderKeySummary() {
  const el = $('key-summary-bar');
  if ($('scan-mc-quick')) $('scan-mc-quick').value = String(state.mcCount);
  if (!el) return;
  const key = getNormalizedKey();
  const keyed = key.filter(Boolean).length;
  const cols = state.mcCount <= 17 ? 1 : (state.mcCount <= 34 ? 2 : 3);
  el.innerHTML = `กำลังสแกนแบบ <strong>${state.mcCount} ข้อ (${cols} คอลัมน์)</strong> · เฉลย <strong>${keyed}/${state.mcCount}</strong> ข้อ · ข้อเขียนเต็ม <strong>${state.writtenMax}</strong>` +
    (keyed === 0 ? ` <span style="color:var(--st-inc-fg);">(ยังไม่มีเฉลย)</span>` : '');
}

function populateStudentSelect(selectedSeat = 0) {
  const sel = $('res-student-select');
  if (!sel) return;
  if (state.students.length > 0) {
    sel.innerHTML = state.students.map((s) => `
      <option value="${escapeHtml(s.id)}" ${Number(s.seat_no) === Number(selectedSeat) ? 'selected' : ''}>
        เลขที่ ${s.seat_no} — ${escapeHtml(s.nickname)} (${escapeHtml(s.full_name)})
      </option>`).join('');
  } else {
    sel.innerHTML = Array.from({ length: 40 }, (_, i) => `
      <option value="seat_${i + 1}" ${i + 1 === Number(selectedSeat) ? 'selected' : ''}>เลขที่ ${i + 1}</option>`).join('');
  }
}

function renderBatchTable() {
  const wrap = $('batch-table-wrap');
  const cnt = $('batch-count');
  if (cnt) cnt.textContent = String(state.batch.length);
  if (!wrap) return;
  if (state.batch.length === 0) {
    wrap.innerHTML = `<div class="empty-state">ยังไม่มีผลสแกนที่บันทึกไว้</div>`;
    return;
  }
  const sorted = [...state.batch].sort((a, b) => Number(a.seat_no) - Number(b.seat_no));
  wrap.innerHTML = `
    <div style="overflow-x:auto;">
      <table style="width:100%; border-collapse:collapse; font-size:0.875rem;">
        <thead>
          <tr style="border-bottom:1px solid var(--color-border); text-align:left;">
            <th style="padding:8px;">เลขที่</th>
            <th style="padding:8px;">ชื่อ</th>
            <th style="padding:8px;">ข้อกา</th>
            <th style="padding:8px;">ข้อเขียน</th>
            <th style="padding:8px;">รวม</th>
            <th style="padding:8px;"></th>
          </tr>
        </thead>
        <tbody>
          ${sorted.map((r, idx) => `
            <tr style="border-bottom:1px solid var(--color-border);">
              <td class="tabular" style="padding:8px;">${r.seat_no}</td>
              <td style="padding:8px;">${escapeHtml(r.name)}</td>
              <td class="tabular" style="padding:8px;">${r.mc_score} (${r.mc_correct}/${state.mcCount})</td>
              <td class="tabular" style="padding:8px;">${r.written_score}</td>
              <td class="tabular" style="padding:8px; font-weight:700;">${r.total_score}</td>
              <td style="padding:8px; text-align:right; white-space:nowrap;">
                ${state.exam && state.exam.id ? `<button type="button" class="btn btn-secondary btn-sm" style="margin-right:4px;" data-view-batch="${escapeHtml(r.student_id || idx)}">ดู/แก้</button>` : ''}
                <button type="button" class="btn btn-secondary btn-sm" data-del-batch="${escapeHtml(r.student_id || idx)}">ลบ</button>
              </td>
            </tr>`).join('')}
        </tbody>
      </table>
    </div>
  `;
  wrap.querySelectorAll('[data-view-batch]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.viewBatch;
      const row = state.batch.find((x, i) => String(x.student_id || i) === id);
      if (!row || !state.exam || !state.exam.id) return;
      const saved = getStudentTrail(state.exam.id, row.student_id, state.mcCount);
      if (!saved) return showToast('ไม่พบร่องรอยรายข้อของนักเรียนคนนี้');
      const key = getNormalizedKey();
      state.lastScan = {
        seatNo: Number(row.seat_no) || 0,
        writtenScore: saved.writtenScore,
        results: saved.responses.map((ch, idx) => ({
          qNo: idx + 1,
          detected: ch,
          ambiguous: !ch && Boolean(key[idx]),
          fill: ch ? 1 : 0,
          scores: []
        }))
      };
      renderScanResult();
      $('scan-result-card').scrollIntoView({ behavior: 'smooth', block: 'start' });
      showToast(`เปิดร่องรอยของ ${row.name} เพื่อดู/แก้ไขแล้ว`);
    });
  });

  wrap.querySelectorAll('[data-del-batch]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.delBatch;
      state.batch = state.batch.filter((x, i) => String(x.student_id || i) !== id);
      if (state.exam && state.exam.id) deleteStudentTrail(state.exam.id, id);
      saveBatch();
      renderBatchTable();

// Auto-drain offline sync queue directly from scan.html when online
const tryDrainScanQueue = () => {
  if (!getToken() || getPendingSyncCount() === 0) return;
  flushSyncQueue(apiCall).then((r) => {
    if (r && r.sent > 0) {
      clearCacheByPrefix('rep_');
      clearCacheByPrefix('ex_');
      showToast(`ซิงก์รายการที่ค้างไว้ ${r.sent} รายการสำเร็จแล้ว`);
    }
  }).catch(() => {});
};
window.addEventListener('online', tryDrainScanQueue);
window.addEventListener('beforeunload', (e) => {
  if (getPendingSyncCount() > 0) {
    e.preventDefault();
    e.returnValue = '';
  }
});
if (getToken()) tryDrainScanQueue();
    });
  });
}

// ===== Lazy Load OpenCV.js (never precached in sw.js) =====
function loadOpenCv() {
  if (window.cv && window.cv.Mat) {
    state.cvLoaded = true;
    onCvReady();
    return;
  }
  const btn = $('load-cv-btn');
  const pill = $('cv-status-pill');
  btn.disabled = true;
  btn.textContent = 'กำลังโหลด OpenCV.js…';
  pill.textContent = 'กำลังโหลด…';
  pill.className = 'cnt-pill st-inc';

  const script = document.createElement('script');
  script.src = OPENCV_URL;
  script.async = true;
  script.onload = () => {
    const checkReady = () => {
      if (window.cv && window.cv.Mat) {
        state.cvLoaded = true;
        onCvReady();
      } else {
        setTimeout(checkReady, 80);
      }
    };
    checkReady();
  };
  script.onerror = () => {
    btn.disabled = false;
    btn.textContent = 'ลองโหลด OpenCV.js อีกครั้ง';
    pill.textContent = 'โหลดไม่สำเร็จ';
    pill.className = 'cnt-pill st-miss';
    showToast('โหลด OpenCV.js ไม่สำเร็จ กรุณาตรวจสอบอินเทอร์เน็ต');
  };
  document.head.appendChild(script);
}

function onCvReady() {
  $('cv-status-pill').textContent = 'OpenCV พร้อมใช้งาน';
  $('cv-status-pill').className = 'cnt-pill st-done';
  $('load-cv-btn').textContent = 'โหลดแล้ว ✓';
  $('load-cv-btn').disabled = true;
  $('start-cam-btn').disabled = false;
  showToast('ระบบสแกน OpenCV พร้อมใช้งานแล้ว');
}

async function startCamera() {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: {
        facingMode: { ideal: 'environment' },
        width: { ideal: 1920 },
        height: { ideal: 1440 }
      },
      audio: false
    });
    state.stream = stream;
    const video = $('cam-video');
    video.srcObject = stream;
    $('video-wrap').classList.remove('hidden');
    $('stop-cam-btn').classList.remove('hidden');
    $('capture-btn').classList.remove('hidden');
    if ($('auto-scan-btn')) $('auto-scan-btn').classList.remove('hidden');
    if ($('continuous-scan-btn')) $('continuous-scan-btn').classList.remove('hidden');
    $('start-cam-btn').classList.add('hidden');
  } catch (err) {
    showToast('เปิดกล้องไม่สำเร็จ — ใช้ปุ่ม "เลือกรูปถ่ายใบคำตอบ" แทนได้เลยครับ');
  }
}

function stopAutoScan() {
  autoScan.active = false;
  autoScan.continuous = false;
  autoScan.lastSavedSeat = 0;
  autoScan.frames = [];
  autoScan.busy = false;
  if (autoScan.timer) {
    clearInterval(autoScan.timer);
    autoScan.timer = null;
  }
  const btn = $('auto-scan-btn');
  if (btn) {
    btn.setAttribute('aria-pressed', 'false');
    btn.textContent = 'สแกนอัตโนมัติ (3 เฟรม)';
    btn.classList.remove('btn-primary');
    btn.classList.add('btn-secondary');
  }
  const cBtn = $('continuous-scan-btn');
  if (cBtn) {
    cBtn.setAttribute('aria-pressed', 'false');
    cBtn.textContent = 'ส่องต่อเนื่อง (ไม่ต้องแตะ)';
    cBtn.classList.remove('btn-primary');
    cBtn.classList.add('btn-secondary');
  }
}

function stopCamera() {
  stopAutoScan();
  if (state.stream) {
    state.stream.getTracks().forEach((t) => t.stop());
    state.stream = null;
  }
  const video = $('cam-video');
  if (video) video.srcObject = null;
  $('video-wrap').classList.add('hidden');
  $('stop-cam-btn').classList.add('hidden');
  $('capture-btn').classList.add('hidden');
  if ($('auto-scan-btn')) $('auto-scan-btn').classList.add('hidden');
  if ($('continuous-scan-btn')) $('continuous-scan-btn').classList.add('hidden');
  $('start-cam-btn').classList.remove('hidden');
}

/**
 * Pure helper: pick the best 4-corner A5 fiducial quad from square candidates.
 * Rejects desk smudges / keyboard blobs by checking area consistency and aspect ratio.
 */
function selectBestMarkerQuad(candidates, imgW, imgH) {
  if (!Array.isArray(candidates) || candidates.length < 4) return null;
  // Keep top 12 largest square candidates so search stays O(1) even on noisy desks
  const pool = [...candidates].sort((a, b) => b.area - a.area).slice(0, 12);
  let best = null;
  let bestScore = -Infinity;

  const dist = (p, q) => Math.hypot(p.x - q.x, p.y - q.y);
  const expectedAspect = BOX_W / BOX_H; // 0.6667

  for (let a = 0; a < pool.length; a++) {
    for (let b = a + 1; b < pool.length; b++) {
      for (let c = b + 1; c < pool.length; c++) {
        for (let d = c + 1; d < pool.length; d++) {
          const pts = [pool[a], pool[b], pool[c], pool[d]];
          const cx = (pts[0].x + pts[1].x + pts[2].x + pts[3].x) / 4;
          const cy = (pts[0].y + pts[1].y + pts[2].y + pts[3].y) / 4;
          // Order around centroid into tl, tr, br, bl
          const ordered = [...pts].sort((p, q) => Math.atan2(p.y - cy, p.x - cx) - Math.atan2(q.y - cy, q.x - cx));
          // Find top-left (min x+y) and rotate
          let tlIdx = 0;
          for (let k = 1; k < 4; k++) {
            if (ordered[k].x + ordered[k].y < ordered[tlIdx].x + ordered[tlIdx].y) tlIdx = k;
          }
          const tl = ordered[tlIdx];
          const tr = ordered[(tlIdx + 1) % 4];
          const br = ordered[(tlIdx + 2) % 4];
          const bl = ordered[(tlIdx + 3) % 4];

          const wTop = dist(tl, tr);
          const wBot = dist(bl, br);
          const hLeft = dist(tl, bl);
          const hRight = dist(tr, br);
          if (Math.min(wTop, wBot) < imgW * 0.18 || Math.min(hLeft, hRight) < imgH * 0.22) continue;

          // Opposite sides must be reasonably balanced (perspective sanity)
          const wBal = Math.min(wTop, wBot) / Math.max(wTop, wBot);
          const hBal = Math.min(hLeft, hRight) / Math.max(hLeft, hRight);
          if (wBal < 0.62 || hBal < 0.62) continue;

          // Aspect ratio must resemble A5 marker box (120 x 180mm)
          const avgW = (wTop + wBot) / 2;
          const avgH = (hLeft + hRight) / 2;
          const aspect = avgW / avgH;
          if (aspect < 0.42 || aspect > 0.98) continue;

          // Area consistency across all 4 8x8mm corners (must be >= 0.50 so 4.6mm mid-markers
          // with ratio 0.33 and shaded 4.7mm bubbles with ratio ~0.27 can NEVER steal a corner!)
          const areas = pts.map((p) => p.area);
          const minA = Math.min(...areas);
          const maxA = Math.max(...areas);
          const areaConsistency = minA / maxA;
          if (areaConsistency < 0.50) continue;

          // Signed area check (must be convex positive area)
          const quadArea = Math.abs(
            (tl.x * tr.y - tr.x * tl.y) +
            (tr.x * br.y - br.x * tr.y) +
            (br.x * bl.y - bl.x * br.y) +
            (bl.x * tl.y - tl.x * bl.y)
          ) / 2;
          const aspectScore = 1 - Math.min(1, Math.abs(aspect - expectedAspect) / 0.35);
          const score = (quadArea / (imgW * imgH)) * 4 + areaConsistency * 2.2 + aspectScore * 2.0 + (wBal + hBal) * 0.8;
          if (score > bestScore) {
            bestScore = score;
            best = { tl, tr, br, bl, score };
          }
        }
      }
    }
  }
  return best;
}

/**
 * Pure helper: local ring background-normalized darkness measurement.
 * Immune to hand/phone shadows and uneven classroom lighting.
 */
function measureBubbleFillFromGray(grayData, width, height, cx, cy, rPx, blackRef) {
  // Keep inner sampling disk well inside the printed circle border (0.52 * rPx)
  // so old sheets with thick #000000 printed rings NEVER bleed into the fill score.
  const innerR = Math.max(2, rPx * 0.52);
  const innerR2 = innerR * innerR;
  const ringMinR = rPx * 1.24;
  const ringMaxR = rPx * 1.72;
  const ringMinR2 = ringMinR * ringMinR;
  const ringMaxR2 = ringMaxR * ringMaxR;
  const scanR = Math.ceil(ringMaxR);

  const innerSamples = [];
  const ringSamples = [];

  for (let dy = -scanR; dy <= scanR; dy++) {
    const py = Math.round(cy + dy);
    if (py < 0 || py >= height) continue;
    const rowOff = py * width;
    for (let dx = -scanR; dx <= scanR; dx++) {
      const px = Math.round(cx + dx);
      if (px < 0 || px >= width) continue;
      const d2 = dx * dx + dy * dy;
      if (d2 <= innerR2) {
        innerSamples.push(grayData[rowOff + px]);
      } else if (d2 >= ringMinR2 && d2 <= ringMaxR2) {
        ringSamples.push(grayData[rowOff + px]);
      }
    }
  }

  if (innerSamples.length === 0) return 0;
  // Use mean of brightest 60% of outer ring pixels as true local paper luminance (ignores printed numbers/lines)
  let paperLum = 235;
  if (ringSamples.length >= 6) {
    ringSamples.sort((a, b) => b - a);
    const keep = Math.max(3, Math.ceil(ringSamples.length * 0.6));
    let sum = 0;
    for (let i = 0; i < keep; i++) sum += ringSamples[i];
    paperLum = sum / keep;
  }

  let innerSum = 0;
  for (let i = 0; i < innerSamples.length; i++) innerSum += innerSamples[i];
  const bubbleLum = innerSum / innerSamples.length;

  const denom = Math.max(35, paperLum - blackRef);
  return Math.max(0, Math.min(1, (paperLum - bubbleLum) / denom));
}

function measureBubbleFillCentered(grayData, width, height, cx, cy, rPx, blackRef) {
  // Tiny ±1px micro-centering only — keeps sampling disk strictly inside the printed border
  const offsets = [
    [0, 0],
    [-1, 0], [1, 0], [0, -1], [0, 1]
  ];
  let best = 0;
  for (let i = 0; i < offsets.length; i++) {
    const v = measureBubbleFillFromGray(grayData, width, height, cx + offsets[i][0], cy + offsets[i][1], rPx, blackRef);
    if (v > best) best = v;
  }
  return best;
}

/**
 * Pure helper: fast subsampled Laplacian variance on warped grayscale center.
 * Low variance indicates motion blur / out-of-focus camera frame.
 */
function computeSharpnessScore(grayData, width, height) {
  const x0 = Math.floor(width * 0.15);
  const x1 = Math.floor(width * 0.85);
  const y0 = Math.floor(height * 0.22);
  const y1 = Math.floor(height * 0.85);
  let sum = 0;
  let sumSq = 0;
  let cnt = 0;
  for (let y = y0; y < y1; y += 3) {
    const row = y * width;
    for (let x = x0; x < x1; x += 3) {
      const idx = row + x;
      const lap = 4 * grayData[idx] - grayData[idx - 1] - grayData[idx + 1] - grayData[idx - width] - grayData[idx + width];
      sum += lap;
      sumSq += lap * lap;
      cnt++;
    }
  }
  if (cnt === 0) return 0;
  const mean = sum / cnt;
  return Math.max(0, sumSq / cnt - mean * mean);
}

/**
 * Pure helper: find per-row vertical shift (dy in px) using right-edge Row Timing Marks.
 * Returns null if sheet has fewer than 60% matched marks (backward-compatible with older sheets).
 */
function computeRowTimingShifts(grayData, width, height, timingMarks, warpScale) {
  if (!Array.isArray(timingMarks) || timingMarks.length === 0) return null;
  const shifts = [];
  let matched = 0;
  for (let i = 0; i < timingMarks.length; i++) {
    const tm = timingMarks[i];
    const xStart = Math.max(0, Math.round((tm.x + 0.4) * warpScale));
    const xEnd = Math.min(width - 1, Math.round((tm.x + tm.w - 0.4) * warpScale));
    const expectedY = tm.y * warpScale;
    const maxDy = 11; // ±2.2mm tolerance
    let bestY = expectedY;
    let bestContrast = 0;
    let bestLum = 255;

    const stripLum = (yCenter, halfH) => {
      let s = 0;
      let c = 0;
      const ya = Math.max(0, Math.round(yCenter - halfH));
      const yb = Math.min(height - 1, Math.round(yCenter + halfH));
      for (let py = ya; py <= yb; py++) {
        const off = py * width;
        for (let px = xStart; px <= xEnd; px++) {
          s += grayData[off + px];
          c++;
        }
      }
      return c > 0 ? s / c : 255;
    };

    for (let dy = -maxDy; dy <= maxDy; dy++) {
      const yc = expectedY + dy;
      const core = stripLum(yc, 2);
      const above = stripLum(yc - 7, 2);
      const below = stripLum(yc + 7, 2);
      const contrast = ((above + below) / 2) - core;
      if (contrast > bestContrast) {
        bestContrast = contrast;
        bestLum = core;
        bestY = yc;
      }
    }

    if (bestLum < 130 && bestContrast >= 55) {
      shifts.push(bestY - expectedY);
      matched++;
    } else {
      shifts.push(null);
    }
  }
  if (matched < Math.ceil(timingMarks.length * 0.6)) return null;
  // Fill any single missed row with median of matched shifts
  const valid = shifts.filter((v) => v !== null).sort((a, b) => a - b);
  const med = valid[Math.floor(valid.length / 2)] || 0;
  return shifts.map((v) => (v !== null ? v : med));
}

function playScanBeep() {
  try {
    if (navigator.vibrate) navigator.vibrate(75);
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.value = 1046; // gentle high C6 beep
    gain.gain.value = 0.08;
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.11);
    osc.onended = () => { try { ctx.close(); } catch (_) {} };
  } catch (_) { /* ignore autoplay restrictions */ }
}

function decideRowChoice(scores) {
  const sorted = [...scores].sort((a, b) => b.fill - a.fill);
  const top = sorted[0];
  const second = sorted[1];
  // Use mean of the 2 lightest choices as row baseline so any uniform ring-touch
  // from lens distortion / heavy photocopy ink cancels out cleanly across the row!
  const baseline = ((sorted[2]?.fill || 0) + (sorted[3]?.fill || 0)) / 2;
  const topSignal = top.fill - baseline;
  const secondSignal = second.fill - baseline;
  const margin = top.fill - second.fill;

  if (topSignal < 0.13) {
    return { detected: '', ambiguous: true, fill: Number(top.fill.toFixed(2)) };
  }
  if (secondSignal >= 0.18 || margin < 0.09) {
    return { detected: top.choice, ambiguous: true, fill: Number(top.fill.toFixed(2)) };
  }
  return { detected: top.choice, ambiguous: false, fill: Number(top.fill.toFixed(2)) };
}

function mergeConsensusFrames(frames, mcCount) {
  const results = [];
  for (let i = 0; i < mcCount; i++) {
    // Temporal signal averaging across steady frames cuts camera sensor noise by ~1.7x
    const sumByChoice = { 'ก': 0, 'ข': 0, 'ค': 0, 'ง': 0 };
    let validFrames = 0;
    let dySum = 0;
    frames.forEach((f) => {
      const r = f.results && f.results[i];
      if (!r || !Array.isArray(r.scores) || r.scores.length === 0) return;
      validFrames++;
      dySum += r.dyMm || 0;
      r.scores.forEach((s) => {
        if (sumByChoice[s.choice] !== undefined) sumByChoice[s.choice] += s.fill || 0;
      });
    });
    if (validFrames > 0) {
      const avgScores = CHOICES.map((ch) => ({ choice: ch, fill: sumByChoice[ch] / validFrames }));
      const dec = decideRowChoice(avgScores);
      results.push({ qNo: i + 1, ...dec, scores: avgScores, dyMm: dySum / validFrames });
    } else {
      const fallback = frames[frames.length - 1]?.results?.[i];
      results.push(fallback || { qNo: i + 1, detected: '', ambiguous: true, fill: 0, scores: [] });
    }
  }
  // Majority vote seat number
  const seatCounts = {};
  let seatNo = 0;
  let seatVotes = 0;
  frames.forEach((f) => {
    if (f.seatNo > 0) {
      seatCounts[f.seatNo] = (seatCounts[f.seatNo] || 0) + 1;
      if (seatCounts[f.seatNo] > seatVotes) {
        seatVotes = seatCounts[f.seatNo];
        seatNo = f.seatNo;
      }
    }
  });
  return { seatNo, results };
}

function drawWarpOverlay(canvas, layout, results, usedMidMarkers) {
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.save();
  layout.questions.forEach((q, idx) => {
    const r = results[idx];
    q.bubbles.forEach((b) => {
      const isPick = r && r.detected === b.choice;
      const px = b.cx * WARP_SCALE;
      const py = (b.cy + (r && r.dyMm ? r.dyMm : 0)) * WARP_SCALE;
      const rad = Math.min(b.r, 2.35) * WARP_SCALE * 0.72;
      if (isPick && r.ambiguous) {
        ctx.beginPath();
        ctx.arc(px, py, rad, 0, Math.PI * 2);
        ctx.strokeStyle = '#F59E0B';
        ctx.lineWidth = 2.6;
        ctx.stroke();
      } else if (isPick) {
        ctx.beginPath();
        ctx.arc(px, py, rad, 0, Math.PI * 2);
        ctx.strokeStyle = '#10B981';
        ctx.lineWidth = 2.8;
        ctx.stroke();
      } else {
        // Tiny center dot instead of a full ring so it NEVER looks like double/overlapping circles
        ctx.beginPath();
        ctx.arc(px, py, 1.3, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(59,130,246,0.45)';
        ctx.fill();
      }
    });
  });
  // Small corner badge showing mode
  ctx.fillStyle = usedMidMarkers ? 'rgba(16,185,129,0.88)' : 'rgba(59,130,246,0.88)';
  ctx.fillRect(8, 8, usedMidMarkers ? 156 : 138, 24);
  ctx.fillStyle = '#FFFFFF';
  ctx.font = 'bold 13px Anuphan, sans-serif';
  ctx.fillText(usedMidMarkers ? '6 มาร์กเกอร์ (แก้โค้ง)' : '4 มาร์กเกอร์ (รุ่นเดิม)', 16, 24);
  ctx.restore();
}

/**
 * Core OMR pipeline with STRICT cv.Mat memory tracking & cleanup.
 * Supports local ring background normalization, smart 4-corner quad scoring,
 * and optional 6-marker bow correction (100% backward-compatible with 4-marker sheets).
 */
function processImageCanvas(srcCanvas, { silent = false } = {}) {
  if (!window.cv || !window.cv.Mat) {
    if (!silent) showToast('กรุณากดปุ่ม "โหลดระบบสแกน OpenCV" ก่อนสแกนครับ');
    return null;
  }
  const cv = window.cv;
  const mats = [];
  const track = (m) => { mats.push(m); return m; };

  try {
    const src = track(cv.imread(srcCanvas));
    const gray = track(new cv.Mat());
    cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY);
    const blurred = track(new cv.Mat());
    cv.GaussianBlur(gray, blurred, new cv.Size(5, 5), 0);
    const thresh = track(new cv.Mat());
    cv.adaptiveThreshold(blurred, thresh, 255, cv.ADAPTIVE_THRESH_GAUSSIAN_C, cv.THRESH_BINARY_INV, 25, 10);

    // Find dark square fiducial markers using sub-pixel moments
    const contours = track(new cv.MatVector());
    const hierarchy = track(new cv.Mat());
    cv.findContours(thresh, contours, hierarchy, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);

    const minArea = (src.cols * src.rows) * 0.00028;
    const maxArea = (src.cols * src.rows) * 0.03;
    const candidates = [];

    for (let i = 0; i < contours.size(); i++) {
      const cnt = contours.get(i);
      const area = cv.contourArea(cnt);
      if (area >= minArea && area <= maxArea) {
        const rect = cv.boundingRect(cnt);
        const ratio = rect.width / Math.max(rect.height, 1);
        const fill = area / Math.max(rect.width * rect.height, 1);
        if (ratio > 0.65 && ratio < 1.45 && fill > 0.68) {
          // Polygon check: true square fiducials approximate to 4–6 vertices (rejects round shaded bubbles!)
          const approx = new cv.Mat();
          const peri = cv.arcLength(cnt, true);
          cv.approxPolyDP(cnt, approx, 0.045 * peri, true);
          const vCount = approx.rows;
          approx.delete();
          if (vCount >= 4 && vCount <= 6) {
            const mom = cv.moments(cnt);
            const cx = mom.m00 > 0 ? mom.m10 / mom.m00 : rect.x + rect.width / 2;
            const cy = mom.m00 > 0 ? mom.m01 / mom.m00 : rect.y + rect.height / 2;
            candidates.push({ x: cx, y: cy, area });
          }
        }
      }
      cnt.delete();
    }

    const quad = selectBestMarkerQuad(candidates, src.cols, src.rows);
    if (!quad) {
      if (!silent) showToast(`พบจุดมาร์กเกอร์ไม่สมบูรณ์ (${candidates.length} จุด) — ถ่ายให้เห็นสี่เหลี่ยมสีดำทั้ง 4 มุมชัดเจนครับ`);
      return null;
    }
    const { tl, tr, br, bl } = quad;

    // Draw detected corners on preview canvas
    const ctxSrc = srcCanvas.getContext('2d');
    ctxSrc.strokeStyle = '#10B981';
    ctxSrc.lineWidth = Math.max(3, Math.round(srcCanvas.width / 200));
    ctxSrc.beginPath();
    ctxSrc.moveTo(tl.x, tl.y);
    ctxSrc.lineTo(tr.x, tr.y);
    ctxSrc.lineTo(br.x, br.y);
    ctxSrc.lineTo(bl.x, bl.y);
    ctxSrc.closePath();
    ctxSrc.stroke();

    const srcTri = track(cv.matFromArray(4, 1, cv.CV_32FC2, [
      tl.x, tl.y, tr.x, tr.y, br.x, br.y, bl.x, bl.y
    ]));
    const dstTri = track(cv.matFromArray(4, 1, cv.CV_32FC2, [
      0, 0, WARP_W, 0, WARP_W, WARP_H, 0, WARP_H
    ]));
    const M = track(cv.getPerspectiveTransform(srcTri, dstTri));
    const warpedGray = track(new cv.Mat());
    cv.warpPerspective(gray, warpedGray, M, new cv.Size(WARP_W, WARP_H));

    // Optional mid-side marker check for v5.16+ 6-marker bow correction.
    // Markers sit centered on x=0 and x=WARP_W, so only the inner ~11px strip is visible.
    // Anchor x at 0 / WARP_W and find ONLY the vertical centroid (midY) with local contrast guard
    // so shadows on old 4-marker sheets never trigger a false bow warp.
    const findSideMidY = (isLeft) => {
      const expectedY = MID_MARKER_Y * WARP_SCALE; // 450px
      const maxShift = 28; // <= 5.6mm bow tolerance
      const halfH = Math.round((MID_MARKER_SIZE * WARP_SCALE) / 2); // ~11px
      const xStart = isLeft ? 0 : WARP_W - 10;
      const xEnd = isLeft ? 10 : WARP_W;
      const yStart = Math.max(halfH + 14, Math.round(expectedY - maxShift));
      const yEnd = Math.min(WARP_H - halfH - 14, Math.round(expectedY + maxShift));

      const stripAvg = (yc, h) => {
        let sum = 0;
        let cnt = 0;
        for (let py = yc - h; py <= yc + h; py++) {
          for (let px = xStart; px < xEnd; px++) {
            sum += warpedGray.ucharPtr(py, px)[0];
            cnt++;
          }
        }
        return sum / Math.max(1, cnt);
      };

      let bestY = -1;
      let bestContrast = 0;
      let bestLum = 255;
      for (let py = yStart; py <= yEnd; py++) {
        const coreLum = stripAvg(py, Math.max(4, Math.floor(halfH * 0.6)));
        const aboveLum = stripAvg(py - halfH - 8, 4);
        const belowLum = stripAvg(py + halfH + 8, 4);
        const paperLum = (aboveLum + belowLum) / 2;
        const contrast = paperLum - coreLum;
        if (contrast > bestContrast) {
          bestContrast = contrast;
          bestLum = coreLum;
          bestY = py;
        }
      }
      return (bestY >= 0 && bestLum < 120 && bestContrast >= 65) ? bestY : null;
    };

    const midLY = findSideMidY(true);
    const midRY = findSideMidY(false);
    let activeGray = warpedGray;
    let usedMidMarkers = false;
    if (midLY !== null && midRY !== null) {
      usedMidMarkers = true;
      const midDstY = Math.round(MID_MARKER_Y * WARP_SCALE);
      const topSrc = track(cv.matFromArray(4, 1, cv.CV_32FC2, [0, 0, WARP_W, 0, WARP_W, midRY, 0, midLY]));
      const topDst = track(cv.matFromArray(4, 1, cv.CV_32FC2, [0, 0, WARP_W, 0, WARP_W, midDstY, 0, midDstY]));
      const mTop = track(cv.getPerspectiveTransform(topSrc, topDst));
      const halfTop = track(new cv.Mat());
      cv.warpPerspective(warpedGray, halfTop, mTop, new cv.Size(WARP_W, midDstY));

      const botSrc = track(cv.matFromArray(4, 1, cv.CV_32FC2, [0, midLY, WARP_W, midRY, WARP_W, WARP_H, 0, WARP_H]));
      const botDst = track(cv.matFromArray(4, 1, cv.CV_32FC2, [0, 0, WARP_W, 0, WARP_W, WARP_H - midDstY, 0, WARP_H - midDstY]));
      const mBot = track(cv.getPerspectiveTransform(botSrc, botDst));
      const halfBot = track(new cv.Mat());
      cv.warpPerspective(warpedGray, halfBot, mBot, new cv.Size(WARP_W, WARP_H - midDstY));

      const stitched = track(new cv.MatVector());
      stitched.push_back(halfTop);
      stitched.push_back(halfBot);
      const combined = track(new cv.Mat());
      cv.vconcat(stitched, combined);
      activeGray = combined;
    }

    // Calibrate true black reference from the 4 actual corner markers (shadow-safe)
    const sampleCornerLum = (cx, cy) => {
      const r = 6;
      let sum = 0;
      let cnt = 0;
      for (let dy = -r; dy <= r; dy++) {
        const py = Math.max(0, Math.min(WARP_H - 1, cy + dy));
        for (let dx = -r; dx <= r; dx++) {
          const px = Math.max(0, Math.min(WARP_W - 1, cx + dx));
          sum += activeGray.ucharPtr(py, px)[0];
          cnt++;
        }
      }
      return sum / Math.max(1, cnt);
    };
    const blackRef = Math.min(95, (
      sampleCornerLum(4, 4) +
      sampleCornerLum(WARP_W - 5, 4) +
      sampleCornerLum(4, WARP_H - 5) +
      sampleCornerLum(WARP_W - 5, WARP_H - 5)
    ) / 4);

    const grayData = activeGray.data;
    const sharpness = computeSharpnessScore(grayData, WARP_W, WARP_H);
    if (silent && sharpness < 18) {
      return { skipped: 'blur', sharpness: Math.round(sharpness) }; // Reject blurry frame; wait for autofocus
    }

    const layout = buildSheetLayout(state.mcCount);
    const rowShiftsPx = computeRowTimingShifts(grayData, WARP_W, WARP_H, layout.timingMarks, WARP_SCALE);
    const measureDarkness = (cxMm, cyMm, radiusPx, microCenter = false) => {
      const fn = microCenter ? measureBubbleFillCentered : measureBubbleFillFromGray;
      return fn(grayData, WARP_W, WARP_H, cxMm * WARP_SCALE, cyMm * WARP_SCALE, radiusPx, blackRef);
    };

    // Decode 6-bit seat ID strip using local ring background normalization
    let seatDecoded = 0;
    layout.seatBits.forEach((sb) => {
      const ratio = measureDarkness(sb.cx, sb.cy, sb.size * WARP_SCALE * 0.45, false);
      seatDecoded = (seatDecoded << 1) | (ratio > 0.42 ? 1 : 0);
    });

    // Measure every bubble row with optional row-timing alignment & safe border-free radius
    // Use Math.min(b.r, 2.35) so old 4-marker sheets (r=2.35mm) never bleed into printed borders
    const results = layout.questions.map((q, idx) => {
      const rowIdx = idx % layout.rowsPerCol;
      const dyMm = rowShiftsPx ? (rowShiftsPx[rowIdx] || 0) / WARP_SCALE : 0;
      const scores = q.bubbles.map((b) => ({
        choice: b.choice,
        fill: measureDarkness(b.cx, b.cy + dyMm, Math.min(b.r, 2.35) * WARP_SCALE, true)
      }));
      const dec = decideRowChoice(scores);
      return { qNo: q.qNo, ...dec, scores, dyMm };
    });

    const warpCanvas = $('warp-canvas');
    cv.imshow(warpCanvas, activeGray);
    drawWarpOverlay(warpCanvas, layout, results, usedMidMarkers);

    const scanObj = {
      seatNo: seatDecoded >= 1 && seatDecoded <= 63 ? seatDecoded : 0,
      results,
      writtenScore: 0,
      quad,
      sharpness: Math.round(sharpness),
      usedTimingMarks: Boolean(rowShiftsPx)
    };
    if (!silent) {
      state.lastScan = scanObj;
      renderScanResult();
      const ambigCount = results.filter((r) => r.ambiguous).length;
      const blankCount = results.filter((r) => !r.detected).length;
      const modeTag = `${usedMidMarkers ? '6' : '4'} มุม${rowShiftsPx ? '+ขีดแถว' : ''}`;
      if (blankCount > Math.ceil(state.mcCount * 0.6)) {
        showToast(`⚠️ ว่างเกินครึ่ง (${blankCount}/${state.mcCount} ข้อ) — เช็กช่อง "ข้อกาบนใบนี้" ให้ตรงกับกระดาษ (${state.mcCount} ข้อ)`);
      } else {
        showToast(ambigCount > 0
          ? `อ่านเสร็จแล้ว (${modeTag}) · พบ ${ambigCount} ข้อที่ต้องตรวจซ้ำ`
          : `อ่านกระดาษคำตอบชัดเจนครบทุกข้อ (${modeTag})`);
      }
    }
    return scanObj;
  } catch (err) {
    if (!silent) showToast(`ประมวลผลภาพไม่สำเร็จ: ${err.message || err}`);
    return null;
  } finally {
    // STRICT OpenCV.js Mat cleanup to prevent iOS Safari crashes
    mats.forEach((m) => {
      try { m.delete(); } catch (_) { /* ignore */ }
    });
  }
}

function calcScanTotals() {
  if (!state.lastScan) return { correct: 0, keyed: 0, mcScore: 0, written: 0, total: 0 };
  const key = getNormalizedKey();
  let correct = 0;
  let keyed = 0;
  state.lastScan.results.forEach((r, idx) => {
    const k = key[idx] || '';
    if (k) keyed++;
    if (k && r.detected === k) correct++;
  });
  const mcScore = Number((correct * state.pointsPerQ).toFixed(2));
  const wMax = state.writtenMax;
  const written = wMax > 0 ? Math.max(0, Math.min(wMax, Number(state.lastScan.writtenScore) || 0)) : 0;
  const total = Number((mcScore + written).toFixed(2));
  return { correct, keyed, mcScore, written, total };
}

function renderScanResult() {
  const card = $('scan-result-card');
  if (!card || !state.lastScan) return;
  card.classList.remove('hidden');
  populateStudentSelect(state.lastScan.seatNo);

  const wInp = $('res-written-input');
  wInp.max = String(state.writtenMax);
  wInp.disabled = state.writtenMax <= 0;
  wInp.value = (state.lastScan.writtenScore === null || state.lastScan.writtenScore === undefined) ? '' : String(state.lastScan.writtenScore);

  const ambigCount = state.lastScan.results.filter((r) => r.ambiguous).length;
  const pill = $('scan-ambig-pill');
  if (ambigCount > 0) {
    pill.textContent = `ต้องตรวจซ้ำ ${ambigCount} ข้อ`;
    pill.className = 'cnt-pill st-inc';
  } else {
    pill.textContent = 'อ่านชัดเจนครบ';
    pill.className = 'cnt-pill st-done';
  }

  const key = getNormalizedKey();
  const review = $('scan-bubble-review');
  review.innerHTML = state.lastScan.results.map((r, idx) => {
    const k = key[idx] || '';
    let cls = '';
    if (r.ambiguous) cls = 'is-ambig';
    else if (k && r.detected === k) cls = 'is-right';
    else if (k && r.detected !== k) cls = 'is-wrong';
    return `
      <div class="scan-q-card ${cls}">
        <span class="rg-qno tabular">${r.qNo}</span>
        <div class="rg-choices">
          ${CHOICES.map((ch) => `
            <button type="button" class="rg-btn ${r.detected === ch ? (k ? (ch === k ? 'active-right' : 'active-wrong') : 'active-key') : ''}" data-ov="${idx}:${ch}">${ch}</button>
          `).join('')}
        </div>
        <span class="rg-key-hint muted">${r.ambiguous ? 'ตรวจ!' : (k ? `เฉลย ${k}` : '')}</span>
      </div>`;
  }).join('');

  review.querySelectorAll('[data-ov]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const [iStr, ch] = btn.dataset.ov.split(':');
      const idx = Number(iStr);
      const item = state.lastScan.results[idx];
      item.detected = item.detected === ch ? '' : ch;
      item.ambiguous = false;
      renderScanResult();
    });
  });

  const totals = calcScanTotals();
  $('res-total-score').textContent = String(totals.total);
}

function bindEvents() {
  document.querySelectorAll('[data-scan-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const tab = btn.dataset.scanTab;
      document.querySelectorAll('[data-scan-tab]').forEach((b) => {
        const active = b.dataset.scanTab === tab;
        b.classList.toggle('active', active);
        b.setAttribute('aria-selected', String(active));
      });
      $('panel-print').classList.toggle('hidden', tab !== 'print');
      $('panel-scan').classList.toggle('hidden', tab !== 'scan');
      if (tab !== 'scan') stopCamera();
      renderKeySummary();
    });
  });

  // Sync config inputs
  const syncCfg = () => {
    state.title = $('cfg-title').value.trim() || 'สอบย่อยคณิตศาสตร์';
    state.roomName = $('cfg-room').value.trim() || 'ป.4/1';
    state.mcCount = Math.max(5, Math.min(50, Math.round(Number($('cfg-mc-count').value) || 20)));
    state.pointsPerQ = Math.max(0.25, Number($('cfg-pts-q').value) || 1);
    state.writtenMax = Math.max(0, Number($('cfg-written-max').value) || 0);
    state.printMode = $('cfg-print-mode').value;
    if ($('cfg-duplex-back')) state.duplexMode = $('cfg-duplex-back').value;
    renderPrintPreview();
    renderKeySummary();
  };
  ['cfg-title', 'cfg-room', 'cfg-mc-count', 'cfg-pts-q', 'cfg-written-max', 'cfg-print-mode', 'cfg-duplex-back'].forEach((id) => {
    const el = $(id);
    if (el) el.addEventListener('change', syncCfg);
  });
  if ($('scan-mc-quick')) {
    $('scan-mc-quick').addEventListener('change', () => {
      const nextMc = Math.max(5, Math.min(50, Math.round(Number($('scan-mc-quick').value) || 20)));
      state.mcCount = nextMc;
      $('cfg-mc-count').value = String(nextMc);
      $('scan-mc-quick').value = String(nextMc);
      renderPrintPreview();
      renderKeySummary();
      showToast(`ตั้งจำนวนข้อกาเป็น ${nextMc} ข้อ (${nextMc <= 17 ? 1 : (nextMc <= 34 ? 2 : 3)} คอลัมน์) แล้ว — สแกนใหม่ได้เลย`);
    });
  }

  $('print-a5-btn').addEventListener('click', () => window.print());

  const pageLockSel = $('cfg-page-lock');
  if (pageLockSel) {
    const applyPageRule = () => {
      const styleEl = $('dynamic-page-rule');
      if (!styleEl) return;
      styleEl.textContent = pageLockSel.value === 'unlocked'
        ? '@page { margin: 0; }'
        : '@page { size: A4 landscape; margin: 0; }';
    };
    pageLockSel.addEventListener('change', applyPageRule);
    applyPageRule();
  }

  $('copy-json-btn').addEventListener('click', async () => {
    const obj = {
      title: state.title,
      mc_count: state.mcCount,
      points_per_q: state.pointsPerQ,
      written_max: state.writtenMax,
      answer_key: getNormalizedKey()
    };
    if (state.retestTemplates) obj.retest_templates = state.retestTemplates;
    if (state.writtenItems.length > 0) obj.written_items = state.writtenItems;
    if (state.driveUrl) obj.drive_url = state.driveUrl;
    const payload = JSON.stringify(obj, null, 2);
    try {
      await navigator.clipboard.writeText(payload);
      showToast('คัดลอก JSON โครงสร้างข้อสอบแล้ว');
    } catch (_) {
      window.prompt('คัดลอก JSON:', payload);
    }
  });

  $('import-json-btn').addEventListener('click', () => {
    const raw = window.prompt('วาง JSON เฉลยจาก MathFlow หรือแชทออกข้อสอบ:');
    if (!raw) return;
    try {
      const parsed = JSON.parse(raw);
      if (JSON.stringify(parsed).length > 40000) {
        return showToast('JSON ใหญ่เกิน 40,000 ตัวอักษร กรุณาย่อข้อความก่อนนำเข้า');
      }
      if (parsed.title) { state.title = parsed.title; $('cfg-title').value = state.title; }
      if (parsed.mc_count) { state.mcCount = Math.max(5, Math.min(50, Number(parsed.mc_count))); $('cfg-mc-count').value = String(state.mcCount); }
      if (parsed.points_per_q) { state.pointsPerQ = Number(parsed.points_per_q); $('cfg-pts-q').value = String(state.pointsPerQ); }
      if (parsed.written_max !== undefined) { state.writtenMax = Math.max(0, Number(parsed.written_max)); $('cfg-written-max').value = String(state.writtenMax); }
      if (Array.isArray(parsed.answer_key)) state.answerKey = parsed.answer_key;
      if (parsed.retest_templates && typeof parsed.retest_templates === 'object' && !Array.isArray(parsed.retest_templates)) {
        state.retestTemplates = parsed.retest_templates;
      }
      if (Array.isArray(parsed.written_items)) {
        state.writtenItems = normalizeWrittenItems(parsed.written_items) || [];
        if (state.writtenItems.length > 0 && $('cfg-duplex-back')) {
          state.duplexMode = 'duplex';
          $('cfg-duplex-back').value = 'duplex';
        }
      }
      const nextDrive = normalizeDriveUrl(parsed.drive_url);
      if (nextDrive) state.driveUrl = nextDrive;
      // Persist imported config in handoff so a page refresh does not lose it
      try {
        const prev = JSON.parse(localStorage.getItem(HANDOFF_KEY) || '{}');
        localStorage.setItem(HANDOFF_KEY, JSON.stringify({
          ...prev,
          answer_cfg: {
            mc_count: state.mcCount,
            points_per_q: state.pointsPerQ,
            written_max: state.writtenMax,
            answer_key: getNormalizedKey(),
            ...(state.retestTemplates ? { retest_templates: state.retestTemplates } : {}),
            ...(state.writtenItems.length > 0 ? { written_items: state.writtenItems } : {}),
            ...(state.driveUrl ? { drive_url: state.driveUrl } : {})
          }
        }));
      } catch (_) { /* ignore quota */ }
      renderPrintPreview();
      renderKeySummary();
      showToast(`นำเข้า JSON แล้ว${state.writtenItems.length > 0 ? ` (ข้อเขียนหลัง A5: ${state.writtenItems.length} ข้อ)` : ''}`);
    } catch (_) {
      showToast('รูปแบบ JSON ไม่ถูกต้อง');
    }
  });

  $('load-cv-btn').addEventListener('click', loadOpenCv);
  $('start-cam-btn').addEventListener('click', startCamera);
  $('stop-cam-btn').addEventListener('click', stopCamera);

  $('capture-btn').addEventListener('click', () => {
    const video = $('cam-video');
    if (!video || !video.videoWidth) return;
    const canvas = $('src-canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    canvas.getContext('2d').drawImage(video, 0, 0);
    processImageCanvas(canvas);
  });

  const startAutoLoop = (continuousMode) => {
    if (!window.cv || !window.cv.Mat) {
      showToast('กรุณาโหลดระบบสแกน OpenCV ก่อนเปิดโหมดอัตโนมัติครับ');
      return;
    }
    autoScan.active = true;
    autoScan.continuous = continuousMode;
    autoScan.lastSavedSeat = 0;
    autoScan.frames = [];
    const activeBtn = continuousMode ? $('continuous-scan-btn') : $('auto-scan-btn');
    if (activeBtn) {
      activeBtn.setAttribute('aria-pressed', 'true');
      activeBtn.textContent = continuousMode ? 'กำลังส่องต่อเนื่อง (0/3)…' : 'กำลังเล็ง (0/3)…';
      activeBtn.classList.remove('btn-secondary');
      activeBtn.classList.add('btn-primary');
    }

    autoScan.timer = setInterval(() => {
      if (!autoScan.active || autoScan.busy) return;
      const video = $('cam-video');
      if (!video || !video.videoWidth) return;
      autoScan.busy = true;
      try {
        const canvas = $('src-canvas');
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
        canvas.getContext('2d').drawImage(video, 0, 0);
        const frame = processImageCanvas(canvas, { silent: true });
        if (frame && frame.skipped === 'blur') {
          if (activeBtn) activeBtn.textContent = `ภาพเบลอ รอโฟกัส (${autoScan.frames.length}/3)`;
        } else if (frame) {
          // Require camera steadiness across consecutive frames (reject motion-blurred jumps)
          const prev = autoScan.frames[autoScan.frames.length - 1];
          const isSteady = !prev || (
            Math.hypot(frame.quad.tl.x - prev.quad.tl.x, frame.quad.tl.y - prev.quad.tl.y) <= 18 &&
            Math.hypot(frame.quad.br.x - prev.quad.br.x, frame.quad.br.y - prev.quad.br.y) <= 18
          );
          if (isSteady) autoScan.frames.push(frame);
          else autoScan.frames = [frame];
          if (activeBtn) {
            activeBtn.textContent = autoScan.continuous
              ? `กำลังส่องต่อเนื่อง (${autoScan.frames.length}/3)…`
              : `กำลังเล็ง (${autoScan.frames.length}/3)…`;
          }
          if (autoScan.frames.length >= 3) {
            const merged = mergeConsensusFrames(autoScan.frames, state.mcCount);
            autoScan.frames = [];
            if (autoScan.continuous && merged.seatNo > 0 && merged.seatNo === autoScan.lastSavedSeat) {
              if (activeBtn) activeBtn.textContent = `บันทึกเลขที่ ${merged.seatNo} แล้ว · ส่องใบถัดไป`;
              return;
            }
            state.lastScan = { seatNo: merged.seatNo, results: merged.results, writtenScore: 0 };
            renderScanResult();
            const ambig = merged.results.filter((r) => r.ambiguous).length;
            playScanBeep();
            if (autoScan.continuous && merged.seatNo > 0 && ambig === 0 && $('save-scan-row-btn')) {
              const seatMatchesRoster = state.students.length === 0 || state.students.some((s) => Number(s.seat_no) === merged.seatNo);
              if (!seatMatchesRoster) {
                showToast(`หยุดชั่วคราว: เลขที่ ${merged.seatNo} ไม่อยู่ในรายชื่อห้องนี้ — เลือกนักเรียนแล้วกดบันทึก`);
                stopAutoScan();
                return;
              }
              autoScan.lastSavedSeat = merged.seatNo;
              $('save-scan-row-btn').click();
              if (activeBtn) activeBtn.textContent = `บันทึกเลขที่ ${merged.seatNo} ✓ · ส่องใบถัดไป`;
            } else if (autoScan.continuous) {
              showToast(ambig
                ? `หยุดชั่วคราว: พบ ${ambig} ข้อที่ต้องตรวจซ้ำ (แตะแก้แล้วกดบันทึก)`
                : 'หยุดชั่วคราว: ไม่พบรหัสเลขที่บนใบ — เลือกนักเรียนแล้วกดบันทึก');
              stopAutoScan();
            } else {
              showToast(ambig
                ? `โหวต 3 เฟรมสำเร็จ · พบ ${ambig} ข้อที่ต้องตรวจซ้ำ`
                : 'โหวต 3 เฟรมชัดเจนครบทุกข้อ ✓');
              stopAutoScan();
            }
          }
        }
      } finally {
        autoScan.busy = false;
      }
    }, 320);
  };

  if ($('auto-scan-btn')) {
    $('auto-scan-btn').addEventListener('click', () => {
      if (autoScan.active) return stopAutoScan();
      startAutoLoop(false);
    });
  }
  if ($('continuous-scan-btn')) {
    $('continuous-scan-btn').addEventListener('click', () => {
      if (autoScan.active) return stopAutoScan();
      startAutoLoop(true);
    });
  }

  $('photo-input').addEventListener('change', (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    const img = new Image();
    img.onload = () => {
      const maxDim = 1600;
      const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
      const canvas = $('src-canvas');
      canvas.width = Math.round(img.width * scale);
      canvas.height = Math.round(img.height * scale);
      canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
      URL.revokeObjectURL(img.src);
      processImageCanvas(canvas);
    };
    img.src = URL.createObjectURL(file);
    e.target.value = '';
  });

  $('res-written-input').addEventListener('input', () => {
    if (!state.lastScan) return;
    const raw = $('res-written-input').value.trim();
    state.lastScan.writtenScore = raw === '' ? null : (Number(raw) || 0);
    const totals = calcScanTotals();
    $('res-total-score').textContent = String(totals.total);
  });

  $('save-scan-row-btn').addEventListener('click', () => {
    if (!state.lastScan) return;
    const stuId = $('res-student-select').value;
    const stuObj = state.students.find((s) => s.id === stuId);
    const seatNo = stuObj ? Number(stuObj.seat_no) : Number(stuId.replace('seat_', '')) || 0;
    const name = stuObj ? `${stuObj.nickname} (${stuObj.full_name})` : `เลขที่ ${seatNo}`;
    const totals = calcScanTotals();

    const idx = state.batch.findIndex((r) => r.student_id === stuId);
    const row = {
      student_id: stuId,
      seat_no: seatNo,
      name,
      mc_correct: totals.correct,
      mc_score: totals.mcScore,
      written_score: totals.written,
      total_score: totals.total
    };
    if (idx >= 0) state.batch[idx] = row;
    else state.batch.push(row);
    // Persist shared per-student response trail (preserve explicit 0 vs blank null)
    if (state.exam && state.exam.id) {
      const hasWritten = state.writtenMax > 0 && String($('res-written-input').value ?? '').trim() !== '';
      saveStudentTrail(state.exam.id, stuId, {
        responses: state.lastScan.results.map((r) => r.detected || ''),
        writtenScore: hasWritten ? totals.written : null,
        source: 'omr',
        mcCount: state.mcCount
      });
      // Also persist the actual exam score directly to Google Sheets when matched to a real roster student
      const isRealStudent = Boolean(stuId && (state.students.length === 0 || state.students.some((s) => s.id === stuId)));
      if (isRealStudent) {
        const examMax = Number(state.exam.max_score) || totals.total;
        const clampedScore = Math.max(0, Math.min(examMax, Number(totals.total)));
        const attemptPayload = {
          exam_id: state.exam.id,
          mode: 'initial',
          attempts: [{ student_id: stuId, score: clampedScore, is_absent: false }]
        };
        const attemptKey = `att:${state.exam.id}:${stuId}`;
        apiCall('save_exam_attempts', attemptPayload).then((r) => {
          if (r && r.ok) {
            clearCacheByPrefix('rep_');
            clearCacheByPrefix('ex_');
            showToast(`ซิงก์คะแนน ${name} = ${clampedScore} ขึ้น Google Sheets แล้ว`);
          } else {
            if (!r || r.code !== 'UNAUTHORIZED') enqueueSyncItem('save_exam_attempts', attemptPayload, attemptKey);
            showToast(`ซิงก์คะแนน ${name} ไม่สำเร็จ — เก็บเข้าคิวรอส่งแล้ว`);
          }
        }).catch(() => {
          enqueueSyncItem('save_exam_attempts', attemptPayload, attemptKey);
          showToast('ออฟไลน์ — เก็บคะแนนเข้าคิวรอซิงก์อัตโนมัติแล้ว');
        });
      }
    }
    saveBatch();
    renderBatchTable();

// Auto-drain offline sync queue directly from scan.html when online
const tryDrainScanQueue = () => {
  if (!getToken() || getPendingSyncCount() === 0) return;
  flushSyncQueue(apiCall).then((r) => {
    if (r && r.sent > 0) {
      clearCacheByPrefix('rep_');
      clearCacheByPrefix('ex_');
      showToast(`ซิงก์รายการที่ค้างไว้ ${r.sent} รายการสำเร็จแล้ว`);
    }
  }).catch(() => {});
};
window.addEventListener('online', tryDrainScanQueue);
window.addEventListener('beforeunload', (e) => {
  if (getPendingSyncCount() > 0) {
    e.preventDefault();
    e.returnValue = '';
  }
});
if (getToken()) tryDrainScanQueue();
    showToast(`บันทึกคะแนนและร่องรอย ${name} = ${totals.total} แล้ว`);
  });

  $('clear-scan-btn').addEventListener('click', () => {
    state.lastScan = null;
    $('scan-result-card').classList.add('hidden');
  });

  $('copy-batch-qinfo-btn').addEventListener('click', async () => {
    if (state.batch.length === 0) return showToast('ยังไม่มีผลสแกนในตาราง');
    let text = '';
    let countMsg = '';
    if (state.students.length > 0) {
      // Strictly align to roster seat order so skipped students leave blank lines (no Q-Info row shift!)
      const byId = new Map(state.batch.map((r) => [r.student_id, r]));
      const bySeat = new Map(state.batch.map((r) => [Number(r.seat_no), r]));
      const roster = [...state.students].sort((a, b) => Number(a.seat_no) - Number(b.seat_no));
      text = roster.map((s) => {
        const rec = byId.get(s.id) || bySeat.get(Number(s.seat_no));
        return rec ? String(rec.total_score) : '';
      }).join('\n');
      countMsg = `คัดลอกคะแนน ${state.batch.length}/${roster.length} คน (เว้นบรรทัดคนที่ยังไม่สแกน กันแถวเลื่อนใน Q-Info)`;
    } else {
      const sorted = [...state.batch].sort((a, b) => Number(a.seat_no) - Number(b.seat_no));
      text = sorted.map((r) => String(r.total_score)).join('\n');
      countMsg = `คัดลอกคะแนน ${sorted.length} คน (เรียงตามเลขที่) พร้อมวางลง Q-Info แล้ว`;
    }
    try {
      await navigator.clipboard.writeText(text);
      showToast(countMsg);
    } catch (_) {
      window.prompt('คัดลอกคะแนน:', text);
    }
  });

  $('export-batch-csv-btn').addEventListener('click', () => {
    if (state.batch.length === 0) return showToast('ยังไม่มีผลสแกนในตาราง');
    const sorted = [...state.batch].sort((a, b) => Number(a.seat_no) - Number(b.seat_no));
    downloadCsv(
      `MathFlow_OMR_${state.roomName.replace(/\//g, '-')}.csv`,
      ['เลขที่', 'ชื่อ', 'ข้อกาถูก', 'คะแนนข้อกา', 'คะแนนข้อเขียน', 'รวม'],
      sorted.map((r) => [r.seat_no, r.name, r.mc_correct, r.mc_score, r.written_score, r.total_score])
    );
  });

  $('clear-batch-btn').addEventListener('click', () => {
    if (!window.confirm('ต้องการล้างตารางผลสแกนทั้งหมดใช่หรือไม่?')) return;
    state.batch = [];
    saveBatch();
    renderBatchTable();

// Auto-drain offline sync queue directly from scan.html when online
const tryDrainScanQueue = () => {
  if (!getToken() || getPendingSyncCount() === 0) return;
  flushSyncQueue(apiCall).then((r) => {
    if (r && r.sent > 0) {
      clearCacheByPrefix('rep_');
      clearCacheByPrefix('ex_');
      showToast(`ซิงก์รายการที่ค้างไว้ ${r.sent} รายการสำเร็จแล้ว`);
    }
  }).catch(() => {});
};
window.addEventListener('online', tryDrainScanQueue);
window.addEventListener('beforeunload', (e) => {
  if (getPendingSyncCount() > 0) {
    e.preventDefault();
    e.returnValue = '';
  }
});
if (getToken()) tryDrainScanQueue();
  });

  window.addEventListener('beforeunload', stopCamera);
  window.addEventListener('mf:sync-error', (e) => {
    showToast(`ซิงก์ร่องรอยไม่สำเร็จ: ${(e && e.detail) || 'กรุณาตรวจสอบอินเทอร์เน็ต'}`);
  });
}

// Init
$('cfg-title').value = state.title;
$('cfg-room').value = state.roomName;
$('cfg-mc-count').value = String(state.mcCount);
$('cfg-pts-q').value = String(state.pointsPerQ);
$('cfg-written-max').value = String(state.writtenMax);
$('cfg-print-mode').value = state.printMode;
if ($('cfg-duplex-back')) $('cfg-duplex-back').value = state.duplexMode;
renderPrintPreview();
renderKeySummary();
renderBatchTable();

// Auto-drain offline sync queue directly from scan.html when online
const tryDrainScanQueue = () => {
  if (!getToken() || getPendingSyncCount() === 0) return;
  flushSyncQueue(apiCall).then((r) => {
    if (r && r.sent > 0) {
      clearCacheByPrefix('rep_');
      clearCacheByPrefix('ex_');
      showToast(`ซิงก์รายการที่ค้างไว้ ${r.sent} รายการสำเร็จแล้ว`);
    }
  }).catch(() => {});
};
window.addEventListener('online', tryDrainScanQueue);
window.addEventListener('beforeunload', (e) => {
  if (getPendingSyncCount() > 0) {
    e.preventDefault();
    e.returnValue = '';
  }
});
if (getToken()) tryDrainScanQueue();
populateStudentSelect(0);
bindEvents();
