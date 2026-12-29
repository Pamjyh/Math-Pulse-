// ============================================================================
// MathFlow ป.4-6 — v5.9 Exams & Retake Queue (Keyboard Nav + Live Summary)
// ============================================================================
import { apiCall, getCachedData, isCacheFresh, setCachedData, clearCacheByPrefix } from './api.js?v=5.1';
import { ICON_TRASH, ICON_CHECK, ICON_COPY, ICON_DOWNLOAD, ICON_BOLT, ICON_PRINT } from './icons.js?v=3.3';
import { buildExamScoreRows, formatQInfoTsv, summarizeMissingSeats, copyTextSafely, exportExamCsv } from './qinfo-export.js?v=5.9';
import { createRapidGraderController, loadAnswerConfig, saveAnswerConfig } from './rapid-grader.js?v=5.21';
import { loadExamTrail, getStudentTrail, mergeRemoteTrail, clearExamTrail } from './grading-trail.js?v=5.11';
import { enqueueSyncItem, getPendingSyncCount } from './sync-queue.js?v=5.11';

const calcMinPass = (maxScore, passPct) => Number(((Number(maxScore) * Number(passPct)) / 100).toFixed(2));

// Exact mirror of retest-sheet.html FNV-1a hash & safe arithmetic evaluator
function hashRetestSeed(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

function evalRetestExpr(expr, vars) {
  if (!expr || !/^[a-d0-9+\-*/().\s]+$/i.test(expr)) return null;
  const tokens = expr.match(/[a-d]|\d+(?:\.\d+)?|[+\-*/()]/gi);
  if (!tokens) return null;
  let pos = 0;
  const peek = () => tokens[pos];
  const consume = () => tokens[pos++];
  function parseExpr() {
    let val = parseTerm();
    while (peek() === '+' || peek() === '-') {
      const op = consume();
      const r = parseTerm();
      val = op === '+' ? val + r : val - r;
    }
    return val;
  }
  function parseTerm() {
    let val = parseFactor();
    while (peek() === '*' || peek() === '/') {
      const op = consume();
      const r = parseFactor();
      val = op === '*' ? val * r : (r === 0 ? NaN : val / r);
    }
    return val;
  }
  function parseFactor() {
    const t = peek();
    if (!t) return NaN;
    if (t === '(') {
      consume();
      const v = parseExpr();
      if (peek() === ')') consume();
      return v;
    }
    if (t === '-') { consume(); return -parseFactor(); }
    if (t === '+') { consume(); return parseFactor(); }
    consume();
    if (/^[a-d]$/i.test(t)) return Number(vars[t.toLowerCase()]);
    return Number(t);
  }
  const out = parseExpr();
  return Number.isFinite(out) ? Number(out.toFixed(4)) : null;
}

function computeStudentRetestKeyPreview(examId, stuId, selectedWrong, templates) {
  if (!templates || !Array.isArray(selectedWrong) || selectedWrong.length === 0) return '';
  const parts = [];
  selectedWrong.forEach((qNo) => {
    const tpl = templates[String(qNo)];
    if (!tpl || !tpl.ans || !Array.isArray(tpl.pick) || tpl.pick.length === 0) return;
    const seed = hashRetestSeed(`${examId}:${stuId || 'blank'}:${qNo}:0`);
    const chosen = tpl.pick[seed % tpl.pick.length];
    const vars = {};
    ['a', 'b', 'c', 'd'].forEach((k, i) => { if (chosen[i] !== undefined) vars[k] = chosen[i]; });
    const val = evalRetestExpr(tpl.ans, vars);
    if (val !== null) {
      parts.push(`ข้อ ${qNo}: <strong>${escapeHtml(val)}${tpl.unit ? ' ' + escapeHtml(tpl.unit) : ''}</strong>`);
    }
  });
  return parts.join(' · ');
}

export function createExamsController({ state, $, on, escapeHtml, localTodayIso, showToast, showGlobalError, confirmAction, getActiveClasses, getClassStudents }) {
  const ex = {
    classId: '',
    subTab: 'queue',
    exams: [],
    attempts: [],
    formDirty: false,
    editingExamId: '',
    retakeQueue: [],
    currentExamId: '',
    saving: false,
    queueDirty: false,
    loadSeq: 0
  };

  let rapidGrader = null;

  function ensureClassSelected() {
    const list = getActiveClasses();
    if (!ex.classId || !list.some((c) => c.id === ex.classId)) {
      ex.classId = list.length > 0 ? list[0].id : '';
    }
  }

  function setGlobalRetakeBadge(globalCount) {
    const label = globalCount > 99 ? '99+' : String(globalCount);
    ['nav-retake-badge', 'rail-retake-badge', 'expand-retake-badge'].forEach((id) => {
      const el = $(id);
      if (el) {
        el.textContent = label;
        el.classList.toggle('hidden', globalCount === 0);
      }
    });
  }

  function setClassRetakeBadge(classCount) {
    const subBadge = $('sub-retake-badge');
    if (subBadge) {
      subBadge.textContent = String(classCount);
      subBadge.classList.toggle('hidden', classCount === 0);
    }
  }

  async function prefetchBadgeCount() {
    if (!state.activeTerm) return;
    try {
      const res = await apiCall('get_exams_and_queue', { term_id: state.activeTerm.id, class_id: '' });
      if (res.ok && Array.isArray(res.retake_queue)) {
        setGlobalRetakeBadge(res.retake_queue.length);
      }
    } catch (_) { /* silent */ }
  }

  function attachKeyboardNav(container, selector) {
    const inputs = Array.from(container.querySelectorAll(selector));
    inputs.forEach((inp, idx) => {
      inp.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === 'ArrowDown') {
          e.preventDefault();
          for (let j = idx + 1; j < inputs.length; j++) {
            if (!inputs[j].disabled) {
              inputs[j].focus();
              inputs[j].select();
              return;
            }
          }
        } else if (e.key === 'ArrowUp') {
          e.preventDefault();
          for (let j = idx - 1; j >= 0; j--) {
            if (!inputs[j].disabled) {
              inputs[j].focus();
              inputs[j].select();
              return;
            }
          }
        }
      });
    });
  }

  async function loadExamsAndQueue() {
    ensureClassSelected();
    renderClassPills();
    if (!state.activeTerm) {
      $('exams-content').innerHTML = `<div class="empty-state">ยังไม่ได้ตั้งค่าภาคเรียน</div>`;
      return;
    }
    if (!ex.classId) {
      $('exams-content').innerHTML = `<div class="empty-state">ยังไม่มีห้องเรียนที่เปิดใช้งาน</div>`;
      return;
    }

    const seq = ++ex.loadSeq;
    const cacheKey = `ex_${state.activeTerm.id}_${ex.classId}`;
    const cached = getCachedData(cacheKey);
    const applyRes = (data) => {
      ex.exams = data.exams || [];
      ex.attempts = data.attempts || [];
      ex.retakeQueue = data.retake_queue || [];
      // Sync remote exam answer keys & retest_templates from Google Sheets into localStorage
      if (data.configs && typeof data.configs === 'object') {
        Object.entries(data.configs).forEach(([eid, cfg]) => {
          if (eid && cfg && typeof cfg === 'object') {
            saveAnswerConfig(eid, cfg, { syncRemote: false });
          }
        });
      }
      // Merge remote per-student grading trails from Google Sheets into localStorage (newer timestamp wins)
      if (data.trails && typeof data.trails === 'object') {
        Object.entries(data.trails).forEach(([eid, tmap]) => {
          if (eid && tmap && typeof tmap === 'object') {
            mergeRemoteTrail(eid, tmap);
          }
        });
      }
      if (ex.exams.length > 0 && !ex.exams.some((item) => item.id === ex.currentExamId)) {
        ex.currentExamId = ex.exams[0].id;
      }
      setClassRetakeBadge(ex.retakeQueue.length);
      renderSubTabs();
      renderExamsBody();
    };
    const prevSig = cached ? JSON.stringify({ e: cached.exams, a: cached.attempts, q: cached.retake_queue, c: cached.configs, t: cached.trails }) : '';
    if (cached) {
      applyRes(cached);
      if (isCacheFresh(cacheKey)) return;
    } else {
      $('exams-content').innerHTML = `
        <div class="card" style="padding:0; overflow:hidden;" aria-busy="true" aria-label="กำลังโหลดข้อมูลสอบ">
          <div class="skeleton" style="height:48px; border-radius:0;"></div>
          <div style="padding:12px 16px; display:flex; flex-direction:column; gap:10px;">
            <div class="skeleton" style="height:42px;"></div>
            <div class="skeleton" style="height:42px;"></div>
            <div class="skeleton" style="height:42px;"></div>
          </div>
        </div>`;
    }

    try {
      const res = await apiCall('get_exams_and_queue', { term_id: state.activeTerm.id, class_id: ex.classId });
      if (seq !== ex.loadSeq) return;
      if (!res.ok) return showGlobalError(res.error || 'โหลดข้อมูลสอบไม่สำเร็จ');
      setCachedData(cacheKey, res);
      const nextSig = JSON.stringify({ e: res.exams, a: res.attempts, q: res.retake_queue, c: res.configs, t: res.trails });
      if (!cached || prevSig !== nextSig) applyRes(res);
    } catch (err) {
      if (seq !== ex.loadSeq) return;
      if (!cached) {
        showGlobalError(err.message);
        $('exams-content').innerHTML = `
          <div class="empty-state">
            โหลดข้อมูลไม่สำเร็จ<br/>
            <button type="button" class="btn btn-secondary btn-sm" style="margin-top:10px;" id="exams-retry-btn">ลองใหม่</button>
          </div>`;
        const rb = $('exams-retry-btn');
        if (rb) rb.addEventListener('click', loadExamsAndQueue);
      }
    }
  }

  function renderClassPills() {
    const pills = $('exams-class-pills');
    if (!pills) return;
    pills.innerHTML = getActiveClasses().map((c) => `
      <button type="button" class="pill-btn ${c.id === ex.classId ? 'active' : ''}" data-ex-class="${escapeHtml(c.id)}">
        ${escapeHtml(c.room_name)}
      </button>`).join('');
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
    const retestHeaderBtn = $('exams-header-retest-btn');
    if (retestHeaderBtn) retestHeaderBtn.classList.toggle('hidden', ex.subTab !== 'queue');
  }

  function renderExamsBody() {
    if (ex.subTab === 'queue') renderRetakeQueue();
    else renderScoreEntry();
  }

  function renderRetakeQueue() {
    const container = $('exams-content');
    if (ex.retakeQueue.length === 0) {
      container.innerHTML = `
        <div class="empty-state">
          <div style="display:inline-flex; align-items:center; gap:6px; color:var(--st-done-fg); font-weight:700; font-size:1.0625rem;">
            ${ICON_CHECK}
            <span>ไม่มีนักเรียนค้างแก้ข้อสอบในห้องนี้</span>
          </div>
          <p class="muted" style="margin:6px 0 0;">เมื่อกรอกคะแนนสอบแล้วมีนักเรียนไม่ผ่านเกณฑ์หรือขาดสอบ รายชื่อจะมาขึ้นที่คิวนี้อัตโนมัติครับ</p>
        </div>`;
      return;
    }

    const groups = [];
    const groupMap = {};
    ex.retakeQueue.forEach((item, idx) => {
      if (!groupMap[item.exam_id]) {
        groupMap[item.exam_id] = {
          exam_id: item.exam_id,
          exam_title: item.exam_title,
          exam_topic: item.exam_topic,
          exam_week: item.exam_week,
          max_score: Number(item.max_score),
          pass_percent: Number(item.pass_percent || 50),
          items: []
        };
        groups.push(groupMap[item.exam_id]);
      }
      groupMap[item.exam_id].items.push({ item, idx });
    });

    const curClass = state.classes.find((c) => c.id === ex.classId);
    const roomName = curClass ? curClass.room_name : '';

    const groupsHtml = groups.map((g) => {
      const minPass = calcMinPass(g.max_score, g.pass_percent);
      const ansCfg = loadAnswerConfig(g.exam_id, g.max_score);
      const hasTemplates = Boolean(ansCfg.retest_templates && Object.keys(ansCfg.retest_templates).length > 0);
      // Compute top-3 most missed items across the class from synced grading trail
      let topMissHtml = '';
      const trailMap = loadExamTrail(g.exam_id);
      const gradedEntries = Object.values(trailMap).filter((e) => e && Array.isArray(e.r));
      if (gradedEntries.length > 0 && ansCfg.answer_key.some(Boolean)) {
        const counts = [];
        for (let qi = 0; qi < ansCfg.mc_count; qi++) {
          const k = ansCfg.answer_key[qi];
          if (!k) continue;
          let wrongCnt = 0;
          gradedEntries.forEach((e) => { if (e.r[qi] !== k) wrongCnt++; });
          if (wrongCnt > 0) counts.push({ qNo: qi + 1, wrongCnt });
        }
        counts.sort((a, b) => b.wrongCnt - a.wrongCnt || a.qNo - b.qNo);
        if (counts.length > 0) {
          const top3 = counts.slice(0, 3);
          const top = top3[0];
          const grpParams = new URLSearchParams({
            exam: g.exam_id,
            topic: `ทบทวนรวม ${g.exam_title}`,
            max: String(g.max_score),
            cap: String(minPass),
            rows: String(Math.max(3, top3.length)),
            wrong: top3.map((x) => x.qNo).join(',')
          });
          topMissHtml = `<div style="margin-top:6px; display:flex; flex-wrap:wrap; align-items:center; gap:6px; font-size:0.8rem;">
            <span style="color:#B45309; font-weight:600;">ผิดมากสุด: ข้อ ${top.qNo} (${top.wrongCnt}/${gradedEntries.length} คน)</span>
            <a href="retest-sheet.html?${escapeHtml(grpParams.toString())}" target="_blank" rel="noopener" class="retest-pill-btn">${ICON_PRINT}<span>พิมพ์ใบทบทวนข้อ ${top3.map((x) => x.qNo).join(',')}</span></a>
          </div>`;
        }
      }
      const batchStudents = [];
      const rowsHtml = g.items.map(({ item, idx }) => {
        const isAbsent = Boolean(item.latest_is_absent);
        const prevTxt = isAbsent
          ? 'ขาดสอบรอบแรก'
          : `เดิม ${escapeHtml(item.latest_score)}/${g.max_score} (รอบ ${escapeHtml(item.latest_attempt_no)})`;

        // Calculate recommended fix count from score %
        let recRows = 3;
        if (!isAbsent && g.max_score > 0) {
          const pct = (Number(item.latest_score) / g.max_score) * 100;
          if (pct < 25) recRows = 8;
          else if (pct < 40) recRows = 5;
          else recRows = 3;
        }

        // Check per-student grading trail for actual missed items
        let wrongNums = [];
        if (!isAbsent) {
          const trail = getStudentTrail(g.exam_id, item.student_id, ansCfg.mc_count);
          if (trail && !trail.drift) {
            for (let qi = 0; qi < ansCfg.mc_count; qi++) {
              const k = ansCfg.answer_key[qi];
              if (k && trail.responses[qi] !== k) wrongNums.push(qi + 1);
            }
          }
        }
        const selectedWrong = wrongNums.slice(0, recRows);
        const finalRows = selectedWrong.length > 0 ? selectedWrong.length : recRows;
        if (!isAbsent) {
          batchStudents.push({
            name: item.full_name || item.nickname || '',
            room: roomName,
            seat: String(item.seat_no || ''),
            sid: String(item.student_id || ''),
            score: String(item.latest_score),
            rows: Math.max(3, Math.min(8, finalRows)),
            wrong: selectedWrong
          });
        }
        const params = new URLSearchParams({
          exam: g.exam_id,
          topic: `${g.exam_title}${g.exam_topic ? ' ' + g.exam_topic : ''}`.trim(),
          name: item.full_name || item.nickname || '',
          room: roomName,
          seat: String(item.seat_no || ''),
          sid: String(item.student_id || ''),
          score: isAbsent ? '' : String(item.latest_score),
          max: String(g.max_score),
          cap: String(minPass),
          rows: String(Math.max(3, Math.min(8, finalRows))),
          mode: 'full'
        });
        if (selectedWrong.length > 0) params.set('wrong', selectedWrong.join(','));
        const retestHref = `retest-sheet.html?${params.toString()}`;
        const recLabel = wrongNums.length > 0
          ? `ผิด ${wrongNums.length} ข้อ${hasTemplates ? ' · มีโจทย์ใหม่' : ''}`
          : `แนะนำแก้ ${recRows} ข้อ`;
        const keyPreview = (!isAbsent && hasTemplates)
          ? computeStudentRetestKeyPreview(g.exam_id, item.student_id, selectedWrong, ansCfg.retest_templates)
          : '';
        const keyPreviewHtml = keyPreview
          ? `<details style="margin-top:3px; font-size:0.75rem;"><summary class="muted" style="cursor:pointer;">ดูเฉลยใบแก้</summary><div style="margin-top:2px; color:#166534;">${keyPreview}</div></details>`
          : '';

        return `
          <div class="score-row">
            <div class="score-stu">
              <span class="rep-seat-circle tabular">${String(item.seat_no).padStart(2, '0')}</span>
              <div style="min-width:0;">
                <div style="font-weight:700; line-height:1.25;">${escapeHtml(item.nickname)} <span class="muted" style="font-weight:400; font-size:0.8125rem;">(${escapeHtml(item.full_name)})</span></div>
                <div class="muted tabular" style="font-size:0.8125rem; display:flex; flex-wrap:wrap; align-items:center; gap:6px; margin-top:2px;">
                  <span>${prevTxt}</span>
                  ${!isAbsent ? `<a href="${escapeHtml(retestHref)}" target="_blank" rel="noopener" class="retest-pill-btn">${ICON_PRINT}<span>พิมพ์ใบแก้ (${recLabel})</span></a>` : ''}
                </div>
                ${keyPreviewHtml}
              </div>
            </div>
            <div class="score-controls">
              <input type="number" inputmode="decimal" step="0.5" min="0" max="${g.max_score}" class="score-input tabular" data-retake-input="${idx}" placeholder="/${g.max_score}" aria-label="คะแนนแก้ของ ${escapeHtml(item.nickname)}" />
              <span class="live-badge" data-retake-badge="${idx}"><span class="muted" style="font-size:0.8125rem;">รอคีย์</span></span>
            </div>
          </div>`;
      }).join('');

      batchStudents.sort((a, b) => (Number(a.seat) || 0) - (Number(b.seat) || 0));
      const printAllBtnHtml = batchStudents.length > 0
        ? `<button type="button" class="retest-pill-btn" data-print-all-exam="${escapeHtml(g.exam_id)}">${ICON_PRINT}<span>พิมพ์ใบแก้ทั้งหมด (${batchStudents.length} คน)</span></button>`
        : '';
      // Cache batch payload data on group object for instant click handler
      g.batchPayload = {
        exam: g.exam_id,
        topic: `${g.exam_title}${g.exam_topic ? ' ' + g.exam_topic : ''}`.trim(),
        max: String(g.max_score),
        cap: String(minPass),
        students: batchStudents
      };

      return `
        <div class="card" style="padding:0; overflow:hidden; margin-bottom:14px;">
          <div style="padding:12px 16px; border-bottom:1px solid var(--color-border); background-color:var(--color-surface-subtle);">
            <div style="display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:8px;">
              <div style="font-weight:700; font-size:0.9375rem;">[ส.${escapeHtml(g.exam_week)}] ${escapeHtml(g.exam_title)} <span class="muted" style="font-weight:500;">(${g.items.length} คน)</span></div>
              ${printAllBtnHtml}
            </div>
            <div class="muted" style="font-size:0.8125rem; margin-top:2px;">เรื่อง ${escapeHtml(g.exam_topic)} · เต็ม <strong class="tabular">${g.max_score}</strong> · ผ่านตั้งแต่ <strong class="tabular">${minPass}</strong> คะแนน</div>
            ${topMissHtml}
          </div>
          <div>${rowsHtml}</div>
        </div>`;
    }).join('');

    container.innerHTML = `
      <p class="muted" style="margin:0 0 10px;">กรอกคะแนนรอบแก้ได้ต่อเนื่องด้วยปุ่ม Enter หรือลูกศรขึ้น/ลง (เว้นว่างไว้สำหรับคนที่ยังไม่สอบแก้)</p>
      ${groupsHtml}
      <button type="button" id="save-batch-retakes-btn" class="btn btn-primary btn-block">บันทึกคะแนนแก้ข้อสอบทั้งหมด</button>
    `;

    const updateBatchBtnLabel = () => {
      let filled = 0;
      container.querySelectorAll('[data-retake-input]').forEach((inp) => { if (inp.value.trim() !== '') filled++; });
      const btn = $('save-batch-retakes-btn');
      if (btn && !ex.saving) btn.textContent = filled > 0 ? `บันทึกคะแนนแก้ที่กรอก (${filled} คน)` : 'บันทึกคะแนนแก้ข้อสอบทั้งหมด';
    };

    container.querySelectorAll('[data-retake-input]').forEach((inp) => {
      inp.addEventListener('input', () => {
        const idx = Number(inp.dataset.retakeInput);
        const item = ex.retakeQueue[idx];
        const badgeEl = container.querySelector(`[data-retake-badge="${idx}"]`);
        if (badgeEl && item) badgeEl.innerHTML = computeLiveBadge(inp.value, false, Number(item.max_score), Number(item.pass_percent || 50));
        updateBatchBtnLabel();
      });
    });

    container.querySelectorAll('[data-print-all-exam]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const eid = btn.dataset.printAllExam;
        const grp = groups.find((g) => g.exam_id === eid);
        if (!grp || !grp.batchPayload || grp.batchPayload.students.length === 0) return;
        try {
          localStorage.setItem('mf_retest_batch_v1_' + eid, JSON.stringify(grp.batchPayload));
          localStorage.setItem('mf_retest_batch_v1', JSON.stringify(grp.batchPayload));
          window.open(`retest-sheet.html?batch=1&exam=${encodeURIComponent(eid)}`, '_blank', 'noopener');
        } catch (_) {
          showToast('เปิดหน้าพิมพ์ทั้งหมดไม่สำเร็จ');
        }
      });
    });

    attachKeyboardNav(container, '[data-retake-input]');
    on('save-batch-retakes-btn', 'click', saveBatchRetakes);
  }

  async function saveBatchRetakes() {
    if (ex.saving) return;
    const container = $('exams-content');
    const byExam = {};
    let totalCount = 0;
    let passedCount = 0;

    const inputs = container.querySelectorAll('[data-retake-input]');
    for (const inp of inputs) {
      const raw = inp.value.trim();
      if (raw === '') continue;
      const idx = Number(inp.dataset.retakeInput);
      const item = ex.retakeQueue[idx];
      if (!item) continue;
      const maxScore = Number(item.max_score);
      const passPct = Number(item.pass_percent || 50);
      const num = Number(raw);
      if (isNaN(num) || num < 0 || num > maxScore) {
        inp.focus();
        return showToast(`คะแนนแก้ของ ${item.nickname} (${item.exam_title}) ต้องอยู่ระหว่าง 0–${maxScore}`);
      }
      if (!byExam[item.exam_id]) byExam[item.exam_id] = { title: item.exam_title, attempts: [] };
      byExam[item.exam_id].attempts.push({ student_id: item.student_id, score: num, is_absent: false, note: '' });
      totalCount++;
      if (((num / maxScore) * 100) >= passPct) passedCount++;
    }
    if (totalCount === 0) return showToast('กรุณากรอกคะแนนแก้อย่างน้อย 1 คนก่อนบันทึก');

    const btn = $('save-batch-retakes-btn');
    const prevLabel = btn.textContent;
    ex.saving = true;
    btn.disabled = true;
    btn.textContent = `กำลังบันทึก ${totalCount} คน…`;

    let savedTotal = 0;
    let reloaded = false;
    const errors = [];
    try {
      for (const examId of Object.keys(byExam)) {
        const grp = byExam[examId];
        const res = await apiCall('save_exam_attempts', { exam_id: examId, mode: 'retake', attempts: grp.attempts });
        if (!res.ok) errors.push(`${grp.title}: ${res.error || 'บันทึกไม่สำเร็จ'}`);
        else savedTotal += grp.attempts.length;
      }
      if (savedTotal > 0) {
        ex.formDirty = false;
        clearCacheByPrefix('rep_');
        clearCacheByPrefix('ex_');
      }
      if (errors.length > 0) {
        showGlobalError(`บันทึกสำเร็จ ${savedTotal}/${totalCount} คน · ไม่สำเร็จ: ${errors.join(' | ')}`);
      } else {
        showToast(passedCount > 0 ? `บันทึกคะแนนแก้ ${savedTotal} คนแล้ว (ผ่านเกณฑ์ ${passedCount} คน)` : `บันทึกคะแนนแก้ ${savedTotal} คนเรียบร้อยแล้ว`);
      }
      if (savedTotal > 0) {
        reloaded = true;
        await loadExamsAndQueue();
        prefetchBadgeCount();
      }
    } catch (err) {
      if (savedTotal > 0) {
        reloaded = true;
        clearCacheByPrefix('rep_');
        clearCacheByPrefix('ex_');
        await loadExamsAndQueue();
      }
      showGlobalError(err.message);
    } finally {
      ex.saving = false;
      const b = $('save-batch-retakes-btn');
      if (b) {
        b.disabled = false;
        if (!reloaded) b.textContent = prevLabel;
      }
    }
  }

  function updateScoreEntrySummary(container, students, maxScore, passPct) {
    const strip = $('exam-live-summary');
    if (!strip) return;
    let entered = 0, passed = 0, retake = 0, absent = 0;
    students.forEach((st) => {
      const absBtn = container.querySelector(`[data-abs-toggle="${st.id}"]`);
      const inp = container.querySelector(`[data-score-input="${st.id}"]`);
      if (absBtn && absBtn.classList.contains('active')) {
        absent++;
        entered++;
      } else if (inp && inp.value.trim() !== '') {
        const num = Number(inp.value.trim());
        if (!isNaN(num) && num >= 0 && num <= maxScore) {
          entered++;
          if (((num / maxScore) * 100) >= passPct) passed++;
          else retake++;
        }
      }
    });
    strip.innerHTML = `
      <span class="cnt-pill st-abs tabular">บันทึกแล้ว ${entered}/${students.length} คน</span>
      <span class="cnt-pill st-done tabular">ผ่านเกณฑ์ ${passed}</span>
      <span class="cnt-pill st-inc tabular">รอแก้ ${retake}</span>
      ${absent > 0 ? `<span class="cnt-pill st-abs tabular">ขาดสอบ ${absent}</span>` : ''}
    `;
    const stickyMeta = $('sticky-save-meta');
    if (stickyMeta) stickyMeta.textContent = `กรอกแล้ว ${entered}/${students.length} คน · ผ่าน ${passed} · รอแก้ ${retake}`;
  }

  function renderScoreEntry() {
    const container = $('exams-content');
    const students = getClassStudents(ex.classId);
    if (students.length === 0) {
      container.innerHTML = `<div class="empty-state">ยังไม่มีรายชื่อนักเรียนในห้องนี้</div>`;
      return;
    }
    if (ex.exams.length === 0) {
      container.innerHTML = `
        <div class="empty-state">
          <p style="margin:0 0 12px;">ยังไม่มีรายการสอบของห้องนี้</p>
          <button type="button" class="btn btn-primary" id="empty-new-exam-btn">สร้างรายการสอบแรก</button>
        </div>`;
      const nb = $('empty-new-exam-btn');
      if (nb) nb.addEventListener('click', openNewExamSheet);
      return;
    }

    const currentExam = ex.exams.find((item) => item.id === ex.currentExamId) || ex.exams[0];
    ex.currentExamId = currentExam.id;
    const maxScore = Number(currentExam.max_score);
    const passPct = Number(currentExam.pass_percent || 50);
    const minPass = calcMinPass(maxScore, passPct);
    const curCfgForLinks = loadAnswerConfig(currentExam.id, maxScore);
    const driveLinkHtml = curCfgForLinks.drive_url
      ? `<a href="${escapeHtml(curCfgForLinks.drive_url)}" target="_blank" rel="noopener noreferrer" class="btn btn-ghost btn-sm" title="เปิดไฟล์ข้อสอบใน Google Drive"><span>ไฟล์ข้อสอบ</span></a>`
      : '';

    const initMap = {};
    ex.attempts.filter((a) => a.exam_id === currentExam.id && Number(a.attempt_no) === 1).forEach((a) => {
      initMap[a.student_id] = a;
    });

    container.innerHTML = `
      <div class="card card-compact">
        <div class="form-group" style="margin-bottom:10px;">
          <label class="form-label" for="exam-select">เลือกรายการสอบ</label>
          <select id="exam-select" class="form-select">
            ${ex.exams.map((item) => `
              <option value="${escapeHtml(item.id)}" ${item.id === currentExam.id ? 'selected' : ''}>
                [ส.${escapeHtml(item.week_number)}] ${escapeHtml(item.title)} — เต็ม ${escapeHtml(item.max_score)} (ผ่าน ${escapeHtml(item.pass_percent)}%)
              </option>`).join('')}
          </select>
        </div>
        <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap; margin-bottom:10px;">
          <p class="muted" style="margin:0;">บทเรียน: <strong>${escapeHtml(currentExam.topic)}</strong> · เต็ม <strong class="tabular">${maxScore}</strong> · ผ่านตั้งแต่ <strong class="tabular">${minPass}</strong> คะแนน</p>
          <div style="display:flex; gap:6px; flex-wrap:wrap;">
            <button type="button" id="edit-exam-btn" class="btn btn-secondary btn-sm">แก้ไข</button>
            <button type="button" id="delete-exam-btn" class="btn btn-danger btn-sm">${ICON_TRASH}<span>ลบข้อสอบ</span></button>
          </div>
        </div>
        <div class="exam-action-row">
          <div class="exam-action-group">
            <button type="button" id="open-rapid-grader-btn" class="btn btn-primary btn-sm">${ICON_BOLT}<span>กดเฉลยเร็ว ก–ง</span></button>
            <button type="button" id="open-scan-sheet-btn" class="btn btn-secondary btn-sm">${ICON_PRINT}<span>สแกน A5</span></button>
            ${driveLinkHtml}
          </div>
          <div class="exam-action-group">
            <button type="button" id="copy-qinfo-btn" class="btn btn-ghost btn-sm">${ICON_COPY}<span>คัดลอก Q-Info</span></button>
            <button type="button" id="export-qinfo-csv-btn" class="btn btn-ghost btn-sm">${ICON_DOWNLOAD}<span>CSV</span></button>
          </div>
        </div>
        <div id="exam-live-summary" class="counts-row" style="padding-top:8px; border-top:1px solid var(--color-border);"></div>
      </div>

      <div class="card" style="padding:0; overflow:hidden;">
        <div id="exam-score-rows">
          ${students.map((st) => {
            const rec = initMap[st.id];
            const isAbs = rec && (String(rec.is_absent) === 'true' || rec.is_absent === true);
            const scoreVal = (!isAbs && rec && rec.score !== '' && rec.score !== null && rec.score !== undefined) ? rec.score : '';
            return `
              <div class="score-row">
                <div class="score-stu">
                  <span class="rep-seat-circle tabular">${String(st.seat_no).padStart(2, '0')}</span>
                  <div>
                    <div style="font-weight:700; line-height:1.25;">${escapeHtml(st.nickname)}</div>
                    <div class="muted" style="font-size:0.8125rem;">${escapeHtml(st.full_name)}</div>
                  </div>
                </div>
                <div class="score-controls">
                  <input type="number" inputmode="decimal" step="0.5" min="0" max="${maxScore}" class="score-input tabular" data-score-input="${escapeHtml(st.id)}" value="${escapeHtml(scoreVal)}" placeholder="/${maxScore}" aria-label="คะแนนของ ${escapeHtml(st.nickname)}" ${isAbs ? 'disabled' : ''} />
                  <button type="button" class="abs-toggle ${isAbs ? 'active' : ''}" data-abs-toggle="${escapeHtml(st.id)}" aria-pressed="${isAbs ? 'true' : 'false'}">ขาด</button>
                  <span class="live-badge" data-live-badge="${escapeHtml(st.id)}">${computeLiveBadge(scoreVal, isAbs, maxScore, passPct)}</span>
                </div>
              </div>`;
          }).join('')}
        </div>
      </div>

      <div class="sticky-save-bar">
        <span id="sticky-save-meta" class="muted tabular" style="font-size:0.875rem; font-weight:600;">กรอกแล้ว 0/${students.length} คน</span>
        <button type="button" id="save-initial-scores-btn" class="btn btn-primary">บันทึกคะแนนสอบทั้งหมด (${students.length} คน)</button>
      </div>
    `;

    $('exam-select').addEventListener('change', (e) => {
      ex.currentExamId = e.target.value;
      renderScoreEntry();
    });

    on('edit-exam-btn', 'click', () => {
      openEditExamSheet(currentExam);
    });

    on('delete-exam-btn', 'click', async () => {
      const delBtn = $('delete-exam-btn');
      if (!delBtn || delBtn.disabled || ex.saving) return;
      if (!(await confirmAction('ลบรายการสอบนี้?', `ต้องการลบ "${currentExam.title}" และคะแนนสอบทั้งหมดของชุดนี้ใช่หรือไม่?`))) return;
      delBtn.disabled = true;
      try {
        const res = await apiCall('delete_exam', { exam_id: currentExam.id });
        if (!res.ok) {
          showToast(res.error || 'ลบข้อสอบไม่สำเร็จ');
          delBtn.disabled = false;
          return;
        }
        clearCacheByPrefix('ex_');
        clearCacheByPrefix('rep_');
        clearExamTrail(currentExam.id);
        try {
          localStorage.removeItem('mf_answer_cfg_v1_' + currentExam.id);
          localStorage.removeItem('mf_retest_batch_v1_' + currentExam.id);
        } catch (_) { /* ignore */ }
        ex.currentExamId = '';
        showToast('ลบรายการสอบเรียบร้อยแล้ว');
        await loadExamsAndQueue();
        prefetchBadgeCount();
      } catch (err) {
        showToast(err && err.message ? err.message : 'เชื่อมต่อไม่สำเร็จ');
        delBtn.disabled = false;
      }
    });

    container.querySelectorAll('[data-score-input]').forEach((inp) => {
      inp.addEventListener('input', () => {
        const badgeEl = container.querySelector(`[data-live-badge="${inp.dataset.scoreInput}"]`);
        if (badgeEl) badgeEl.innerHTML = computeLiveBadge(inp.value, false, maxScore, passPct);
        updateScoreEntrySummary(container, students, maxScore, passPct);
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
        updateScoreEntrySummary(container, students, maxScore, passPct);
      });
    });

    attachKeyboardNav(container, '[data-score-input]');
    updateScoreEntrySummary(container, students, maxScore, passPct);
    on('save-initial-scores-btn', 'click', () => saveInitialScores(currentExam, students, maxScore));

    on('open-rapid-grader-btn', 'click', () => {
      if (!rapidGrader) {
        rapidGrader = createRapidGraderController({
          $,
          escapeHtml,
          showToast,
          confirmAction,
          onRecalculateAll: async ({ exam: targetExam, config: targetCfg, students: targetStudents }) => {
            if (!targetExam || !targetExam.id) return;
            const trail = loadExamTrail(targetExam.id);
            const tMax = Number(targetExam.max_score) || 10;
            const tPass = Number(targetExam.pass_percent || 50);
            const key = Array.isArray(targetCfg.answer_key) ? targetCfg.answer_key : [];
            const ptsPerQ = Number(targetCfg.points_per_q) || 1;
            const wMax = Number(targetCfg.written_max) || 0;
            const batchAttempts = [];
            let changedCount = 0;

            targetStudents.forEach((st) => {
              const entry = trail[st.id];
              if (!entry || !Array.isArray(entry.r)) return;
              let correct = 0;
              for (let i = 0; i < targetCfg.mc_count; i++) {
                if (key[i] && entry.r[i] === key[i]) correct++;
              }
              const mcScore = Number((correct * ptsPerQ).toFixed(2));
              const wScore = (wMax > 0 && entry.w !== null && entry.w !== undefined && entry.w !== '')
                ? Math.max(0, Math.min(wMax, Number(entry.w) || 0))
                : 0;
              const newTotal = Math.max(0, Math.min(tMax, Number((mcScore + wScore).toFixed(2))));
              const existing = ex.attempts.find((a) => a.exam_id === targetExam.id && a.student_id === st.id && Number(a.attempt_no || 1) === 1);
              if (!existing || existing.is_absent || Number(existing.score) !== newTotal) changedCount++;
              batchAttempts.push({ student_id: st.id, score: newTotal, is_absent: false });

              if (existing) {
                existing.score = newTotal;
                existing.is_absent = false;
                existing.passed = ((newTotal / tMax) * 100) >= tPass;
              } else {
                ex.attempts.push({
                  id: `local_${targetExam.id}_${st.id}`,
                  exam_id: targetExam.id,
                  student_id: st.id,
                  attempt_no: 1,
                  score: newTotal,
                  is_absent: false,
                  passed: ((newTotal / tMax) * 100) >= tPass
                });
              }
              const inp = container.querySelector(`[data-score-input="${st.id}"]`);
              if (inp) { inp.disabled = false; inp.value = String(newTotal); }
              const badgeEl = container.querySelector(`[data-live-badge="${st.id}"]`);
              if (badgeEl) badgeEl.innerHTML = computeLiveBadge(newTotal, false, tMax, tPass);
            });

            if (batchAttempts.length === 0) {
              return showToast('ยังไม่มีร่องรอยคำตอบรายข้อให้คำนวณใหม่');
            }
            updateScoreEntrySummary(container, targetStudents, tMax, tPass);
            const payload = { exam_id: targetExam.id, mode: 'initial', attempts: batchAttempts };
            try {
              const r = await apiCall('save_exam_attempts', payload);
              if (r && r.ok) {
                clearCacheByPrefix('rep_');
                clearCacheByPrefix('ex_');
                showToast(`คำนวณใหม่ ${batchAttempts.length} คน (คะแนนเปลี่ยน ${changedCount} คน) และซิงก์แล้ว`);
              } else {
                if (!r || r.code !== 'UNAUTHORIZED') enqueueSyncItem('save_exam_attempts', payload, `recalc:${targetExam.id}`);
                showToast(`คำนวณในเครื่องแล้ว ${batchAttempts.length} คน (เข้าคิวรอซิงก์)`);
              }
            } catch (_) {
              enqueueSyncItem('save_exam_attempts', payload, `recalc:${targetExam.id}`);
              showToast(`ออฟไลน์ — คำนวณใหม่ ${batchAttempts.length} คนแล้ว เก็บเข้าคิวรอซิงก์`);
            }
          },
          onApplyScore: (stuId, totalScore) => {
            const activeExamId = ex.currentExamId;
            const activeExamObj = ex.exams.find((item) => item.id === activeExamId) || currentExam;
            const activeMax = Number(activeExamObj ? activeExamObj.max_score : maxScore);
            const activePass = Number(activeExamObj ? (activeExamObj.pass_percent || 50) : passPct);
            const absBtn = container.querySelector(`[data-abs-toggle="${stuId}"]`);
            if (absBtn && absBtn.classList.contains('active')) {
              absBtn.classList.remove('active');
              absBtn.setAttribute('aria-pressed', 'false');
            }
            const inp = container.querySelector(`[data-score-input="${stuId}"]`);
            if (inp) {
              inp.disabled = false;
              inp.value = String(totalScore);
            }
            const badgeEl = container.querySelector(`[data-live-badge="${stuId}"]`);
            if (badgeEl) badgeEl.innerHTML = computeLiveBadge(totalScore, false, activeMax, activePass);
            updateScoreEntrySummary(container, students, activeMax, activePass);
            // Update local in-memory attempts immediately so switching tabs reflects the score right away
            if (activeExamId) {
              const existingIdx = ex.attempts.findIndex((a) => a.exam_id === activeExamId && a.student_id === stuId && Number(a.attempt_no || 1) === 1);
              const passed = activeMax > 0 ? ((Number(totalScore) / activeMax) * 100) >= activePass : false;
              const rec = {
                id: existingIdx >= 0 ? ex.attempts[existingIdx].id : `tmp_${activeExamId}_${stuId}`,
                exam_id: activeExamId,
                student_id: stuId,
                attempt_no: 1,
                score: totalScore,
                is_absent: false,
                passed
              };
              if (existingIdx >= 0) ex.attempts[existingIdx] = { ...ex.attempts[existingIdx], ...rec };
              else ex.attempts.push(rec);
              ex.queueDirty = true;
              // Persist immediately to Google Sheets; if offline, queue for automatic retry
              const attemptPayload = {
                exam_id: activeExamId,
                mode: 'initial',
                attempts: [{ student_id: stuId, score: totalScore, is_absent: false }]
              };
              const attemptKey = `attempt:${activeExamId}:${stuId}`;
              apiCall('save_exam_attempts', attemptPayload).then((r) => {
                if (r && r.ok) {
                  clearCacheByPrefix('rep_');
                  clearCacheByPrefix('ex_');
                } else {
                  if (!r || r.code !== 'UNAUTHORIZED') enqueueSyncItem('save_exam_attempts', attemptPayload, attemptKey);
                  showToast(`ซิงก์คะแนนไม่สำเร็จ: ${(r && r.error) || 'เก็บในคิวรอส่งแล้ว'}`);
                }
              }).catch(() => {
                enqueueSyncItem('save_exam_attempts', attemptPayload, attemptKey);
                showToast('ออฟไลน์ — เก็บคะแนนไว้ในคิวรอซิงก์อัตโนมัติแล้ว');
              });
            }
          }
        });
      }
      rapidGrader.open({ exam: currentExam, students });
    });

    on('open-scan-sheet-btn', 'click', () => {
      const clsObj = state.classes.find((c) => c.id === ex.classId);
      const answerCfg = loadAnswerConfig(currentExam.id, maxScore);
      try {
        localStorage.setItem('mf_scan_handoff_v1', JSON.stringify({
          exam: currentExam,
          room_name: clsObj ? clsObj.room_name : '',
          answer_cfg: answerCfg,
          students: students.map((s) => ({
            id: s.id,
            seat_no: Number(s.seat_no),
            student_code: s.student_code || '',
            full_name: s.full_name || '',
            nickname: s.nickname || ''
          })),
          saved_at: Date.now()
        }));
      } catch (_) { /* ignore quota */ }
      window.location.href = 'scan.html';
    });

    on('copy-qinfo-btn', 'click', () => {
      const latestRows = buildExamScoreRows(students, ex.attempts, currentExam, 'latest');
      const initRows = buildExamScoreRows(students, ex.attempts, currentExam, 'initial');
      const initMap = new Map(initRows.map((r) => [r.student_id, r]));
      const merged = latestRows.map((r) => {
        const absBtn = container.querySelector(`[data-abs-toggle="${r.student_id}"]`);
        const inp = container.querySelector(`[data-score-input="${r.student_id}"]`);
        const initRec = initMap.get(r.student_id);
        const isAbsOnScreen = Boolean(absBtn && absBtn.classList.contains('active'));
        const initWasAbs = Boolean(initRec && initRec.is_absent);
        if (isAbsOnScreen && (!initWasAbs || r.attempt_no <= 1)) {
          return { ...r, is_absent: true, has_score: false, score: null, status_label: 'ขาดสอบ' };
        }
        if (inp && inp.value.trim() !== '') {
          const num = Number(inp.value.trim());
          const editedFromInit = !initRec || !initRec.has_score || Number(initRec.score) !== num;
          if (!isNaN(num) && num >= 0 && num <= maxScore && (editedFromInit || !r.has_score)) {
            return { ...r, has_score: true, score: num, is_absent: false };
          }
        }
        return r;
      });
      // Pre-flight check before copying to Q-Info: warn on pending offline queue or missing written scores
      const pendingSync = getPendingSyncCount();
      const cfgCheck = loadAnswerConfig(currentExam.id, maxScore);
      const warnings = [];
      if (pendingSync > 0) warnings.push(`ยังมี ${pendingSync} รายการรอซิงก์ขึ้น Sheets`);
      if (cfgCheck.written_max > 0) {
        const trailMap = loadExamTrail(currentExam.id);
        const missingWritten = students.filter((s) => {
          const tr = trailMap[s.id];
          return tr && Array.isArray(tr.r) && (tr.w === null || tr.w === undefined || String(tr.w).trim() === '');
        }).map((s) => s.seat_no);
        if (missingWritten.length > 0) {
          warnings.push(`เลขที่ ${missingWritten.slice(0, 6).join(', ')}${missingWritten.length > 6 ? '…' : ''} ยังไม่กรอกข้อเขียน`);
        }
      }
      if (warnings.length > 0) {
        showToast(`⚠️ ตรวจสอบก่อนวาง Q-Info: ${warnings.join(' · ')}`);
      }
      openQInfoSheet(currentExam, merged, maxScore);
    });

    on('export-qinfo-csv-btn', 'click', () => {
      const clsObj = state.classes.find((c) => c.id === ex.classId);
      const initRows = buildExamScoreRows(students, ex.attempts, currentExam, 'initial');
      const latRows = buildExamScoreRows(students, ex.attempts, currentExam, 'latest');
      exportExamCsv(currentExam, clsObj ? clsObj.room_name : '', initRows, latRows);
      showToast(`ดาวน์โหลด CSV คะแนน ${latRows.length} คนเรียบร้อยแล้ว`);
    });
  }

  function computeLiveBadge(val, isAbs, maxScore, passPct) {
    if (isAbs) return `<span class="cnt-pill st-abs">ขาดสอบ</span>`;
    if (val === '' || val === null || val === undefined) return `<span class="muted" style="font-size:0.8125rem;">รอคีย์</span>`;
    const num = Number(val);
    if (isNaN(num) || num < 0 || num > maxScore) return `<span class="cnt-pill st-miss">เกินเต็ม</span>`;
    return ((num / maxScore) * 100) >= passPct ? `<span class="cnt-pill st-done">ผ่าน</span>` : `<span class="cnt-pill st-inc">รอแก้</span>`;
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
          inp.focus();
          return showToast(`คะแนนของ ${st.nickname} ต้องอยู่ระหว่าง 0–${maxScore}`);
        }
        attempts.push({ student_id: st.id, is_absent: false, score: num });
      }
    }
    if (attempts.length === 0) return showToast('ยังไม่ได้กรอกคะแนนหรือเลือกขาดสอบ');

    const btn = $('save-initial-scores-btn');
    const prevLabel = btn.textContent;
    ex.saving = true;
    btn.disabled = true;
    btn.textContent = 'กำลังบันทึก…';
    try {
      const res = await apiCall('save_exam_attempts', { exam_id: currentExam.id, mode: 'initial', attempts });
      if (!res.ok) return showGlobalError(res.error || 'บันทึกคะแนนไม่สำเร็จ');
      ex.formDirty = false;
      clearCacheByPrefix('rep_');
      clearCacheByPrefix('ex_');
      showToast(`บันทึกคะแนนสอบ ${attempts.length} คนเรียบร้อยแล้ว`);
      await loadExamsAndQueue();
      prefetchBadgeCount();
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
    ex.editingExamId = '';
    if ($('new-exam-heading')) $('new-exam-heading').textContent = 'สร้างรายการสอบใหม่';
    if ($('create-exam-submit-btn')) $('create-exam-submit-btn').textContent = 'สร้างข้อสอบและไปกรอกคะแนน';
    $('new-exam-date').value = localTodayIso();
    $('new-exam-title').value = '';
    $('new-exam-topic').value = '';
    $('new-exam-max').value = '10';
    $('new-exam-pass').value = '50';
    $('new-exam-sheet').classList.remove('hidden');
    $('new-exam-title').focus();
  }

  function openEditExamSheet(examObj) {
    if (!examObj) return;
    ex.editingExamId = examObj.id;
    if ($('new-exam-heading')) $('new-exam-heading').textContent = 'แก้ไขรายการสอบ';
    if ($('create-exam-submit-btn')) $('create-exam-submit-btn').textContent = 'บันทึกการแก้ไขข้อสอบ';
    $('new-exam-date').value = String(examObj.exam_date || localTodayIso()).slice(0, 10);
    $('new-exam-title').value = examObj.title || '';
    $('new-exam-topic').value = examObj.topic || '';
    $('new-exam-max').value = String(examObj.max_score || 10);
    $('new-exam-pass').value = String(examObj.pass_percent || 50);
    $('new-exam-sheet').classList.remove('hidden');
    $('new-exam-title').focus();
  }

  function closeNewExamSheet() {
    ex.editingExamId = '';
    $('new-exam-sheet').classList.add('hidden');
  }

  async function handleCreateExamSubmit(e) {
    e.preventDefault();
    const isEdit = Boolean(ex.editingExamId);
    const btn = $('create-exam-submit-btn');
    const prev = btn.textContent;
    btn.disabled = true;
    btn.textContent = isEdit ? 'กำลังบันทึก…' : 'กำลังสร้าง…';
    try {
      const payload = {
        title: $('new-exam-title').value.trim(),
        topic: $('new-exam-topic').value.trim(),
        exam_date: $('new-exam-date').value,
        max_score: Number($('new-exam-max').value),
        pass_percent: Number($('new-exam-pass').value || 50)
      };
      const res = isEdit
        ? await apiCall('update_exam', { exam_id: ex.editingExamId, ...payload })
        : await apiCall('create_exam', { class_id: ex.classId, ...payload });
      if (!res.ok) return showGlobalError(res.error || (isEdit ? 'แก้ไขข้อสอบไม่สำเร็จ' : 'สร้างข้อสอบไม่สำเร็จ'));
      clearCacheByPrefix('rep_');
      clearCacheByPrefix('ex_');
      ex.currentExamId = res.exam.id;
      if (!isEdit) ex.subTab = 'scores';
      closeNewExamSheet();
      showToast(isEdit ? 'แก้ไขรายการสอบเรียบร้อยแล้ว' : 'สร้างรายการสอบเรียบร้อยแล้ว');
      await loadExamsAndQueue();
    } catch (err) {
      showGlobalError(err.message);
    } finally {
      btn.disabled = false;
      btn.textContent = prev;
    }
  }

  let qinfoCtx = null;
  function closeQInfoSheet() {
    const sh = $('qinfo-copy-sheet');
    if (sh) sh.classList.add('hidden');
    qinfoCtx = null;
  }

  function renderQInfoPreview() {
    if (!qinfoCtx) return;
    const { merged, maxScore } = qinfoCtx;
    const targetInp = $('qinfo-target-max');
    const roundWrap = $('qinfo-round-wrap');
    const roundSel = $('qinfo-round-mode');
    const box = $('qinfo-preview-box');
    const rawVal = targetInp ? targetInp.value.trim() : '';
    const parsed = rawVal === '' ? maxScore : Number(rawVal);
    const validTarget = Number.isFinite(parsed) && parsed > 0 ? parsed : maxScore;
    const isScaled = validTarget !== maxScore;
    const roundMode = isScaled ? ((roundSel && roundSel.value) || 'round') : 'exact';
    if (roundWrap) roundWrap.classList.toggle('hidden', !isScaled);

    $('qinfo-presets').querySelectorAll('[data-qi-preset]').forEach((btn) => {
      btn.classList.toggle('active', Number(btn.dataset.qiPreset) === validTarget);
    });

    const filledCount = merged.filter((r) => r.has_score).length;
    const { blank, absent } = summarizeMissingSeats(merged);
    const sampleRow = merged.find((r) => r.has_score);
    let sampleText = '';
    if (sampleRow) {
      let sVal = isScaled ? (Number(sampleRow.score) / maxScore) * validTarget : Number(sampleRow.score);
      if (roundMode === 'round') sVal = Math.round(sVal);
      else if (roundMode === 'ceil') sVal = Math.ceil(sVal);
      else if (roundMode === 'half') sVal = Math.round(sVal * 2) / 2;
      else sVal = Number(sVal.toFixed(2));
      sampleText = `<div class="muted" style="font-size:0.8125rem; margin-top:4px;">ตัวอย่าง: เลขที่ ${sampleRow.seat_no} (${escapeHtml(sampleRow.nickname)}) ${sampleRow.score}/${maxScore} → <strong class="tabular">${sVal}/${validTarget}</strong></div>`;
    }
    const warns = [];
    if (blank.length > 0) warns.push(`ยังไม่กรอกเลขที่ ${blank.join(', ')}`);
    if (absent.length > 0) warns.push(`ขาดสอบเลขที่ ${absent.join(', ')}`);
    const warnHtml = warns.length > 0
      ? `<div class="qinfo-warn">⚠ ${escapeHtml(warns.join(' · '))} (จะเว้นบรรทัดว่างให้เพื่อไม่ให้เลขที่เลื่อน)</div>`
      : `<div class="qinfo-ok">✓ ข้อมูลครบทุกคน พร้อมวางลง Q-Info ได้ทันที</div>`;
    if (box) {
      box.innerHTML = `<div style="font-weight:600;" class="tabular">พร้อมคัดลอก ${filledCount}/${merged.length} คน ${isScaled ? `· ปรับเต็ม ${validTarget}` : `· เต็มเดิม ${maxScore}`}</div>${sampleText}${warnHtml}`;
    }
  }

  function openQInfoSheet(exam, merged, maxScore) {
    qinfoCtx = { exam, merged, maxScore };
    const sh = $('qinfo-copy-sheet');
    if (!sh) return;
    $('qinfo-sheet-sub').textContent = `${exam.title} · คะแนนเต็มเดิม ${maxScore}`;
    const presetSet = Array.from(new Set([maxScore, 10, 5])).filter((n) => n > 0);
    $('qinfo-presets').innerHTML = presetSet.map((val) => `
      <button type="button" class="pill-btn tabular ${val === maxScore ? 'active' : ''}" data-qi-preset="${val}">
        ${val === maxScore ? `เต็มเดิม (${val})` : `เต็ม ${val}`}
      </button>`).join('');
    $('qinfo-presets').querySelectorAll('[data-qi-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        $('qinfo-target-max').value = btn.dataset.qiPreset;
        renderQInfoPreview();
      });
    });
    $('qinfo-target-max').value = String(maxScore);
    $('qinfo-round-mode').value = 'round';
    renderQInfoPreview();
    sh.classList.remove('hidden');
  }

  function bindEvents() {
    on('new-exam-btn', 'click', openNewExamSheet);
    on('close-exam-sheet-btn', 'click', closeNewExamSheet);
    on('new-exam-sheet', 'click', (e) => { if (e.target === $('new-exam-sheet')) closeNewExamSheet(); });
    on('close-rapid-grader-btn', 'click', () => { if (rapidGrader) rapidGrader.close(); });
    on('rapid-grader-sheet', 'click', (e) => { if (e.target === $('rapid-grader-sheet') && rapidGrader) rapidGrader.close(); });
    on('close-qinfo-sheet-btn', 'click', closeQInfoSheet);
    on('qinfo-copy-sheet', 'click', (e) => { if (e.target === $('qinfo-copy-sheet')) closeQInfoSheet(); });
    on('qinfo-target-max', 'input', renderQInfoPreview);
    on('qinfo-round-mode', 'change', renderQInfoPreview);
    on('qinfo-confirm-copy-btn', 'click', async () => {
      if (!qinfoCtx) return;
      const { merged, maxScore } = qinfoCtx;
      const rawVal = $('qinfo-target-max').value.trim();
      const parsed = rawVal === '' ? maxScore : Number(rawVal);
      const validTarget = Number.isFinite(parsed) && parsed > 0 ? parsed : maxScore;
      const isScaled = validTarget !== maxScore;
      const roundMode = isScaled ? ($('qinfo-round-mode').value || 'round') : 'exact';
      const tsv = formatQInfoTsv(merged, {
        includeMeta: false,
        absentValue: '',
        srcMax: maxScore,
        scaleToMax: validTarget,
        roundMode
      });
      try {
        await copyTextSafely(tsv);
        const filledCount = merged.filter((r) => r.has_score).length;
        closeQInfoSheet();
        showToast(`คัดลอก ${filledCount}/${merged.length} คน${isScaled ? ` (ปรับเต็ม ${validTarget})` : ''} แล้ว`);
      } catch (err) {
        showToast(err && err.message ? err.message : 'คัดลอกไม่สำเร็จ');
      }
    });
    on('exams-content', 'input', (e) => {
      if (e.target && (e.target.matches('[data-score-input]') || e.target.matches('[data-retake-input]'))) {
        ex.formDirty = true;
      }
    });
    on('new-exam-form', 'submit', handleCreateExamSubmit);
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      const qs = $('qinfo-copy-sheet');
      if (qs && !qs.classList.contains('hidden')) { closeQInfoSheet(); return; }
      const ns = $('new-exam-sheet');
      if (ns && !ns.classList.contains('hidden')) closeNewExamSheet();
    });
    document.querySelectorAll('[data-exam-subtab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        ex.subTab = btn.dataset.examSubtab;
        renderSubTabs();
        if (ex.subTab === 'queue' && ex.queueDirty) {
          ex.queueDirty = false;
          clearCacheByPrefix('ex_');
          loadExamsAndQueue();
        } else {
          renderExamsBody();
        }
      });
    });
  }

  function hasUnsavedEdits() {
    if (ex.formDirty) return true;
    const container = $('exams-content');
    if (!container) return false;
    return Array.from(container.querySelectorAll('[data-retake-input]')).some((el) => String(el.value || '').trim() !== '');
  }

  return { bindEvents, refresh: loadExamsAndQueue, prefetchBadgeCount, hasUnsavedEdits };
}
