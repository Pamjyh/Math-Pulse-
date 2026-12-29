// ============================================================================
// MathFlow ป.4-6 — v5.9 Teacher Controller (Collapsible Rail + Mobile Shell)
// ============================================================================
import { CONFIG } from './config.js?v=3.3';
import { apiCall, getToken, setToken, clearToken, getCachedData, isCacheFresh, setCachedData, clearAppCache, clearCacheByPrefix } from './api.js?v=5.1';
import { escapeHtml, copyText as copyTextSafe, showToast, getActiveClasses as getActiveClassesUtil, getClassStudents as getClassStudentsUtil } from './dom-utils.js?v=5.9';
import { flushSyncQueue, getPendingSyncCount } from './sync-queue.js?v=5.11';
import { createDailyController } from './daily.js?v=5.27';
import { createExamsController } from './exams.js?v=5.27';
import { createReportsController } from './reports.js?v=5.22';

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

function localTodayIso() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function showGlobalError(msg) {
  const el = $('global-error');
  if (!el) return;
  if (!msg) {
    el.classList.add('hidden');
    el.textContent = '';
    return;
  }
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

const getActiveClasses = () => getActiveClassesUtil(state.classes);
const getClassStudents = (classId) => getClassStudentsUtil(state.students, classId);
const on = (id, ev, fn) => { const el = $(id); if (el) el.addEventListener(ev, fn); };
const sharedCtx = { state, $, on, escapeHtml, localTodayIso, copyTextSafe, showToast, showGlobalError, confirmAction, getActiveClasses, getClassStudents };
const dailyCtrl = createDailyController(sharedCtx);
const examsCtrl = createExamsController(sharedCtx);
const reportsCtrl = createReportsController(sharedCtx);

function setWeekBadges(text) {
  ['header-week-badge', 'rail-week-badge', 'expand-week-badge'].forEach((id) => {
    const el = $(id);
    if (el) el.textContent = text;
  });
}

const RAIL_STORAGE_KEY = 'mp_rail_collapsed';
const LAST_TAB_KEY = 'mf_last_tab_v1';
const VALID_TABS = new Set(['daily', 'exams', 'reports', 'settings']);
function readSavedTab() {
  try {
    const t = localStorage.getItem(LAST_TAB_KEY);
    return (t && VALID_TABS.has(t)) ? t : 'daily';
  } catch (_) {
    return 'daily';
  }
}
function applyRailCollapsed(collapsed) {
  const shell = $('app-shell');
  if (!shell) return;
  shell.classList.toggle('rail-collapsed', Boolean(collapsed));
  try { localStorage.setItem(RAIL_STORAGE_KEY, collapsed ? '1' : '0'); } catch (_) { /* ignore */ }
}

function prefetchWorkspaceInBackground() {
  if (!state.activeTerm || state.classes.length === 0) return;
  const active = state.classes.filter((c) => String(c.is_pilot_active) === 'true' || c.is_pilot_active === true);
  const targets = active.length > 0 ? active : state.classes;
  // อุ่นแคชห้องเรียนที่เปิดใช้งานแบบเบื้องหลัง เพื่อเปิดแท็บรายงานและสอบได้ทันทีใน 0ms
  setTimeout(() => {
    targets.forEach((cls) => {
      const asgKey = `asg_${state.activeTerm.id}_${cls.id}`;
      const exKey = `ex_${state.activeTerm.id}_${cls.id}`;
      if (!isCacheFresh(asgKey)) {
        apiCall('get_assignments', { term_id: state.activeTerm.id, class_id: cls.id })
          .then((r) => { if (r && r.ok) setCachedData(asgKey, r); })
          .catch(() => {});
      }
      if (!isCacheFresh(exKey)) {
        apiCall('get_exams_and_queue', { term_id: state.activeTerm.id, class_id: cls.id })
          .then((r) => { if (r && r.ok) setCachedData(exKey, r); })
          .catch(() => {});
      }
    });
  }, 450);
}

function showLoginView() {
  $('app-shell').classList.add('hidden');
  $('login-view').classList.remove('hidden');
  $('teacher-password').focus();
}

function showAppShell() {
  $('login-view').classList.add('hidden');
  $('app-shell').classList.remove('hidden');
}

function applyBootstrap(res, isInitialLoad = false) {
  state.activeTerm = res.active_term;
  state.currentWeek = res.current_week || 1;
  state.classes = res.classes || [];
  state.students = res.students || [];
  if (!state.selectedStudentClassId && state.classes.length > 0) {
    state.selectedStudentClassId = state.classes[0].id;
  }
  renderAllSettings();
  if (isInitialLoad) {
    if (!state.activeTerm || state.students.length === 0) switchTab('settings', true);
    else {
      switchTab(readSavedTab(), true);
      examsCtrl.prefetchBadgeCount();
      prefetchWorkspaceInBackground();
    }
  }
}

async function loadBootstrap(forceFresh = false) {
  showGlobalError('');
  const cached = !forceFresh ? getCachedData('bootstrap') : null;
  let prevSig = '';
  if (cached) {
    prevSig = JSON.stringify({ t: cached.active_term, s: cached.students });
    applyBootstrap(cached, true);
    if (!forceFresh && isCacheFresh('bootstrap')) return true;
  } else {
    setWeekBadges('กำลังโหลด…');
    $('daily-content').innerHTML = '<div class="skeleton" style="min-height:200px;"></div>';
  }

  try {
    const res = await apiCall('get_bootstrap');
    if (!res.ok) {
      showGlobalError(res.error || 'โหลดข้อมูลไม่สำเร็จ');
      return false;
    }
    setCachedData('bootstrap', res);
    const nextSig = JSON.stringify({ t: res.active_term, s: res.students });
    applyBootstrap(res, !cached);
    if (cached && prevSig !== nextSig) {
      if (state.activeTab === 'daily') dailyCtrl.refresh();
      else if (state.activeTab === 'exams') examsCtrl.refresh();
      else if (state.activeTab === 'reports') reportsCtrl.refresh();
    }
    return true;
  } catch (err) {
    if (!cached) {
      showGlobalError(err.message);
      setWeekBadges('เชื่อมต่อไม่ได้');
    }
    return false;
  }
}

async function handleLoginSubmit(e) {
  e.preventDefault();
  const pw = $('teacher-password').value;
  const errEl = $('login-error');
  const btn = $('login-btn');
  errEl.classList.add('hidden');
  btn.disabled = true;
  btn.textContent = 'กำลังตรวจสอบ…';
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
    await loadBootstrap(true);
    showToast('เข้าสู่ระบบครูเรียบร้อยแล้ว');
  } catch (err) {
    errEl.textContent = err.message;
    errEl.classList.remove('hidden');
  } finally {
    btn.disabled = false;
    btn.textContent = 'เข้าสู่ระบบครู';
  }
}

async function handleManualSync() {
  const btns = [$('sync-btn'), $('rail-sync-btn'), $('expand-sync-btn')].filter(Boolean);
  if (btns.some((b) => b.disabled)) return;
  if (state.activeTab === 'daily' && !(await dailyCtrl.flushPendingSave())) return;
  btns.forEach((b) => { b.disabled = true; b.classList.add('spinning'); });
  try {
    const qRes = await flushSyncQueue(apiCall);
    clearAppCache();
    const ok = await loadBootstrap(true);
    if (ok) {
      showToast(qRes.sent > 0 ? `ซิงก์ล่าสุดแล้ว (ส่งคิวค้าง ${qRes.sent} รายการ)` : 'ซิงก์ข้อมูลล่าสุดแล้ว');
    }
  } catch (err) {
    showToast(err && err.message ? err.message : 'ซิงก์ไม่สำเร็จ');
  } finally {
    btns.forEach((b) => { b.disabled = false; b.classList.remove('spinning'); });
  }
}

async function handleLogout() {
  if (state.activeTab === 'daily' && !(await dailyCtrl.flushPendingSave())) return;
  try { await apiCall('teacher_logout', {}); } catch (_) { /* ignore */ }
  clearToken();
  clearAppCache();
  showLoginView();
  showToast('ออกจากระบบแล้ว');
}

function renderAllSettings() {
  if (state.activeTerm) {
    setWeekBadges(`สัปดาห์ที่ ${state.currentWeek}`);
    $('term-status-pill').textContent = `${state.activeTerm.name} · สัปดาห์ที่ ${state.currentWeek}`;
    $('term-name').value = state.activeTerm.name || '';
    $('term-start').value = String(state.activeTerm.start_date || '').slice(0, 10);
    $('term-weeks').value = state.activeTerm.total_weeks || 20;
  } else {
    setWeekBadges('ยังไม่ตั้งภาคเรียน');
    $('term-status-pill').textContent = 'กรุณาตั้งค่าภาคเรียน';
  }

  const pilotGrid = $('pilot-class-grid');
  pilotGrid.innerHTML = state.classes.map((c) => {
    const active = String(c.is_pilot_active) === 'true' || c.is_pilot_active === true;
    const count = state.students.filter((s) => s.class_id === c.id).length;
    return `
      <button type="button" class="pilot-chip ${active ? 'active' : ''}" data-toggle-class="${escapeHtml(c.id)}" data-active="${active}">
        <strong style="font-size:1rem;">${escapeHtml(c.room_name)}</strong>
        <span class="tabular" style="font-size:0.8125rem;">${count} คน · ${active ? 'เปิดใช้' : 'ปิดไว้'}</span>
      </button>`;
  }).join('');
  pilotGrid.querySelectorAll('[data-toggle-class]').forEach((btn) => {
    btn.addEventListener('click', () => togglePilotClass(btn, btn.dataset.toggleClass, btn.dataset.active !== 'true'));
  });

  ['import-class-select', 'stu-edit-class'].forEach((id) => {
    const sel = $(id);
    if (!sel) return;
    const prev = sel.value;
    sel.innerHTML = state.classes.map((c) => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.room_name)}</option>`).join('');
    if (prev) sel.value = prev;
  });

  const pills = $('student-class-pills');
  pills.innerHTML = state.classes.map((c) => {
    const count = state.students.filter((s) => s.class_id === c.id).length;
    return `<button type="button" class="pill-btn ${c.id === state.selectedStudentClassId ? 'active' : ''} tabular" data-stu-class="${escapeHtml(c.id)}">${escapeHtml(c.room_name)} (${count})</button>`;
  }).join('');
  pills.querySelectorAll('[data-stu-class]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.selectedStudentClassId = btn.dataset.stuClass;
      renderAllSettings();
    });
  });
  renderStudentTable();
}

function renderStudentTable() {
  const container = $('student-list-container');
  const list = state.students
    .filter((s) => s.class_id === state.selectedStudentClassId)
    .sort((a, b) => Number(a.seat_no) - Number(b.seat_no));

  if (list.length === 0) {
    container.innerHTML = `<div class="empty-state">ยังไม่มีรายชื่อนักเรียนในห้องนี้<br/>กด <strong>เพิ่มนักเรียน</strong> หรือวางรายชื่อจาก Excel ด้านบนได้เลยครับ</div>`;
    return;
  }

  container.innerHTML = `
    <div class="table-wrap">
      <table class="data-table">
        <thead>
          <tr><th>เลขที่</th><th>รหัสนักเรียน</th><th>ชื่อ-นามสกุล</th><th>ชื่อเล่น</th><th>จัดการ</th></tr>
        </thead>
        <tbody>
          ${list.map((s) => `
            <tr>
              <td class="tabular">${escapeHtml(s.seat_no)}</td>
              <td class="tabular"><strong>${escapeHtml(s.student_code)}</strong></td>
              <td>${escapeHtml(s.full_name)}</td>
              <td>${escapeHtml(s.nickname)}</td>
              <td class="action-cell">
                <button type="button" class="btn btn-secondary btn-sm" data-edit-stu="${escapeHtml(s.id)}">แก้ไข</button>
                <button type="button" class="btn btn-danger btn-sm" data-del-stu="${escapeHtml(s.id)}">ลบ</button>
              </td>
            </tr>`).join('')}
        </tbody>
      </table>
    </div>`;

  container.querySelectorAll('[data-edit-stu]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const stu = list.find((x) => x.id === btn.dataset.editStu);
      if (stu) openStudentSheet(stu);
    });
  });

  container.querySelectorAll('[data-del-stu]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const stu = list.find((x) => x.id === btn.dataset.delStu);
      if (!stu || btn.disabled) return;
      if (!(await confirmAction('ลบรายชื่อนักเรียน?', `ต้องการลบ "${stu.full_name}" ออกจากรายชื่อห้องนี้ใช่หรือไม่?`))) return;
      btn.disabled = true;
      try {
        const res = await apiCall('delete_student', { student_id: stu.id });
        if (!res.ok) return showToast(res.error || 'ลบไม่สำเร็จ');
        clearAppCache();
        await loadBootstrap(true);
        showToast(`ลบรายชื่อ ${stu.nickname} เรียบร้อยแล้ว`);
      } catch (err) {
        showToast(err.message);
        btn.disabled = false;
      }
    });
  });
}

function openStudentSheet(stu = null) {
  $('stu-edit-id').value = stu ? stu.id : '';
  $('stu-sheet-title').textContent = stu ? `แก้ไขข้อมูล: ${stu.nickname}` : 'เพิ่มนักเรียนใหม่ 1 คน';
  $('stu-edit-class').value = stu ? stu.class_id : (state.selectedStudentClassId || (state.classes[0] && state.classes[0].id) || '');
  $('stu-edit-code').value = stu ? stu.student_code : '';
  $('stu-edit-seat').value = stu ? stu.seat_no : '';
  $('stu-edit-fullname').value = stu ? stu.full_name : '';
  $('stu-edit-nickname').value = stu ? stu.nickname : '';
  $('student-edit-sheet').classList.remove('hidden');
  $('stu-edit-code').focus();
}

function closeStudentSheet() {
  $('student-edit-sheet').classList.add('hidden');
}

async function handleStudentEditSubmit(e) {
  e.preventDefault();
  const id = $('stu-edit-id').value;
  const payload = {
    id,
    class_id: $('stu-edit-class').value,
    student_code: $('stu-edit-code').value.trim(),
    seat_no: Number($('stu-edit-seat').value),
    full_name: $('stu-edit-fullname').value.trim(),
    nickname: $('stu-edit-nickname').value.trim()
  };
  const btn = $('stu-edit-submit-btn');
  const prev = btn.textContent;
  btn.disabled = true;
  btn.textContent = 'กำลังบันทึก…';
  try {
    const res = await apiCall(id ? 'update_student' : 'add_student', payload);
    if (!res.ok) return showGlobalError(res.error || 'บันทึกข้อมูลนักเรียนไม่สำเร็จ');
    closeStudentSheet();
    clearAppCache();
    state.selectedStudentClassId = payload.class_id;
    await loadBootstrap(true);
    showToast(id ? 'บันทึกการแก้ไขข้อมูลนักเรียนแล้ว' : 'เพิ่มนักเรียนใหม่เรียบร้อยแล้ว');
  } catch (err) {
    showGlobalError(err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = prev;
  }
}

async function handleSaveTerm(e) {
  e.preventDefault();
  const btn = $('save-term-btn');
  const prev = btn.textContent;
  btn.disabled = true;
  btn.textContent = 'กำลังบันทึก…';
  try {
    const res = await apiCall('save_term', {
      name: $('term-name').value.trim(),
      start_date: $('term-start').value,
      total_weeks: Number($('term-weeks').value || 20)
    });
    if (!res.ok) return showGlobalError(res.error || 'บันทึกภาคเรียนไม่สำเร็จ');
    clearAppCache();
    state.activeTerm = res.term;
    state.currentWeek = res.current_week;
    renderAllSettings();
    showToast(`บันทึกภาคเรียนแล้ว (สัปดาห์ที่ ${res.current_week})`);
  } catch (err) {
    showGlobalError(err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = prev;
  }
}

async function togglePilotClass(btn, classId, nextActive) {
  if (btn.disabled) return;
  btn.disabled = true;
  try {
    const res = await apiCall('toggle_pilot_class', { class_id: classId, is_pilot_active: nextActive });
    if (!res.ok) return showToast(res.error || 'อัปเดตไม่สำเร็จ');
    clearAppCache();
    state.classes = res.classes;
    renderAllSettings();
    showToast('อัปเดตสถานะห้องเรียนแล้ว');
  } catch (err) {
    showToast(err.message);
    btn.disabled = false;
  }
}

function parseImportText(rawText) {
  const existingCodes = new Set(state.students.map((s) => String(s.student_code).trim()));
  const seen = new Set();
  const rows = [];
  String(rawText || '').split(/\r?\n/).forEach((line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    const parts = trimmed.includes('\t') ? trimmed.split('\t').map((p) => p.trim()) : trimmed.split(',').map((p) => p.trim());
    if (parts.length < 3) return;
    const student_code = parts[0];
    const seat_no = Number(parts[1]);
    const full_name = parts[2];
    const nickname = parts[3] || full_name.replace(/^(เด็กชาย|เด็กหญิง|ด\.ช\.|ด\.ญ\.)\s*/i, '').split(' ')[0];
    if (isNaN(seat_no) || seat_no <= 0) return;
    const isDuplicate = existingCodes.has(student_code) || seen.has(student_code);
    seen.add(student_code);
    rows.push({ student_code, seat_no, full_name, nickname, isDuplicate });
  });
  return rows;
}

function handlePreviewImport() {
  const rows = parseImportText($('import-textarea').value);
  state.parsedImportRows = rows;
  const area = $('import-preview-area');
  const confirmBtn = $('confirm-import-btn');
  if (rows.length === 0) {
    area.innerHTML = `<div class="alert alert-warn">ไม่พบข้อมูลที่ถูกต้องตามรูปแบบ กรุณาตรวจสอบอีกครั้ง</div>`;
    area.classList.remove('hidden');
    confirmBtn.classList.add('hidden');
    return;
  }
  const validRows = rows.filter((r) => !r.isDuplicate);
  const dupCount = rows.length - validRows.length;
  area.innerHTML = `
    <div class="alert ${dupCount > 0 ? 'alert-warn' : 'alert-ok'}">
      พบทั้งหมด <strong>${rows.length}</strong> คน (พร้อมนำเข้า <strong>${validRows.length}</strong> คน${dupCount > 0 ? `, รหัสซ้ำ ${dupCount} คน` : ''})
    </div>
    <div class="table-wrap" style="max-height:220px; overflow-y:auto;">
      <table class="data-table">
        <thead><tr><th>เลขที่</th><th>รหัส</th><th>ชื่อ-นามสกุล</th><th>ชื่อเล่น</th><th>สถานะ</th></tr></thead>
        <tbody>
          ${rows.map((r) => `
            <tr>
              <td class="tabular">${escapeHtml(r.seat_no)}</td>
              <td class="tabular">${escapeHtml(r.student_code)}</td>
              <td>${escapeHtml(r.full_name)}</td>
              <td>${escapeHtml(r.nickname)}</td>
              <td>${r.isDuplicate ? '<span style="color:var(--st-inc-fg); font-weight:600;">รหัสซ้ำ</span>' : '<span style="color:var(--st-done-fg); font-weight:600;">พร้อมนำเข้า</span>'}</td>
            </tr>`).join('')}
        </tbody>
      </table>
    </div>`;
  area.classList.remove('hidden');
  if (validRows.length > 0) {
    confirmBtn.textContent = `ยืนยันนำเข้า ${validRows.length} คน`;
    confirmBtn.classList.remove('hidden');
  } else {
    confirmBtn.classList.add('hidden');
  }
}

async function handleConfirmImport() {
  const validRows = state.parsedImportRows.filter((r) => !r.isDuplicate);
  if (validRows.length === 0) return;
  const btn = $('confirm-import-btn');
  const prev = btn.textContent;
  const classId = $('import-class-select').value;
  btn.disabled = true;
  btn.textContent = 'กำลังบันทึก…';
  try {
    const res = await apiCall('import_students', { class_id: classId, students: validRows });
    if (!res.ok) return showGlobalError(res.error || 'นำเข้าไม่สำเร็จ');
    $('import-textarea').value = '';
    $('import-preview-area').classList.add('hidden');
    btn.classList.add('hidden');
    clearAppCache();
    state.selectedStudentClassId = classId;
    await loadBootstrap(true);
    showToast(`นำเข้าสำเร็จ ${res.imported_count} คนแล้ว`);
  } catch (err) {
    showGlobalError(err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = prev;
  }
}

async function switchTab(tabName, skipFlush = false) {
  if (!skipFlush && state.activeTab === 'daily' && tabName !== 'daily') {
    if (!(await dailyCtrl.flushPendingSave())) return;
  }
  state.activeTab = tabName;
  try { if (VALID_TABS.has(tabName)) localStorage.setItem(LAST_TAB_KEY, tabName); } catch (_) { /* ignore */ }
  document.querySelectorAll('.tab-panel').forEach((sec) => sec.classList.add('hidden'));
  document.querySelectorAll('[data-tab]').forEach((btn) => btn.classList.toggle('active', btn.dataset.tab === tabName));
  const target = $(`tab-${tabName}`);
  if (target) target.classList.remove('hidden');

  if (tabName === 'daily') dailyCtrl.refresh();
  else if (tabName === 'exams') examsCtrl.refresh();
  else if (tabName === 'reports') reportsCtrl.refresh();
}

function init() {
  try {
    const sub = $('login-school-sub');
    if (sub) sub.textContent = `${CONFIG.SCHOOL_NAME} · ${CONFIG.SUBJECT_NAME}`;
    const railSchool = $('rail-school-name');
    if (railSchool) railSchool.textContent = CONFIG.SCHOOL_NAME;

    on('login-form', 'submit', handleLoginSubmit);
    on('sync-btn', 'click', handleManualSync);
    on('rail-sync-btn', 'click', handleManualSync);
    on('expand-sync-btn', 'click', handleManualSync);
    on('logout-btn', 'click', handleLogout);
    on('rail-logout-btn', 'click', handleLogout);
    on('rail-collapse-btn', 'click', () => applyRailCollapsed(true));
    on('rail-expand-btn', 'click', () => applyRailCollapsed(false));
    if (localStorage.getItem(RAIL_STORAGE_KEY) === '1') applyRailCollapsed(true);

    if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
      navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' }).catch(() => {});
    }
    on('term-form', 'submit', handleSaveTerm);
    on('preview-import-btn', 'click', handlePreviewImport);
    on('confirm-import-btn', 'click', handleConfirmImport);
    on('add-single-stu-btn', 'click', () => openStudentSheet(null));
    on('close-stu-sheet-btn', 'click', closeStudentSheet);
    on('student-edit-sheet', 'click', (e) => { if (e.target === $('student-edit-sheet')) closeStudentSheet(); });
    document.addEventListener('keydown', (e) => {
      const sheet = $('student-edit-sheet');
      if (e.key === 'Escape' && sheet && !sheet.classList.contains('hidden')) closeStudentSheet();
    });
    on('student-edit-form', 'submit', handleStudentEditSubmit);

    dailyCtrl.bindEvents();
    examsCtrl.bindEvents();
    reportsCtrl.bindEvents();

    document.querySelectorAll('[data-tab]').forEach((btn) => {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    });
    window.addEventListener('mp:unauthorized', () => {
      showLoginView();
      showToast('เซสชันหมดอายุ กรุณาเข้าสู่ระบบใหม่');
    });
    const updateQueuePill = (count) => {
      const pill = $('sync-queue-pill');
      if (!pill) return;
      pill.textContent = `รอซิงก์ ${count}`;
      pill.classList.toggle('hidden', count <= 0);
    };
    updateQueuePill(getPendingSyncCount());
    window.addEventListener('mf:queue-changed', (e) => {
      updateQueuePill((e && e.detail && typeof e.detail.count === 'number') ? e.detail.count : getPendingSyncCount());
    });
    const tryDrainQueue = () => {
      if (!getToken() || getPendingSyncCount() === 0) return;
      flushSyncQueue(apiCall).then((r) => {
        if (r && r.sent > 0) {
          clearCacheByPrefix('ex_');
          clearCacheByPrefix('rep_');
          showToast(`ซิงก์รายการที่ค้างไว้ ${r.sent} รายการสำเร็จแล้ว`);
        }
      }).catch(() => {});
    };
    window.addEventListener('online', tryDrainQueue);
    window.addEventListener('beforeunload', (e) => {
      if (getPendingSyncCount() > 0) {
        e.preventDefault();
        e.returnValue = '';
      }
    });
    const backupBtn = $('backup-term-btn');
    if (backupBtn) backupBtn.addEventListener('click', async () => {
      backupBtn.disabled = true;
      backupBtn.textContent = 'กำลังดึงข้อมูล…';
      try {
        let snapshot;
        let label = 'ข้อมูลในเครื่อง';
        try {
          const cloud = await apiCall('export_full_backup', {});
          if (cloud && cloud.ok && cloud.sheets) {
            snapshot = {
              exported_at: cloud.exported_at || new Date().toISOString(),
              source: 'google_sheets',
              sheets: cloud.sheets,
              pending_queue: []
            };
            label = 'ข้อมูลสดทั้ง 9 ตารางจาก Google Sheets';
          }
        } catch (_) { /* fall back to local snapshot below */ }
        if (!snapshot) {
          snapshot = {
            exported_at: new Date().toISOString(),
            source: 'local_cache',
            term: state.activeTerm || null,
            classes: state.classes || [],
            students: state.students || [],
            configs: {},
            trails: {},
            pending_queue: []
          };
          Object.keys(localStorage).forEach((k) => {
            if (k.startsWith('mf_answer_cfg_v1_')) {
              try { snapshot.configs[k.slice(17)] = JSON.parse(localStorage.getItem(k)); } catch (_) {}
            } else if (k.startsWith('mf_grading_trail_v1_')) {
              try { snapshot.trails[k.slice(20)] = JSON.parse(localStorage.getItem(k)); } catch (_) {}
            }
          });
        }
        try {
          const rawQ = localStorage.getItem('mf_sync_queue_v1');
          if (rawQ) snapshot.pending_queue = JSON.parse(rawQ);
        } catch (_) {}
        const blob = new Blob([JSON.stringify(snapshot, null, 2)], { type: 'application/json;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `MathFlow_Backup_${localTodayIso()}.json`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
        showToast(`ดาวน์โหลดสำรอง (${label}) เรียบร้อยแล้ว`);
      } catch (err) {
        showToast(`สำรองข้อมูลไม่สำเร็จ: ${err.message || err}`);
      } finally {
        backupBtn.disabled = false;
        backupBtn.textContent = 'ดาวน์โหลด JSON สำรอง';
      }
    });
    const promoteBtn = $('promote-students-btn');
    if (promoteBtn) promoteBtn.addEventListener('click', async () => {
      const targetYear = String($('promote-year-input')?.value || '').trim();
      if (!/^25\d{2}$/.test(targetYear)) return showToast('กรุณาระบุปีการศึกษาใหม่เป็น พ.ศ. 4 หลัก');
      const ok = await confirmAction(
        `เลื่อนชั้นขึ้นปีการศึกษา ${targetYear}?`,
        'แนะนำให้กด "บันทึกสรุปปลายเทอม (Snapshot)" และ "ดาวน์โหลด JSON สำรอง" ก่อนเสมอ · ระบบกันกดเบิ้ลให้อัตโนมัติ และสามารถกด "ย้อนกลับ (Undo)" ได้หากผิดพลาด'
      );
      if (!ok) return;
      promoteBtn.disabled = true;
      promoteBtn.textContent = 'กำลังเลื่อนชั้น…';
      try {
        const res = await apiCall('promote_students', { target_year: targetYear });
        if (res && res.ok) {
          clearAppCache();
          showToast(`เลื่อนชั้นปี ${targetYear} สำเร็จ: เลื่อน ${res.promoted_count} คน · จบ ป.6 ${res.graduated_count} คน${res.skipped_already_promoted ? ` · ข้ามที่เลื่อนแล้ว ${res.skipped_already_promoted} คน` : ''}`);
          await loadBootstrap(true);
        } else {
          showToast((res && res.error) || 'เลื่อนชั้นไม่สำเร็จ');
        }
      } catch (err) {
        showToast(`เลื่อนชั้นไม่สำเร็จ: ${err.message || err}`);
      } finally {
        promoteBtn.disabled = false;
        promoteBtn.textContent = 'เลื่อนชั้นขึ้นปีใหม่';
      }
    });

    const undoPromoteBtn = $('undo-promote-btn');
    if (undoPromoteBtn) undoPromoteBtn.addEventListener('click', async () => {
      const targetYear = String($('promote-year-input')?.value || '').trim();
      if (!/^25\d{2}$/.test(targetYear)) return showToast('กรุณาระบุปีการศึกษาที่ต้องการย้อนกลับ');
      const ok = await confirmAction(`ย้อนกลับการเลื่อนชั้นปี ${targetYear}?`, 'ระบบจะคืนห้องเรียนและเลขที่เดิมของนักเรียนที่ถูกเลื่อนในปีนี้');
      if (!ok) return;
      undoPromoteBtn.disabled = true;
      try {
        const res = await apiCall('undo_last_promotion', { target_year: targetYear });
        if (res && res.ok) {
          clearAppCache();
          showToast(`ย้อนกลับการเลื่อนชั้นปี ${targetYear} สำเร็จ ${res.restored_count} คน`);
          await loadBootstrap(true);
        } else {
          showToast((res && res.error) || 'ไม่พบรายการให้ย้อนกลับ');
        }
      } catch (err) {
        showToast(`ย้อนกลับไม่สำเร็จ: ${err.message || err}`);
      } finally {
        undoPromoteBtn.disabled = false;
      }
    });

    window.addEventListener('mf:sync-error', (e) => {
      showToast(`ซิงก์ข้อมูลไม่สำเร็จ: ${(e && e.detail) || 'กรุณาตรวจสอบอินเทอร์เน็ต'}`);
    });
    if (getToken()) tryDrainQueue();

    // Smart cross-device auto-sync (visibilitychange, focus, and 30s active-tab poll)
    let lastAutoSyncAt = 0;
    const autoSyncIfSafe = () => {
      if (!getToken() || document.visibilityState !== 'visible') return;
      const now = Date.now();
      if (now - lastAutoSyncAt < 5000) return;
      const activeTag = document.activeElement ? document.activeElement.tagName : '';
      if (activeTag === 'INPUT' || activeTag === 'TEXTAREA' || activeTag === 'SELECT') return;
      const rgSheet = $('rapid-grader-sheet');
      const neSheet = $('new-exam-sheet');
      const stSheet = $('student-edit-sheet');
      if ((rgSheet && !rgSheet.classList.contains('hidden')) ||
          (neSheet && !neSheet.classList.contains('hidden')) ||
          (stSheet && !stSheet.classList.contains('hidden'))) return;
      lastAutoSyncAt = now;
      if (state.activeTab === 'exams' && state.activeTerm) {
        if (examsCtrl.hasUnsavedEdits && examsCtrl.hasUnsavedEdits()) return;
        examsCtrl.refresh();
      } else if (state.activeTab === 'daily' && state.activeTerm) {
        dailyCtrl.refresh();
      }
    };
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') autoSyncIfSafe();
    });
    window.addEventListener('focus', autoSyncIfSafe);
    setInterval(autoSyncIfSafe, 12000);

    if (getToken()) {
      showAppShell();
      loadBootstrap();
    } else {
      showLoginView();
    }
  } catch (err) {
    showGlobalError(`ระบบเริ่มต้นไม่สมบูรณ์ กรุณารีเฟรชหน้าเว็บ (${err && err.message ? err.message : err})`);
  }
}

init();
