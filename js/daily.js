// ============================================================================
// MathFlow ป.4-6 — v5.9 Daily Participation Check (Stamp Palette + Auto-Save)
// ============================================================================
import { apiCall, getCachedData, isCacheFresh, setCachedData, clearCacheByPrefix } from './api.js?v=5.1';
import { enqueueSyncItem } from './sync-queue.js?v=5.11';
import {
  ICON_CHECK, ICON_PARTIAL, ICON_MISS, ICON_ABSENT, ICON_CLOCK,
  ICON_TAG, ICON_TRASH, ICON_BOLT, ICON_RESET, statusSvgIcon
} from './icons.js?v=3.3';

const STATUS_META = {
  pending:    { label: 'รอเช็ก',       cls: 'st-wait' },
  done:       { label: 'ทำเรียบร้อย', cls: 'st-done' },
  incomplete: { label: 'ทำบ้าง',      cls: 'st-inc' },
  missing:    { label: 'ไม่ได้ทำ',    cls: 'st-miss' },
  absent:     { label: 'ลา/ขาด',     cls: 'st-abs' }
};

const TAG_META = {
  needs_foundation: 'ซ่อมพื้นฐาน',
  needs_guidance:   'ครูไกด์',
  improved:         'ดีขึ้น'
};

export function createDailyController({ state, $, on, escapeHtml, localTodayIso, showToast, showGlobalError, confirmAction, getActiveClasses, getClassStudents }) {
  const daily = {
    classId: '',
    assignments: [],
    submissionsByAsg: {},
    currentAsgId: '',
    draftMap: {},
    brushType: 'status',   // 'status' | 'tag'
    activeBrush: 'done',   // 'done' | 'incomplete' | 'missing' | 'absent'
    activeTag: 'needs_foundation',
    isDirty: false,
    saving: false,
    saveState: 'idle',     // 'idle' | 'dirty' | 'saving' | 'saved' | 'error'
    lastSaveError: '',
    editSeq: 0,
    saveTimer: null,
    inFlightPromise: null,
    loadSeq: 0
  };

  function ensureClassSelected() {
    const list = getActiveClasses();
    if (!daily.classId || !list.some((c) => c.id === daily.classId)) {
      daily.classId = list.length > 0 ? list[0].id : '';
    }
  }

  function initDraftForAssignment(asgId) {
    const students = getClassStudents(daily.classId);
    const subByStu = {};
    (daily.submissionsByAsg[asgId] || []).forEach((s) => { subByStu[s.student_id] = s; });
    daily.draftMap = {};
    students.forEach((st) => {
      const ex = subByStu[st.id];
      daily.draftMap[st.id] = {
        status: ex ? ex.status : 'pending',
        quick_tag: ex ? (ex.quick_tag || '') : '',
        note: ex ? (ex.note || '') : ''
      };
    });
    daily.isDirty = false;
    daily.saveState = (daily.submissionsByAsg[asgId] || []).length > 0 ? 'saved' : 'idle';
    daily.lastSaveError = '';
  }

  function updateAutoSavePill() {
    const pill = $('daily-autosave-pill');
    if (!pill) return;
    const textEl = pill.querySelector('.autosave-text');
    pill.className = 'autosave-pill';
    if (daily.saveState === 'saving') {
      pill.classList.add('is-saving');
      if (textEl) textEl.textContent = 'กำลังบันทึก…';
    } else if (daily.saveState === 'dirty') {
      pill.classList.add('is-dirty');
      if (textEl) textEl.textContent = 'รอซิงก์อัตโนมัติ…';
    } else if (daily.saveState === 'saved') {
      pill.classList.add('is-saved');
      if (textEl) textEl.textContent = 'บันทึกแล้ว';
    } else if (daily.saveState === 'error') {
      pill.classList.add('is-error');
      if (textEl) textEl.textContent = 'ซิงก์ไม่สำเร็จ · แตะลองใหม่';
    } else {
      if (textEl) textEl.textContent = 'พร้อมเช็กงาน';
    }
  }

  function scheduleAutoSave() {
    daily.isDirty = true;
    daily.editSeq += 1;
    daily.saveState = 'dirty';
    daily.lastSaveError = '';
    updateAutoSavePill();
    clearTimeout(daily.saveTimer);
    daily.saveTimer = setTimeout(() => {
      flushSave();
    }, 1000);
  }

  async function flushSave() {
    clearTimeout(daily.saveTimer);
    daily.saveTimer = null;

    if (daily.inFlightPromise) {
      await daily.inFlightPromise;
      if (!daily.isDirty) return true;
    }

    if (!daily.isDirty || !daily.currentAsgId || !state.activeTerm) return true;

    const run = async () => {
      while (daily.isDirty && daily.currentAsgId && state.activeTerm) {
        const targetSeq = daily.editSeq;
        const targetAsgId = daily.currentAsgId;
        const targetClassId = daily.classId;
        const targetTermId = state.activeTerm.id;
        const currentAsg = daily.assignments.find((a) => a.id === targetAsgId);
        if (!currentAsg) {
          daily.isDirty = false;
          daily.saveState = 'idle';
          updateAutoSavePill();
          return true;
        }

        const students = getClassStudents(targetClassId);
        const existingSet = new Set((daily.submissionsByAsg[targetAsgId] || []).map((s) => s.student_id));
        const submissions = students
          .map((st) => {
            const d = daily.draftMap[st.id] || { status: 'pending', quick_tag: '', note: '' };
            return { student_id: st.id, status: d.status, quick_tag: d.quick_tag, note: d.note };
          })
          .filter((s) => s.status !== 'pending' || s.quick_tag || s.note || existingSet.has(s.student_id));

        if (submissions.length === 0) {
          daily.isDirty = false;
          daily.saveState = 'idle';
          updateAutoSavePill();
          return true;
        }

        daily.saving = true;
        daily.saveState = 'saving';
        updateAutoSavePill();

        const asgPayload = {
          assignment: {
            id: currentAsg.id,
            title: currentAsg.title,
            type: currentAsg.type,
            topic: currentAsg.topic,
            assigned_date: currentAsg.assigned_date
          },
          submissions
        };
        try {
          const res = await apiCall('save_assignment_and_submissions', asgPayload);
          if (!res.ok) {
            const errObj = new Error(res.error || 'บันทึกไม่สำเร็จ');
            errObj.isUnauthorized = res.code === 'UNAUTHORIZED';
            throw errObj;
          }

          daily.submissionsByAsg[targetAsgId] = submissions
            .map((s) => Object.assign({ assignment_id: targetAsgId }, s));

          setCachedData(`asg_${targetTermId}_${targetClassId}`, {
            ok: true,
            assignments: daily.assignments,
            submissions: Object.values(daily.submissionsByAsg).flat()
          });
          clearCacheByPrefix('rep_');

          if (daily.editSeq === targetSeq) {
            daily.isDirty = false;
            daily.saveState = 'saved';
            daily.lastSaveError = '';
            updateAutoSavePill();
          }
        } catch (err) {
          if (!err || !err.isUnauthorized) {
            enqueueSyncItem('save_assignment_and_submissions', asgPayload, `asg_sub:${targetAsgId}`);
          }
          daily.submissionsByAsg[targetAsgId] = submissions
            .map((s) => Object.assign({ assignment_id: targetAsgId }, s));
          setCachedData(`asg_${targetTermId}_${targetClassId}`, {
            ok: true,
            assignments: daily.assignments,
            submissions: Object.values(daily.submissionsByAsg).flat()
          });
          daily.saveState = 'error';
          daily.lastSaveError = err && err.message ? err.message : 'เชื่อมต่อไม่สำเร็จ';
          updateAutoSavePill();
          showToast(`ซิงก์ข้อมูลไม่สำเร็จ: ${daily.lastSaveError}`);
          return false;
        } finally {
          daily.saving = false;
        }
      }
      return true;
    };

    daily.inFlightPromise = run();
    try {
      return await daily.inFlightPromise;
    } finally {
      daily.inFlightPromise = null;
    }
  }

  async function flushPendingSave() {
    if (!daily.isDirty && !daily.inFlightPromise) return true;
    const ok = await flushSave();
    if (!ok) {
      const discard = await confirmAction(
        'ยังซิงก์ข้อมูลล่าสุดไม่สำเร็จ',
        'การเชื่อมต่อขัดข้องชั่วคราว ต้องการเปลี่ยนหน้าโดยละทิ้งการแก้ไขล่าสุดหรือไม่?'
      );
      if (discard) {
        clearTimeout(daily.saveTimer);
        daily.saveTimer = null;
        daily.isDirty = false;
        daily.saveState = 'idle';
        daily.lastSaveError = '';
        updateAutoSavePill();
      }
      return discard;
    }
    return true;
  }

  function applyAssignmentsResponse(res) {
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
      daily.saveState = 'idle';
    }
    renderDailyWorkspace();
  }

  async function loadClassAssignments() {
    ensureClassSelected();
    renderClassPills();
    if (!state.activeTerm) {
      $('daily-content').innerHTML = `<div class="empty-state">ยังไม่ได้ตั้งค่าภาคเรียน กรุณาไปที่เมนู <strong>ตั้งค่าและนักเรียน</strong> ก่อนครับ</div>`;
      return;
    }
    if (!daily.classId) {
      $('daily-content').innerHTML = `<div class="empty-state">ยังไม่มีห้องเรียนที่เปิดใช้งาน</div>`;
      return;
    }

    const seq = ++daily.loadSeq;
    const cacheKey = `asg_${state.activeTerm.id}_${daily.classId}`;
    const cached = getCachedData(cacheKey);
    const prevSig = cached ? JSON.stringify({ a: cached.assignments, s: cached.submissions }) : '';

    if (cached) {
      applyAssignmentsResponse(cached);
      if (isCacheFresh(cacheKey)) return;
    } else {
      $('daily-content').innerHTML = `<div class="skeleton" style="min-height:220px;"></div>`;
    }

    try {
      const res = await apiCall('get_assignments', { term_id: state.activeTerm.id, class_id: daily.classId });
      if (seq !== daily.loadSeq) return;
      if (!res.ok) return showGlobalError(res.error || 'โหลดรายการงานไม่สำเร็จ');
      setCachedData(cacheKey, res);
      const nextSig = JSON.stringify({ a: res.assignments, s: res.submissions });
      if (!daily.isDirty && (!cached || prevSig !== nextSig)) applyAssignmentsResponse(res);
    } catch (err) {
      if (seq !== daily.loadSeq) return;
      if (!cached) {
        showGlobalError(err.message);
        $('daily-content').innerHTML = `<div class="empty-state">โหลดข้อมูลไม่สำเร็จ<br/><button type="button" class="btn btn-secondary btn-sm" style="margin-top:10px;" id="daily-retry-btn">ลองใหม่</button></div>`;
        const rb = $('daily-retry-btn');
        if (rb) rb.addEventListener('click', loadClassAssignments);
      }
    }
  }

  function renderClassPills() {
    const pills = $('daily-class-pills');
    if (!pills) return;
    const list = getActiveClasses();
    pills.innerHTML = list.map((c) => `
      <button type="button" class="pill-btn ${c.id === daily.classId ? 'active' : ''} tabular" data-daily-class="${escapeHtml(c.id)}">
        ${escapeHtml(c.room_name)} (${getClassStudents(c.id).length})
      </button>`).join('');
    pills.querySelectorAll('[data-daily-class]').forEach((btn) => btn.addEventListener('click', async () => {
      const nextId = btn.dataset.dailyClass;
      if (nextId === daily.classId) return;
      if (!(await flushPendingSave())) return;
      daily.classId = nextId;
      daily.currentAsgId = '';
      loadClassAssignments();
    }));
  }

  function updateBrushButtonsUI() {
    document.querySelectorAll('[data-brush-status]').forEach((btn) => {
      btn.classList.toggle('active', daily.brushType === 'status' && btn.dataset.brushStatus === daily.activeBrush);
    });
    document.querySelectorAll('[data-brush-tag]').forEach((btn) => {
      btn.classList.toggle('active', daily.brushType === 'tag' && btn.dataset.brushTag === daily.activeTag);
    });
    const hint = $('daily-brush-hint');
    if (hint) {
      if (daily.brushType === 'tag') {
        hint.textContent = `โหมดติดแท็ก "${TAG_META[daily.activeTag]}": แตะชื่อนักเรียนเพื่อติด/เอาแท็กออกโดยไม่เปลี่ยนสถานะงาน`;
      } else {
        const lbl = (STATUS_META[daily.activeBrush] || STATUS_META.done).label;
        hint.textContent = `ตรายาง "${lbl}": แตะชื่อนักเรียนเพื่อบันทึก 1 ครั้ง (แตะซ้ำเพื่อย้อนกลับเป็นรอเช็ก)`;
      }
    }
  }

  function renderCountsRow() {
    const countsEl = $('daily-counts-row');
    if (!countsEl) return;
    const students = getClassStudents(daily.classId);
    const counts = { pending: 0, done: 0, incomplete: 0, missing: 0, absent: 0 };
    students.forEach((st) => {
      const k = (daily.draftMap[st.id] && daily.draftMap[st.id].status) || 'pending';
      counts[k] = (counts[k] || 0) + 1;
    });
    countsEl.innerHTML = `
      ${counts.pending > 0 ? `<span class="cnt-pill st-wait tabular">${ICON_CLOCK}<span>รอเช็ก ${counts.pending}</span></span>` : ''}
      <span class="cnt-pill st-done tabular">${ICON_CHECK}<span>ทำเรียบร้อย ${counts.done}</span></span>
      <span class="cnt-pill st-inc tabular">${ICON_PARTIAL}<span>ทำบ้าง ${counts.incomplete}</span></span>
      <span class="cnt-pill st-miss tabular">${ICON_MISS}<span>ไม่ได้ทำ ${counts.missing}</span></span>
      <span class="cnt-pill st-abs tabular">${ICON_ABSENT}<span>ลา/ขาด ${counts.absent}</span></span>
    `;
  }

  function updateSingleTile(btn, st, entry) {
    const meta = STATUS_META[entry.status] || STATUS_META.pending;
    const tagTxt = TAG_META[entry.quick_tag || ''] || '';
    btn.className = `stu-tile ${meta.cls}`;
    btn.setAttribute('aria-label', `เลขที่ ${st.seat_no} ${st.nickname} สถานะ ${meta.label}${tagTxt ? ' แท็ก ' + tagTxt : ''}`);
    const iconEl = btn.querySelector('.stu-icon');
    if (iconEl) iconEl.innerHTML = statusSvgIcon(entry.status);
    const statusEl = btn.querySelector('.stu-status-txt');
    if (statusEl) statusEl.textContent = meta.label;
    const tagWrap = btn.querySelector('.stu-tag-slot');
    if (tagWrap) tagWrap.innerHTML = tagTxt ? `<span class="stu-tag-chip">${escapeHtml(tagTxt)}</span>` : '';
  }

  function renderStudentGrid() {
    const grid = $('student-tap-grid');
    if (!grid) return;
    const students = getClassStudents(daily.classId);
    const stuMap = {};
    students.forEach((s) => { stuMap[s.id] = s; });

    grid.innerHTML = students.map((st) => {
      const d = daily.draftMap[st.id] || { status: 'pending', quick_tag: '' };
      const meta = STATUS_META[d.status] || STATUS_META.pending;
      const tagTxt = TAG_META[d.quick_tag || ''] || '';
      return `
        <button type="button" class="stu-tile ${meta.cls}" data-tap-stu="${escapeHtml(st.id)}" aria-label="เลขที่ ${escapeHtml(st.seat_no)} ${escapeHtml(st.nickname)} สถานะ ${meta.label}">
          <div class="stu-tile-top">
            <span class="stu-seat tabular">${String(st.seat_no).padStart(2, '0')}</span>
            <span class="stu-icon" aria-hidden="true">${statusSvgIcon(d.status)}</span>
          </div>
          <div class="stu-name">${escapeHtml(st.nickname)}</div>
          <div class="stu-foot">
            <span class="stu-status-txt">${escapeHtml(meta.label)}</span>
            <span class="stu-tag-slot">${tagTxt ? `<span class="stu-tag-chip">${escapeHtml(tagTxt)}</span>` : ''}</span>
          </div>
        </button>`;
    }).join('');

    grid.querySelectorAll('[data-tap-stu]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const stuId = btn.dataset.tapStu;
        const st = stuMap[stuId];
        if (!st) return;
        const entry = daily.draftMap[stuId] || { status: 'pending', quick_tag: '', note: '' };
        if (daily.brushType === 'tag') {
          entry.quick_tag = entry.quick_tag === daily.activeTag ? '' : daily.activeTag;
        } else {
          entry.status = entry.status === daily.activeBrush ? 'pending' : daily.activeBrush;
        }
        daily.draftMap[stuId] = entry;
        updateSingleTile(btn, st, entry);
        renderCountsRow();
        scheduleAutoSave();
      });
    });
  }

  function renderDailyWorkspace() {
    const container = $('daily-content');
    const students = getClassStudents(daily.classId);
    if (students.length === 0) {
      container.innerHTML = `<div class="empty-state">ยังไม่มีรายชื่อนักเรียนในห้องนี้</div>`;
      return;
    }
    if (daily.assignments.length === 0) {
      container.innerHTML = `
        <div class="empty-state">
          <p style="margin:0 0 12px;">ยังไม่มีชิ้นงานในห้องหรือการบ้านของห้องนี้</p>
          <button type="button" class="btn btn-primary" id="empty-new-asg-btn">สร้างชิ้นงานแรกของห้อง</button>
        </div>`;
      const nb = $('empty-new-asg-btn');
      if (nb) nb.addEventListener('click', openNewAssignmentSheet);
      return;
    }

    const currentAsg = daily.assignments.find((a) => a.id === daily.currentAsgId) || daily.assignments[0];
    daily.currentAsgId = currentAsg.id;

    container.innerHTML = `
      <div class="card card-compact">
        <div class="daily-header-bar">
          <div style="flex:1; min-width:240px;">
            <label class="form-label" for="daily-asg-select">ชิ้นงานที่กำลังเช็ก</label>
            <select id="daily-asg-select" class="form-select">
              ${daily.assignments.map((a) => `
                <option value="${escapeHtml(a.id)}" ${a.id === currentAsg.id ? 'selected' : ''}>
                  [ส.${escapeHtml(a.week_number)} · ${a.type === 'homework' ? 'การบ้าน' : 'งานในห้อง'}] ${escapeHtml(a.title)} (${escapeHtml(a.assigned_date)})
                </option>`).join('')}
            </select>
          </div>
          <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap; align-self:flex-end;">
            <button type="button" id="daily-autosave-pill" class="autosave-pill" title="แตะเพื่อซิงก์ทันที">
              <span class="autosave-dot" aria-hidden="true"></span>
              <span class="autosave-text">พร้อมเช็กงาน</span>
            </button>
            <button type="button" id="edit-asg-btn" class="btn btn-secondary btn-sm" aria-label="แก้ไขข้อมูลชิ้นงานนี้">แก้ไข</button>
            <button type="button" id="delete-asg-btn" class="btn btn-danger btn-sm" aria-label="ลบชิ้นงานนี้">
              ${ICON_TRASH}
              <span>ลบชิ้นงาน</span>
            </button>
          </div>
        </div>

        <div style="display:flex; align-items:center; justify-content:space-between; gap:10px; flex-wrap:wrap; padding-top:8px; border-top:1px solid var(--color-border);">
          <div id="daily-counts-row" class="counts-row"></div>
          <div style="display:flex; gap:8px; flex-wrap:wrap;">
            <button type="button" id="mark-all-done-btn" class="btn btn-primary btn-sm">
              ${ICON_BOLT}
              <span>เช็กทำทุกคน แล้วจิ้มคนไม่ทำ</span>
            </button>
            <button type="button" id="reset-asg-marks-btn" class="btn btn-secondary btn-sm">
              ${ICON_RESET}
              <span>ล้างเป็นรอเช็ก</span>
            </button>
          </div>
        </div>
      </div>

      <div class="stamp-dock" role="region" aria-label="แถบเลือกตรายางเช็กงาน">
        <div class="stamp-dock-top">
          <span class="stamp-group-label">เลือกตรายางเพื่อแตะลงชื่อนักเรียน</span>
          <span id="daily-brush-hint" class="muted" style="font-size:0.8125rem;"></span>
        </div>
        <div class="stamp-palette">
          <button type="button" class="stamp-btn brush-done" data-brush-status="done">${ICON_CHECK}<span>ทำเรียบร้อย</span></button>
          <button type="button" class="stamp-btn brush-incomplete" data-brush-status="incomplete">${ICON_PARTIAL}<span>ทำบ้าง</span></button>
          <button type="button" class="stamp-btn brush-missing" data-brush-status="missing">${ICON_MISS}<span>ไม่ได้ทำ</span></button>
          <button type="button" class="stamp-btn brush-absent" data-brush-status="absent">${ICON_ABSENT}<span>ลา/ขาด</span></button>
          <span class="stamp-divider" aria-hidden="true"></span>
          <button type="button" class="stamp-btn brush-tag" data-brush-tag="needs_foundation">${ICON_TAG}<span>ซ่อมพื้นฐาน</span></button>
          <button type="button" class="stamp-btn brush-tag" data-brush-tag="needs_guidance">${ICON_TAG}<span>ครูไกด์</span></button>
          <button type="button" class="stamp-btn brush-tag" data-brush-tag="improved">${ICON_TAG}<span>ดีขึ้น</span></button>
        </div>
      </div>

      <div id="student-tap-grid" class="tap-grid"></div>
    `;

    $('daily-asg-select').addEventListener('change', async (e) => {
      const nextId = e.target.value;
      if (nextId === daily.currentAsgId) return;
      if (!(await flushPendingSave())) {
        e.target.value = daily.currentAsgId;
        return;
      }
      daily.currentAsgId = nextId;
      initDraftForAssignment(daily.currentAsgId);
      renderStudentGrid();
      renderCountsRow();
      updateAutoSavePill();
    });

    $('daily-autosave-pill').addEventListener('click', () => {
      if (daily.isDirty) flushSave();
      else showToast('ข้อมูลซิงก์เป็นปัจจุบันแล้ว');
    });

    container.querySelectorAll('[data-brush-status]').forEach((btn) => {
      btn.addEventListener('click', () => {
        daily.brushType = 'status';
        daily.activeBrush = btn.dataset.brushStatus;
        updateBrushButtonsUI();
      });
    });

    container.querySelectorAll('[data-brush-tag]').forEach((btn) => {
      btn.addEventListener('click', () => {
        daily.brushType = 'tag';
        daily.activeTag = btn.dataset.brushTag;
        updateBrushButtonsUI();
      });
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
      daily.brushType = 'status';
      daily.activeBrush = 'missing';
      updateBrushButtonsUI();
      if (changed === 0) {
        showToast('เปลี่ยนตรายางเป็น "ไม่ได้ทำ" แล้ว — แตะรายชื่อเพื่อปรับได้เลย');
        return;
      }
      renderStudentGrid();
      renderCountsRow();
      scheduleAutoSave();
      showToast(`ตั้งทำเรียบร้อย ${changed} คนแล้ว — แตะคนที่ไม่ได้ทำต่อได้เลย`);
    });

    $('reset-asg-marks-btn').addEventListener('click', async () => {
      if (!(await confirmAction('ล้างสถานะเป็นรอเช็ก?', 'ต้องการรีเซ็ตสถานะนักเรียนทุกคนในชิ้นงานนี้กลับเป็น "รอเช็ก" ใช่หรือไม่?'))) return;
      students.forEach((st) => {
        const entry = daily.draftMap[st.id] || { status: 'pending', quick_tag: '', note: '' };
        entry.status = 'pending';
        entry.quick_tag = '';
        daily.draftMap[st.id] = entry;
      });
      renderStudentGrid();
      renderCountsRow();
      scheduleAutoSave();
      showToast('ล้างสถานะกลับเป็นรอเช็กแล้ว');
    });

    $('edit-asg-btn').addEventListener('click', () => {
      openEditAssignmentSheet(currentAsg);
    });

    $('delete-asg-btn').addEventListener('click', async () => {
      if (!(await confirmAction('ลบชิ้นงานนี้?', `ต้องการลบ "${currentAsg.title}" และผลการเช็กงานทั้งหมดใช่หรือไม่?`))) return;
      clearTimeout(daily.saveTimer);
      daily.saveTimer = null;
      daily.isDirty = false;
      if (daily.inFlightPromise) {
        try { await daily.inFlightPromise; } catch (_) { /* ignore */ }
      }
      try {
        const res = await apiCall('delete_assignment', { assignment_id: currentAsg.id });
        if (!res.ok) return showToast(res.error || 'ลบไม่สำเร็จ');
        clearCacheByPrefix('asg_');
        clearCacheByPrefix('rep_');
        daily.currentAsgId = '';
        showToast('ลบชิ้นงานเรียบร้อยแล้ว');
        await loadClassAssignments();
      } catch (err) {
        showToast(err.message);
      }
    });

    updateBrushButtonsUI();
    renderStudentGrid();
    renderCountsRow();
    updateAutoSavePill();
  }

  function openNewAssignmentSheet() {
    if (!state.activeTerm) return showToast('กรุณาตั้งค่าภาคเรียนในเมนูตั้งค่าก่อน');
    daily.editingAsgId = '';
    if ($('new-asg-heading')) $('new-asg-heading').textContent = 'สร้างชิ้นงานในห้อง / การบ้าน';
    if ($('create-asg-submit-btn')) $('create-asg-submit-btn').textContent = 'สร้างชิ้นงานและเริ่มเช็กทันที';
    $('new-asg-date').value = localTodayIso();
    $('new-asg-title').value = '';
    $('new-asg-topic').value = '';
    $('new-asg-type').value = 'classwork';
    $('new-asg-sheet').classList.remove('hidden');
    $('new-asg-title').focus();
  }

  function openEditAssignmentSheet(asgObj) {
    if (!asgObj) return;
    daily.editingAsgId = asgObj.id;
    if ($('new-asg-heading')) $('new-asg-heading').textContent = 'แก้ไขข้อมูลชิ้นงาน';
    if ($('create-asg-submit-btn')) $('create-asg-submit-btn').textContent = 'บันทึกการแก้ไขชิ้นงาน';
    $('new-asg-date').value = String(asgObj.assigned_date || localTodayIso()).slice(0, 10);
    $('new-asg-title').value = asgObj.title || '';
    $('new-asg-topic').value = asgObj.topic || '';
    $('new-asg-type').value = asgObj.type === 'homework' ? 'homework' : 'classwork';
    $('new-asg-sheet').classList.remove('hidden');
    $('new-asg-title').focus();
  }

  function closeNewAssignmentSheet() {
    daily.editingAsgId = '';
    $('new-asg-sheet').classList.add('hidden');
  }

  async function handleCreateAssignmentSubmit(e) {
    e.preventDefault();
    const title = $('new-asg-title').value.trim();
    if (!title) return;
    if (!(await flushPendingSave())) return;

    const isEdit = Boolean(daily.editingAsgId);
    const btn = $('create-asg-submit-btn');
    const prev = btn.textContent;
    btn.disabled = true;
    btn.textContent = isEdit ? 'กำลังบันทึก…' : 'กำลังสร้าง…';
    try {
      const asgData = {
        class_id: daily.classId,
        title,
        type: $('new-asg-type').value,
        topic: $('new-asg-topic').value.trim(),
        assigned_date: $('new-asg-date').value
      };
      if (isEdit) asgData.id = daily.editingAsgId;
      const res = await apiCall('save_assignment_and_submissions', {
        assignment: asgData,
        submissions: []
      });
      if (!res.ok) return showGlobalError(res.error || (isEdit ? 'แก้ไขงานไม่สำเร็จ' : 'สร้างงานไม่สำเร็จ'));
      clearCacheByPrefix('asg_');
      clearCacheByPrefix('rep_');
      daily.currentAsgId = res.assignment_id;
      daily.isDirty = false;
      closeNewAssignmentSheet();
      showToast(isEdit ? 'แก้ไขข้อมูลชิ้นงานเรียบร้อยแล้ว' : 'สร้างชิ้นงานใหม่แล้ว พร้อมเช็กทันที');
      await loadClassAssignments();
    } catch (err) {
      showGlobalError(err.message);
    } finally {
      btn.disabled = false;
      btn.textContent = prev;
    }
  }

  function bindEvents() {
    window.addEventListener('beforeunload', (e) => {
      if (daily.isDirty) {
        e.preventDefault();
        e.returnValue = '';
      }
    });
    on('new-asg-btn', 'click', openNewAssignmentSheet);
    on('close-asg-sheet-btn', 'click', closeNewAssignmentSheet);
    on('new-asg-sheet', 'click', (e) => { if (e.target === $('new-asg-sheet')) closeNewAssignmentSheet(); });
    document.addEventListener('keydown', (e) => {
      const s = $('new-asg-sheet');
      if (e.key === 'Escape' && s && !s.classList.contains('hidden')) closeNewAssignmentSheet();
    });
    on('new-asg-form', 'submit', handleCreateAssignmentSubmit);
    window.addEventListener('beforeunload', (e) => {
      if (daily.isDirty || daily.saving) {
        e.preventDefault();
        e.returnValue = '';
      }
    });
  }

  return { bindEvents, refresh: loadClassAssignments, flushPendingSave };
}
