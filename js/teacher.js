// ============================================================================
// MathPulse ป.4-6 — Main Teacher App Controller (Stage 2 + 3 + 4 Wired)
// ============================================================================
import { CONFIG } from './config.js';
import { apiCall, getToken, setToken, clearToken } from './api.js';
import { createDailyController } from './daily.js';
import { createExamsController } from './exams.js';
import { createReportsController } from './reports.js';

const state = {
  activeTerm: null,
  currentWeek: 1,
  classes: [],
  students: [],
  selectedStudentClassId: '',
  parsedImportRows: [],
  activeTab: 'daily'
};

const $ = (id) => document.getElementById(id);

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function localTodayIso() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

async function copyTextSafe(text) {
  if (navigator.clipboard && navigator.clipboard.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  const ok = document.execCommand('copy');
  document.body.removeChild(ta);
  if (!ok) throw new Error('copy failed');
}

let toastTimer = null;
function showToast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
}

function showGlobalError(msg) {
  const el = $('global-error');
  if (!msg) { el.classList.add('hidden'); el.textContent = ''; return; }
  el.textContent = msg;
  el.classList.remove('hidden');
}

function confirmAction(title, message) {
  return new Promise((resolve) => {
    const modal = $('confirm-modal');
    const okBtn = $('confirm-ok-btn');
    const cancelBtn = $('confirm-cancel-btn');
    const prevFocus = document.activeElement;
    $('confirm-title').textContent = title;
    $('confirm-message').textContent = message;
    modal.classList.remove('hidden');
    cancelBtn.focus();

    const onKeyDown = (e) => { if (e.key === 'Escape') cleanup(false); };
    const onBackdrop = (e) => { if (e.target === modal) cleanup(false); };
    const cleanup = (result) => {
      modal.classList.add('hidden');
      okBtn.onclick = null;
      cancelBtn.onclick = null;
      modal.removeEventListener('click', onBackdrop);
      document.removeEventListener('keydown', onKeyDown);
      if (prevFocus && typeof prevFocus.focus === 'function') prevFocus.focus();
      resolve(result);
    };
    okBtn.onclick = () => cleanup(true);
    cancelBtn.onclick = () => cleanup(false);
    modal.addEventListener('click', onBackdrop);
    document.addEventListener('keydown', onKeyDown);
  });
}

const sharedCtx = { state, $, escapeHtml, localTodayIso, copyTextSafe, showToast, showGlobalError, confirmAction };
const dailyCtrl = createDailyController(sharedCtx);
const examsCtrl = createExamsController(sharedCtx);
const reportsCtrl = createReportsController(sharedCtx);

function showLoginView() {
  $('app-shell').classList.add('hidden');
  $('login-view').classList.remove('hidden');
  $('teacher-password').focus();
}

function showAppShell() {
  $('login-view').classList.add('hidden');
  $('app-shell').classList.remove('hidden');
}

function renderLoadingSkeletons() {
  $('pilot-class-grid').innerHTML = '<div class="skeleton"></div><div class="skeleton"></div><div class="skeleton"></div>';
  $('student-list-container').innerHTML = '<div class="skeleton" style="min-height:120px;"></div>';
  $('daily-content').innerHTML = '<div class="skeleton" style="min-height:180px;"></div>';
}

async function handleLoginSubmit(e) {
  e.preventDefault();
  const pw = $('teacher-password').value;
  const errEl = $('login-error');
  const btn = $('login-btn');
  errEl.classList.add('hidden');
  btn.disabled = true;
  btn.textContent = 'กำลังตรวจสอบ...';
  try {
    const res = await apiCall('teacher_login', { password: pw }, { requireAuth: false });
    if (!res.ok) {
      errEl.textContent = res.error || 'เข้าสู่ระบบไม่สำเร็จ';
      errEl.classList.remove('hidden');
      return;
    }
    setToken(res.token);
    $('teacher-password').value = '';
    showAppShell();
    await loadBootstrap();
    showToast('เข้าสู่ระบบครูเรียบร้อยแล้ว ✓');
  } catch (err) {
    errEl.textContent = err.message;
    errEl.classList.remove('hidden');
  } finally {
    btn.disabled = false;
    btn.textContent = 'เข้าสู่ระบบครู';
  }
}

async function handleLogout() {
  try { await apiCall('teacher_logout', {}); } catch (_) { /* ignore */ }
  clearToken();
  showLoginView();
  showToast('ออกจากระบบแล้ว');
}

async function loadBootstrap() {
  showGlobalError('');
  $('header-week-badge').textContent = 'กำลังโหลด...';
  renderLoadingSkeletons();
  try {
    const res = await apiCall('get_bootstrap');
    if (!res.ok) return showGlobalError(res.error || 'โหลดข้อมูลไม่สำเร็จ');
    state.activeTerm = res.active_term;
    state.currentWeek = res.current_week || 1;
    state.classes = res.classes || [];
    state.students = res.students || [];
    if (!state.selectedStudentClassId && state.classes.length > 0) {
      state.selectedStudentClassId = state.classes[0].id;
    }
    renderAllSettings();

    if (!state.activeTerm || state.students.length === 0) {
      await switchTab('settings', true);
    } else {
      await switchTab(state.activeTab || 'daily', true);
      examsCtrl.prefetchBadgeCount();
    }
  } catch (err) {
    showGlobalError(err.message);
    $('header-week-badge').textContent = 'เชื่อมต่อไม่ได้';
    $('daily-content').innerHTML = `<div class="empty-state">โหลดข้อมูลไม่สำเร็จ <br/><button type="button" class="btn btn-secondary btn-sm" style="margin-top:10px;" id="retry-boot-btn">ลองเชื่อมต่อใหม่</button></div>`;
    const retryBtn = $('retry-boot-btn');
    if (retryBtn) retryBtn.addEventListener('click', loadBootstrap);
  }
}

function renderAllSettings() {
  if (state.activeTerm) {
    $('header-week-badge').textContent = `สัปดาห์ที่ ${state.currentWeek}`;
    $('term-status-pill').textContent = `${state.activeTerm.name} · สัปดาห์ที่ ${state.currentWeek}`;
    $('term-name').value = state.activeTerm.name || '';
    $('term-start').value = String(state.activeTerm.start_date || '').slice(0, 10);
    $('term-weeks').value = state.activeTerm.total_weeks || 20;
  } else {
    $('header-week-badge').textContent = 'ยังไม่ตั้งภาคเรียน';
    $('term-status-pill').textContent = 'กรุณาตั้งค่าภาคเรียน';
  }

  const pilotGrid = $('pilot-class-grid');
  pilotGrid.innerHTML = state.classes.map((c) => {
    const active = String(c.is_pilot_active) === 'true' || c.is_pilot_active === true;
    const count = state.students.filter((s) => s.class_id === c.id).length;
    return `
      <button type="button" class="pilot-chip ${active ? 'active' : ''}" data-toggle-class="${escapeHtml(c.id)}" data-active="${active}">
        <strong style="font-size:1.05rem;">${escapeHtml(c.room_name)}</strong>
        <span class="tabular" style="font-size:0.8rem;">${count} คน · ${active ? 'เปิดใช้' : 'ปิดไว้'}</span>
      </button>
    `;
  }).join('');
  pilotGrid.querySelectorAll('[data-toggle-class]').forEach((btn) => {
    btn.addEventListener('click', () => togglePilotClass(btn, btn.dataset.toggleClass, btn.dataset.active !== 'true'));
  });

  const select = $('import-class-select');
  const prevVal = select.value;
  select.innerHTML = state.classes.map((c) => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.room_name)}</option>`).join('');
  if (prevVal) select.value = prevVal;

  const pills = $('student-class-pills');
  pills.innerHTML = state.classes.map((c) => {
    const count = state.students.filter((s) => s.class_id === c.id).length;
    const isSel = c.id === state.selectedStudentClassId;
    return `<button type="button" class="pill-btn ${isSel ? 'active' : ''} tabular" data-stu-class="${escapeHtml(c.id)}">${escapeHtml(c.room_name)} (${count})</button>`;
  }).join('');
  pills.querySelectorAll('[data-stu-class]').forEach((btn) => {
    btn.addEventListener('click', () => { state.selectedStudentClassId = btn.dataset.stuClass; renderAllSettings(); });
  });

  renderStudentTable();
}

function renderStudentTable() {
  const container = $('student-list-container');
  const list = state.students.filter((s) => s.class_id === state.selectedStudentClassId).sort((a, b) => Number(a.seat_no) - Number(b.seat_no));
  if (list.length === 0) {
    container.innerHTML = `<div class="empty-state">ยังไม่มีรายชื่อนักเรียนในห้องนี้<br/>วางรายชื่อจาก Excel ในหัวข้อ 3 ด้านบนเพื่อนำเข้าได้เลยครับ</div>`;
    return;
  }
  const cls = state.classes.find((c) => c.id === state.selectedStudentClassId);
  const roomName = cls ? cls.room_name : '';

  container.innerHTML = `
    <div class="table-wrap">
      <table class="data-table">
        <thead><tr><th>เลขที่</th><th>รหัส</th><th>ชื่อ-นามสกุล</th><th>ชื่อเล่น</th><th>PIN 4 หลัก</th><th>จัดการ</th></tr></thead>
        <tbody>
          ${list.map((s) => `
            <tr>
              <td class="tabular">${escapeHtml(s.seat_no)}</td>
              <td class="tabular">${escapeHtml(s.student_code)}</td>
              <td>${escapeHtml(s.full_name)}</td>
              <td>${escapeHtml(s.nickname)}</td>
              <td><span class="pin-badge tabular">${escapeHtml(s.parent_pin)}</span></td>
              <td class="action-cell">
                <button type="button" class="btn btn-secondary btn-sm" data-copy-line="${escapeHtml(s.id)}">คัดลอกส่ง LINE</button>
                <button type="button" class="btn btn-danger btn-sm" data-reset-pin="${escapeHtml(s.id)}">สุ่ม PIN ใหม่</button>
              </td>
            </tr>
          `).join('')}
        </tbody>
      </table>
    </div>
  `;

  container.querySelectorAll('[data-copy-line]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const stu = list.find((x) => x.id === btn.dataset.copyLine);
      if (!stu) return;
      const parentUrl = new URL(CONFIG.PARENT_PORTAL_FILENAME, window.location.href).href;
      const text = [
        `📊 รหัสดูรายงานผลการเรียนวิชาคณิตศาสตร์ (${CONFIG.SCHOOL_NAME})`,
        `นักเรียน: ${stu.full_name} (ห้อง ${roomName} เลขที่ ${stu.seat_no})`,
        `เลขประจำตัวนักเรียน: ${stu.student_code}`,
        `รหัส PIN 4 หลัก: ${stu.parent_pin}`,
        `ลิงก์เข้าดูรายงานรายสัปดาห์: ${parentUrl}`
      ].join('\n');
      try { await copyTextSafe(text); showToast(`คัดลอกข้อความของ ${stu.nickname} พร้อมส่ง LINE แล้ว ✓`); }
      catch (_) { showToast('คัดลอกไม่สำเร็จ กรุณากดคัดลอกด้วยตนเอง'); }
    });
  });

  container.querySelectorAll('[data-reset-pin]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const stu = list.find((x) => x.id === btn.dataset.resetPin);
      if (!stu || btn.disabled) return;
      const ok = await confirmAction('สุ่มรหัส PIN ใหม่?', `รหัสเดิมของ ${stu.full_name} (${stu.parent_pin}) จะใช้งานไม่ได้ทันที`);
      if (!ok) return;
      const prevLabel = btn.textContent;
      btn.disabled = true; btn.textContent = 'กำลังสุ่ม...';
      try {
        const res = await apiCall('reset_student_pin', { student_id: stu.id });
        if (!res.ok) return showToast(res.error || 'สุ่ม PIN ไม่สำเร็จ');
        stu.parent_pin = res.parent_pin;
        renderStudentTable();
        showToast(`เปลี่ยน PIN ของ ${stu.nickname} เป็น ${res.parent_pin} แล้ว ✓`);
      } catch (err) {
        showToast(err.message); btn.disabled = false; btn.textContent = prevLabel;
      }
    });
  });
}

async function handleSaveTerm(e) {
  e.preventDefault();
  const btn = $('save-term-btn');
  const prevLabel = btn.textContent;
  btn.disabled = true; btn.textContent = 'กำลังบันทึก...';
  try {
    const res = await apiCall('save_term', { name: $('term-name').value.trim(), start_date: $('term-start').value, total_weeks: Number($('term-weeks').value || 20) });
    if (!res.ok) return showGlobalError(res.error || 'บันทึกภาคเรียนไม่สำเร็จ');
    state.activeTerm = res.term; state.currentWeek = res.current_week;
    renderAllSettings();
    showToast(`บันทึกภาคเรียนแล้ว (สัปดาห์ที่ ${res.current_week}) ✓`);
  } catch (err) { showGlobalError(err.message); }
  finally { btn.disabled = false; btn.textContent = prevLabel; }
}

async function togglePilotClass(btn, classId, nextActive) {
  if (btn.disabled) return;
  btn.disabled = true;
  try {
    const res = await apiCall('toggle_pilot_class', { class_id: classId, is_pilot_active: nextActive });
    if (!res.ok) return showToast(res.error || 'อัปเดตไม่สำเร็จ');
    state.classes = res.classes;
    renderAllSettings();
    showToast('อัปเดตสถานะห้องเรียนแล้ว ✓');
  } catch (err) { showToast(err.message); btn.disabled = false; }
}

function parseImportText(rawText) {
  const existingCodes = new Set(state.students.map((s) => String(s.student_code).trim()));
  const seenInBatch = new Set();
  const rows = [];
  String(rawText || '').split(/\r?\n/).forEach((line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    const parts = trimmed.includes('\t') ? trimmed.split('\t').map((p) => p.trim()) : trimmed.split(',').map((p) => p.trim());
    if (parts.length < 3) return;
    const student_code = parts[0], seat_no = Number(parts[1]), full_name = parts[2];
    const nickname = parts[3] || full_name.replace(/^(เด็กชาย|เด็กหญิง|ด\.ช\.|ด\.ญ\.)\s*/i, '').split(' ')[0];
    if (isNaN(seat_no) || seat_no <= 0) return;
    const isDuplicate = existingCodes.has(student_code) || seenInBatch.has(student_code);
    seenInBatch.add(student_code);
    rows.push({ student_code, seat_no, full_name, nickname, isDuplicate });
  });
  return rows;
}

function handlePreviewImport() {
  const rows = parseImportText($('import-textarea').value);
  state.parsedImportRows = rows;
  const area = $('import-preview-area'), confirmBtn = $('confirm-import-btn');
  if (rows.length === 0) {
    area.innerHTML = `<div class="alert alert-warn">ไม่พบข้อมูลที่ถูกต้อง กรุณาตรวจสอบรูปแบบ: รหัสนักเรียน, เลขที่, ชื่อ-นามสกุล, ชื่อเล่น</div>`;
    area.classList.remove('hidden'); confirmBtn.classList.add('hidden'); return;
  }
  const validRows = rows.filter((r) => !r.isDuplicate), dupCount = rows.length - validRows.length;
  area.innerHTML = `
    <div class="alert ${dupCount > 0 ? 'alert-warn' : 'alert-ok'}">พบทั้งหมด <strong>${rows.length}</strong> คน (พร้อมนำเข้าใหม่ <strong>${validRows.length}</strong> คน${dupCount > 0 ? `, ซ้ำ ${dupCount} คนจะถูกข้าม` : ''})</div>
    <div class="table-wrap" style="max-height:240px; overflow-y:auto;">
      <table class="data-table"><thead><tr><th>เลขที่</th><th>รหัส</th><th>ชื่อ-นามสกุล</th><th>ชื่อเล่น</th><th>สถานะ</th></tr></thead>
      <tbody>${rows.map((r) => `<tr><td class="tabular">${escapeHtml(r.seat_no)}</td><td class="tabular">${escapeHtml(r.student_code)}</td><td>${escapeHtml(r.full_name)}</td><td>${escapeHtml(r.nickname)}</td><td>${r.isDuplicate ? '<span style="color:#B45309;font-weight:600;">รหัสซ้ำ (ข้าม)</span>' : '<span style="color:#15803D;font-weight:600;">พร้อมนำเข้า ✓</span>'}</td></tr>`).join('')}</tbody></table>
    </div>`;
  area.classList.remove('hidden');
  if (validRows.length > 0) { confirmBtn.textContent = `ยืนยันนำเข้า ${validRows.length} คน`; confirmBtn.classList.remove('hidden'); }
  else confirmBtn.classList.add('hidden');
}

async function handleConfirmImport() {
  const validRows = state.parsedImportRows.filter((r) => !r.isDuplicate);
  if (validRows.length === 0) return;
  const btn = $('confirm-import-btn'), prevLabel = btn.textContent, classId = $('import-class-select').value;
  btn.disabled = true; btn.textContent = 'กำลังบันทึก...';
  try {
    const res = await apiCall('import_students', { class_id: classId, students: validRows });
    if (!res.ok) return showGlobalError(res.error || 'นำเข้าไม่สำเร็จ');
    $('import-textarea').value = ''; $('import-preview-area').classList.add('hidden'); btn.classList.add('hidden');
    state.selectedStudentClassId = classId;
    await loadBootstrap();
    showToast(`นำเข้าสำเร็จ ${res.imported_count} คน พร้อมสุ่ม PIN 4 หลักแล้ว ✓`);
  } catch (err) { showGlobalError(err.message); }
  finally { btn.disabled = false; btn.textContent = prevLabel; }
}

function handlePrintPinSlips() {
  const list = state.students.filter((s) => s.class_id === state.selectedStudentClassId).sort((a, b) => Number(a.seat_no) - Number(b.seat_no));
  if (list.length === 0) return showToast('ยังไม่มีนักเรียนในห้องนี้');
  const cls = state.classes.find((c) => c.id === state.selectedStudentClassId);
  const roomName = cls ? cls.room_name : '';
  const parentUrl = new URL(CONFIG.PARENT_PORTAL_FILENAME, window.location.href).href;
  $('print-pin-area').innerHTML = `
    <h2 style="margin-bottom:12px;">ใบแจ้งรหัสดูรายงานผลการเรียนวิชาคณิตศาสตร์ ห้อง ${escapeHtml(roomName)} (${escapeHtml(CONFIG.SCHOOL_NAME)})</h2>
    <div class="pin-slip-grid">${list.map((s) => `
      <div class="pin-slip">
        <strong>${escapeHtml(CONFIG.APP_NAME)} — ${escapeHtml(CONFIG.SCHOOL_NAME)}</strong><br/>
        นักเรียน: <strong>${escapeHtml(s.full_name)}</strong> (ห้อง ${escapeHtml(roomName)} เลขที่ ${escapeHtml(s.seat_no)})<br/>
        เลขประจำตัวนักเรียน: <strong class="tabular">${escapeHtml(s.student_code)}</strong> &nbsp;|&nbsp; รหัส PIN 4 หลัก: <strong class="tabular" style="font-size:15px;">${escapeHtml(s.parent_pin)}</strong><br/>
        <span style="font-size:11px;color:#475569;">เข้าดูรายงานรายสัปดาห์ได้ที่: ${escapeHtml(parentUrl)}</span>
      </div>`).join('')}</div>`;
  window.print();
}

async function switchTab(tabName, skipGuard = false) {
  if (!skipGuard && state.activeTab === 'daily' && tabName !== 'daily') {
    if (!(await dailyCtrl.guardUnsaved())) return;
  }
  state.activeTab = tabName;
  document.querySelectorAll('.tab-panel').forEach((sec) => sec.classList.add('hidden'));
  document.querySelectorAll('.nav-btn').forEach((btn) => btn.classList.toggle('active', btn.dataset.tab === tabName));
  const target = $(`tab-${tabName}`);
  if (target) target.classList.remove('hidden');

  if (tabName !== 'daily') $('daily-save-bar').classList.add('hidden');
  if (tabName === 'daily') dailyCtrl.refresh();
  else if (tabName === 'exams') examsCtrl.refresh();
  else if (tabName === 'reports') reportsCtrl.refresh();
}

function init() {
  $('login-school-sub').textContent = `${CONFIG.SCHOOL_NAME} · ${CONFIG.SUBJECT_NAME}`;
  $('login-form').addEventListener('submit', handleLoginSubmit);
  $('logout-btn').addEventListener('click', handleLogout);
  $('term-form').addEventListener('submit', handleSaveTerm);
  $('preview-import-btn').addEventListener('click', handlePreviewImport);
  $('confirm-import-btn').addEventListener('click', handleConfirmImport);
  $('print-pins-btn').addEventListener('click', handlePrintPinSlips);

  dailyCtrl.bindEvents();
  examsCtrl.bindEvents();
  reportsCtrl.bindEvents();

  document.querySelectorAll('.nav-btn').forEach((btn) => btn.addEventListener('click', () => switchTab(btn.dataset.tab)));
  window.addEventListener('mp:unauthorized', () => { showLoginView(); showToast('เซสชันหมดอายุ กรุณาเข้าสู่ระบบใหม่'); });

  if (getToken()) { showAppShell(); loadBootstrap(); }
  else showLoginView();
}

init();
