// ============================================================================
// MathPulse ป.4-6 — v2.1 Compact Reports (Fixed [F3]: In-place Filter ไม่พับคีย์บอร์ด iOS)
// ============================================================================
import { CONFIG } from './config.js?v=2.2';
import { apiCall, getCachedData, setCachedData } from './api.js?v=2.2';
import { renderWeeklyCardHtml, exportElementToPng } from './card-export.js?v=2.2';
import { downloadCsv } from './csv-utils.js?v=2.2';

const ICON_SEARCH = `<svg class="ic ic-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>`;
const ICON_SHARE = `<svg class="ic ic-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8"/><polyline points="16 6 12 2 8 6"/><line x1="12" y1="2" x2="12" y2="15"/></svg>`;
const ICON_LINK = `<svg class="ic ic-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>`;
const ICON_DL = `<svg class="ic ic-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>`;

export function createReportsController({ state, $, escapeHtml, copyTextSafe, showToast, showGlobalError }) {
  const rep = { classId: '', weekNumber: 0, filter: 'all', searchQuery: '', reports: [], roomName: '', activePreviewReport: null, loadSeq: 0 };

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
    if (cached) { rep.reports = cached.reports || []; rep.roomName = cached.room_name || ''; renderReportsBody(); }
    else $('reports-content').innerHTML = `<div class="skeleton" style="min-height:180px;"></div>`;

    try {
      const res = await apiCall('get_weekly_class_report', { class_id: rep.classId, week_number: rep.weekNumber });
      if (seq !== rep.loadSeq) return;
      if (!res.ok) return showGlobalError(res.error || 'โหลดรายงานรายสัปดาห์ไม่สำเร็จ');
      setCachedData(cacheKey, res);
      rep.reports = res.reports || []; rep.roomName = res.room_name || '';
      renderReportsBody();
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
      const workPill = hasWork
        ? `<span class="cnt-pill ${missingCount === 0 ? 'st-done' : 'st-inc'} tabular">${sum.done_count}/${sum.total_countable} (${sum.completion_rate}%)</span>`
        : `<span class="cnt-pill st-abs">ยังไม่มีงาน</span>`;
      return `<div class="rep-row"><div class="rep-row-left"><span class="rep-seat-circle tabular">${String(st.seat_no).padStart(2, '0')}</span><div class="rep-info"><div class="rep-name">${escapeHtml(st.nickname)} <span class="muted" style="font-weight:400; font-size:0.8rem;">${escapeHtml(st.full_name)}</span></div><div class="rep-badges">${workPill}${pendingCount > 0 ? `<span class="cnt-pill st-miss tabular">รอแก้ ${pendingCount}</span>` : ''}${(r.retakes_passed_this_week || []).length > 0 ? `<span class="cnt-pill st-done">แก้ผ่าน 🎉</span>` : ''}</div></div></div><button type="button" class="btn btn-primary btn-sm" data-preview-card="${escapeHtml(st.id)}" aria-label="ดูการ์ดของ ${escapeHtml(st.nickname)}">${ICON_SHARE}<span>การ์ด</span></button></div>`;
    }).join('');

    grid.querySelectorAll('[data-preview-card]').forEach((btn) => btn.addEventListener('click', () => {
      const found = rep.reports.find((r) => r.student.id === btn.dataset.previewCard); if (found) openCardPreviewSheet(found);
    }));
  }

  function renderReportsBody() {
    const container = $('reports-content');
    if (rep.reports.length === 0) { container.innerHTML = `<div class="empty-state">ยังไม่มีนักเรียนในห้องนี้</div>`; return; }
    const totalStu = rep.reports.length;
    const avgRate = Math.round((rep.reports.reduce((acc, r) => acc + Number(r.summary.completion_rate || 0), 0) / totalStu) * 10) / 10;
    const urgentCount = rep.reports.filter(isUrgent).length, perfectCount = rep.reports.filter(isPerfect).length;

    container.innerHTML = `
      <div class="summary-strip">
        <div class="sum-box"><div class="muted" style="font-size:0.78rem;">ส่งงานเฉลี่ย</div><strong class="tabular" style="font-size:1.3rem; color:var(--accent);">${avgRate}%</strong></div>
        <div class="sum-box"><div class="muted" style="font-size:0.78rem;">ส่งครบ 100%</div><strong class="tabular" style="font-size:1.3rem; color:var(--st-done-fg);">${perfectCount} คน</strong></div>
        <div class="sum-box"><div class="muted" style="font-size:0.78rem;">ต้องตามด่วน</div><strong class="tabular" style="font-size:1.3rem; color:${urgentCount > 0 ? 'var(--st-miss-fg)' : 'var(--st-done-fg)'};">${urgentCount} คน</strong></div>
      </div>
      <div class="section-toolbar" style="margin-bottom:10px;">
        <div class="search-wrap">${ICON_SEARCH}<input id="rep-search-input" type="search" class="form-input search-input" placeholder="ค้นหาชื่อเล่น หรือเลขที่..." value="${escapeHtml(rep.searchQuery)}" /></div>
        <div style="display:flex; gap:8px; flex-wrap:wrap;">
          <button type="button" id="copy-parent-portal-btn" class="btn btn-secondary btn-sm">${ICON_LINK}<span>ลิงก์ผู้ปกครอง</span></button>
          <button type="button" id="export-csv-btn" class="btn btn-secondary btn-sm">${ICON_DL}<span>CSV ปพ.5</span></button>
        </div>
      </div>
      <div class="pill-tabs" style="margin-bottom:10px;">
        <button type="button" class="pill-btn ${rep.filter === 'all' ? 'active' : ''} tabular" data-rep-filter="all">ทุกคน (${totalStu})</button>
        <button type="button" class="pill-btn ${rep.filter === 'urgent' ? 'active' : ''} tabular" data-rep-filter="urgent">ต้องตามด่วน (${urgentCount})</button>
        <button type="button" class="pill-btn ${rep.filter === 'perfect' ? 'active' : ''} tabular" data-rep-filter="perfect">ส่งครบ (${perfectCount})</button>
      </div>
      <div id="report-student-grid" class="report-grid"></div>`;

    $('rep-search-input').addEventListener('input', (e) => { rep.searchQuery = e.target.value; renderStudentRowsOnly(); });

    // อัปเดตเฉพาะปุ่มตัวกรองและรายการเด็ก ไม่ทำลายช่องค้นหา [F3]
    container.querySelectorAll('[data-rep-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        rep.filter = btn.dataset.repFilter;
        container.querySelectorAll('[data-rep-filter]').forEach((b) => b.classList.toggle('active', b.dataset.repFilter === rep.filter));
        renderStudentRowsOnly();
      });
    });

    $('copy-parent-portal-btn').addEventListener('click', async () => {
      const url = new URL(CONFIG.PARENT_PORTAL_FILENAME, window.location.href).href;
      const msg = `📊 รายงานผลการเรียนวิชาคณิตศาสตร์ สัปดาห์ที่ ${rep.weekNumber} (ห้อง ${rep.roomName})\nผู้ปกครองเข้าดูผลของบุตรหลานด้วย "เลขประจำตัวนักเรียน" ได้ที่:\n${url}`;
      try { await copyTextSafe(msg); showToast('คัดลอกลิงก์ส่งเข้า LINE กลุ่มห้องแล้ว ✓'); } catch (_) { showToast('คัดลอกไม่สำเร็จ'); }
    });
    $('export-csv-btn').addEventListener('click', exportWeeklyCsv);
    renderStudentRowsOnly();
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
    const headers = ['ห้อง', 'เลขที่', 'รหัสนักเรียน', 'ชื่อ-นามสกุล', 'ชื่อเล่น', 'สัปดาห์ที่', 'ส่งงาน(ชิ้น)', 'งานทั้งหมด', 'ร้อยละส่งงาน', 'งานค้าง/ไม่ครบ', 'ข้อสอบรอแก้(ชุด)'];
    const rows = rep.reports.map((r) => {
      const missingTitles = (r.assignments || []).filter((a) => a.status === 'missing' || a.status === 'incomplete').map((a) => `${a.title}(${a.status === 'missing' ? 'ไม่ส่ง' : 'ไม่ครบ'})`).join('; ');
      return [r.student.room_name, r.student.seat_no, r.student.student_code, r.student.full_name, r.student.nickname, rep.weekNumber, r.summary.done_count, r.summary.total_countable, r.summary.completion_rate, missingTitles || '-', (r.pending_retakes || []).length];
    });
    downloadCsv(`MathPulse_${rep.roomName}_Week${rep.weekNumber}.csv`, headers, rows);
    showToast('ส่งออกไฟล์ CSV (UTF-8 BOM) สำหรับ Excel แล้ว ✓');
  }

  function bindEvents() {
    $('rep-week-select').addEventListener('change', (e) => { rep.weekNumber = Number(e.target.value); loadWeeklyReports(); });
    $('close-card-sheet-btn').addEventListener('click', closeCardPreviewSheet);
    $('card-preview-sheet').addEventListener('click', (e) => { if (e.target === $('card-preview-sheet')) closeCardPreviewSheet(); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('card-preview-sheet').classList.contains('hidden')) closeCardPreviewSheet(); });
    $('download-png-btn').addEventListener('click', handleDownloadPng);
  }

  return { bindEvents, refresh: () => loadWeeklyReports() };
}
