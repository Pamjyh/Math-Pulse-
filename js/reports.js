// ============================================================================
// MathPulse ป.4-6 — v2.9 Compact Reports + Profile Quick Clear + Class Summary PNG
// ============================================================================
import { CONFIG } from './config.js?v=2.4';
import { apiCall, getCachedData, setCachedData, clearCacheByPrefix } from './api.js?v=2.11';
import { renderWeeklyCardHtml, renderClassSummaryCardHtml, exportElementToPng } from './card-export.js?v=2.13';
import { downloadCsv } from './csv-utils.js?v=2.4';

const ICON_SEARCH = `<svg class="ic ic-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>`;
const ICON_SHARE = `<svg class="ic ic-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8"/><polyline points="16 6 12 2 8 6"/><line x1="12" y1="2" x2="12" y2="15"/></svg>`;
const ICON_LINK = `<svg class="ic ic-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>`;
const ICON_IMG = `<svg class="ic ic-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"/></svg>`;
const ICON_DL = `<svg class="ic ic-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>`;
const TAG_LABEL = { needs_foundation: 'ซ่อมพื้นฐาน', needs_guidance: 'ครูไกด์', improved: 'ดีขึ้น' };

export function createReportsController({ state, $, on, escapeHtml, copyTextSafe, showToast, showGlobalError }) {
  const rep = {
    classId: '', weekNumber: 0, filter: 'all', searchQuery: '',
    reports: [], roomName: '', activePreviewReport: null, loadSeq: 0,
    profileSeq: 0, activeProfileReport: null, profileData: null, clsShowNames: true
  };

  function getActiveClasses() {
    const active = state.classes.filter((c) => String(c.is_pilot_active) === 'true' || c.is_pilot_active === true);
    return active.length > 0 ? active : state.classes;
  }
  function ensureSelections() {
    const list = getActiveClasses();
    if (!rep.classId || !list.some((c) => c.id === rep.classId)) rep.classId = list.length > 0 ? list[0].id : '';
    if (!rep.weekNumber) rep.weekNumber = state.currentWeek || 1;
  }

  function renderClassAndWeekControls() {
    const pills = $('rep-class-pills');
    pills.innerHTML = getActiveClasses().map((c) => `<button type="button" class="pill-btn ${c.id === rep.classId ? 'active' : ''}" data-rep-class="${escapeHtml(c.id)}">${escapeHtml(c.room_name)}</button>`).join('');
    pills.querySelectorAll('[data-rep-class]').forEach((btn) => btn.addEventListener('click', () => { rep.classId = btn.dataset.repClass; loadWeeklyReports(); }));

    const totalWeeks = (state.activeTerm && Number(state.activeTerm.total_weeks)) || 20, options = [];
    for (let w = 1; w <= totalWeeks; w++) options.push(`<option value="${w}" ${w === rep.weekNumber ? 'selected' : ''}>สัปดาห์ที่ ${w}${w === state.currentWeek ? ' (ปัจจุบัน)' : ''}</option>`);
    $('rep-week-select').innerHTML = options.join('');
  }

  async function loadWeeklyReports() {
    ensureSelections(); renderClassAndWeekControls();
    if (!state.activeTerm) { $('reports-content').innerHTML = `<div class="empty-state">ยังไม่ได้ตั้งค่าภาคเรียน</div>`; return; }
    if (!rep.classId) { $('reports-content').innerHTML = `<div class="empty-state">ยังไม่มีห้องเรียนที่เปิดใช้งาน</div>`; return; }

    const seq = ++rep.loadSeq, cacheKey = `rep_${state.activeTerm.id}_${rep.classId}_w${rep.weekNumber}`, cached = getCachedData(cacheKey);
    const prevSig = cached ? JSON.stringify(cached.reports || []) : '';
    if (cached) { rep.reports = cached.reports || []; rep.roomName = cached.room_name || ''; renderReportsBody(); }
    else $('reports-content').innerHTML = `<div class="skeleton" style="min-height:180px;"></div>`;

    try {
      const res = await apiCall('get_weekly_class_report', { class_id: rep.classId, week_number: rep.weekNumber });
      if (seq !== rep.loadSeq) return;
      if (!res.ok) {
        const msg = res.error || 'โหลดรายงานรายสัปดาห์ไม่สำเร็จ';
        showGlobalError(msg);
        if (!cached) {
          $('reports-content').innerHTML = `<div class="empty-state">${escapeHtml(msg)}<br/><button type="button" class="btn btn-secondary btn-sm" style="margin-top:10px;" id="rep-retry-btn">ลองใหม่</button></div>`;
          const rb = $('rep-retry-btn'); if (rb) rb.addEventListener('click', loadWeeklyReports);
        }
        return;
      }
      setCachedData(cacheKey, res);
      const nextSig = JSON.stringify(res.reports || []);
      rep.reports = res.reports || []; rep.roomName = res.room_name || '';
      if (!cached || prevSig !== nextSig) renderReportsBody();
    } catch (err) {
      if (seq !== rep.loadSeq) return;
      if (!cached) {
        showGlobalError(err.message);
        $('reports-content').innerHTML = `<div class="empty-state">โหลดรายงานไม่สำเร็จ<br/><button type="button" class="btn btn-secondary btn-sm" style="margin-top:10px;" id="rep-retry-btn">ลองใหม่</button></div>`;
        const rb = $('rep-retry-btn'); if (rb) rb.addEventListener('click', loadWeeklyReports);
      }
    }
  }

  function isUrgent(r) { return (r.assignments || []).some((a) => a.status === 'missing' || a.status === 'incomplete') || (r.pending_retakes || []).length > 0; }
  function isPerfect(r) { const s = r.summary || {}; return s.total_countable > 0 && s.done_count === s.total_countable && (r.pending_retakes || []).length === 0; }

  function renderStudentRowsOnly() {
    const grid = $('report-student-grid'); if (!grid) return;
    const q = rep.searchQuery.trim().toLowerCase();
    const filtered = rep.reports.filter((r) => {
      if (rep.filter === 'urgent' && !isUrgent(r)) return false;
      if (rep.filter === 'perfect' && !isPerfect(r)) return false;
      if (q && !`${r.student.seat_no} ${r.student.nickname} ${r.student.full_name} ${r.student.student_code}`.toLowerCase().includes(q)) return false;
      return true;
    });

    if (filtered.length === 0) { grid.innerHTML = `<div class="empty-state" style="grid-column:1/-1;">ไม่พบนักเรียนที่ตรงกับเงื่อนไข</div>`; return; }

    grid.innerHTML = filtered.map((r) => {
      const st = r.student, sum = r.summary, pendingCount = (r.pending_retakes || []).length;
      const missingCount = (r.assignments || []).filter((a) => a.status === 'missing' || a.status === 'incomplete').length;
      const hasWork = Number(sum.total_countable || 0) > 0;
      const hasPendingWork = (r.assignments || []).some((a) => a.status === 'pending');
      const workPill = hasWork
        ? `<span class="cnt-pill ${missingCount === 0 ? 'st-done' : 'st-inc'} tabular">${sum.done_count}/${sum.total_countable} (${sum.completion_rate}%)</span>`
        : (hasPendingWork ? `<span class="cnt-pill st-wait">⏳ รอตรวจ</span>` : `<span class="cnt-pill st-abs">ยังไม่มีงาน</span>`);
      return `<div class="rep-row"><button type="button" class="rep-row-main" data-open-profile="${escapeHtml(st.id)}" aria-label="ดูโปรไฟล์และเคลียร์งานค้างของ ${escapeHtml(st.nickname)}"><span class="rep-seat-circle tabular">${String(st.seat_no).padStart(2, '0')}</span><div class="rep-info"><div class="rep-name">${escapeHtml(st.nickname)} <span class="muted" style="font-weight:400; font-size:0.8rem;">${escapeHtml(st.full_name)}</span></div><div class="rep-badges">${workPill}${pendingCount > 0 ? `<span class="cnt-pill st-miss tabular">รอแก้ ${pendingCount}</span>` : ''}${(r.retakes_passed_this_week || []).length > 0 ? `<span class="cnt-pill st-done">แก้ผ่าน 🎉</span>` : ''}</div></div></button><button type="button" class="btn btn-primary btn-sm" data-preview-card="${escapeHtml(st.id)}" aria-label="ดูการ์ดของ ${escapeHtml(st.nickname)}">${ICON_SHARE}<span>การ์ด</span></button></div>`;
    }).join('');

    grid.querySelectorAll('[data-open-profile]').forEach((btn) => btn.addEventListener('click', () => {
      const found = rep.reports.find((r) => r.student.id === btn.dataset.openProfile);
      if (found) openStudentProfileSheet(found);
    }));
    grid.querySelectorAll('[data-preview-card]').forEach((btn) => btn.addEventListener('click', () => {
      const found = rep.reports.find((r) => r.student.id === btn.dataset.previewCard);
      if (found) openCardPreviewSheet(found);
    }));
  }

  function renderReportsBody() {
    const container = $('reports-content');
    if (rep.reports.length === 0) { container.innerHTML = `<div class="empty-state">ยังไม่มีนักเรียนในห้องนี้</div>`; return; }
    const totalStu = rep.reports.length;
    // คำนวณค่าเฉลี่ยเฉพาะนักเรียนที่มีงานตรวจแล้ว ไม่ให้คนที่ยัง 'รอตรวจ' ดึงค่าเฉลี่ยตก [F1]
    const graded = rep.reports.filter((r) => Number((r.summary && r.summary.total_countable) || 0) > 0);
    const avgRate = graded.length > 0
      ? Math.round((graded.reduce((acc, r) => acc + Number(r.summary.completion_rate || 0), 0) / graded.length) * 10) / 10
      : null;
    const urgentCount = rep.reports.filter(isUrgent).length, perfectCount = rep.reports.filter(isPerfect).length;

    container.innerHTML = `
      <div class="summary-strip">
        <div class="sum-box"><div class="muted" style="font-size:0.78rem;">ทำงานเฉลี่ย</div><strong class="tabular" style="font-size:1.3rem; color:var(--accent);">${avgRate !== null ? `${avgRate}%` : '–'}</strong></div>
        <div class="sum-box"><div class="muted" style="font-size:0.78rem;">ทำครบ 100%</div><strong class="tabular" style="font-size:1.3rem; color:var(--st-done-fg);">${perfectCount} คน</strong></div>
        <div class="sum-box"><div class="muted" style="font-size:0.78rem;">ต้องตามด่วน</div><strong class="tabular" style="font-size:1.3rem; color:${urgentCount > 0 ? 'var(--st-miss-fg)' : 'var(--st-done-fg)'};">${urgentCount} คน</strong></div>
      </div>
      <div class="section-toolbar" style="margin-bottom:10px;">
        <div class="search-wrap">${ICON_SEARCH}<input id="rep-search-input" type="search" class="form-input search-input" placeholder="ค้นหาชื่อเล่น หรือเลขที่..." value="${escapeHtml(rep.searchQuery)}" /></div>
        <div style="display:flex; gap:8px; flex-wrap:wrap;">
          <button type="button" id="open-cls-summary-btn" class="btn btn-primary btn-sm">${ICON_IMG}<span>รูปรวม LINE</span></button>
          <button type="button" id="copy-parent-portal-btn" class="btn btn-secondary btn-sm">${ICON_LINK}<span>ข้อความ LINE</span></button>
          <button type="button" id="export-csv-btn" class="btn btn-secondary btn-sm">${ICON_DL}<span>CSV ปพ.5</span></button>
        </div>
      </div>
      <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap; margin-bottom:10px;">
        <div class="pill-tabs">
          <button type="button" class="pill-btn ${rep.filter === 'all' ? 'active' : ''} tabular" data-rep-filter="all">ทุกคน (${totalStu})</button>
          <button type="button" class="pill-btn ${rep.filter === 'urgent' ? 'active' : ''} tabular" data-rep-filter="urgent">ต้องตามด่วน (${urgentCount})</button>
          <button type="button" class="pill-btn ${rep.filter === 'perfect' ? 'active' : ''} tabular" data-rep-filter="perfect">ทำครบ (${perfectCount})</button>
        </div>
        <span class="muted" style="font-size:0.78rem;">แตะชื่อนักเรียนเพื่อดูประวัติและเคลียร์งานค้างทั้งเทอม</span>
      </div>
      <div id="report-student-grid" class="report-grid"></div>`;

    $('rep-search-input').addEventListener('input', (e) => { rep.searchQuery = e.target.value; renderStudentRowsOnly(); });

    container.querySelectorAll('[data-rep-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        rep.filter = btn.dataset.repFilter;
        container.querySelectorAll('[data-rep-filter]').forEach((b) => b.classList.toggle('active', b.dataset.repFilter === rep.filter));
        renderStudentRowsOnly();
      });
    });

    $('copy-parent-portal-btn').addEventListener('click', async () => {
      const url = new URL(CONFIG.PARENT_PORTAL_FILENAME, window.location.href).href;
      const perfectNames = rep.reports.filter((r) => r.summary && Number(r.summary.total_countable || 0) > 0 && Number(r.summary.done_count || 0) === Number(r.summary.total_countable || 0)).map((r) => r.student.nickname);
      const maxWork = Math.max(0, ...rep.reports.map((r) => Number((r.summary && r.summary.total_countable) || 0)));
      const lines = [
        `📊 สรุปผลวิชาคณิตศาสตร์ สัปดาห์ที่ ${rep.weekNumber} (ห้อง ${rep.roomName})`,
        maxWork > 0
          ? `สัปดาห์นี้มีงานที่ตรวจแล้ว ${maxWork} ชิ้น`
          : `อัปเดตสถานะประจำสัปดาห์ที่ ${rep.weekNumber}`
      ];
      if (perfectNames.length > 0) {
        const shown = perfectNames.slice(0, 15).join(', ');
        const more = perfectNames.length > 15 ? ` และอีก ${perfectNames.length - 15} คน` : '';
        lines.push(`🌟 ชื่นชมคนทำงานครบ (${perfectNames.length} คน): ${shown}${more}`);
      }
      lines.push(`🔎 ผู้ปกครองเช็กผลรายบุคคลด้วย "เลขประจำตัวนักเรียน" ได้ที่:\n${url}`);
      try { await copyTextSafe(lines.join('\n')); showToast('คัดลอกสรุปส่งเข้า LINE กลุ่มห้องแล้ว ✓'); } catch (_) { showToast('คัดลอกไม่สำเร็จ'); }
    });
    on('open-cls-summary-btn', 'click', openClassSummarySheet);
    $('export-csv-btn').addEventListener('click', exportWeeklyCsv);
    renderStudentRowsOnly();
  }

  async function openStudentProfileSheet(report) {
    if (!state.activeTerm) return;
    rep.activeProfileReport = report;
    const st = report.student;
    const sheet = $('student-profile-sheet');
    if (!sheet) return;
    $('profile-sheet-title').textContent = `${st.nickname} (${st.full_name})`;
    $('profile-sheet-sub').textContent = `ห้อง ${st.room_name} · เลขที่ ${st.seat_no} · รหัส ${st.student_code}`;
    sheet.classList.remove('hidden');

    const seq = ++rep.profileSeq;
    const asgKey = `asg_${state.activeTerm.id}_${rep.classId}`;
    const exKey = `ex_${state.activeTerm.id}_${rep.classId}`;
    const cachedAsg = getCachedData(asgKey);
    const cachedEx = getCachedData(exKey);

    if (cachedAsg && cachedEx) {
      rep.profileData = { asgRes: cachedAsg, exRes: cachedEx };
      renderStudentProfileBody();
    } else {
      $('student-profile-body').innerHTML = `<div class="skeleton" style="min-height:160px;"></div>`;
    }

    try {
      const [asgRes, exRes] = await Promise.all([
        apiCall('get_assignments', { term_id: state.activeTerm.id, class_id: rep.classId }),
        apiCall('get_exams_and_queue', { term_id: state.activeTerm.id, class_id: rep.classId })
      ]);
      if (seq !== rep.profileSeq) return;
      if (asgRes && asgRes.ok) setCachedData(asgKey, asgRes);
      if (exRes && exRes.ok) setCachedData(exKey, exRes);
      if (asgRes && asgRes.ok && exRes && exRes.ok) {
        const prevSig = rep.profileData ? JSON.stringify(rep.profileData) : '';
        const nextData = { asgRes, exRes };
        if (!rep.profileData || prevSig !== JSON.stringify(nextData)) {
          rep.profileData = nextData;
          renderStudentProfileBody();
        }
      } else if (!rep.profileData) {
        const errMsg = (asgRes && asgRes.error) || (exRes && exRes.error) || 'โหลดข้อมูลไม่สำเร็จ';
        $('student-profile-body').innerHTML = `<div class="alert alert-error">${escapeHtml(errMsg)}</div>`;
      }
    } catch (err) {
      if (seq !== rep.profileSeq) return;
      if (!rep.profileData) {
        $('student-profile-body').innerHTML = `<div class="alert alert-error">โหลดประวัติไม่สำเร็จ: ${escapeHtml(err.message)}</div>`;
      }
    }
  }

  function closeStudentProfileSheet() {
    ++rep.profileSeq;
    const sheet = $('student-profile-sheet');
    if (sheet) sheet.classList.add('hidden');
    rep.activeProfileReport = null;
    rep.profileData = null;
  }

  function renderStudentProfileBody() {
    const body = $('student-profile-body');
    if (!body || !rep.activeProfileReport || !rep.profileData) return;
    const st = rep.activeProfileReport.student;
    const assignments = (rep.profileData.asgRes && rep.profileData.asgRes.assignments) || [];
    const allSubs = (rep.profileData.asgRes && rep.profileData.asgRes.submissions) || [];
    const exams = (rep.profileData.exRes && rep.profileData.exRes.exams) || [];
    const allAttempts = (rep.profileData.exRes && rep.profileData.exRes.attempts) || [];

    const subByAsg = {};
    allSubs.filter((s) => s.student_id === st.id).forEach((s) => { subByAsg[s.assignment_id] = s; });

    let doneCount = 0, countable = 0;
    const pendingAsgs = [], taggedAsgs = [];
    assignments.forEach((a) => {
      const sub = subByAsg[a.id];
      const status = sub ? sub.status : 'pending';
      if (status !== 'absent' && status !== 'pending') { countable++; if (status === 'done') doneCount++; }
      if (status === 'missing' || status === 'incomplete') pendingAsgs.push({ asg: a, sub, status });
      if (sub && sub.quick_tag && TAG_LABEL[sub.quick_tag]) taggedAsgs.push({ asg: a, tag: TAG_LABEL[sub.quick_tag], note: sub.note || '' });
    });
    const termRate = countable > 0 ? Math.round((doneCount / countable) * 100) : 0;

    const stuAttempts = allAttempts.filter((a) => a.student_id === st.id);
    const examRows = exams.map((ex) => {
      const list = stuAttempts.filter((a) => a.exam_id === ex.id).sort((x, y) => Number(x.attempt_no) - Number(y.attempt_no));
      const latest = list[list.length - 1] || null;
      return { ex, latest };
    });
    const pendingExamCount = examRows.filter((x) => x.latest && (String(x.latest.is_absent) === 'true' || x.latest.is_absent === true || (String(x.latest.passed) !== 'true' && x.latest.passed !== true))).length;

    body.innerHTML = `
      <div class="profile-kpi-grid">
        <div class="profile-kpi">
          <div class="muted" style="font-size:0.74rem;">ทำงานทั้งเทอม</div>
          <strong class="tabular" style="font-size:1.15rem; color:var(--accent);">${countable > 0 ? `${termRate}%` : '–'}</strong>
          <div class="muted tabular" style="font-size:0.72rem;">${doneCount}/${countable} ชิ้น</div>
        </div>
        <div class="profile-kpi">
          <div class="muted" style="font-size:0.74rem;">งานค้าง/ไม่ครบ</div>
          <strong class="tabular" style="font-size:1.15rem; color:${pendingAsgs.length > 0 ? 'var(--st-miss-fg)' : 'var(--st-done-fg)'};">${pendingAsgs.length} ชิ้น</strong>
          <div class="muted" style="font-size:0.72rem;">เคลียร์ได้ทันที</div>
        </div>
        <div class="profile-kpi">
          <div class="muted" style="font-size:0.74rem;">ข้อสอบรอแก้</div>
          <strong class="tabular" style="font-size:1.15rem; color:${pendingExamCount > 0 ? 'var(--st-inc-fg)' : 'var(--st-done-fg)'};">${pendingExamCount} ชุด</strong>
          <div class="muted tabular" style="font-size:0.72rem;">สอบแล้ว ${examRows.length} ชุด</div>
        </div>
      </div>

      <div class="profile-sec-title"><span>📌 งานค้าง / ทำไม่ครบทั้งเทอม (${pendingAsgs.length})</span></div>
      ${pendingAsgs.length === 0
        ? `<div class="alert alert-ok" style="margin-bottom:8px;">✅ ไม่มีงานค้างหรือทำไม่ครบในภาคเรียนนี้</div>`
        : pendingAsgs.map((item, idx) => `
          <div class="profile-item">
            <div style="min-width:0; flex:1;">
              <div style="font-weight:700; font-size:0.9rem;">[ส.${escapeHtml(item.asg.week_number)}] ${escapeHtml(item.asg.title)}</div>
              <div class="muted" style="font-size:0.78rem;">${item.asg.type === 'homework' ? 'การบ้าน' : 'งานในห้อง'} · ${escapeHtml(item.asg.assigned_date)} · <span class="${item.status === 'missing' ? 'st-miss' : 'st-inc'}" style="padding:1px 6px; border-radius:999px; font-weight:600;">${item.status === 'missing' ? 'ยังไม่ทำ' : 'ทำไม่ครบ'}</span></div>
            </div>
            <button type="button" class="btn btn-clear-ok" data-quick-clear="${idx}">ทำแล้ว ✓</button>
          </div>`).join('')}

      <div class="profile-sec-title"><span>📝 ประวัติการสอบทั้งเทอม (${examRows.length})</span></div>
      ${examRows.length === 0
        ? `<p class="muted" style="margin:0 0 8px;">ยังไม่มีรายการสอบในห้องนี้</p>`
        : examRows.map(({ ex, latest }) => {
          let pill = `<span class="cnt-pill st-abs">ยังไม่ได้คีย์</span>`;
          if (latest) {
            const isAbs = String(latest.is_absent) === 'true' || latest.is_absent === true;
            const passed = String(latest.passed) === 'true' || latest.passed === true;
            if (isAbs) pill = `<span class="cnt-pill st-abs">ขาดสอบ</span>`;
            else if (passed) pill = `<span class="cnt-pill st-done tabular">ผ่าน ${latest.score}/${ex.max_score} ✓</span>`;
            else pill = `<span class="cnt-pill st-inc tabular">ได้ ${latest.score}/${ex.max_score} (รอแก้)</span>`;
          }
          return `<div class="profile-item"><div style="min-width:0; flex:1;"><div style="font-weight:600; font-size:0.9rem;">[ส.${escapeHtml(ex.week_number)}] ${escapeHtml(ex.title)}</div><div class="muted" style="font-size:0.78rem;">เรื่อง ${escapeHtml(ex.topic)}</div></div>${pill}</div>`;
        }).join('')}

      ${taggedAsgs.length > 0 ? `
        <div class="profile-sec-title"><span>🏷️ แท็กการดูแลที่ครูติดไว้ (${taggedAsgs.length})</span></div>
        ${taggedAsgs.slice(0, 6).map((t) => `<div class="profile-item"><div style="font-size:0.86rem;">[ส.${escapeHtml(t.asg.week_number)}] ${escapeHtml(t.asg.title)}${t.note ? ` — ${escapeHtml(t.note)}` : ''}</div><span class="cnt-pill st-inc">${escapeHtml(t.tag)}</span></div>`).join('')}
      ` : ''}

      <button type="button" id="profile-open-card-btn" class="btn btn-primary btn-block" style="margin-top:14px;">ดูการ์ดส่ง LINE (สัปดาห์ที่ ${escapeHtml(rep.weekNumber)})</button>
    `;

    body.querySelectorAll('[data-quick-clear]').forEach((btn) => btn.addEventListener('click', () => {
      const item = pendingAsgs[Number(btn.dataset.quickClear)];
      if (item) quickClearAssignment(btn, st, item.asg, item.sub);
    }));
    const cardBtn = $('profile-open-card-btn');
    if (cardBtn) cardBtn.addEventListener('click', () => {
      const targetReport = rep.reports.find((r) => r.student.id === st.id) || rep.activeProfileReport;
      closeStudentProfileSheet();
      if (targetReport) openCardPreviewSheet(targetReport);
    });
  }

  async function quickClearAssignment(btn, student, asg, existingSub) {
    if (btn.disabled) return;
    btn.disabled = true;
    btn.textContent = 'กำลังบันทึก...';
    try {
      const subPayload = {
        student_id: student.id,
        status: 'done',
        quick_tag: existingSub ? (existingSub.quick_tag || '') : '',
        note: existingSub ? (existingSub.note || '') : ''
      };
      const res = await apiCall('save_assignment_and_submissions', {
        assignment: { id: asg.id, title: asg.title, type: asg.type, topic: asg.topic || '', assigned_date: asg.assigned_date },
        submissions: [subPayload]
      });
      if (!res.ok) {
        showToast(res.error || 'บันทึกไม่สำเร็จ');
        btn.disabled = false; btn.textContent = 'ทำแล้ว ✓';
        return;
      }
      if (rep.profileData && rep.profileData.asgRes) {
        const subs = rep.profileData.asgRes.submissions || [];
        const found = subs.find((s) => s.assignment_id === asg.id && s.student_id === student.id);
        if (found) found.status = 'done';
        else subs.push(Object.assign({ assignment_id: asg.id }, subPayload));
      }
      if (rep.profileData && rep.profileData.asgRes && state.activeTerm) {
        setCachedData(`asg_${state.activeTerm.id}_${rep.classId}`, rep.profileData.asgRes);
      }
      clearCacheByPrefix('rep_');
      renderStudentProfileBody();
      showToast(`เคลียร์ "${asg.title}" ของ${student.nickname} แล้ว ✓`);
      loadWeeklyReports();
    } catch (err) {
      showToast(err && err.message ? err.message : 'เชื่อมต่อไม่สำเร็จ');
      btn.disabled = false; btn.textContent = 'ทำแล้ว ✓';
    }
  }

  function renderClassSummaryPreview() {
    const mount = $('cls-summary-mount');
    if (!mount) return;
    mount.innerHTML = renderClassSummaryCardHtml(rep.reports, rep.roomName, rep.weekNumber, CONFIG, { showNames: rep.clsShowNames });
    document.querySelectorAll('[data-cls-privacy]').forEach((b) => {
      b.classList.toggle('active', (b.dataset.clsPrivacy === 'names') === rep.clsShowNames);
    });
  }
  function openClassSummarySheet() {
    if (rep.reports.length === 0) return showToast('ยังไม่มีข้อมูลนักเรียนในห้องนี้');
    const sheet = $('class-summary-sheet'); if (!sheet) return;
    renderClassSummaryPreview();
    sheet.classList.remove('hidden');
  }
  function closeClassSummarySheet() {
    const sheet = $('class-summary-sheet'); if (sheet) sheet.classList.add('hidden');
  }
  async function handleDownloadClassPng() {
    const cardEl = $('cls-summary-mount') && $('cls-summary-mount').querySelector('.png-card');
    if (!cardEl) return;
    const btn = $('download-cls-png-btn'), prev = btn.textContent;
    btn.disabled = true; btn.textContent = 'กำลังสร้างรูปรวม PNG...';
    try {
      const outcome = await exportElementToPng(cardEl, `MathPulse_Summary_${rep.roomName}_W${rep.weekNumber}.png`);
      if (outcome === 'shared') showToast('แชร์รูปรวมทั้งห้องเรียบร้อยแล้ว ✓');
      else if (outcome === 'downloaded') showToast('บันทึกรูปรวมทั้งห้องเรียบร้อย พร้อมส่งเข้า LINE ✓');
    } catch (err) { showToast(err.message); }
    finally { btn.disabled = false; btn.textContent = prev; }
  }

  function openCardPreviewSheet(report) { rep.activePreviewReport = report; $('card-preview-mount').innerHTML = renderWeeklyCardHtml(report, CONFIG); $('card-preview-sheet').classList.remove('hidden'); }
  function closeCardPreviewSheet() { $('card-preview-sheet').classList.add('hidden'); rep.activePreviewReport = null; }

  async function handleDownloadPng() {
    if (!rep.activePreviewReport) return;
    const cardEl = $('card-preview-mount').querySelector('.png-card'); if (!cardEl) return;
    const btn = $('download-png-btn'), prev = btn.textContent; btn.disabled = true; btn.textContent = 'กำลังสร้างรูป PNG...';
    try {
      const st = rep.activePreviewReport.student;
      const outcome = await exportElementToPng(cardEl, `MathPulse_${st.room_name}_W${rep.weekNumber}_${st.seat_no}_${st.nickname}.png`);
      if (outcome === 'shared') showToast('แชร์รูปการ์ดเรียบร้อยแล้ว ✓');
      else if (outcome === 'downloaded') showToast('บันทึกรูปการ์ด PNG เรียบร้อย พร้อมส่งเข้า LINE ✓');
    } catch (err) { showToast(err.message); }
    finally { btn.disabled = false; btn.textContent = prev; }
  }

  function exportWeeklyCsv() {
    if (rep.reports.length === 0) return showToast('ไม่มีข้อมูลสำหรับส่งออก');
    const headers = ['ห้อง', 'เลขที่', 'รหัสนักเรียน', 'ชื่อ-นามสกุล', 'ชื่อเล่น', 'สัปดาห์ที่', 'ทำแล้ว(ชิ้น)', 'งานทั้งหมด', 'ร้อยละทำงาน', 'งานค้าง/ไม่ครบ', 'ข้อสอบรอแก้(ชุด)'];
    const rows = rep.reports.map((r) => {
      const missingTitles = (r.assignments || []).filter((a) => a.status === 'missing' || a.status === 'incomplete').map((a) => `${a.title}(${a.status === 'missing' ? 'ยังไม่ทำ' : 'ทำไม่ครบ'})`).join('; ');
      return [r.student.room_name, r.student.seat_no, r.student.student_code, r.student.full_name, r.student.nickname, rep.weekNumber, r.summary.done_count, r.summary.total_countable, r.summary.completion_rate, missingTitles || '-', (r.pending_retakes || []).length];
    });
    downloadCsv(`MathPulse_${rep.roomName}_Week${rep.weekNumber}.csv`, headers, rows);
    showToast('ส่งออกไฟล์ CSV (UTF-8 BOM) สำหรับ Excel แล้ว ✓');
  }

  function bindEvents() {
    on('rep-week-select', 'change', (e) => { rep.weekNumber = Number(e.target.value); loadWeeklyReports(); });
    on('close-card-sheet-btn', 'click', closeCardPreviewSheet);
    on('card-preview-sheet', 'click', (e) => { if (e.target === $('card-preview-sheet')) closeCardPreviewSheet(); });
    on('close-profile-sheet-btn', 'click', closeStudentProfileSheet);
    on('student-profile-sheet', 'click', (e) => { if (e.target === $('student-profile-sheet')) closeStudentProfileSheet(); });
    on('close-cls-summary-btn', 'click', closeClassSummarySheet);
    on('class-summary-sheet', 'click', (e) => { if (e.target === $('class-summary-sheet')) closeClassSummarySheet(); });
    on('download-cls-png-btn', 'click', handleDownloadClassPng);
    document.querySelectorAll('[data-cls-privacy]').forEach((btn) => btn.addEventListener('click', () => {
      rep.clsShowNames = btn.dataset.clsPrivacy === 'names';
      renderClassSummaryPreview();
    }));
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      const cs = $('card-preview-sheet'); if (cs && !cs.classList.contains('hidden')) closeCardPreviewSheet();
      const ps = $('student-profile-sheet'); if (ps && !ps.classList.contains('hidden')) closeStudentProfileSheet();
      const clsS = $('class-summary-sheet'); if (clsS && !clsS.classList.contains('hidden')) closeClassSummarySheet();
    });
    on('download-png-btn', 'click', handleDownloadPng);
  }

  return { bindEvents, refresh: () => loadWeeklyReports() };
}
