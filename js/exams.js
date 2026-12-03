// ============================================================================
// MathPulse ป.4-6 — Stage 3 (Fixed F1, F4, F5): Exams & Auto Retake Queue
// ============================================================================
import { apiCall } from './api.js';

const calcMinPass = (maxScore, passPct) => Number(((Number(maxScore) * Number(passPct)) / 100).toFixed(2));

export function createExamsController({ state, $, escapeHtml, localTodayIso, showToast, showGlobalError }) {
  const ex = {
    classId: '',
    subTab: 'queue',
    exams: [],
    attempts: [],
    retakeQueue: [],
    currentExamId: '',
    activeRetakeItem: null,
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
    if (!ex.classId || !list.some((c) => c.id === ex.classId)) {
      ex.classId = list.length > 0 ? list[0].id : '';
    }
  }

  function updateQueueBadges(totalCount) {
    const count = totalCount !== undefined ? totalCount : ex.retakeQueue.length;
    const navBadge = $('nav-retake-badge');
    const subBadge = $('sub-retake-badge');
    if (navBadge) {
      navBadge.textContent = count > 99 ? '99+' : String(count);
      navBadge.classList.toggle('hidden', count === 0);
    }
    if (subBadge) {
      subBadge.textContent = String(ex.retakeQueue.length);
      subBadge.classList.toggle('hidden', ex.retakeQueue.length === 0);
    }
  }

  // โหลดจำนวนคิวรอแก้แบบเงียบๆ หลังเปิดแอปเพื่อให้ Badge แสดงทันที [F5]
  async function prefetchBadgeCount() {
    if (!state.activeTerm) return;
    try {
      const res = await apiCall('get_exams_and_queue', { term_id: state.activeTerm.id, class_id: '' });
      if (res.ok && Array.isArray(res.retake_queue)) {
        const navBadge = $('nav-retake-badge');
        const n = res.retake_queue.length;
        if (navBadge) {
          navBadge.textContent = n > 99 ? '99+' : String(n);
          navBadge.classList.toggle('hidden', n === 0);
        }
      }
    } catch (_) { /* silent background prefetch */ }
  }

  async function loadExamsAndQueue() {
    ensureClassSelected();
    renderClassPills();

    if (!state.activeTerm) {
      $('exams-content').innerHTML = `<div class="empty-state">ยังไม่ได้ตั้งค่าภาคเรียน กรุณาไปที่แท็บ <strong>ตั้งค่า</strong> ก่อนครับ</div>`;
      return;
    }
    if (!ex.classId) {
      $('exams-content').innerHTML = `<div class="empty-state">ยังไม่มีห้องเรียนที่เปิดใช้งาน</div>`;
      return;
    }

    $('exams-content').innerHTML = `<div class="skeleton" style="min-height:180px;"></div>`;
    try {
      const res = await apiCall('get_exams_and_queue', { term_id: state.activeTerm.id, class_id: ex.classId });
      if (!res.ok) return showGlobalError(res.error || 'โหลดข้อมูลสอบไม่สำเร็จ');
      ex.exams = res.exams || [];
      ex.attempts = res.attempts || [];
      ex.retakeQueue = res.retake_queue || [];
      if (ex.exams.length > 0 && !ex.exams.some((item) => item.id === ex.currentExamId)) {
        ex.currentExamId = ex.exams[0].id;
      }
      updateQueueBadges();
      renderSubTabs();
      renderExamsBody();
    } catch (err) {
      showGlobalError(err.message);
      $('exams-content').innerHTML = `<div class="empty-state">โหลดข้อมูลไม่สำเร็จ <br/><button type="button" class="btn btn-secondary btn-sm" style="margin-top:10px;" id="exams-retry-btn">ลองใหม่</button></div>`;
      const rb = $('exams-retry-btn');
      if (rb) rb.addEventListener('click', loadExamsAndQueue);
    }
  }

  function renderClassPills() {
    const pills = $('exams-class-pills');
    const list = getActiveClasses();
    pills.innerHTML = list.map((c) => {
      const isSel = c.id === ex.classId;
      return `<button type="button" class="pill-btn ${isSel ? 'active' : ''}" data-ex-class="${escapeHtml(c.id)}">${escapeHtml(c.room_name)}</button>`;
    }).join('');
    pills.querySelectorAll('[data-ex-class]').forEach((btn) => {
      btn.addEventListener('click', () => {
        ex.classId = btn.dataset.exClass;
        ex.currentExamId = '';
        loadExamsAndQueue();
      });
    });
  }

  function renderSubTabs() {
    document.querySelectorAll('[data-exam-subtab]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.examSubtab === ex.subTab);
    });
  }

  function renderExamsBody() {
    if (ex.subTab === 'queue') {
      renderRetakeQueue();
    } else {
      renderScoreEntry();
    }
  }

  function renderRetakeQueue() {
    const container = $('exams-content');
    if (ex.retakeQueue.length === 0) {
      container.innerHTML = `
        <div class="empty-state">
          <strong style="color:var(--st-done-fg); font-size:1.05rem;">🎉 ไม่มีนักเรียนค้างแก้ข้อสอบในห้องนี้!</strong>
          <p class="muted" style="margin:6px 0 0;">เมื่อกรอกคะแนนสอบแล้วมีนักเรียนไม่ผ่านเกณฑ์หรือขาดสอบ รายชื่อจะมาขึ้นที่คิวนี้อัตโนมัติครับ</p>
        </div>
      `;
      return;
    }

    container.innerHTML = ex.retakeQueue.map((item, idx) => {
      const minPass = calcMinPass(item.max_score, item.pass_percent); // สูตรเดียวตรงกันทุกจุด [F4]
      const badge = item.latest_is_absent
        ? `<span class="cnt-pill st-abs">ขาดสอบ (รอสอบย้อนหลัง)</span>`
        : `<span class="cnt-pill st-miss tabular">ได้ ${escapeHtml(item.latest_score)}/${escapeHtml(item.max_score)} (รอบที่ ${escapeHtml(item.latest_attempt_no)})</span>`;
      return `
        <div class="card retake-card">
          <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:10px; flex-wrap:wrap;">
            <div>
              <div style="font-weight:700; font-size:1rem;">
                <span class="tabular">เลขที่ ${escapeHtml(item.seat_no)}</span> · ${escapeHtml(item.nickname)}
                <span class="muted" style="font-weight:400;">(${escapeHtml(item.full_name)})</span>
              </div>
              <div class="muted" style="margin:2px 0 6px;">
                ${escapeHtml(item.exam_title)} · เรื่อง ${escapeHtml(item.exam_topic)} (เกณฑ์ผ่าน ≥ ${minPass})
              </div>
              ${badge}
            </div>
            <button type="button" class="btn btn-primary btn-sm" data-open-retake="${idx}">
              บันทึกแก้ข้อสอบ
            </button>
          </div>
        </div>
      `;
    }).join('');

    container.querySelectorAll('[data-open-retake]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const item = ex.retakeQueue[Number(btn.dataset.openRetake)];
        if (item) openRetakeSheet(item);
      });
    });
  }

  function openRetakeSheet(item) {
    ex.activeRetakeItem = item;
    const minPass = calcMinPass(item.max_score, item.pass_percent);
    $('retake-sheet-title').textContent = `แก้ข้อสอบ: ${item.nickname} (เลขที่ ${item.seat_no})`;
    $('retake-sheet-sub').textContent = `${item.exam_title} · คะแนนเต็ม ${item.max_score} (ต้องได้ ≥ ${minPass} ถึงจะผ่าน)`;
    $('retake-score-input').value = '';
    $('retake-score-input').max = String(item.max_score);
    $('retake-note-input').value = '';
    $('retake-sheet').classList.remove('hidden');
    $('retake-score-input').focus();
  }

  function closeRetakeSheet() {
    $('retake-sheet').classList.add('hidden');
    ex.activeRetakeItem = null;
  }

  async function handleRetakeSubmit(e) {
    e.preventDefault();
    if (!ex.activeRetakeItem || ex.saving) return;
    const item = ex.activeRetakeItem;
    const rawVal = $('retake-score-input').value.trim();
    if (rawVal === '') return showToast('กรุณากรอกคะแนนรอบแก้'); // กัน Number('') === 0 [F4]

    const score = Number(rawVal);
    const note = $('retake-note-input').value.trim();
    if (isNaN(score) || score < 0 || score > item.max_score) {
      return showToast(`กรุณากรอกคะแนนระหว่าง 0 ถึง ${item.max_score}`);
    }

    const btn = $('retake-submit-btn');
    const prevLabel = btn.textContent;
    ex.saving = true;
    btn.disabled = true;
    btn.textContent = 'กำลังบันทึก...';

    try {
      const res = await apiCall('save_exam_attempts', {
        exam_id: item.exam_id,
        mode: 'retake',
        attempts: [{ student_id: item.student_id, score, is_absent: false, note }]
      });
      if (!res.ok) return showGlobalError(res.error || 'บันทึกคะแนนแก้ไม่สำเร็จ');
      const passed = ((score / item.max_score) * 100) >= item.pass_percent;
      closeRetakeSheet();
      showToast(passed ? `เยี่ยมมาก! ${item.nickname} แก้ข้อสอบผ่านแล้ว ✓` : `บันทึกคะแนนรอบแก้ของ ${item.nickname} แล้ว (ยังไม่ถึงเกณฑ์)`);
      await loadExamsAndQueue();
    } catch (err) {
      showGlobalError(err.message);
    } finally {
      ex.saving = false;
      btn.disabled = false;
      btn.textContent = prevLabel;
    }
  }

  function renderScoreEntry() {
    const container = $('exams-content');
    const students = getClassStudents(ex.classId);

    if (students.length === 0) {
      container.innerHTML = `<div class="empty-state">ยังไม่มีรายชื่อนักเรียนในห้องนี้ กรุณานำเข้าในแท็บ <strong>ตั้งค่า</strong> ก่อนครับ</div>`;
      return;
    }

    if (ex.exams.length === 0) {
      container.innerHTML = `
        <div class="empty-state">
          <p style="margin:0 0 12px;">ยังไม่มีรายการสอบของห้องนี้</p>
          <button type="button" class="btn btn-primary" id="empty-new-exam-btn">+ สร้างรายการสอบแรก</button>
        </div>
      `;
      const nb = $('empty-new-exam-btn');
      if (nb) nb.addEventListener('click', openNewExamSheet);
      return;
    }

    const currentExam = ex.exams.find((item) => item.id === ex.currentExamId) || ex.exams[0];
    ex.currentExamId = currentExam.id;
    const maxScore = Number(currentExam.max_score);
    const passPct = Number(currentExam.pass_percent || 50);
    const minPass = calcMinPass(maxScore, passPct);

    const initMap = {};
    ex.attempts
      .filter((a) => a.exam_id === currentExam.id && Number(a.attempt_no) === 1)
      .forEach((a) => { initMap[a.student_id] = a; });

    container.innerHTML = `
      <div class="card" style="padding:12px 14px;">
        <div class="form-group" style="margin-bottom:8px;">
          <label class="form-label" for="exam-select">เลือกรายการสอบ</label>
          <select id="exam-select" class="form-select">
            ${ex.exams.map((item) => `
              <option value="${escapeHtml(item.id)}" ${item.id === currentExam.id ? 'selected' : ''}>
                [ส.${escapeHtml(item.week_number)}] ${escapeHtml(item.title)} — เต็ม ${escapeHtml(item.max_score)} (ผ่าน ${escapeHtml(item.pass_percent)}%)
              </option>
            `).join('')}
          </select>
        </div>
        <p class="muted" style="margin:0; font-size:0.85rem;">
          บทเรียน: <strong>${escapeHtml(currentExam.topic)}</strong> · คะแนนเต็ม <strong class="tabular">${maxScore}</strong> · ผ่านตั้งแต่ <strong class="tabular">${minPass}</strong> คะแนน
        </p>
      </div>

      <div class="card" style="padding:0; overflow:hidden;">
        <div id="exam-score-rows">
          ${students.map((st) => {
            const rec = initMap[st.id];
            const isAbs = rec && (String(rec.is_absent) === 'true' || rec.is_absent === true);
            const scoreVal = (!isAbs && rec && rec.score !== '' && rec.score !== null && rec.score !== undefined) ? rec.score : '';
            const statusHtml = computeLiveBadge(scoreVal, isAbs, maxScore, passPct);
            return `
              <div class="score-row" data-score-row="${escapeHtml(st.id)}">
                <div class="score-stu">
                  <span class="tap-seat tabular">${String(st.seat_no).padStart(2, '0')}</span>
                  <div>
                    <div style="font-weight:600; line-height:1.25;">${escapeHtml(st.nickname)}</div>
                    <div class="muted" style="font-size:0.78rem;">${escapeHtml(st.full_name)}</div>
                  </div>
                </div>
                <div class="score-controls">
                  <input
                    type="number"
                    inputmode="decimal"
                    step="0.5"
                    min="0"
                    max="${maxScore}"
                    class="score-input tabular"
                    data-score-input="${escapeHtml(st.id)}"
                    value="${escapeHtml(scoreVal)}"
                    placeholder="/${maxScore}"
                    aria-label="คะแนนของ ${escapeHtml(st.nickname)}"
                    ${isAbs ? 'disabled' : ''}
                  />
                  <button
                    type="button"
                    class="abs-toggle ${isAbs ? 'active' : ''}"
                    data-abs-toggle="${escapeHtml(st.id)}"
                    aria-pressed="${isAbs ? 'true' : 'false'}"
                  >ขาด</button>
                  <span class="live-badge" data-live-badge="${escapeHtml(st.id)}">${statusHtml}</span>
                </div>
              </div>
            `;
          }).join('')}
        </div>
      </div>

      <button type="button" id="save-initial-scores-btn" class="btn btn-primary btn-block">
        บันทึกคะแนนสอบทั้งหมด (${students.length} คน)
      </button>
    `;

    $('exam-select').addEventListener('change', (e) => {
      ex.currentExamId = e.target.value;
      renderScoreEntry();
    });

    container.querySelectorAll('[data-score-input]').forEach((inp) => {
      inp.addEventListener('input', () => {
        const stuId = inp.dataset.scoreInput;
        const badgeEl = container.querySelector(`[data-live-badge="${stuId}"]`);
        if (badgeEl) badgeEl.innerHTML = computeLiveBadge(inp.value, false, maxScore, passPct);
      });
    });

    container.querySelectorAll('[data-abs-toggle]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const stuId = btn.dataset.absToggle;
        const nextAbs = !btn.classList.contains('active');
        btn.classList.toggle('active', nextAbs);
        btn.setAttribute('aria-pressed', String(nextAbs));
        const inp = container.querySelector(`[data-score-input="${stuId}"]`);
        if (inp) {
          inp.disabled = nextAbs;
          if (nextAbs) inp.value = '';
        }
        const badgeEl = container.querySelector(`[data-live-badge="${stuId}"]`);
        if (badgeEl) badgeEl.innerHTML = computeLiveBadge(inp ? inp.value : '', nextAbs, maxScore, passPct);
      });
    });

    $('save-initial-scores-btn').addEventListener('click', () => saveInitialScores(currentExam, students, maxScore));
  }

  function computeLiveBadge(val, isAbs, maxScore, passPct) {
    if (isAbs) return `<span class="cnt-pill st-abs">ขาดสอบ</span>`;
    if (val === '' || val === null || val === undefined) return `<span class="muted" style="font-size:0.78rem;">รอคีย์</span>`;
    const num = Number(val);
    if (isNaN(num) || num < 0 || num > maxScore) return `<span class="cnt-pill st-miss">เกินเต็ม!</span>`;
    return ((num / maxScore) * 100) >= passPct
      ? `<span class="cnt-pill st-done">ผ่าน ✓</span>`
      : `<span class="cnt-pill st-inc">รอแก้ !</span>`;
  }

  async function saveInitialScores(currentExam, students, maxScore) {
    if (ex.saving) return;
    const attempts = [];
    for (const st of students) {
      const absBtn = document.querySelector(`[data-abs-toggle="${st.id}"]`);
      const inp = document.querySelector(`[data-score-input="${st.id}"]`);
      const isAbsent = absBtn && absBtn.classList.contains('active');
      if (isAbsent) {
        attempts.push({ student_id: st.id, is_absent: true, score: null });
      } else if (inp && inp.value.trim() !== '') {
        const num = Number(inp.value.trim());
        if (isNaN(num) || num < 0 || num > maxScore) {
          return showToast(`คะแนนของ ${st.nickname} ต้องอยู่ระหว่าง 0–${maxScore}`);
        }
        attempts.push({ student_id: st.id, is_absent: false, score: num });
      }
    }

    if (attempts.length === 0) return showToast('ยังไม่ได้กรอกคะแนนหรือติ๊กขาดสอบ');

    const btn = $('save-initial-scores-btn');
    const prevLabel = btn.textContent;
    ex.saving = true;
    btn.disabled = true;
    btn.textContent = 'กำลังบันทึก...';

    try {
      const res = await apiCall('save_exam_attempts', {
        exam_id: currentExam.id,
        mode: 'initial',
        attempts
      });
      if (!res.ok) return showGlobalError(res.error || 'บันทึกคะแนนไม่สำเร็จ');
      showToast(`บันทึกคะแนนสอบ ${attempts.length} คนเรียบร้อยแล้ว ✓`);
      await loadExamsAndQueue();
    } catch (err) {
      showGlobalError(err.message);
    } finally {
      ex.saving = false;
      btn.disabled = false;
      btn.textContent = prevLabel;
    }
  }

  function openNewExamSheet() {
    if (!state.activeTerm) return showToast('กรุณาตั้งค่าภาคเรียนก่อน');
    $('new-exam-date').value = localTodayIso(); // เวลาท้องถิ่นไทย UTC+7 [F1]
    $('new-exam-title').value = '';
    $('new-exam-topic').value = '';
    $('new-exam-max').value = '10';
    $('new-exam-pass').value = '50';
    $('new-exam-sheet').classList.remove('hidden');
    $('new-exam-title').focus();
  }

  function closeNewExamSheet() {
    $('new-exam-sheet').classList.add('hidden');
  }

  async function handleCreateExamSubmit(e) {
    e.preventDefault();
    const btn = $('create-exam-submit-btn');
    const prevLabel = btn.textContent;
    btn.disabled = true;
    btn.textContent = 'กำลังสร้าง...';
    try {
      const res = await apiCall('create_exam', {
        class_id: ex.classId,
        title: $('new-exam-title').value.trim(),
        topic: $('new-exam-topic').value.trim(),
        exam_date: $('new-exam-date').value,
        max_score: Number($('new-exam-max').value),
        pass_percent: Number($('new-exam-pass').value || 50)
      });
      if (!res.ok) return showGlobalError(res.error || 'สร้างข้อสอบไม่สำเร็จ');
      ex.currentExamId = res.exam.id;
      ex.subTab = 'scores';
      closeNewExamSheet();
      showToast('สร้างรายการสอบเรียบร้อยแล้ว ✓');
      await loadExamsAndQueue();
    } catch (err) {
      showGlobalError(err.message);
    } finally {
      btn.disabled = false;
      btn.textContent = prevLabel;
    }
  }

  function bindEvents() {
    $('new-exam-btn').addEventListener('click', openNewExamSheet);
    $('close-exam-sheet-btn').addEventListener('click', closeNewExamSheet);
    $('new-exam-sheet').addEventListener('click', (e) => {
      if (e.target === $('new-exam-sheet')) closeNewExamSheet();
    });
    $('new-exam-form').addEventListener('submit', handleCreateExamSubmit);

    $('close-retake-sheet-btn').addEventListener('click', closeRetakeSheet);
    $('retake-sheet').addEventListener('click', (e) => {
      if (e.target === $('retake-sheet')) closeRetakeSheet();
    });
    $('retake-form').addEventListener('submit', handleRetakeSubmit);

    // ปิด Bottom Sheet ด้วยปุ่ม Escape [F5]
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      if (!$('new-exam-sheet').classList.contains('hidden')) closeNewExamSheet();
      if (!$('retake-sheet').classList.contains('hidden')) closeRetakeSheet();
    });

    document.querySelectorAll('[data-exam-subtab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        ex.subTab = btn.dataset.examSubtab;
        renderSubTabs();
        renderExamsBody();
      });
    });
  }

  return {
    bindEvents,
    refresh: loadExamsAndQueue,
    prefetchBadgeCount
  };
}
