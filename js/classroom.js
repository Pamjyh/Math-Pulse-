// ============================================================================
// MathPulse ป.4-6 — v3.0 Classroom TV Positive Recognition Board (16:9)
// ============================================================================
import { CONFIG } from './config.js?v=2.4';
import { apiCall, getToken } from './api.js?v=2.11';

const $ = (id) => document.getElementById(id);
const on = (id, ev, fn) => { const el = $(id); if (el) el.addEventListener(ev, fn); };

const tv = {
  activeTerm: null,
  currentWeek: 1,
  classes: [],
  classId: '',
  weekNumber: 1,
  loadSeq: 0
};

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function showTvError(msg) {
  const el = $('tv-error');
  if (!el) return;
  el.textContent = msg || '';
  el.classList.toggle('hidden', !msg);
}

async function bootTv() {
  if (!getToken()) {
    $('tv-auth-gate').classList.remove('hidden');
    return;
  }
  $('tv-app').classList.remove('hidden');

  try {
    const res = await apiCall('get_bootstrap');
    if (!res.ok) {
      if (res.code === 'UNAUTHORIZED') {
        $('tv-app').classList.add('hidden');
        $('tv-auth-gate').classList.remove('hidden');
        return;
      }
      return showTvError(res.error || 'โหลดข้อมูลไม่สำเร็จ');
    }

    tv.activeTerm = res.active_term;
    tv.currentWeek = res.current_week || 1;
    tv.weekNumber = tv.currentWeek;
    const allClasses = res.classes || [];
    const activeClasses = allClasses.filter((c) => String(c.is_pilot_active) === 'true' || c.is_pilot_active === true);
    tv.classes = activeClasses.length > 0 ? activeClasses : allClasses;
    tv.classId = tv.classes.length > 0 ? tv.classes[0].id : '';

    renderSelectors();
    await loadBoard();
  } catch (err) {
    showTvError(err.message);
  }
}

function renderSelectors() {
  $('tv-class-select').innerHTML = tv.classes.map((c) => `
    <option value="${escapeHtml(c.id)}" ${c.id === tv.classId ? 'selected' : ''}>ห้อง ${escapeHtml(c.room_name)}</option>
  `).join('');

  const totalWeeks = (tv.activeTerm && Number(tv.activeTerm.total_weeks)) || 20;
  const opts = [];
  for (let w = 1; w <= totalWeeks; w++) {
    opts.push(`<option value="${w}" ${w === tv.weekNumber ? 'selected' : ''}>สัปดาห์ที่ ${w}${w === tv.currentWeek ? ' (ล่าสุด)' : ''}</option>`);
  }
  $('tv-week-select').innerHTML = opts.join('');
}

async function loadBoard() {
  showTvError('');
  if (!tv.activeTerm || !tv.classId) return;
  const seq = ++tv.loadSeq;
  $('tv-sub').textContent = 'กำลังอัปเดตบอร์ด…';

  try {
    const res = await apiCall('get_weekly_class_report', {
      class_id: tv.classId,
      week_number: tv.weekNumber
    });
    if (seq !== tv.loadSeq) return;
    if (!res.ok) return showTvError(res.error || 'โหลดข้อมูลบอร์ดไม่สำเร็จ');

    const reports = res.reports || [];
    const total = reports.length;

    let doneMarks = 0;
    let partialMarks = 0;
    let missedMarks = 0;

    reports.forEach((r) => {
      const asgs = r.assignments || [];
      if (asgs.length > 0) {
        asgs.forEach((a) => {
          if (a.status === 'done') doneMarks++;
          else if (a.status === 'incomplete') partialMarks++;
          else if (a.status === 'missing') missedMarks++;
        });
      } else if (r.summary && Number(r.summary.total_countable || 0) > 0) {
        const d = Number(r.summary.done_count || 0);
        const tot = Number(r.summary.total_countable || 0);
        doneMarks += d;
        missedMarks += Math.max(0, tot - d);
      }
    });

    const totalMarks = doneMarks + partialMarks + missedMarks;
    const avgRate = totalMarks > 0
      ? Math.round(((doneMarks + 0.5 * partialMarks) / totalMarks) * 100)
      : 0;

    const wDone = totalMarks > 0 ? (doneMarks / totalMarks) * 100 : 0;
    const wPart = totalMarks > 0 ? (partialMarks / totalMarks) * 100 : 0;
    const wLow = totalMarks > 0 ? (missedMarks / totalMarks) * 100 : 0;

    const perfectList = reports.filter((r) => r.summary && Number(r.summary.total_countable || 0) > 0 && Number(r.summary.done_count || 0) === Number(r.summary.total_countable || 0));
    const improvedList = reports.filter((r) => r.summary && r.summary.prev_week_rate !== null && r.summary.prev_week_rate !== undefined && Number(r.summary.completion_rate || 0) > Number(r.summary.prev_week_rate));
    const retakeList = reports.filter((r) => (r.retakes_passed_this_week || []).length > 0);

    $('tv-heading').textContent = `ห้อง ${res.room_name} · สัปดาห์ที่ ${tv.weekNumber} (${CONFIG.SCHOOL_NAME})`;
    $('tv-sub').textContent = `${tv.activeTerm.name} · นักเรียนทั้งหมด ${total} คน`;

    $('tv-rate-big').textContent = `${avgRate}%`;
    $('tv-seg-done').style.width = `${wDone.toFixed(2)}%`;
    $('tv-seg-part').style.width = `${wPart.toFixed(2)}%`;
    $('tv-seg-low').style.width = `${wLow.toFixed(2)}%`;
    $('tv-progress-bar').setAttribute('aria-valuenow', String(avgRate));

    const legendEl = $('tv-bar-legend');
    if (legendEl) {
      legendEl.textContent = totalMarks > 0
        ? `ทำเรียบร้อย ${doneMarks} ครั้ง · ทำบ้าง ${partialMarks} ครั้ง · ยังไม่ลงมือทำ ${missedMarks} ครั้ง`
        : 'กำลังรอข้อมูลเช็กงานประจำสัปดาห์นี้';
    }

    $('tv-perfect-count').textContent = `${perfectList.length} คน`;
    $('tv-retake-count').textContent = `${retakeList.length} คน`;

    $('col-perfect-badge').textContent = `${perfectList.length} คน`;
    $('col-improved-badge').textContent = `${improvedList.length} คน`;
    $('col-retake-badge').textContent = `${retakeList.length} คน`;

    $('col-perfect-list').innerHTML = perfectList.length > 0
      ? perfectList.map((r) => `<span class="tv-chip tv-chip-green tabular">${String(r.student.seat_no).padStart(2, '0')} ${escapeHtml(r.student.nickname)}</span>`).join('')
      : `<div class="tv-empty">มาร่วมกันทำงานให้ครบสม่ำเสมอเพื่อขึ้นบอร์ดสัปดาห์นี้กันนะครับ</div>`;

    $('col-improved-list').innerHTML = improvedList.length > 0
      ? improvedList.map((r) => {
          const gain = Math.round((Number(r.summary.completion_rate || 0) - Number(r.summary.prev_week_rate || 0)) * 10) / 10;
          return `<span class="tv-chip tv-chip-blue tabular">${String(r.student.seat_no).padStart(2, '0')} ${escapeHtml(r.student.nickname)} (+${gain}%)</span>`;
        }).join('')
      : `<div class="tv-empty">สัปดาห์หน้าใครมีความสม่ำเสมอเพิ่มขึ้นจากสัปดาห์นี้ ชื่อจะมาขึ้นช่องนี้ทันที</div>`;

    $('col-retake-list').innerHTML = retakeList.length > 0
      ? retakeList.map((r) => {
          const topic = r.retakes_passed_this_week[0].topic;
          return `<span class="tv-chip tv-chip-gold tabular">${String(r.student.seat_no).padStart(2, '0')} ${escapeHtml(r.student.nickname)} · ${escapeHtml(topic)}</span>`;
        }).join('')
      : `<div class="tv-empty">ใครแก้ข้อสอบผ่านสัปดาห์นี้ ชื่อจะขึ้นบอร์ดเกียรติยศช่องนี้ทันที</div>`;
  } catch (err) {
    if (seq !== tv.loadSeq) return;
    showTvError(err.message);
  }
}

function init() {
  on('tv-class-select', 'change', (e) => {
    tv.classId = e.target.value;
    loadBoard();
  });
  on('tv-week-select', 'change', (e) => {
    tv.weekNumber = Number(e.target.value);
    loadBoard();
  });
  on('tv-refresh-btn', 'click', loadBoard);
  on('tv-fullscreen-btn', 'click', () => {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen().catch(() => {});
    } else {
      document.exitFullscreen().catch(() => {});
    }
  });
  window.addEventListener('mp:unauthorized', () => {
    $('tv-app').classList.add('hidden');
    $('tv-auth-gate').classList.remove('hidden');
  });
  bootTv();
}

init();
