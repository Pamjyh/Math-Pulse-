// ============================================================================
// MathPulse ป.4-6 — v3.0 Constructive Participation PNG Cards (Single + Group)
// ============================================================================
import { ICON_CHECK, ICON_PARTIAL, ICON_MISS, ICON_STAR, ICON_ALERT } from './icons.js?v=3.2';

let html2canvasPromise = null;
function ensureHtml2Canvas() {
  if (window.html2canvas) return Promise.resolve(window.html2canvas);
  if (html2canvasPromise) return html2canvasPromise;
  html2canvasPromise = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'https://cdn.jsdelivr.net/npm/html2canvas@1.4.1/dist/html2canvas.min.js';
    s.async = true;
    s.onload = () => (window.html2canvas ? resolve(window.html2canvas) : reject(new Error('โหลดตัวสร้างรูปไม่สำเร็จ')));
    s.onerror = () => reject(new Error('เชื่อมต่อเพื่อโหลดตัวสร้างรูปไม่สำเร็จ'));
    document.head.appendChild(s);
  });
  return html2canvasPromise;
}

export function safeFileSlug(str) {
  return String(str ?? '')
    .replace(/[\\/:*?"<>|()\s]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '') || 'export';
}

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

export function formatThaiShortDate(iso) {
  if (!iso) return '';
  const p = String(iso).slice(0, 10).split('-').map(Number);
  if (p.length < 3 || isNaN(p[0])) return iso;
  const months = ['', 'ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];
  return `${p[2]} ${months[p[1]] || ''} ${p[0] + 543}`;
}

export function getHabitTierMeta(habitScore, checkedCount, doneCount = 0, partialCount = 0) {
  if (!checkedCount || checkedCount <= 0) {
    return { key: 'ungraded', label: 'รอเช็ก / ลา', bg: '#F8FAFC', fg: '#526075', bd: '#CBD5E1' };
  }
  if (doneCount === 0 && partialCount === 0) {
    return { key: 'none', label: 'ไม่ได้ทำงานเลย', bg: '#FFF1F2', fg: '#9F1239', bd: '#FDA4AF' };
  }
  if (habitScore < 50) {
    return { key: 'rare', label: 'ไม่ค่อยทำงาน', bg: '#FFF1F2', fg: '#9F1239', bd: '#FDA4AF' };
  }
  if (habitScore < 80 || doneCount === 0) {
    return { key: 'some', label: 'ทำบ้าง', bg: '#FFFBEB', fg: '#92400E', bd: '#FCD34D' };
  }
  return { key: 'consistent', label: 'สม่ำเสมอ', bg: '#ECFDF5', fg: '#065F46', bd: '#6EE7B7' };
}

export function renderHabitBarHtml(done, partial, missed, large = false) {
  const total = done + partial + missed;
  if (total <= 0) {
    return `<div class="habit-bar ${large ? 'habit-bar-lg' : ''}" aria-hidden="true"></div>`;
  }
  const wDone = (done / total) * 100;
  const wPart = (partial / total) * 100;
  const wLow = (missed / total) * 100;
  return `
    <div class="habit-bar ${large ? 'habit-bar-lg' : ''}" aria-hidden="true">
      ${wDone > 0 ? `<div class="habit-seg-done" style="width:${wDone.toFixed(2)}%;"></div>` : ''}
      ${wPart > 0 ? `<div class="habit-seg-part" style="width:${wPart.toFixed(2)}%;"></div>` : ''}
      ${wLow > 0 ? `<div class="habit-seg-low" style="width:${wLow.toFixed(2)}%;"></div>` : ''}
    </div>`;
}

/**
 * การ์ดสรุปผลรายบุคคล (ใช้ร่วมกันทั้งหน้าครู ราย 1 สัปดาห์ / 1 เดือน และหน้าผู้ปกครอง)
 */
export function renderWeeklyCardHtml(report, config, options = {}) {
  const stu = report.student || {};
  const term = report.term || {};
  const sum = report.summary || {};
  const assignments = report.assignments || [];
  const examsThisWeek = report.exams_this_week || [];
  const pendingRetakes = report.pending_retakes || [];
  const retakesPassed = report.retakes_passed_this_week || [];

  // รองรับทั้งโหมดรายงาน 1 สัปดาห์/1 เดือนจาก reports.js และข้อมูลจาก parent_weekly_report
  let doneCount = 0;
  let partialCount = 0;
  let missedCount = 0;
  let pendingWorkCount = 0;

  if (options.habitStats) {
    doneCount = options.habitStats.doneCount;
    partialCount = options.habitStats.partialCount;
    missedCount = options.habitStats.missedCount;
    pendingWorkCount = options.habitStats.pendingCount;
  } else if (assignments.length > 0) {
    assignments.forEach((a) => {
      if (a.status === 'done') doneCount++;
      else if (a.status === 'incomplete') partialCount++;
      else if (a.status === 'missing') missedCount++;
      else if (a.status === 'pending') pendingWorkCount++;
    });
  } else {
    doneCount = Number(sum.done_count || 0);
    const totalC = Number(sum.total_countable || 0);
    missedCount = Math.max(0, totalC - doneCount);
  }

  const checkedCount = doneCount + partialCount + missedCount;
  const habitScore = options.habitStats
    ? options.habitStats.habitScore
    : (checkedCount > 0 ? Math.round(((doneCount + 0.5 * partialCount) / checkedCount) * 100) : null);
  const tier = getHabitTierMeta(habitScore, checkedCount, doneCount, partialCount);

  const hasAnyExamData = examsThisWeek.length > 0 || pendingRetakes.length > 0 || retakesPassed.length > 0 || Number(sum.total_exams_in_term || 0) > 0;
  const hasUnscoredWeekExam = examsThisWeek.some((e) => !(e.attempts && e.attempts.length > 0));

  let examStatusVal = 'ยังไม่มีการสอบ';
  let examStatusColor = '#526075';
  let examStatusSub = 'รอการสอบตามแผนการสอน';
  if (pendingRetakes.length > 0) {
    examStatusVal = `รอแก้ ${pendingRetakes.length} ชุด`;
    examStatusColor = '#92400E';
    examStatusSub = retakesPassed.length > 0 ? `แก้ผ่านแล้ว ${retakesPassed.length} ชุด` : 'เกณฑ์ผ่าน ≥ 50%';
  } else if (hasUnscoredWeekExam) {
    examStatusVal = 'รอประกาศผล';
    examStatusColor = '#526075';
    examStatusSub = 'คุณครูกำลังตรวจและบันทึกคะแนน';
  } else if (hasAnyExamData) {
    examStatusVal = 'ผ่านเกณฑ์ครบ';
    examStatusColor = '#065F46';
    examStatusSub = retakesPassed.length > 0 ? `แก้ผ่านแล้ว ${retakesPassed.length} ชุด` : 'เกณฑ์ผ่าน ≥ 50%';
  }

  let trendHtml = '';
  if (checkedCount > 0 && sum.prev_week_rate !== null && sum.prev_week_rate !== undefined && !options.periodLabel) {
    const diff = Math.round((Number(habitScore) - Number(sum.prev_week_rate)) * 10) / 10;
    if (diff > 0) trendHtml = `<span style="color:#065F46; font-weight:700;">+${diff}% จากสัปดาห์ก่อน</span>`;
    else if (diff < 0) trendHtml = `<span style="color:#9F1239; font-weight:700;">${diff}% จากสัปดาห์ก่อน</span>`;
  }

  const weekRange = options.periodRangeText || (term.week_start
    ? `${formatThaiShortDate(term.week_start)} – ${formatThaiShortDate(term.school_week_end || term.week_end)}`
    : '');
  const periodPill = options.periodLabel || `สัปดาห์ที่ ${term.target_week || 1}`;
  const praiseText = String(sum.praise_text || '').trim();

  let habitBoxHtml = '';
  if (tier.key === 'none' || tier.key === 'rare') {
    habitBoxHtml = `
      <div class="png-box png-box-action">
        <div class="png-box-title">${ICON_ALERT}<span>คำแนะนำเพื่อพัฒนาความสม่ำเสมอ</span></div>
        <div>ช่วงนี้${esc(stu.nickname || 'น้อง')}ยังลงมือทำงานในคาบน้อย (${doneCount} จาก ${checkedCount} ชิ้น) ชวนผู้ปกครองร่วมให้กำลังใจและชวนตั้งใจทำชิ้นงานใหม่ในคาบถัดไปครับ</div>
      </div>`;
  } else if (tier.key === 'some') {
    habitBoxHtml = `
      <div class="png-box png-box-clear">
        <div class="png-box-title">${ICON_PARTIAL}<span>มีส่วนร่วมระดับทำบ้าง</span></div>
        <div>ทำงานเรียบร้อย ${doneCount} ชิ้น · ทำบ้าง ${partialCount} ชิ้น ชวนผู้ปกครองให้กำลังใจเพื่อขยับสู่ระดับสม่ำเสมอในสัปดาห์หน้าครับ</div>
      </div>`;
  } else if (tier.key === 'consistent') {
    habitBoxHtml = `
      <div class="png-box png-box-clear">
        <div class="png-box-title">${ICON_CHECK}<span>ทำงานในคาบได้สม่ำเสมอดีมาก</span></div>
        <div>ขอบคุณผู้ปกครองที่ช่วยดูแลและส่งเสริมวินัยในการเรียนคณิตศาสตร์ของน้องอย่างต่อเนื่องครับ</div>
      </div>`;
  } else {
    habitBoxHtml = `
      <div class="png-box" style="background-color:#F8FAFC; color:#475569; border:1px solid #E2E8F0;">
        ${pendingWorkCount > 0 ? `มีชิ้นงานรอคุณครูเช็ก ${pendingWorkCount} ชิ้น` : `ยังไม่มีข้อมูลเช็กงานในช่วงเวลานี้`}
      </div>`;
  }

  const retakeBoxHtml = pendingRetakes.length > 0
    ? `
      <div class="png-box png-box-action">
        <div class="png-box-title">${ICON_ALERT}<span>ข้อสอบที่ต้องมาซ่อมเสริม (${pendingRetakes.length} ชุด)</span></div>
        <ul class="png-action-list">
          ${pendingRetakes.slice(0, 3).map((q) => {
            const detail = q.latest_is_absent ? 'ขาดสอบ' : `ได้ ${q.latest_score}/${q.max_score}`;
            return `<li>${esc(q.title || q.exam_title)} (${esc(detail)})</li>`;
          }).join('')}
        </ul>
      </div>`
    : '';

  return `
    <div class="png-card" style="line-height:1.65;">
      <div class="png-card-banner">
        <div>
          <div class="png-brand">${esc(config.APP_NAME)} · ${esc(config.SCHOOL_NAME)}</div>
          <div class="png-stu-name">${esc(stu.full_name)}</div>
          <div class="png-stu-meta tabular">ห้อง ${esc(stu.room_name)} · เลขที่ ${esc(stu.seat_no)}${weekRange ? ' · ' + esc(weekRange) : ''}</div>
        </div>
        <div class="png-week-pill tabular">${esc(periodPill)}</div>
      </div>

      <div class="png-card-body">
        <div class="png-kpi-row">
          <div class="png-kpi">
            <div class="png-kpi-label">ความสม่ำเสมอในการทำงาน</div>
            <div class="png-kpi-val tabular" style="color:${tier.fg};">
              ${checkedCount > 0 ? `${esc(tier.label)} (${habitScore}%)` : (pendingWorkCount > 0 ? 'รอเช็กงาน' : 'ยังไม่มีงาน')}
            </div>
            <div style="margin:6px 0 4px;">${renderHabitBarHtml(doneCount, partialCount, missedCount)}</div>
            <div class="png-kpi-sub tabular">
              ${checkedCount > 0
                ? `ทำเรียบร้อย ${doneCount} · ทำบ้าง ${partialCount} · ไม่ได้ทำ ${missedCount}${trendHtml ? ' · ' + trendHtml : ''}`
                : (pendingWorkCount > 0 ? `รอเช็ก ${pendingWorkCount} ชิ้น` : 'รอข้อมูลช่วงถัดไป')}
            </div>
          </div>

          <div class="png-kpi">
            <div class="png-kpi-label">สถานะการสอบ</div>
            <div class="png-kpi-val tabular" style="color:${examStatusColor};">${examStatusVal}</div>
            <div class="png-kpi-sub">${examStatusSub}</div>
          </div>
        </div>

        ${praiseText ? `
          <div class="png-box png-box-praise">
            <div class="png-box-title">${ICON_STAR}<span>จุดเด่นที่น่ายกย่อง</span></div>
            <div>${esc(praiseText)}</div>
          </div>
        ` : ''}

        ${habitBoxHtml}
        ${retakeBoxHtml}
      </div>
    </div>
  `;
}

/**
 * รูปสรุปรายงานทั้งห้อง / หรือเฉพาะกลุ่มที่กรองอยู่ (รองรับ 1 สัปดาห์ / 1 เดือน / ทั้งเทอม)
 */
export function renderClassSummaryCardHtml(
  items,
  roomLabel,
  periodLabel,
  config,
  { showNames = true, scopeTitle = 'ภาพรวมทั้งห้อง', periodRangeText = '', workTitles = [], showRoomTag = false } = {}
) {
  const list = Array.isArray(items) ? items : [];
  const total = list.length;

  let consistentCnt = 0;
  let someCnt = 0;
  let lowCnt = 0;
  let totalDone = 0;
  let totalPartial = 0;
  let totalMissed = 0;

  list.forEach((item) => {
    const h = item.habit || {};
    totalDone += h.doneCount || 0;
    totalPartial += h.partialCount || 0;
    totalMissed += h.missedCount || 0;
    if (h.tier === 'consistent') consistentCnt++;
    else if (h.tier === 'some') someCnt++;
    else if (h.tier === 'rare' || h.tier === 'none') lowCnt++;
  });

  const metaLines = [];
  if (workTitles.length > 0) {
    const shown = workTitles.slice(0, 4).join(', ') + (workTitles.length > 4 ? ` (+อีก ${workTitles.length - 4})` : '');
    metaLines.push(`<div><strong>ชิ้นงานในช่วงนี้ (${workTitles.length} ชิ้น):</strong> ${esc(shown)}</div>`);
  }
  metaLines.push(`<div><strong>สรุป (${total} คน):</strong> สม่ำเสมอ ${consistentCnt} · ทำบ้าง ${someCnt} · ไม่ค่อยทำ/ไม่ได้ทำ ${lowCnt}</div>`);

  const gridColsCls = total <= 12 ? '' : (total <= 24 ? 'cols-3' : 'cols-4');

  const rowsHtml = list.map((item) => {
    const st = item.student || {};
    const h = item.habit || {};
    const tierMeta = getHabitTierMeta(h.habitScore, h.checkedCount, h.doneCount, h.partialCount);
    const pendingExamCnt = (item.pending_retakes || []).length;

    const statusBadge = h.checkedCount > 0
      ? `<span class="cls-png-st tabular" style="background-color:${tierMeta.bg}; color:${tierMeta.fg}; border-color:${tierMeta.bd};">${esc(tierMeta.label)} ${h.habitScore}%</span>`
      : `<span class="cls-png-st" style="background-color:#F8FAFC; color:#525B70; border-color:#CBD5E1;">รอเช็ก</span>`;

    const examBadge = pendingExamCnt > 0
      ? `<span class="cls-png-st tabular" style="background-color:#FFF1F2; color:#BE123C; border-color:#FDA4AF;">แก้สอบ ${pendingExamCnt}</span>`
      : '';

    const seatText = showRoomTag ? `${esc(st.room_name)}#${esc(st.seat_no)}` : String(st.seat_no).padStart(2, '0');
    const nameText = showNames ? esc(st.nickname) : `เลขที่ ${esc(st.seat_no)}`;

    return `
      <div class="cls-png-row">
        <div class="cls-png-left">
          <span class="cls-png-seat tabular">${seatText}</span>
          <span class="cls-png-name">${nameText}</span>
        </div>
        <div class="cls-png-badges">${statusBadge}${examBadge}</div>
      </div>`;
  }).join('');

  return `
    <div class="png-card png-card-4x3" style="line-height:1.45;">
      <div class="png-card-banner" style="padding:14px 18px;">
        <div>
          <div class="png-brand">${esc(config.APP_NAME)} · ${esc(config.SCHOOL_NAME)}</div>
          <div class="png-stu-name" style="font-size:1.1875rem;">${esc(scopeTitle)} · ${esc(roomLabel)}</div>
          <div class="png-stu-meta tabular">${esc(periodLabel)}${periodRangeText ? ' (' + esc(periodRangeText) + ')' : ''}</div>
        </div>
        <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap; justify-content:flex-end;">
          <div class="png-week-pill tabular">${total} คน · 4:3</div>
        </div>
      </div>
      <div class="png-card-body">
        <div style="margin-bottom:10px;">${renderHabitBarHtml(totalDone, totalPartial, totalMissed, true)}</div>
        <div class="cls-png-meta-box">${metaLines.join('')}</div>
        <div class="cls-png-grid ${gridColsCls}">${rowsHtml}</div>
        <div class="cls-png-foot">รายงานความสม่ำเสมอในการทำงาน · ผู้ปกครองดูรายละเอียดรายบุคคลได้ที่ลิงก์ผู้ปกครองด้วยเลขประจำตัวนักเรียน</div>
      </div>
    </div>
  `;
}

export async function exportElementToPng(element, filename, { forceWidth = 0, forceHeight = 0 } = {}) {
  const html2canvasFn = await ensureHtml2Canvas();
  if (document.fonts && document.fonts.ready) await document.fonts.ready;

  let targetEl = element;
  let host = null;
  if (forceWidth > 0 && forceHeight > 0) {
    host = document.createElement('div');
    host.style.cssText = `position:fixed; left:-10000px; top:0; width:${forceWidth}px; height:${forceHeight}px; background:#FFFFFF; z-index:-1; pointer-events:none;`;
    const clone = element.cloneNode(true);
    clone.style.width = `${forceWidth}px`;
    clone.style.height = `${forceHeight}px`;
    clone.style.aspectRatio = 'auto';
    host.appendChild(clone);
    document.body.appendChild(host);
    targetEl = clone;
  }

  let canvas;
  try {
    canvas = await html2canvasFn(targetEl, {
      scale: 2,
      useCORS: true,
      backgroundColor: '#FFFFFF',
      logging: false,
      width: forceWidth > 0 ? forceWidth : undefined,
      height: forceHeight > 0 ? forceHeight : undefined
    });
  } finally {
    if (host && host.parentNode) host.parentNode.removeChild(host);
  }

  const blob = await new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('สร้างรูปภาพไม่สำเร็จ'))), 'image/png'));

  if (typeof File !== 'undefined' && navigator.canShare) {
    const file = new File([blob], filename, { type: 'image/png' });
    if (navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({ files: [file], title: filename });
        return 'shared';
      } catch (err) {
        if (err && err.name === 'AbortError') return 'cancelled';
      }
    }
  }

  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1500);
  return 'downloaded';
}
