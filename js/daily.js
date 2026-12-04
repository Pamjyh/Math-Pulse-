// ============================================================================
// MathPulse ป.4-6 — v2.10 Daily Quick-Tap Grid (Default: รอตรวจ + ปุ่มเช็กส่งครบทุกคน)
// ============================================================================
import { apiCall, getCachedData, setCachedData, clearCacheByPrefix } from './api.js?v=2.11';

const STATUS_CYCLE = ['pending', 'done', 'incomplete', 'missing', 'absent'];
const STATUS_META = {
  pending:    { icon: '⏳', label: 'รอตรวจ',  cls: 'st-wait' },
  done:       { icon: '✓',  label: 'ส่งแล้ว', cls: 'st-done' },
  incomplete: { icon: '!',  label: 'ไม่ครบ',  cls: 'st-inc' },
  missing:    { icon: '✕',  label: 'ไม่ส่ง',  cls: 'st-miss' },
  absent:     { icon: '–',  label: 'ลา/ขาด',  cls: 'st-abs' }
};
const TAG_CYCLE = ['', 'needs_foundation', 'needs_guidance', 'improved'];
const TAG_LABEL = { '': '', needs_foundation: 'ซ่อมพื้นฐาน', needs_guidance: 'ครูไกด์', improved: 'ดีขึ้น' };

export function createDailyController({ state, $, on, escapeHtml, localTodayIso, showToast, showGlobalError, confirmAction }) {
  const daily = { classId: '', assignments: [], submissionsByAsg: {}, currentAsgId: '', draftMap: {}, tagMode: false, isDirty: false, saving: false, loadSeq: 0 };

  function getActiveClasses() {
    const active = state.classes.filter((c) => String(c.is_pilot_active) === 'true' || c.is_pilot_active === true);
    return active.length > 0 ? active : state.classes;
  }
  function getClassStudents(classId) { return state.students.filter((s) => s.class_id === classId).sort((a, b) => Number(a.seat_no) - Number(b.seat_no)); }
  function ensureClassSelected() {
    const list = getActiveClasses();
    if (!daily.classId || !list.some((c) => c.id === daily.classId)) daily.classId = list.length > 0 ? list[0].id : '';
  }

  function initDraftForAssignment(asgId) {
    const students = getClassStudents(daily.classId), subByStu = {};
    (daily.submissionsByAsg[asgId] || []).forEach((s) => { subByStu[s.student_id] = s; });
    daily.draftMap = {};
    students.forEach((st) => {
      const ex = subByStu[st.id];
      daily.draftMap[st.id] = { status: ex ? ex.status : 'pending', quick_tag: ex ? (ex.quick_tag || '') : '', note: ex ? (ex.note || '') : '' };
    });
    daily.isDirty = false;
  }

  async function guardUnsaved() {
    if (!daily.isDirty) return true;
    return confirmAction('ยังไม่ได้บันทึกเช็กงาน', 'มีการเปลี่ยนสถานะนักเรียนที่ยังไม่ได้กด "บันทึกเช็กงาน" ต้องการละทิ้งการแก้ไขนี้หรือไม่?');
  }

  function applyAssignmentsResponse(res) {
    daily.assignments = res.assignments || [];
    daily.submissionsByAsg = {};
    (res.submissions || []).forEach((s) => {
      if (!daily.submissionsByAsg[s.assignment_id]) daily.submissionsByAsg[s.assignment_id] = [];
      daily.submissionsByAsg[s.assignment_id].push(s);
    });
    if (daily.assignments.length > 0) {
      if (!daily.assignments.some((a) => a.id === daily.currentAsgId)) daily.currentAsgId = daily.assignments[0].id;
      initDraftForAssignment(daily.currentAsgId);
    } else { daily.currentAsgId = ''; daily.draftMap = {}; daily.isDirty = false; }
    renderDailyWorkspace();
  }

  async function loadClassAssignments() {
    ensureClassSelected();
    renderClassPills();
    if (!state.activeTerm) { $('daily-content').innerHTML = `<div class="empty-state">ยังไม่ได้ตั้งค่าภาคเรียน กรุณาไปที่แท็บ <strong>ตั้งค่า</strong> ก่อนครับ</div>`; $('daily-save-bar').classList.add('hidden'); return; }
    if (!daily.classId) { $('daily-content').innerHTML = `<div class="empty-state">ยังไม่มีห้องเรียนที่เปิดใช้งาน</div>`; $('daily-save-bar').classList.add('hidden'); return; }

    const seq = ++daily.loadSeq, cacheKey = `asg_${state.activeTerm.id}_${daily.classId}`, cached = getCachedData(cacheKey);
    const prevSig = cached ? JSON.stringify({ a: cached.assignments, s: cached.submissions }) : '';
    if (cached) applyAssignmentsResponse(cached);
    else $('daily-content').innerHTML = `<div class="skeleton" style="min-height:180px;"></div>`;

    try {
      const res = await apiCall('get_assignments', { term_id: state.activeTerm.id, class_id: daily.classId });
      if (seq !== daily.loadSeq) return;
      if (!res.ok) return showGlobalError(res.error || 'โหลดรายการงานไม่สำเร็จ');
      setCachedData(cacheKey, res);
      const nextSig = JSON.stringify({ a: res.assignments, s: res.submissions });
      // ข้ามการวาดซ้ำถ้าข้อมูลตรงกับ Cache เพื่อกันหน้าจอกระพริบ
      if (!daily.isDirty && (!cached || prevSig !== nextSig)) applyAssignmentsResponse(res);
    } catch (err) {
      if (seq !== daily.loadSeq) return;
      if (!cached) {
        showGlobalError(err.message);
        $('daily-content').innerHTML = `<div class="empty-state">โหลดข้อมูลไม่สำเร็จ <br/><button type="button" class="btn btn-secondary btn-sm" style="margin-top:10px;" id="daily-retry-btn">ลองใหม่</button></div>`;
        const rb = $('daily-retry-btn'); if (rb) rb.addEventListener('click', loadClassAssignments);
      }
    }
  }

  function renderClassPills() {
    const pills = $('daily-class-pills'), list = getActiveClasses();
    pills.innerHTML = list.map((c) => `<button type="button" class="pill-btn ${c.id === daily.classId ? 'active' : ''} tabular" data-daily-class="${escapeHtml(c.id)}">${escapeHtml(c.room_name)} (${getClassStudents(c.id).length})</button>`).join('');
    pills.querySelectorAll('[data-daily-class]').forEach((btn) => btn.addEventListener('click', async () => {
      const nextId = btn.dataset.dailyClass;
      if (nextId === daily.classId || !(await guardUnsaved())) return;
      daily.classId = nextId; daily.currentAsgId = ''; loadClassAssignments();
    }));
  }

  function renderDailyWorkspace() {
    const container = $('daily-content'), students = getClassStudents(daily.classId);
    if (students.length === 0) { container.innerHTML = `<div class="empty-state">ยังไม่มีรายชื่อนักเรียนในห้องนี้</div>`; $('daily-save-bar').classList.add('hidden'); return; }
    if (daily.assignments.length === 0) {
      container.innerHTML = `<div class="empty-state"><p style="margin:0 0 12px;">ยังไม่มีงานในห้องหรือการบ้านของห้องนี้</p><button type="button" class="btn btn-primary" id="empty-new-asg-btn">+ สร้างงาน/การบ้านชิ้นแรก</button></div>`;
      $('daily-save-bar').classList.add('hidden');
      const nb = $('empty-new-asg-btn'); if (nb) nb.addEventListener('click', openNewAssignmentSheet);
      return;
    }

    const currentAsg = daily.assignments.find((a) => a.id === daily.currentAsgId) || daily.assignments[0];
    daily.currentAsgId = currentAsg.id;

    container.innerHTML = `
      <div class="card" style="padding:12px 14px;">
        <div class="form-group" style="margin-bottom:10px;">
          <label class="form-label" for="daily-asg-select">เลือกชิ้นงานที่ต้องการเช็ก</label>
          <select id="daily-asg-select" class="form-select">${daily.assignments.map((a) => `<option value="${escapeHtml(a.id)}" ${a.id === currentAsg.id ? 'selected' : ''}>[ส.${escapeHtml(a.week_number)} · ${a.type === 'homework' ? 'การบ้าน' : 'งานในห้อง'}] ${escapeHtml(a.title)} (${escapeHtml(a.assigned_date)})</option>`).join('')}</select>
        </div>
        <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap;">
          <div style="display:flex; gap:8px; flex-wrap:wrap;">
            <button type="button" id="mark-all-done-btn" class="btn btn-secondary btn-sm">เช็กส่งครบทุกคน ✓</button>
            <button type="button" id="toggle-tag-mode-btn" class="btn btn-sm ${daily.tagMode ? 'btn-primary' : 'btn-secondary'}">${daily.tagMode ? 'โหมดติดแท็ก: เปิดอยู่' : 'ติดแท็กซ่อมพื้นฐาน'}</button>
          </div>
          <button type="button" id="delete-asg-btn" class="btn btn-danger btn-sm">ลบชิ้นงาน</button>
        </div>
      </div>
      <p id="daily-mode-hint" class="muted" style="margin:0 0 8px; font-size:0.83rem;">${daily.tagMode ? 'แตะชื่อนักเรียนเพื่อวนแท็ก: ไม่มี → ซ่อมพื้นฐาน → ครูไกด์ → ดีขึ้น' : 'ค่าเริ่มต้น = รอตรวจ (⏳) แตะชื่อเพื่อเช็กส่ง หรือกด "เช็กส่งครบทุกคน ✓" แล้วค่อยแตะแก้คนค้าง'}</p>
      <div id="student-tap-grid" class="tap-grid"></div>`;

    $('daily-asg-select').addEventListener('change', async (e) => {
      if (!(await guardUnsaved())) { e.target.value = daily.currentAsgId; return; }
      daily.currentAsgId = e.target.value; initDraftForAssignment(daily.currentAsgId); renderStudentGrid(); updateSaveBar();
    });
    $('mark-all-done-btn').addEventListener('click', () => {
      let changed = 0;
      students.forEach((st) => {
        const entry = daily.draftMap[st.id] || { status: 'pending', quick_tag: '', note: '' };
        if (entry.status === 'pending') {
          entry.status = 'done';
          daily.draftMap[st.id] = entry;
          changed++;
        }
      });
      if (changed === 0) return showToast('ไม่มีรายการที่รอตรวจแล้ว');
      daily.isDirty = true;
      renderStudentGrid();
      updateSaveBar();
      showToast(`ตั้งสถานะส่งแล้ว ${changed} คน (อย่าลืมกดบันทึกเช็กงาน)`);
    });
    $('toggle-tag-mode-btn').addEventListener('click', () => {
      daily.tagMode = !daily.tagMode;
      const btn = $('toggle-tag-mode-btn');
      btn.className = `btn btn-sm ${daily.tagMode ? 'btn-primary' : 'btn-secondary'}`;
      btn.textContent = daily.tagMode ? 'โหมดติดแท็ก: เปิดอยู่' : 'ติดแท็กซ่อมพื้นฐาน';
      $('daily-mode-hint').textContent = daily.tagMode ? 'แตะชื่อนักเรียนเพื่อวนแท็ก: ไม่มี → ซ่อมพื้นฐาน → ครูไกด์ → ดีขึ้น' : 'ค่าเริ่มต้น = รอตรวจ (⏳) แตะชื่อเพื่อเช็กส่ง หรือกด "เช็กส่งครบทุกคน ✓" แล้วค่อยแตะแก้คนค้าง';
    });
    $('delete-asg-btn').addEventListener('click', async () => {
      if (!(await confirmAction('ลบชิ้นงานนี้?', `ต้องการลบ "${currentAsg.title}" และผลการเช็กงานทั้งหมดใช่หรือไม่?`))) return;
      try {
        const res = await apiCall('delete_assignment', { assignment_id: currentAsg.id });
        if (!res.ok) return showToast(res.error || 'ลบไม่สำเร็จ');
        clearCacheByPrefix('rep_'); // ล้างแคชรายงาน [F4]
        daily.currentAsgId = ''; daily.isDirty = false;
        showToast('ลบชิ้นงานเรียบร้อยแล้ว'); await loadClassAssignments();
      } catch (err) { showToast(err.message); }
    });

    renderStudentGrid(); updateSaveBar();
    if (state.activeTab === 'daily') $('daily-save-bar').classList.remove('hidden');
    else $('daily-save-bar').classList.add('hidden');
  }

  function updateSingleTile(btn, st, entry) {
    const meta = STATUS_META[entry.status] || STATUS_META.pending, tagTxt = TAG_LABEL[entry.quick_tag || ''] || '';
    btn.className = `tap-tile ${meta.cls}`;
    btn.setAttribute('aria-label', `เลขที่ ${st.seat_no} ${st.nickname} สถานะ ${meta.label}${tagTxt ? ' แท็ก ' + tagTxt : ''}`);
    const iconEl = btn.querySelector('.tap-icon'); if (iconEl) iconEl.textContent = meta.icon;
    const footEl = btn.querySelector('.tap-foot');
    if (footEl) { footEl.className = tagTxt ? 'tap-tag tap-foot' : 'tap-sub tap-foot'; footEl.textContent = tagTxt || meta.label; }
  }

  function renderStudentGrid() {
    const grid = $('student-tap-grid'); if (!grid) return;
    const students = getClassStudents(daily.classId), stuMap = {}; students.forEach((s) => { stuMap[s.id] = s; });
    grid.innerHTML = students.map((st) => {
      const d = daily.draftMap[st.id] || { status: 'pending', quick_tag: '' }, meta = STATUS_META[d.status] || STATUS_META.pending, tagTxt = TAG_LABEL[d.quick_tag || ''] || '';
      return `<button type="button" class="tap-tile ${meta.cls}" data-tap-stu="${escapeHtml(st.id)}" aria-label="เลขที่ ${escapeHtml(st.seat_no)} ${escapeHtml(st.nickname)} สถานะ ${meta.label}"><div class="tap-tile-top"><span class="tap-seat tabular">${String(st.seat_no).padStart(2, '0')}</span><span class="tap-icon" aria-hidden="true">${meta.icon}</span></div><div class="tap-name">${escapeHtml(st.nickname)}</div><span class="${tagTxt ? 'tap-tag' : 'tap-sub'} tap-foot">${escapeHtml(tagTxt || meta.label)}</span></button>`;
    }).join('');
    grid.querySelectorAll('[data-tap-stu]').forEach((btn) => btn.addEventListener('click', () => {
      const stuId = btn.dataset.tapStu, st = stuMap[stuId]; if (!st) return;
      const entry = daily.draftMap[stuId] || { status: 'pending', quick_tag: '', note: '' };
      if (daily.tagMode) entry.quick_tag = TAG_CYCLE[(TAG_CYCLE.indexOf(entry.quick_tag || '') + 1) % TAG_CYCLE.length];
      else entry.status = STATUS_CYCLE[(STATUS_CYCLE.indexOf(entry.status || 'pending') + 1) % STATUS_CYCLE.length];
      daily.draftMap[stuId] = entry; daily.isDirty = true;
      updateSingleTile(btn, st, entry); updateSaveBar();
    }));
  }

  function updateSaveBar() {
    const students = getClassStudents(daily.classId), counts = { pending: 0, done: 0, incomplete: 0, missing: 0, absent: 0 };
    students.forEach((st) => { const k = (daily.draftMap[st.id] && daily.draftMap[st.id].status) || 'pending'; counts[k] = (counts[k] || 0) + 1; });
    $('daily-counts').innerHTML = `${counts.pending > 0 ? `<span class="cnt-pill st-wait tabular">⏳ ${counts.pending}</span>` : ''}<span class="cnt-pill st-done tabular">✓ ${counts.done}</span><span class="cnt-pill st-inc tabular">! ${counts.incomplete}</span><span class="cnt-pill st-miss tabular">✕ ${counts.missing}</span><span class="cnt-pill st-abs tabular">– ${counts.absent}</span>`;
    const saveBtn = $('daily-save-btn');
    if (!daily.saving) saveBtn.textContent = daily.isDirty ? `● บันทึกเช็กงาน (${students.length} คน)` : `บันทึกเช็กงาน (${students.length} คน)`;
  }

  async function saveCurrentSubmissions() {
    if (daily.saving || !daily.currentAsgId) return;
    const students = getClassStudents(daily.classId), currentAsg = daily.assignments.find((a) => a.id === daily.currentAsgId);
    if (!currentAsg) return;
    // ส่งเฉพาะรายการที่เช็กแล้ว ติดแท็ก หรือเคยบันทึกไว้ก่อนหน้า เพื่อไม่ให้ชีตเก็บแถว pending เปล่า [F3]
    const existingSet = new Set((daily.submissionsByAsg[currentAsg.id] || []).map((s) => s.student_id));
    const submissions = students
      .map((st) => {
        const d = daily.draftMap[st.id] || { status: 'pending', quick_tag: '', note: '' };
        return { student_id: st.id, status: d.status, quick_tag: d.quick_tag, note: d.note };
      })
      .filter((s) => s.status !== 'pending' || s.quick_tag || s.note || existingSet.has(s.student_id));
    if (submissions.length === 0) return showToast('ยังไม่มีรายการที่เช็ก (ทุกคนยังรอตรวจ)');
    const btn = $('daily-save-btn'); daily.saving = true; btn.disabled = true; btn.textContent = 'กำลังบันทึก...';
    try {
      const res = await apiCall('save_assignment_and_submissions', { assignment: { id: currentAsg.id, title: currentAsg.title, type: currentAsg.type, topic: currentAsg.topic, assigned_date: currentAsg.assigned_date }, submissions });
      if (!res.ok) return showGlobalError(res.error || 'บันทึกไม่สำเร็จ');
      daily.submissionsByAsg[currentAsg.id] = submissions.map((s) => Object.assign({ assignment_id: currentAsg.id }, s));
      daily.isDirty = false;
      setCachedData(`asg_${state.activeTerm.id}_${daily.classId}`, { ok: true, assignments: daily.assignments, submissions: Object.values(daily.submissionsByAsg).flat() });
      clearCacheByPrefix('rep_'); // ล้างแคชหน้ารายงานเพื่อให้แสดงข้อมูลสดทันที [F4]
      showToast(`บันทึกเช็กงาน ${submissions.length} รายการเรียบร้อยแล้ว ✓`);
    } catch (err) { showGlobalError(err.message); }
    finally { daily.saving = false; btn.disabled = false; updateSaveBar(); }
  }

  function openNewAssignmentSheet() {
    if (!state.activeTerm) return showToast('กรุณาตั้งค่าภาคเรียนในแท็บตั้งค่าก่อน');
    $('new-asg-date').value = localTodayIso(); $('new-asg-title').value = ''; $('new-asg-topic').value = ''; $('new-asg-type').value = 'classwork';
    $('new-asg-sheet').classList.remove('hidden'); $('new-asg-title').focus();
  }
  function closeNewAssignmentSheet() { $('new-asg-sheet').classList.add('hidden'); }

  async function handleCreateAssignmentSubmit(e) {
    e.preventDefault();
    const title = $('new-asg-title').value.trim(); if (!title) return;
    const btn = $('create-asg-submit-btn'), prev = btn.textContent; btn.disabled = true; btn.textContent = 'กำลังสร้าง...';
    try {
      // สร้างงานใหม่โดยยังไม่เช็กใคร (สถานะเริ่มต้น = รอตรวจ) เพื่อไม่ให้รายงานผู้ปกครองขึ้นว่าส่งแล้วล่วงหน้า
      const res = await apiCall('save_assignment_and_submissions', { assignment: { class_id: daily.classId, title, type: $('new-asg-type').value, topic: $('new-asg-topic').value.trim(), assigned_date: $('new-asg-date').value }, submissions: [] });
      if (!res.ok) return showGlobalError(res.error || 'สร้างงานไม่สำเร็จ');
      clearCacheByPrefix('rep_'); // ล้างแคชรายงาน [F4]
      daily.currentAsgId = res.assignment_id; daily.isDirty = false;
      closeNewAssignmentSheet(); showToast('สร้างชิ้นงานใหม่แล้ว (สถานะเริ่มต้น: รอตรวจ) ✓');
      await loadClassAssignments();
    } catch (err) { showGlobalError(err.message); }
    finally { btn.disabled = false; btn.textContent = prev; }
  }

  function bindEvents() {
    on('new-asg-btn', 'click', openNewAssignmentSheet);
    on('close-asg-sheet-btn', 'click', closeNewAssignmentSheet);
    on('new-asg-sheet', 'click', (e) => { if (e.target === $('new-asg-sheet')) closeNewAssignmentSheet(); });
    document.addEventListener('keydown', (e) => { const s = $('new-asg-sheet'); if (e.key === 'Escape' && s && !s.classList.contains('hidden')) closeNewAssignmentSheet(); });
    on('new-asg-form', 'submit', handleCreateAssignmentSubmit);
    on('daily-save-btn', 'click', saveCurrentSubmissions);
  }

  return { bindEvents, refresh: loadClassAssignments, guardUnsaved };
}
