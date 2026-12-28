// ============================================================================
// MathFlow ป.4-6 — Standalone A5 OMR Sheet Generator + Lazy OpenCV.js Scanner
// Zero impact on main app load time (OpenCV.js loads strictly on demand)
// ============================================================================
import { apiCall, clearCacheByPrefix } from './api.js?v=5.1';
import { downloadCsv } from './csv-utils.js?v=2.4';
import { saveStudentTrail, deleteStudentTrail, getStudentTrail } from './grading-trail.js?v=5.11';
import { escapeHtml, showToast } from './dom-utils.js?v=5.9';
import { normalizeWrittenItems, normalizeDriveUrl } from './rapid-grader.js?v=5.14';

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
  const bubbleR = cols === 3 ? 2.15 : 2.35; // 4.3–4.7mm diameter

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

  // 6-bit binary seat ID strip (seats 1..63) readable 100% offline
  const seatBits = Array.from({ length: 6 }, (_, b) => ({
    bit: b,
    cx: 82 + b * 5.2,
    cy: 33,
    size: 3.4
  }));

  return { n, cols, rowsPerCol, rowStep, bubbleR, questions, seatBits };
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
      <circle cx="${BOX_X0 + b.cx}" cy="${BOX_Y0 + b.cy}" r="${b.r}" fill="#FFFFFF" stroke="#000000" stroke-width="0.38"/>
    `).join('');
    return `
      <text x="${BOX_X0 + q.labelX}" y="${BOX_Y0 + q.y + 1.05}" font-size="3.0" font-weight="600" text-anchor="end" fill="#000000">${q.qNo}</text>
      ${bHtml}
    `;
  }).join('');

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

      <text x="${BOX_X0 + 3}" y="${BOX_Y0 + 10}" font-size="4.2" font-weight="700" fill="#000000">กระดาษคำตอบ — ${escapeHtml(state.title.slice(0, 32))}</text>
      <text x="${BOX_X0 + 3}" y="${BOX_Y0 + 16}" font-size="3.1" fill="#000000">ห้อง ${escapeHtml(state.roomName)} · ข้อกา ${layout.n} ข้อ (${escapeHtml(state.pointsPerQ)} คะแนน/ข้อ) · ฝนทึบเต็มวง</text>
      <line x1="${BOX_X0 + 3}" y1="${BOX_Y0 + 19}" x2="${BOX_X0 + BOX_W - 3}" y2="${BOX_Y0 + 19}" stroke="#000000" stroke-width="0.35"/>

      <text x="${BOX_X0 + 3}" y="${BOX_Y0 + 26}" font-size="3.2" fill="#000000">ชื่อ-สกุล: ${escapeHtml(nameLine)}</text>
      <text x="${BOX_X0 + 3}" y="${BOX_Y0 + 33.5}" font-size="3.2" fill="#000000">เลขที่: ${escapeHtml(seatLine)}   รหัส: ${escapeHtml(codeLine)}</text>
      <text x="${BOX_X0 + 79}" y="${BOX_Y0 + 29.5}" font-size="2.3" fill="#333333">รหัสเลขที่ (OMR)</text>
      ${seatBitsSvg}
      <line x1="${BOX_X0 + 3}" y1="${BOX_Y0 + 37.5}" x2="${BOX_X0 + BOX_W - 3}" y2="${BOX_Y0 + 37.5}" stroke="#000000" stroke-width="0.3"/>

      ${headerChoices.join('')}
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
  if (!el) return;
  const key = getNormalizedKey();
  const keyed = key.filter(Boolean).length;
  el.innerHTML = `ข้อกา <strong>${state.mcCount}</strong> ข้อ · ตั้งเฉลยไว้ <strong>${keyed}/${state.mcCount}</strong> ข้อ · ข้อเขียนเต็ม <strong>${state.writtenMax}</strong> คะแนน` +
    (keyed === 0 ? ` <span style="color:var(--st-inc-fg);">(ยังไม่มีเฉลย — กด "วาง JSON เฉลย" ในแท็บพิมพ์กระดาษ A5 ได้เลย)</span>` : '');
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
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 960 } },
      audio: false
    });
    state.stream = stream;
    const video = $('cam-video');
    video.srcObject = stream;
    $('video-wrap').classList.remove('hidden');
    $('stop-cam-btn').classList.remove('hidden');
    $('capture-btn').classList.remove('hidden');
    $('start-cam-btn').classList.add('hidden');
  } catch (err) {
    showToast('เปิดกล้องไม่สำเร็จ — ใช้ปุ่ม "เลือกรูปถ่ายใบคำตอบ" แทนได้เลยครับ');
  }
}

function stopCamera() {
  if (state.stream) {
    state.stream.getTracks().forEach((t) => t.stop());
    state.stream = null;
  }
  const video = $('cam-video');
  if (video) video.srcObject = null;
  $('video-wrap').classList.add('hidden');
  $('stop-cam-btn').classList.add('hidden');
  $('capture-btn').classList.add('hidden');
  $('start-cam-btn').classList.remove('hidden');
}

/**
 * Core OMR pipeline with STRICT cv.Mat memory tracking & cleanup.
 */
function processImageCanvas(srcCanvas) {
  if (!window.cv || !window.cv.Mat) {
    showToast('กรุณากดปุ่ม "โหลดระบบสแกน OpenCV" ก่อนสแกนครับ');
    return;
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

    // Find 4 dark square fiducial markers
    const contours = track(new cv.MatVector());
    const hierarchy = track(new cv.Mat());
    cv.findContours(thresh, contours, hierarchy, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);

    const minArea = (src.cols * src.rows) * 0.00035;
    const maxArea = (src.cols * src.rows) * 0.03;
    const candidates = [];

    for (let i = 0; i < contours.size(); i++) {
      const cnt = contours.get(i);
      const area = cv.contourArea(cnt);
      if (area >= minArea && area <= maxArea) {
        const rect = cv.boundingRect(cnt);
        const ratio = rect.width / Math.max(rect.height, 1);
        const fill = area / Math.max(rect.width * rect.height, 1);
        if (ratio > 0.65 && ratio < 1.45 && fill > 0.62) {
          candidates.push({
            x: rect.x + rect.width / 2,
            y: rect.y + rect.height / 2,
            area
          });
        }
      }
      cnt.delete();
    }

    if (candidates.length < 4) {
      showToast(`พบจุดมาร์กเกอร์เพียง ${candidates.length}/4 มุม — กรุณาถ่ายให้เห็นสี่เหลี่ยมสีดำทั้ง 4 มุมชัดเจนครับ`);
      return;
    }

    // Pick extreme corner points by (x+y) and (x-y) and validate distinct quad
    const tl = candidates.reduce((a, b) => (a.x + a.y < b.x + b.y ? a : b));
    const br = candidates.reduce((a, b) => (a.x + a.y > b.x + b.y ? a : b));
    const tr = candidates.reduce((a, b) => (a.x - a.y > b.x - b.y ? a : b));
    const bl = candidates.reduce((a, b) => (a.x - a.y < b.x - b.y ? a : b));
    const distinctCorners = new Set([tl, tr, br, bl]);
    if (distinctCorners.size < 4 || (tr.x - tl.x) < src.cols * 0.25 || (bl.y - tl.y) < src.rows * 0.25) {
      showToast('จับกรอบกระดาษ 4 มุมไม่สมบูรณ์ — กรุณาถ่ายตรงๆ ให้เห็นมาร์กเกอร์ครบ 4 มุมครับ');
      return;
    }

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

    const warpedBin = track(new cv.Mat());
    cv.threshold(warpedGray, warpedBin, 0, 255, cv.THRESH_BINARY_INV + cv.THRESH_OTSU);

    cv.imshow($('warp-canvas'), warpedGray);

    const layout = buildSheetLayout(state.mcCount);
    const measureDarkness = (cxMm, cyMm, radiusPx) => {
      const cx = Math.round(cxMm * WARP_SCALE);
      const cy = Math.round(cyMm * WARP_SCALE);
      const r = Math.max(3, Math.round(radiusPx));
      let dark = 0;
      let total = 0;
      for (let dy = -r; dy <= r; dy++) {
        for (let dx = -r; dx <= r; dx++) {
          if (dx * dx + dy * dy > r * r) continue;
          const px = cx + dx;
          const py = cy + dy;
          if (px < 0 || py < 0 || px >= WARP_W || py >= WARP_H) continue;
          total++;
          if (warpedBin.ucharPtr(py, px)[0] > 127) dark++;
        }
      }
      return total > 0 ? dark / total : 0;
    };

    // Decode 6-bit seat ID strip
    let seatDecoded = 0;
    layout.seatBits.forEach((sb) => {
      const ratio = measureDarkness(sb.cx, sb.cy, sb.size * WARP_SCALE * 0.32);
      seatDecoded = (seatDecoded << 1) | (ratio > 0.52 ? 1 : 0);
    });

    // Measure every bubble row with ambiguity detection
    const results = layout.questions.map((q) => {
      const scores = q.bubbles.map((b) => ({
        choice: b.choice,
        fill: measureDarkness(b.cx, b.cy, b.r * WARP_SCALE * 0.72)
      }));
      const sorted = [...scores].sort((a, b) => b.fill - a.fill);
      const top = sorted[0];
      const second = sorted[1];

      let detected = '';
      let ambiguous = false;
      if (top.fill < 0.24) {
        detected = '';
        ambiguous = true; // faint or blank
      } else if (second.fill >= 0.28 || (top.fill - second.fill) < 0.14) {
        detected = top.choice;
        ambiguous = true; // double-mark or unclear margin
      } else {
        detected = top.choice;
      }

      return { qNo: q.qNo, detected, ambiguous, fill: Number(top.fill.toFixed(2)), scores };
    });

    state.lastScan = {
      seatNo: seatDecoded >= 1 && seatDecoded <= 63 ? seatDecoded : 0,
      results,
      writtenScore: 0
    };
    renderScanResult();
    const ambigCount = results.filter((r) => r.ambiguous).length;
    showToast(ambigCount > 0
      ? `อ่านเสร็จแล้ว · พบ ${ambigCount} ข้อที่ต้องตรวจซ้ำ`
      : 'อ่านกระดาษคำตอบชัดเจนครบทุกข้อ');
  } catch (err) {
    showToast(`ประมวลผลภาพไม่สำเร็จ: ${err.message || err}`);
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
        apiCall('save_exam_attempts', {
          exam_id: state.exam.id,
          mode: 'initial',
          attempts: [{ student_id: stuId, score: clampedScore, is_absent: false }]
        }).then((r) => {
          if (r && r.ok) {
            clearCacheByPrefix('rep_');
            clearCacheByPrefix('ex_');
            showToast(`ซิงก์คะแนน ${name} = ${clampedScore} ขึ้น Google Sheets แล้ว`);
          } else {
            showToast(`ซิงก์คะแนน ${name} ไม่สำเร็จ: ${(r && r.error) || 'กรุณาเข้าสู่ระบบครูใหม่'}`);
          }
        }).catch(() => {
          showToast('บันทึกในเครื่องแล้ว (ซิงก์คะแนนขึ้น Sheets ไม่สำเร็จ — ลองใหม่เมื่อต่อเน็ต)');
        });
      }
    }
    saveBatch();
    renderBatchTable();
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
populateStudentSelect(0);
bindEvents();
