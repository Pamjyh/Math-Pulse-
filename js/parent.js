// ============================================================================
// MathPulse ป.4-6 — Stage 4 (Fixed F1, F2, F4): Parent Portal
// ============================================================================
import { CONFIG } from './config.js';
import { apiCall } from './api.js';
import { renderWeeklyCardHtml, exportElementToPng } from './card-export.js';

const STORAGE_KEY = 'mp_parent_saved_cred';
const $ = (id) => document.getElementById(id);

const pState = {
  studentCode: '',
  pin: '',
  currentReport: null,
  loadSeq: 0
};

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// แสดง Error ใน View ที่เปิดอยู่จริง กัน Silent Failure ตอนเปลี่ยนสัปดาห์ [F1]
function showError(msg) {
  const isReportOpen = !$('parent-report-view').classList.contains('hidden');
  const loginErr = $('parent-error');
  const reportErr = $('parent-report-error');
  if (loginErr) { loginErr.classList.add('hidden'); loginErr.textContent = ''; }
  if (reportErr) { reportErr.classList.add('hidden'); reportErr.textContent = ''; }
  if (!msg) return;
  const target = isReportOpen ? reportErr : loginErr;
  if (target) {
    target.textContent = msg;
    target.classList.remove('hidden');
  }
}

function statusPill(status) {
  const map = {
    done: ['st-done', '✓ ส่งแล้ว'],
    incomplete: ['st-inc', '! ไม่ครบ/ต้องแก้'],
    missing: ['st-miss', '✕ ยังไม่ส่ง'],
    absent: ['st-abs', '– ลา/ขาดเรียน']
  };
  const [cls, txt] = map[status] || map.done;
  return `<span class="cnt-pill ${cls}">${txt}</span>`;
}

async function fetchReport(code, pin, weekNumber = null) {
  showError('');
  const seq = ++pState.loadSeq;
  const isReportOpen = !$('parent-report-view').classList.contains('hidden');
  const btn = $('parent-submit-btn');

  if (isReportOpen) {
    $('parent-card-mount').innerHTML = `<div class="skeleton" style="min-height:220px;"></div>`;
  } else {
    btn.disabled = true;
    btn.textContent = 'กำลังค้นหารายงาน...';
  }

  try {
    const res = await apiCall('parent_weekly_report', {
      student_code: code,
      pin: pin,
      week_number: weekNumber
    }, { requireAuth: false });

    if (seq !== pState.loadSeq) return false;

    if (!res.ok) {
      showError(res.error || 'เกิดข้อผิดพลาดในการเชื่อมต่อ');
      return false;
    }
    if (!res.found) {
      const extra = (!res.locked && res.attempts_remaining !== undefined)
        ? ` (เหลือโอกาสอีก ${res.attempts_remaining} ครั้ง)`
        : '';
      showError((res.error || 'เลขประจำตัวนักเรียนหรือรหัส PIN ไม่ถูกต้อง') + extra);
      return false;
    }

    pState.studentCode = code;
    pState.pin = pin;
    pState.currentReport = res;
    renderParentDashboard(res);
    return true;
  } catch (err) {
    if (seq !== pState.loadSeq) return false;
    showError(err.message);
    if (isReportOpen && pState.currentReport) {
      $('parent-card-mount').innerHTML = renderWeeklyCardHtml(pState.currentReport, CONFIG);
    }
    return false;
  } finally {
    if (!isReportOpen) {
      btn.disabled = false;
      btn.textContent = 'ดูรายงานผลการเรียน';
    }
  }
}

function renderParentDashboard(res) {
  $('parent-login-view').classList.add('hidden');
  $('parent-report-view').classList.remove('hidden');

  if (!res.has_active_term) {
    $('parent-card-mount').innerHTML = `<div class="empty-state">คุณครูยังไม่ได้เปิดภาคเรียนในระบบ กรุณารออัปเดตครับ</div>`;
    return;
  }

  const wkSelect = $('parent-week-select');
  const weeks = res.available_weeks || [res.term.target_week];
  wkSelect.innerHTML = weeks.map((w) => `
    <option value="${w}" ${w === res.term.target_week ? 'selected' : ''}>
      สัปดาห์ที่ ${w}${w === res.term.current_week ? ' (ล่าสุด)' : ''}
    </option>
  `).join('');

  $('parent-card-mount').innerHTML = renderWeeklyCardHtml(res, CONFIG);

  const asgEl = $('parent-assignments-list');
  const assignments = res.assignments || [];
  if (assignments.length === 0) {
    asgEl.innerHTML = `<p class="muted" style="margin:0;">ยังไม่มีการบันทึกงานในสัปดาห์นี้</p>`;
  } else {
    asgEl.innerHTML = assignments.map((a) => `
      <div class="score-row" style="padding:10px 0;">
        <div>
          <div style="font-weight:600;">${escapeHtml(a.title)}</div>
          <div class="muted" style="font-size:0.82rem;">${a.type === 'homework' ? 'การบ้าน' : 'งานในห้อง'} · ${escapeHtml(a.assigned_date)}</div>
        </div>
        <div>${statusPill(a.status)}</div>
      </div>
    `).join('');
  }

  const exEl = $('parent-exams-list');
  const examsThisWeek = res.exams_this_week || [];
  const pending = res.pending_retakes || [];
  const passedRetakes = res.retakes_passed_this_week || [];

  const blocks = [];
  passedRetakes.forEach((rt) => {
    blocks.push(`
      <div class="alert alert-ok" style="margin-bottom:8px;">
        🎉 <strong>แก้ข้อสอบผ่านแล้ว!</strong> เรื่อง ${escapeHtml(rt.topic)} — ได้ <strong class="tabular">${escapeHtml(rt.score)}/${escapeHtml(rt.max_score)}</strong> (รอบที่ ${escapeHtml(rt.attempt_no)})
      </div>
    `);
  });

  examsThisWeek.forEach((e) => {
    const latest = (e.attempts || [])[e.attempts.length - 1];
    let badge = `<span class="muted">รอประกาศผล</span>`;
    if (latest) {
      if (latest.is_absent) badge = `<span class="cnt-pill st-abs">ขาดสอบ</span>`;
      else if (latest.passed) badge = `<span class="cnt-pill st-done tabular">ผ่าน ${latest.score}/${e.max_score} ✓</span>`;
      else badge = `<span class="cnt-pill st-inc tabular">ได้ ${latest.score}/${e.max_score} (รอแก้)</span>`;
    }
    blocks.push(`
      <div class="score-row" style="padding:10px 0;">
        <div>
          <div style="font-weight:600;">${escapeHtml(e.title)}</div>
          <div class="muted" style="font-size:0.82rem;">เรื่อง ${escapeHtml(e.topic)} · เกณฑ์ผ่าน ${escapeHtml(e.pass_percent)}%</div>
        </div>
        <div>${badge}</div>
      </div>
    `);
  });

  if (pending.length > 0) {
    blocks.push(`
      <div class="alert alert-warn" style="margin-top:10px; margin-bottom:0;">
        <strong>รายการข้อสอบที่ยังรอแก้ (${pending.length} ชุด):</strong>
        <ul style="margin:6px 0 0; padding-left:18px;">
          ${pending.map((q) => `<li>${escapeHtml(q.title || q.exam_title)} — ${q.latest_is_absent ? 'ขาดสอบ' : `ล่าสุด ${escapeHtml(q.latest_score)}/${escapeHtml(q.max_score)}`}</li>`).join('')}
        </ul>
      </div>
    `);
  }

  exEl.innerHTML = blocks.length > 0 ? blocks.join('') : `<p class="muted" style="margin:0;">ไม่มีรายการสอบในสัปดาห์นี้</p>`;
}

function init() {
  $('parent-school-sub').textContent = `${CONFIG.SCHOOL_NAME} · ${CONFIG.SUBJECT_NAME}`;

  $('parent-login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const code = $('parent-code-input').value.trim();
    const pin = $('parent-pin-input').value.trim();
    const remember = $('parent-remember-check').checked;
    const ok = await fetchReport(code, pin);
    if (ok) {
      if (remember) localStorage.setItem(STORAGE_KEY, JSON.stringify({ code, pin }));
      else localStorage.removeItem(STORAGE_KEY);
    }
  });

  $('parent-week-select').addEventListener('change', (e) => {
    fetchReport(pState.studentCode, pState.pin, Number(e.target.value));
  });

  $('parent-download-png-btn').addEventListener('click', async () => {
    const cardEl = $('parent-card-mount').querySelector('.png-card');
    if (!cardEl || !pState.currentReport) return;
    const btn = $('parent-download-png-btn');
    const prev = btn.textContent;
    btn.disabled = true;
    btn.textContent = 'กำลังสร้างรูป...';
    try {
      const st = pState.currentReport.student;
      const wk = pState.currentReport.term.target_week;
      await exportElementToPng(cardEl, `MathPulse_${st.nickname}_Week${wk}.png`);
    } catch (err) {
      showError(err.message);
    } finally {
      btn.disabled = false;
      btn.textContent = prev;
    }
  });

  $('parent-logout-btn').addEventListener('click', () => {
    localStorage.removeItem(STORAGE_KEY);
    pState.studentCode = '';
    pState.pin = '';
    pState.currentReport = null;
    $('parent-code-input').value = ''; // ล้างช่องรหัสนักเรียนเดิมด้วย [F4]
    $('parent-pin-input').value = '';
    $('parent-remember-check').checked = false;
    $('parent-report-view').classList.add('hidden');
    $('parent-login-view').classList.remove('hidden');
    showError('');
  });

  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
    if (saved && saved.code && saved.pin) {
      $('parent-code-input').value = saved.code;
      $('parent-pin-input').value = saved.pin;
      $('parent-remember-check').checked = true;
      fetchReport(saved.code, saved.pin);
    }
  } catch (_) { /* ignore */ }
}

init();
