// ============================================================================
// MathFlow ป.4-6 — v3.3 Parent Portal (Constructive Habits + Zero-Blink SWR)
// ============================================================================
import { CONFIG } from './config.js?v=3.3';
import { apiCall, getCachedData, isCacheFresh, setCachedData } from './api.js?v=5.1';
import { renderWeeklyCardHtml, exportElementToPng, safeFileSlug } from './card-export.js?v=5.9';
import { ICON_CHECK, ICON_PARTIAL, ICON_MISS, ICON_ABSENT, ICON_CLOCK } from './icons.js?v=3.3';
import { escapeHtml } from './dom-utils.js?v=5.9';

const STORAGE_KEY = 'mp_parent_code_v2';
const $ = (id) => document.getElementById(id);
const on = (id, ev, fn) => { const el = $(id); if (el) el.addEventListener(ev, fn); };

const pState = { studentCode: '', currentReport: null, loadSeq: 0 };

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
    pending:    ['st-wait', ICON_CLOCK,   'รอคุณครูเช็ก'],
    done:       ['st-done', ICON_CHECK,   'ทำเรียบร้อย'],
    incomplete: ['st-inc',  ICON_PARTIAL, 'ทำบ้าง'],
    missing:    ['st-miss', ICON_MISS,    'ไม่ได้ทำในคาบ'],
    absent:     ['st-abs',  ICON_ABSENT,  'ลา/ขาดเรียน']
  };
  const [cls, icon, txt] = map[status] || map.pending;
  return `<span class="cnt-pill ${cls}">${icon}<span>${txt}</span></span>`;
}

async function fetchReport(code, weekNumber = null) {
  showError('');
  const seq = ++pState.loadSeq;
  const isReportOpen = !$('parent-report-view').classList.contains('hidden');
  const btn = $('parent-submit-btn');
  const cacheKey = `parent_${code}_w${weekNumber || 'cur'}`;
  const cached = getCachedData(cacheKey);

  const prevSig = cached ? JSON.stringify(cached) : '';
  if (cached) {
    pState.studentCode = code;
    pState.currentReport = cached;
    renderParentDashboard(cached);
    if (isCacheFresh(cacheKey)) return true;
  } else if (isReportOpen) {
    $('parent-card-mount').innerHTML = `<div class="skeleton" style="min-height:220px;"></div>`;
  } else if (btn) {
    btn.disabled = true;
    btn.textContent = 'กำลังค้นหารายงาน…';
  }

  try {
    const res = await apiCall('parent_weekly_report', { student_code: code, week_number: weekNumber }, { requireAuth: false });
    if (seq !== pState.loadSeq) return false;
    if (!res.ok) { showError(res.error || 'เกิดข้อผิดพลาดในการเชื่อมต่อ'); return false; }
    if (!res.found) { showError(res.error || 'ไม่พบเลขประจำตัวนักเรียนนี้ในระบบ'); return false; }

    setCachedData(cacheKey, res);
    pState.studentCode = code;
    pState.currentReport = res;
    if (!cached || prevSig !== JSON.stringify(res)) renderParentDashboard(res);
    return true;
  } catch (err) {
    if (seq !== pState.loadSeq) return false;
    if (!cached) {
      showError(err.message);
      if (isReportOpen && pState.currentReport) $('parent-card-mount').innerHTML = renderWeeklyCardHtml(pState.currentReport, CONFIG);
    }
    return false;
  } finally {
    if (!isReportOpen && btn) {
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
    </option>`).join('');

  $('parent-card-mount').innerHTML = renderWeeklyCardHtml(res, CONFIG);

  const asgEl = $('parent-assignments-list');
  const assignments = res.assignments || [];
  asgEl.innerHTML = assignments.length === 0
    ? `<p class="muted" style="margin:0;">ยังไม่มีการบันทึกงานในสัปดาห์นี้</p>`
    : assignments.map((a) => `
        <div class="score-row" style="padding:10px 0;">
          <div>
            <div style="font-weight:700;">${escapeHtml(a.title)}</div>
            <div class="muted" style="font-size:0.8125rem;">${a.type === 'homework' ? 'การบ้าน' : 'งานในห้อง'} · ${escapeHtml(a.assigned_date)}</div>
          </div>
          <div>${statusPill(a.status)}</div>
        </div>`).join('');

  const exEl = $('parent-exams-list');
  const examsThisWeek = res.exams_this_week || [];
  const pending = res.pending_retakes || [];
  const passedRetakes = res.retakes_passed_this_week || [];
  const blocks = [];

  passedRetakes.forEach((rt) => {
    blocks.push(`
      <div class="alert alert-ok" style="margin-bottom:8px;">
        <strong>แก้ข้อสอบผ่านแล้ว:</strong> เรื่อง ${escapeHtml(rt.topic)} — ได้ <strong class="tabular">${escapeHtml(rt.score)}/${escapeHtml(rt.max_score)}</strong> (รอบที่ ${escapeHtml(rt.attempt_no)})
      </div>`);
  });

  examsThisWeek.forEach((e) => {
    const latest = (e.attempts || [])[e.attempts.length - 1];
    let badge = `<span class="muted">รอประกาศผล</span>`;
    if (latest) {
      if (latest.is_absent) badge = `<span class="cnt-pill st-abs">ขาดสอบ</span>`;
      else if (latest.passed) badge = `<span class="cnt-pill st-done tabular">ผ่าน ${latest.score}/${e.max_score}</span>`;
      else badge = `<span class="cnt-pill st-inc tabular">ได้ ${latest.score}/${e.max_score} (รอแก้)</span>`;
    }
    blocks.push(`
      <div class="score-row" style="padding:10px 0;">
        <div>
          <div style="font-weight:700;">${escapeHtml(e.title)}</div>
          <div class="muted" style="font-size:0.8125rem;">เรื่อง ${escapeHtml(e.topic)} · เกณฑ์ผ่าน ${escapeHtml(e.pass_percent)}%</div>
        </div>
        <div>${badge}</div>
      </div>`);
  });

  if (pending.length > 0) {
    blocks.push(`
      <div class="alert alert-warn" style="margin-top:10px; margin-bottom:0;">
        <strong>รายการข้อสอบที่ยังรอซ่อมเสริม (${pending.length} ชุด):</strong>
        <ul style="margin:6px 0 0; padding-left:18px;">
          ${pending.map((q) => `<li>${escapeHtml(q.title || q.exam_title)} — ${q.latest_is_absent ? 'ขาดสอบ' : `ล่าสุด ${escapeHtml(q.latest_score)}/${escapeHtml(q.max_score)}`}</li>`).join('')}
        </ul>
      </div>`);
  }

  exEl.innerHTML = blocks.length > 0 ? blocks.join('') : `<p class="muted" style="margin:0;">ยังไม่มีการสอบในสัปดาห์นี้</p>`;
}

function init() {
  try {
    const sub = $('parent-school-sub');
    if (sub) sub.textContent = `${CONFIG.SCHOOL_NAME} · ${CONFIG.SUBJECT_NAME}`;

    on('parent-login-form', 'submit', async (e) => {
      e.preventDefault();
      const code = $('parent-code-input').value.trim();
      const remember = $('parent-remember-check').checked;
      const ok = await fetchReport(code);
      if (ok) {
        if (remember) localStorage.setItem(STORAGE_KEY, code);
        else localStorage.removeItem(STORAGE_KEY);
      }
    });

    on('parent-week-select', 'change', (e) => fetchReport(pState.studentCode, Number(e.target.value)));

    on('parent-download-png-btn', 'click', async () => {
      const cardEl = $('parent-card-mount').querySelector('.png-card');
      if (!cardEl || !pState.currentReport) return;
      const btn = $('parent-download-png-btn');
      const prev = btn.textContent;
      btn.disabled = true;
      btn.textContent = 'กำลังสร้างรูป…';
      try {
        const st = pState.currentReport.student;
        const wk = pState.currentReport.term.target_week;
        await exportElementToPng(cardEl, `MathFlow_${safeFileSlug(st.nickname)}_Week${wk}.png`);
      } catch (err) {
        showError(err.message);
      } finally {
        btn.disabled = false;
        btn.textContent = prev;
      }
    });

    on('parent-load-history-btn', 'click', async () => {
      const mount = $('parent-history-mount');
      const pin = ($('parent-pin-input')?.value || '').trim();
      if (!pState.studentCode || !pin) {
        if (mount) mount.innerHTML = `<div class="muted" style="font-size:0.85rem;">กรุณากรอกรหัส PIN ผู้ปกครอง 4 หลักครับ</div>`;
        return;
      }
      const btn = $('parent-load-history-btn');
      btn.disabled = true;
      btn.textContent = 'กำลังโหลด…';
      try {
        const res = await apiCall('parent_term_history', { student_code: pState.studentCode, parent_pin: pin }, { requireAuth: false });
        if (!res || !res.ok) {
          if (mount) mount.innerHTML = `<div class="alert alert-error">${escapeHtml((res && res.error) || 'ไม่สามารถเปิดข้อมูลได้')}</div>`;
          return;
        }
        const rows = Array.isArray(res.history) ? res.history : [];
        if (rows.length === 0) {
          mount.innerHTML = `<div class="muted" style="font-size:0.85rem;">คุณครูยังไม่ได้บันทึกสรุปปลายเทอมในระบบครับ</div>`;
          return;
        }
        mount.innerHTML = rows.map((h) => `
          <div style="padding:10px 12px; border:1px solid var(--color-border); border-radius:10px; margin-bottom:8px; background:var(--color-surface-subtle);">
            <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap; margin-bottom:6px;">
              <strong>${escapeHtml(h.term_name)} (ป.${escapeHtml(h.grade_level)})</strong>
              <span class="cnt-pill ${h.work_done_pct >= 80 ? 'st-done' : (h.work_done_pct >= 50 ? 'st-inc' : 'st-miss')} tabular">ส่งงาน ${escapeHtml(h.work_done_pct)}%</span>
            </div>
            <div style="font-size:0.84rem; color:#334155; display:flex; flex-direction:column; gap:3px;">
              <div>• งานที่เช็ก ${h.work_total} ชิ้น (ทำเรียบร้อย ${h.work_done} · ทำบ้าง ${h.work_partial} · ไม่ได้ทำ ${h.work_missed})</div>
              <div>• สอบทั้งหมด ${h.exams_total} บท · ผ่านรอบแรก ${h.first_pass_count} บท · ผ่านหลังตามแก้รวม <strong>${h.final_pass_count}/${h.exams_total} บท</strong></div>
              ${h.strong_strand ? `<div style="color:#065F46;">• เรื่องที่ทำได้ดี: <strong>${escapeHtml(h.strong_strand)}</strong></div>` : ''}
              ${h.review_strand ? `<div style="color:#92400E;">• แนะนำทวนเพิ่ม: <strong>${escapeHtml(h.review_strand)}</strong></div>` : ''}
            </div>
          </div>
        `).join('');
      } catch (err) {
        if (mount) mount.innerHTML = `<div class="alert alert-error">${escapeHtml(err.message || err)}</div>`;
      } finally {
        btn.disabled = false;
        btn.textContent = 'ดูสรุปปลายเทอม';
      }
    });

    on('parent-logout-btn', 'click', () => {
      localStorage.removeItem(STORAGE_KEY);
      pState.studentCode = '';
      pState.currentReport = null;
      $('parent-code-input').value = '';
      if ($('parent-pin-input')) $('parent-pin-input').value = '';
      if ($('parent-history-mount')) $('parent-history-mount').innerHTML = '';
      $('parent-report-view').classList.add('hidden');
      $('parent-login-view').classList.remove('hidden');
      showError('');
    });

    if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    }

    const savedCode = localStorage.getItem(STORAGE_KEY);
    if (savedCode) {
      const inp = $('parent-code-input');
      if (inp) inp.value = savedCode;
      fetchReport(savedCode);
    }
  } catch (err) {
    showError(`ไม่สามารถเริ่มระบบได้ (${err && err.message ? err.message : err})`);
  }
}

init();
