// ============================================================================
// MathPulse ป.4-6 — Stage 4 (Fixed [F3]): Teacher Weekly Reports + Race Guard
// ============================================================================
import { CONFIG } from './config.js';
import { apiCall } from './api.js';
import { renderWeeklyCardHtml, exportElementToPng } from './card-export.js';
import { downloadCsv } from './csv-utils.js';

export function createReportsController({ state, $, escapeHtml, copyTextSafe, showToast, showGlobalError }) {
  const rep = {
    classId: '',
    weekNumber: 0, // 0 = ยังไม่เคยเลือก จะตั้งเป็น currentWeek ครั้งแรกที่เปิดแท็บ [F3]
    filter: 'all',
    reports: [],
    roomName: '',
    activePreviewReport: null,
    loadSeq: 0 // กัน Stale Response ทับหน้าจอเมื่อกดสลับห้อง/สัปดาห์เร็วๆ [F3]
  };

  function getActiveClasses() {
    const active = state.classes.filter((c) => String(c.is_pilot_active) === 'true' || c.is_pilot_active === true);
    return active.length > 0 ? active : state.classes;
  }

  function ensureSelections() {
    const list = getActiveClasses();
    if (!rep.classId || !list.some((c) => c.id === rep.classId)) {
      rep.classId = list.length > 0 ? list[0].id : '';
    }
    if (!rep.weekNumber) {
      rep.weekNumber = state.currentWeek || 1;
    }
  }

  function renderClassAndWeekControls() {
    const pills = $('rep-class-pills');
    const list = getActiveClasses();
    pills.innerHTML = list.map((c) => `
      <button type="button" class="pill-btn ${c.id === rep.classId ? 'active' : ''}" data-rep-class="${escapeHtml(c.id)}">${escapeHtml(c.room_name)}</button>
    `).join('');
    pills.querySelectorAll('[data-rep-class]').forEach((btn) => {
      btn.addEventListener('click', () => {
        rep.classId = btn.dataset.repClass;
        loadWeeklyReports();
      });
    });

    const totalWeeks = (state.activeTerm && Number(state.activeTerm.total_weeks)) || 20;
    const wkSelect = $('rep-week-select');
    const options = [];
    for (let w = 1; w <= totalWeeks; w++) {
      const label = w === state.currentWeek ? `สัปดาห์ที่ ${w} (ปัจจุบัน)` : `สัปดาห์ที่ ${w}`;
      options.push(`<option value="${w}" ${w === rep.weekNumber ? 'selected' : ''}>${label}</option>`);
    }
    wkSelect.innerHTML = options.join('');
  }

  async function loadWeeklyReports() {
    ensureSelections();
    renderClassAndWeekControls();

    if (!state.activeTerm) {
      $('reports-content').innerHTML = `<div class="empty-state">ยังไม่ได้ตั้งค่าภาคเรียน กรุณาไปที่แท็บ <strong>ตั้งค่า</strong> ก่อนครับ</div>`;
      return;
    }
    if (!rep.classId) {
      $('reports-content').innerHTML = `<div class="empty-state">ยังไม่มีห้องเรียนที่เปิดใช้งาน</div>`;
      return;
    }

    const seq = ++rep.loadSeq;
    $('reports-content').innerHTML = `<div class="skeleton" style="min-height:180px;"></div>`;
    try {
      const res = await apiCall('get_weekly_class_report', {
        class_id: rep.classId,
        week_number: rep.weekNumber
      });
      if (seq !== rep.loadSeq) return; // ทิ้ง response เก่าที่กลับมาช้ากว่า [F3]
      if (!res.ok) return showGlobalError(res.error || 'โหลดรายงานรายสัปดาห์ไม่สำเร็จ');
      rep.reports = res.reports || [];
      rep.roomName = res.room_name || '';
      renderReportsBody();
    } catch (err) {
      if (seq !== rep.loadSeq) return;
      showGlobalError(err.message);
      $('reports-content').innerHTML = `<div class="empty-state">โหลดรายงานไม่สำเร็จ<br/><button type="button" class="btn btn-secondary btn-sm" style="margin-top:10px;" id="rep-retry-btn">ลองใหม่</button></div>`;
      const rb = $('rep-retry-btn');
      if (rb) rb.addEventListener('click', loadWeeklyReports);
    }
  }

  function isUrgent(r) {
    const hasMissing = (r.assignments || []).some((a) => a.status === 'missing' || a.status === 'incomplete');
    const hasRetake = (r.pending_retakes || []).length > 0;
    return hasMissing || hasRetake;
  }

  function isPerfect(r) {
    const s = r.summary || {};
    return s.total_countable > 0 && s.done_count === s.total_countable && (r.pending_retakes || []).length === 0;
  }

  function renderReportsBody() {
    const container = $('reports-content');
    if (rep.reports.length === 0) {
      container.innerHTML = `<div class="empty-state">ยังไม่มีนักเรียนในห้องนี้</div>`;
      return;
    }

    const totalStu = rep.reports.length;
    const avgRate = Math.round((rep.reports.reduce((acc, r) => acc + Number(r.summary.completion_rate || 0), 0) / totalStu) * 10) / 10;
    const urgentCount = rep.reports.filter(isUrgent).length;
    const perfectCount = rep.reports.filter(isPerfect).length;

    const filtered = rep.reports.filter((r) => {
      if (rep.filter === 'urgent') return isUrgent(r);
      if (rep.filter === 'perfect') return isPerfect(r);
      return true;
    });

    container.innerHTML = `
      <div class="summary-strip">
        <div class="sum-box">
          <div class="muted" style="font-size:0.78rem;">ส่งงานเฉลี่ย</div>
          <strong class="tabular" style="font-size:1.25rem; color:var(--accent);">${avgRate}%</strong>
        </div>
        <div class="sum-box">
          <div class="muted" style="font-size:0.78rem;">ส่งครบ 100%</div>
          <strong class="tabular" style="font-size:1.25rem; color:var(--st-done-fg);">${perfectCount} คน</strong>
        </div>
        <div class="sum-box">
          <div class="muted" style="font-size:0.78rem;">ต้องตามด่วน</div>
          <strong class="tabular" style="font-size:1.25rem; color:${urgentCount > 0 ? 'var(--st-miss-fg)' : 'var(--st-done-fg)'};">${urgentCount} คน</strong>
        </div>
      </div>

      <div class="section-toolbar" style="margin-bottom:10px;">
        <div class="pill-tabs">
          <button type="button" class="pill-btn ${rep.filter === 'all' ? 'active' : ''} tabular" data-rep-filter="all">ทุกคน (${totalStu})</button>
          <button type="button" class="pill-btn ${rep.filter === 'urgent' ? 'active' : ''} tabular" data-rep-filter="urgent">ต้องตามด่วน (${urgentCount})</button>
          <button type="button" class="pill-btn ${rep.filter === 'perfect' ? 'active' : ''} tabular" data-rep-filter="perfect">ส่งครบ (${perfectCount})</button>
        </div>
        <div style="display:flex; gap:8px; flex-wrap:wrap;">
          <button type="button" id="copy-parent-portal-btn" class="btn btn-secondary btn-sm">คัดลอกลิงก์ผู้ปกครอง</button>
          <button type="button" id="export-csv-btn" class="btn btn-secondary btn-sm">Export CSV (ปพ.5)</button>
        </div>
      </div>

      ${filtered.length === 0
        ? `<div class="empty-state">ไม่มีนักเรียนในหมวดนี้</div>`
        : filtered.map((r) => {
            const st = r.student;
            const sum = r.summary;
            const pendingCount = (r.pending_retakes || []).length;
            const missingCount = (r.assignments || []).filter((a) => a.status === 'missing' || a.status === 'incomplete').length;
            return `
              <div class="card" style="padding:12px 14px; margin-bottom:10px;">
                <div style="display:flex; justify-content:space-between; align-items:center; gap:10px; flex-wrap:wrap;">
                  <div>
                    <div style="font-weight:700;">
                      <span class="tabular">เลขที่ ${escapeHtml(st.seat_no)}</span> · ${escapeHtml(st.nickname)}
                      <span class="muted" style="font-weight:400;">(${escapeHtml(st.full_name)})</span>
                    </div>
                    <div style="display:flex; gap:6px; flex-wrap:wrap; margin-top:4px;">
                      <span class="cnt-pill ${missingCount === 0 ? 'st-done' : 'st-inc'} tabular">งาน ${sum.done_count}/${sum.total_countable} (${sum.completion_rate}%)</span>
                      ${pendingCount > 0 ? `<span class="cnt-pill st-miss tabular">รอแก้สอบ ${pendingCount} ชุด</span>` : ''}
                      ${(r.retakes_passed_this_week || []).length > 0 ? `<span class="cnt-pill st-done">แก้สอบผ่านแล้ว 🎉</span>` : ''}
                    </div>
                  </div>
                  <button type="button" class="btn btn-primary btn-sm" data-preview-card="${escapeHtml(st.id)}">การ์ดส่ง LINE</button>
                </div>
              </div>
            `;
          }).join('')
      }
    `;

    container.querySelectorAll('[data-rep-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        rep.filter = btn.dataset.repFilter;
        renderReportsBody();
      });
    });

    container.querySelectorAll('[data-preview-card]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const found = rep.reports.find((r) => r.student.id === btn.dataset.previewCard);
        if (found) openCardPreviewSheet(found);
      });
    });

    $('copy-parent-portal-btn').addEventListener('click', async () => {
      const url = new URL(CONFIG.PARENT_PORTAL_FILENAME, window.location.href).href;
      const msg = `📊 รายงานผลการเรียนวิชาคณิตศาสตร์ สัปดาห์ที่ ${rep.weekNumber} (ห้อง ${rep.roomName})\nผู้ปกครองสามารถเข้าดูผลของบุตรหลานด้วยเลขประจำตัวนักเรียน + รหัส PIN 4 หลัก ได้ที่:\n${url}`;
      try {
        await copyTextSafe(msg);
        showToast('คัดลอกข้อความและลิงก์ส่งเข้า LINE กลุ่มห้องแล้ว ✓');
      } catch (_) {
        showToast('คัดลอกไม่สำเร็จ กรุณากดคัดลอกเอง');
      }
    });

    $('export-csv-btn').addEventListener('click', exportWeeklyCsv);
  }

  function openCardPreviewSheet(report) {
    rep.activePreviewReport = report;
    $('card-preview-mount').innerHTML = renderWeeklyCardHtml(report, CONFIG);
    $('card-preview-sheet').classList.remove('hidden');
  }

  function closeCardPreviewSheet() {
    $('card-preview-sheet').classList.add('hidden');
    rep.activePreviewReport = null;
  }

  async function handleDownloadPng() {
    if (!rep.activePreviewReport) return;
    const cardEl = $('card-preview-mount').querySelector('.png-card');
    if (!cardEl) return;
    const btn = $('download-png-btn');
    const prevLabel = btn.textContent;
    btn.disabled = true;
    btn.textContent = 'กำลังสร้างรูป PNG...';
    try {
      const st = rep.activePreviewReport.student;
      const fname = `MathPulse_${st.room_name}_W${rep.weekNumber}_${st.seat_no}_${st.nickname}.png`;
      const outcome = await exportElementToPng(cardEl, fname);
      if (outcome === 'shared') showToast('แชร์รูปการ์ดเรียบร้อยแล้ว ✓');
      else if (outcome === 'downloaded') showToast('บันทึกรูปการ์ด PNG เรียบร้อย พร้อมส่งเข้า LINE ✓');
    } catch (err) {
      showToast(err.message);
    } finally {
      btn.disabled = false;
      btn.textContent = prevLabel;
    }
  }

  function exportWeeklyCsv() {
    if (rep.reports.length === 0) return showToast('ไม่มีข้อมูลสำหรับส่งออก');
    const headers = ['ห้อง', 'เลขที่', 'รหัสนักเรียน', 'ชื่อ-นามสกุล', 'ชื่อเล่น', 'สัปดาห์ที่', 'ส่งงาน(ชิ้น)', 'งานทั้งหมด', 'ร้อยละส่งงาน', 'งานค้าง/ไม่ครบ', 'ข้อสอบรอแก้(ชุด)', 'จุดเด่นสัปดาห์นี้'];
    const rows = rep.reports.map((r) => {
      const missingTitles = (r.assignments || [])
        .filter((a) => a.status === 'missing' || a.status === 'incomplete')
        .map((a) => `${a.title}(${a.status === 'missing' ? 'ไม่ส่ง' : 'ไม่ครบ'})`)
        .join('; ');
      return [
        r.student.room_name,
        r.student.seat_no,
        r.student.student_code,
        r.student.full_name,
        r.student.nickname,
        rep.weekNumber,
        r.summary.done_count,
        r.summary.total_countable,
        r.summary.completion_rate,
        missingTitles || '-',
        (r.pending_retakes || []).length,
        r.summary.praise_text
      ];
    });
    downloadCsv(`MathPulse_${rep.roomName}_Week${rep.weekNumber}.csv`, headers, rows);
    showToast('ส่งออกไฟล์ CSV (UTF-8 BOM) สำหรับ Excel แล้ว ✓');
  }

  function bindEvents() {
    $('rep-week-select').addEventListener('change', (e) => {
      rep.weekNumber = Number(e.target.value);
      loadWeeklyReports();
    });
    $('close-card-sheet-btn').addEventListener('click', closeCardPreviewSheet);
    $('card-preview-sheet').addEventListener('click', (e) => {
      if (e.target === $('card-preview-sheet')) closeCardPreviewSheet();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !$('card-preview-sheet').classList.contains('hidden')) {
        closeCardPreviewSheet();
      }
    });
    $('download-png-btn').addEventListener('click', handleDownloadPng);
  }

  return {
    bindEvents,
    refresh: () => loadWeeklyReports()
  };
}
