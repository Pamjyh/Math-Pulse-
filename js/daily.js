// ============================================================================
// MathPulse ป.4-6 — Stage 3 (Fixed F1–F3, F5): Daily Quick-Tap Grid
// ============================================================================
import { apiCall } from './api.js';

const STATUS_CYCLE = ['done', 'incomplete', 'missing', 'absent'];
const STATUS_META = {
  done:       { icon: '✓', label: 'ส่งแล้ว', cls: 'st-done' },
  incomplete: { icon: '!', label: 'ไม่ครบ',  cls: 'st-inc' },
  missing:    { icon: '✕', label: 'ไม่ส่ง',  cls: 'st-miss' },
  absent:     { icon: '–', label: 'ลา/ขาด',  cls: 'st-abs' }
};

const TAG_CYCLE = ['', 'needs_foundation', 'needs_guidance', 'improved'];
const TAG_LABEL = {
  '': '',
  needs_foundation: 'ซ่อมพื้นฐาน',
  needs_guidance: 'ครูไกด์',
  improved: 'ดีขึ้น'
};

export function createDailyController({ state, $, escapeHtml, localTodayIso, showToast, showGlobalError, confirmAction }) {
  const daily = {
    classId: '',
    assignments: [],
    submissionsByAsg: {},
    currentAsgId: '',
    draftMap: {},
    tagMode: false,
    isDirty: false, // ติดตามสถานะการแก้ไขที่ยังไม่บันทึก [F3]
    saving: false
  };

  function getActiveClasses() {
    const active = state.classes.filter((c) => String(c.is_pilot_active) === 'true' || c.is_pilot_active === true);
    return active.length > 0 ? active : state.classes;
  }

  function getClassStudents(classId) {
    return state.students
      .filter((s) => s.class_id === classId)
      .sort((a, b) => Number(a.seat_no) - Number(b.seat_no));
  }

  function ensureClassSelected() {
    const list = getActiveClasses();
    if (!daily.classId || !list.some((c) => c.id === daily.classId)) {
      daily.classId = list.length > 0 ? list[0].id : '';
    }
  }

  function initDraftForAssignment(asgId) {
    const students = getClassStudents(daily.classId);
    const existingList = daily.submissionsByAsg[asgId] || [];
    const subByStu = {};
    existingList.forEach((s) => { subByStu[s.student_id] = s; });

    daily.draftMap = {};
    students.forEach((st) => {
      const ex = subByStu[st.id];
      daily.draftMap[st.id] = {
        status: ex ? ex.status : 'done',
        quick_tag: ex ? (ex.quick_tag || '') : '',
        note: ex ? (ex.note || '') : ''
      };
    });
    daily.isDirty = false;
  }

  async function guardUnsaved() {
    if (!daily.isDirty) return true;
    return confirmAction(
      'ยังไม่ได้บันทึกเช็กงาน',
      'มีการเปลี่ยนสถานะนักเรียนที่ยังไม่ได้กด "บันทึกเช็กงาน" ต้องการละทิ้งการแก้ไขนี้หรือไม่?'
    );
  }

  async function loadClassAssignments() {
    ensureClassSelected();
    renderClassPills();

    if (!state.activeTerm) {
      $('daily-content').innerHTML = `<div class="empty-state">ยังไม่ได้ตั้งค่าภาคเรียน กรุณาไปที่แท็บ <strong>ตั้งค่า</strong> เพื่อตั้งวันเริ่มภาคเรียนก่อนครับ</div>`;
      $('daily-save-bar').classList.add('hidden');
      return;
    }
    if (!daily.classId) {
      $('daily-content').innerHTML = `<div class="empty-state">ยังไม่มีห้องเรียนที่เปิดใช้งาน</div>`;
      $('daily-save-bar').classList.add('hidden');
      return;
    }

    $('daily-content').innerHTML = `<div class="skeleton" style="min-height:180px;"></div>`;
    try {
      const res = await apiCall('get_assignments', { term_id: state.activeTerm.id, class_id: daily.classId });
      if (!res.ok) {
        showGlobalError(res.error || 'โหลดรายการงานไม่สำเร็จ');
        return;
      }
      daily.assignments = res.assignments || [];
      daily.submissionsByAsg = {};
      (res.submissions || []).forEach((s) => {
        if (!daily.submissionsByAsg[s.assignment_id]) daily.submissionsByAsg[s.assignment_id] = [];
        daily.submissionsByAsg[s.assignment_id].push(s);
      });

      if (daily.assignments.length > 0) {
        if (!daily.assignments.some((a) => a.id === daily.currentAsgId)) {
          daily.currentAsgId = daily.assignments[0].id;
        }
        initDraftForAssignment(daily.currentAsgId);
      } else {
        daily.currentAsgId = '';
        daily.draftMap = {};
        daily.isDirty = false;
      }
      renderDailyWorkspace();
    } catch (err) {
      showGlobalError(err.message);
      $('daily-content').innerHTML = `<div class="empty-state">โหลดข้อมูลไม่สำเร็จ <br/><button type="button" class="btn btn-secondary btn-sm" style="margin-top:10px;" id="daily-retry-btn">ลองใหม่</button></div>`;
      const rb = $('daily-retry-btn');
      if (rb) rb.addEventListener('click', loadClassAssignments);
    }
  }

  function renderClassPills() {
    const pills = $('daily-class-pills');
    const list = getActiveClasses();
    pills.innerHTML = list.map((c) => {
      const count = getClassStudents(c.id).length;
      const isSel = c.id === daily.classId;
      return `<button type="button" class="pill-btn ${isSel ? 'active' : ''} tabular" data-daily-class="${escapeHtml(c.id)}">${escapeHtml(c.room_name)} (${count})</button>`;
    }).join('');

    pills.querySelectorAll('[data-daily-class]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const nextId = btn.dataset.dailyClass;
        if (nextId === daily.classId) return;
        if (!(await guardUnsaved())) return; // เตือนก่อนสลับห้องเมื่อยังไม่บันทึก [F3]
        daily.classId = nextId;
        daily.currentAsgId = '';
        loadClassAssignments();
      });
    });
  }

  function renderDailyWorkspace() {
    const container = $('daily-content');
    const students = getClassStudents(daily.classId);

    if (students.length === 0) {
      container.innerHTML = `<div class="empty-state">ยังไม่มีรายชื่อนักเรียนในห้องนี้<br/>ไปที่แท็บ <strong>ตั้งค่า</strong> เพื่อนำเข้ารายชื่อก่อนครับ</div>`;
      $('daily-save-bar').classList.add('hidden');
      return;
    }

    if (daily.assignments.length === 0) {
      container.innerHTML = `
        <div class="empty-state">
          <p style="margin:0 0 12px;">ยังไม่มีงานในห้องหรือการบ้านของห้องนี้</p>
          <button type="button" class="btn btn-primary" id="empty-new-asg-btn">+ สร้างงาน/การบ้านชิ้นแรก</button>
        </div>
      `;
      $('daily-save-bar').classList.add('hidden');
      const nb = $('empty-new-asg-btn');
      if (nb) nb.addEventListener('click', openNewAssignmentSheet);
      return;
    }

    const currentAsg = daily.assignments.find((a) => a.id === daily.currentAsgId) || daily.assignments[0];
    daily.currentAsgId = currentAsg.id;

    container.innerHTML = `
      <div class="card" style="padding:12px 14px;">
        <div class="form-group" style="margin-bottom:10px;">
          <label class="form-label" for="daily-asg-select">เลือกชิ้นงานที่ต้องการเช็ก</label>
          <select id="daily-asg-select" class="form-select">
            ${daily.assignments.map((a) => `
              <option value="${escapeHtml(a.id)}" ${a.id === currentAsg.id ? 'selected' : ''}>
                [ส.${escapeHtml(a.week_number)} · ${a.type === 'homework' ? 'การบ้าน' : 'งานในห้อง'}] ${escapeHtml(a.title)} (${escapeHtml(a.assigned_date)})
              </option>
            `).join('')}
          </select>
        </div>
        <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap;">
          <button type="button" id="toggle-tag-mode-btn" class="btn btn-sm ${daily.tagMode ? 'btn-primary' : 'btn-secondary'}">
            ${daily.tagMode ? '🏷 โหมดติดแท็ก: เปิดอยู่ (แตะเด็กเพื่อติดแท็ก)' : '🏷 โหมดติดแท็กซ่อมพื้นฐาน'}
          </button>
          <button type="button" id="delete-asg-btn" class="btn btn-danger btn-sm" aria-label="ลบชิ้นงานนี้">ลบชิ้นงาน</button>
        </div>
      </div>

      <p id="daily-mode-hint" class="muted" style="margin:0 0 8px; font-size:0.84rem;">
        ${daily.tagMode
          ? 'แตะชื่อนักเรียนเพื่อวนแท็ก: ไม่มี → ซ่อมพื้นฐาน → ครูไกด์ → ดีขึ้น'
          : 'ค่าเริ่มต้นทุกคน = ส่งแล้ว (✓) แตะชื่อเฉพาะคนที่เปลี่ยนสถานะ: ✓ ส่งแล้ว → ! ไม่ครบ → ✕ ไม่ส่ง → – ลา'}
      </p>

      <div id="student-tap-grid" class="tap-grid"></div>
    `;

    $('daily-asg-select').addEventListener('change', async (e) => {
      const nextAsgId = e.target.value;
      if (!(await guardUnsaved())) {
        e.target.value = daily.currentAsgId;
        return;
      }
      daily.currentAsgId = nextAsgId;
      initDraftForAssignment(daily.currentAsgId);
      renderStudentGrid();
      updateSaveBar();
    });

    $('toggle-tag-mode-btn').addEventListener('click', () => {
      daily.tagMode = !daily.tagMode;
      const btn = $('toggle-tag-mode-btn');
      btn.className = `btn btn-sm ${daily.tagMode ? 'btn-primary' : 'btn-secondary'}`;
      btn.textContent = daily.tagMode ? '🏷 โหมดติดแท็ก: เปิดอยู่ (แตะเด็กเพื่อติดแท็ก)' : '🏷 โหมดติดแท็กซ่อมพื้นฐาน';
      $('daily-mode-hint').textContent = daily.tagMode
        ? 'แตะชื่อนักเรียนเพื่อวนแท็ก: ไม่มี → ซ่อมพื้นฐาน → ครูไกด์ → ดีขึ้น'
        : 'ค่าเริ่มต้นทุกคน = ส่งแล้ว (✓) แตะชื่อเฉพาะคนที่เปลี่ยนสถานะ: ✓ ส่งแล้ว → ! ไม่ครบ → ✕ ไม่ส่ง → – ลา';
    });

    $('delete-asg-btn').addEventListener('click', async () => {
      const ok = await confirmAction('ลบชิ้นงานนี้?', `ต้องการลบ "${currentAsg.title}" และผลการเช็กงานทั้งหมดของชิ้นนี้ใช่หรือไม่?`);
      if (!ok) return;
      try {
        const res = await apiCall('delete_assignment', { assignment_id: currentAsg.id });
        if (!res.ok) return showToast(res.error || 'ลบไม่สำเร็จ');
        daily.currentAsgId = '';
        daily.isDirty = false;
        showToast('ลบชิ้นงานเรียบร้อยแล้ว');
        await loadClassAssignments();
      } catch (err) {
        showToast(err.message);
      }
    });

    renderStudentGrid();
    updateSaveBar();
    $('daily-save-bar').classList.remove('hidden');
  }

  // อัปเดตเฉพาะปุ่มที่ถูกแตะแบบ In-place ไม่ทำลาย DOM ทั้ง 33 ปุ่ม [F2]
  function updateSingleTile(btn, st, entry) {
    const meta = STATUS_META[entry.status] || STATUS_META.done;
    const tagTxt = TAG_LABEL[entry.quick_tag || ''] || '';
    btn.className = `tap-tile ${meta.cls}`;
    btn.setAttribute('aria-label', `เลขที่ ${st.seat_no} ${st.nickname} สถานะ ${meta.label}${tagTxt ? ' แท็ก ' + tagTxt : ''}`);
    const iconEl = btn.querySelector('.tap-icon');
    if (iconEl) iconEl.textContent = meta.icon;
    const footEl = btn.querySelector('.tap-foot');
    if (footEl) {
      footEl.className = tagTxt ? 'tap-tag tap-foot' : 'tap-sub tap-foot';
      footEl.textContent = tagTxt || meta.label;
    }
  }

  function renderStudentGrid() {
    const grid = $('student-tap-grid');
    if (!grid) return;
    const students = getClassStudents(daily.classId);
    const stuMap = {};
    students.forEach((s) => { stuMap[s.id] = s; });

    grid.innerHTML = students.map((st) => {
      const d = daily.draftMap[st.id] || { status: 'done', quick_tag: '' };
      const meta = STATUS_META[d.status] || STATUS_META.done;
      const tagTxt = TAG_LABEL[d.quick_tag || ''] || '';
      return `
        <button
          type="button"
          class="tap-tile ${meta.cls}"
          data-tap-stu="${escapeHtml(st.id)}"
          aria-label="เลขที่ ${escapeHtml(st.seat_no)} ${escapeHtml(st.nickname)} สถานะ ${meta.label}${tagTxt ? ' แท็ก ' + tagTxt : ''}"
        >
          <div class="tap-tile-top">
            <span class="tap-seat tabular">${String(st.seat_no).padStart(2, '0')}</span>
            <span class="tap-icon" aria-hidden="true">${meta.icon}</span>
          </div>
          <div class="tap-name">${escapeHtml(st.nickname)}</div>
          <span class="${tagTxt ? 'tap-tag' : 'tap-sub'} tap-foot">${escapeHtml(tagTxt || meta.label)}</span>
        </button>
      `;
    }).join('');

    grid.querySelectorAll('[data-tap-stu]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const stuId = btn.dataset.tapStu;
        const st = stuMap[stuId];
        if (!st) return;
        const entry = daily.draftMap[stuId] || { status: 'done', quick_tag: '', note: '' };
        if (daily.tagMode) {
          const idx = TAG_CYCLE.indexOf(entry.quick_tag || '');
          entry.quick_tag = TAG_CYCLE[(idx + 1) % TAG_CYCLE.length];
        } else {
          const idx = STATUS_CYCLE.indexOf(entry.status || 'done');
          entry.status = STATUS_CYCLE[(idx + 1) % STATUS_CYCLE.length];
        }
        daily.draftMap[stuId] = entry;
        daily.isDirty = true;
        updateSingleTile(btn, st, entry); // In-place update [F2]
        updateSaveBar();
      });
    });
  }

  function updateSaveBar() {
    const students = getClassStudents(daily.classId);
    const counts = { done: 0, incomplete: 0, missing: 0, absent: 0 };
    students.forEach((st) => {
      const stKey = (daily.draftMap[st.id] && daily.draftMap[st.id].status) || 'done';
      counts[stKey] = (counts[stKey] || 0) + 1;
    });
    $('daily-counts').innerHTML = `
      <span class="cnt-pill st-done tabular">✓ ${counts.done}</span>
      <span class="cnt-pill st-inc tabular">! ${counts.incomplete}</span>
      <span class="cnt-pill st-miss tabular">✕ ${counts.missing}</span>
      <span class="cnt-pill st-abs tabular">– ${counts.absent}</span>
    `;
    const saveBtn = $('daily-save-btn');
    if (!daily.saving) {
      saveBtn.textContent = daily.isDirty
        ? `● บันทึกเช็กงาน (${students.length} คน)`
        : `บันทึกเช็กงาน (${students.length} คน)`;
    }
  }

  async function saveCurrentSubmissions() {
    if (daily.saving || !daily.currentAsgId) return;
    const students = getClassStudents(daily.classId);
    const currentAsg = daily.assignments.find((a) => a.id === daily.currentAsgId);
    if (!currentAsg) return;

    const btn = $('daily-save-btn');
    daily.saving = true;
    btn.disabled = true;
    btn.textContent = 'กำลังบันทึก...';

    try {
      const submissions = students.map((st) => {
        const d = daily.draftMap[st.id] || { status: 'done', quick_tag: '', note: '' };
        return { student_id: st.id, status: d.status, quick_tag: d.quick_tag, note: d.note };
      });
      const res = await apiCall('save_assignment_and_submissions', {
        assignment: { id: currentAsg.id, title: currentAsg.title, type: currentAsg.type, topic: currentAsg.topic, assigned_date: currentAsg.assigned_date },
        submissions
      });
      if (!res.ok) return showGlobalError(res.error || 'บันทึกไม่สำเร็จ');
      daily.submissionsByAsg[currentAsg.id] = submissions.map((s) => Object.assign({ assignment_id: currentAsg.id }, s));
      daily.isDirty = false;
      showToast(`บันทึกเช็กงาน ${students.length} คนเรียบร้อยแล้ว ✓`);
    } catch (err) {
      showGlobalError(err.message);
    } finally {
      daily.saving = false;
      btn.disabled = false;
      updateSaveBar();
    }
  }

  function openNewAssignmentSheet() {
    if (!state.activeTerm) return showToast('กรุณาตั้งค่าภาคเรียนในแท็บตั้งค่าก่อน');
    $('new-asg-date').value = localTodayIso(); // เวลาท้องถิ่นไทย UTC+7 [F1]
    $('new-asg-title').value = '';
    $('new-asg-topic').value = '';
    $('new-asg-type').value = 'classwork';
    $('new-asg-sheet').classList.remove('hidden');
    $('new-asg-title').focus();
  }

  function closeNewAssignmentSheet() {
    $('new-asg-sheet').classList.add('hidden');
  }

  async function handleCreateAssignmentSubmit(e) {
    e.preventDefault();
    const title = $('new-asg-title').value.trim();
    const type = $('new-asg-type').value;
    const topic = $('new-asg-topic').value.trim();
    const assigned_date = $('new-asg-date').value;
    if (!title) return;

    const btn = $('create-asg-submit-btn');
    const prevLabel = btn.textContent;
    btn.disabled = true;
    btn.textContent = 'กำลังสร้าง...';

    try {
      const students = getClassStudents(daily.classId);
      const defaultSubs = students.map((st) => ({ student_id: st.id, status: 'done', quick_tag: '', note: '' }));
      const res = await apiCall('save_assignment_and_submissions', {
        assignment: { class_id: daily.classId, title, type, topic, assigned_date },
        submissions: defaultSubs
      });
      if (!res.ok) return showGlobalError(res.error || 'สร้างงานไม่สำเร็จ');
      daily.currentAsgId = res.assignment_id;
      daily.isDirty = false;
      closeNewAssignmentSheet();
      showToast('สร้างชิ้นงานใหม่แล้ว (ทุกคนตั้งต้น = ส่งแล้ว) ✓');
      await loadClassAssignments();
    } catch (err) {
      showGlobalError(err.message);
    } finally {
      btn.disabled = false;
      btn.textContent = prevLabel;
    }
  }

  function bindEvents() {
    $('new-asg-btn').addEventListener('click', openNewAssignmentSheet);
    $('close-asg-sheet-btn').addEventListener('click', closeNewAssignmentSheet);
    $('new-asg-sheet').addEventListener('click', (e) => {
      if (e.target === $('new-asg-sheet')) closeNewAssignmentSheet();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !$('new-asg-sheet').classList.contains('hidden')) {
        closeNewAssignmentSheet();
      }
    });
    $('new-asg-form').addEventListener('submit', handleCreateAssignmentSubmit);
    $('daily-save-btn').addEventListener('click', saveCurrentSubmissions);
  }

  return {
    bindEvents,
    refresh: loadClassAssignments,
    guardUnsaved
  };
}
