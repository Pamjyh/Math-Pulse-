// ============================================================================
// MathFlow ป.4-6 — Rapid Answer-Key Tap Grader (ก ข ค ง + Written Score)
// Local-first key persistence with JSON contract export/import for docx chat
// ============================================================================

const CHOICES = ['ก', 'ข', 'ค', 'ง'];
const KEY_PREFIX = 'mf_answer_cfg_v1_';

export function loadAnswerConfig(examId, fallbackMax = 10) {
  try {
    const raw = localStorage.getItem(KEY_PREFIX + examId);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && Number(parsed.mc_count) >= 1) {
        return normalizeAnswerConfig(parsed);
      }
    }
  } catch (_) { /* ignore */ }
  const defaultMc = Math.max(5, Math.min(50, Math.round(Number(fallbackMax) || 10)));
  return normalizeAnswerConfig({
    mc_count: defaultMc,
    points_per_q: 1,
    written_max: 0,
    answer_key: Array(defaultMc).fill('')
  });
}

export function saveAnswerConfig(examId, cfg) {
  const norm = normalizeAnswerConfig(cfg);
  try {
    localStorage.setItem(KEY_PREFIX + examId, JSON.stringify(norm));
  } catch (_) { /* ignore quota */ }
  return norm;
}

export function normalizeAnswerConfig(cfg) {
  const mcCount = Math.max(1, Math.min(50, Math.round(Number(cfg.mc_count) || 10)));
  const pointsPerQ = Math.max(0.25, Math.min(20, Number(cfg.points_per_q) || 1));
  const writtenMax = Math.max(0, Math.min(200, Number(cfg.written_max) || 0));
  const keyArr = Array.isArray(cfg.answer_key) ? cfg.answer_key.slice(0, mcCount) : [];
  while (keyArr.length < mcCount) keyArr.push('');
  const cleanKey = keyArr.map((v) => {
    const s = String(v || '').trim();
    if (CHOICES.includes(s)) return s;
    const upper = s.toUpperCase();
    if (upper === 'A' || s === '1') return 'ก';
    if (upper === 'B' || s === '2') return 'ข';
    if (upper === 'C' || s === '3') return 'ค';
    if (upper === 'D' || s === '4') return 'ง';
    return '';
  });
  return {
    mc_count: mcCount,
    points_per_q: pointsPerQ,
    written_max: writtenMax,
    answer_key: cleanKey
  };
}

export function createRapidGraderController({ $, escapeHtml, showToast, onApplyScore }) {
  const rg = {
    exam: null,
    students: [],
    studentIdx: 0,
    config: null,
    responses: [],
    writtenScore: '',
    mode: 'grade', // 'grade' | 'key'
    isOpen: false,
    keyListenerAttached: false
  };

  function getSheet() { return $('rapid-grader-sheet'); }

  function calcResult() {
    const cfg = rg.config;
    let correct = 0;
    let keyed = 0;
    let answered = 0;
    for (let i = 0; i < cfg.mc_count; i++) {
      const k = cfg.answer_key[i];
      const r = rg.responses[i] || '';
      if (k) keyed++;
      if (r) answered++;
      if (k && r && k === r) correct++;
    }
    const mcScore = Number((correct * cfg.points_per_q).toFixed(2));
    const wRaw = String(rg.writtenScore ?? '').trim();
    const wNum = wRaw === '' ? 0 : Math.max(0, Math.min(cfg.written_max, Number(wRaw) || 0));
    const total = Number((mcScore + wNum).toFixed(2));
    const examMax = Number(rg.exam.max_score);
    const clampedTotal = Number(Math.min(examMax, total).toFixed(2));
    const cfgMax = Number((cfg.mc_count * cfg.points_per_q + cfg.written_max).toFixed(2));
    return { correct, keyed, answered, mcScore, wNum, total, clampedTotal, examMax, cfgMax };
  }

  function open({ exam, students, initialStudentId = '' }) {
    if (!exam || !students || students.length === 0) {
      showToast('ยังไม่มีรายชื่อนักเรียนสำหรับตรวจ');
      return;
    }
    rg.exam = exam;
    rg.students = [...students].sort((a, b) => Number(a.seat_no) - Number(b.seat_no));
    rg.studentIdx = Math.max(0, rg.students.findIndex((s) => s.id === initialStudentId));
    rg.config = loadAnswerConfig(exam.id, exam.max_score);
    rg.responses = Array(rg.config.mc_count).fill('');
    rg.writtenScore = '';
    const hasAnyKey = rg.config.answer_key.some(Boolean);
    rg.mode = hasAnyKey ? 'grade' : 'key';
    rg.isOpen = true;

    const sheet = getSheet();
    if (!sheet) return;
    sheet.classList.remove('hidden');
    if (!rg.keyListenerAttached) {
      document.addEventListener('keydown', handleKeydown);
      rg.keyListenerAttached = true;
    }
    render();
  }

  function close() {
    rg.isOpen = false;
    const sheet = getSheet();
    if (sheet) sheet.classList.add('hidden');
  }

  function resetCurrentResponses() {
    rg.responses = Array(rg.config.mc_count).fill('');
    rg.writtenScore = '';
  }

  function handleKeydown(e) {
    if (!rg.isOpen) return;
    if (e.key === 'Escape') {
      close();
      return;
    }
    const tag = (e.target && e.target.tagName) ? e.target.tagName.toLowerCase() : '';
    if (tag === 'input' || tag === 'textarea' || tag === 'select') return;

    const map = { '1': 'ก', '2': 'ข', '3': 'ค', '4': 'ง', 'a': 'ก', 'b': 'ข', 'c': 'ค', 'd': 'ง', 'A': 'ก', 'B': 'ข', 'C': 'ค', 'D': 'ง', 'ก': 'ก', 'ข': 'ข', 'ค': 'ค', 'ง': 'ง' };
    const choice = map[e.key];
    if (choice) {
      e.preventDefault();
      fillNextSlot(choice);
    } else if (e.key === 'Backspace' || e.key === '0') {
      e.preventDefault();
      clearLastFilledSlot();
    } else if (e.key === 'Enter' && rg.mode === 'grade') {
      e.preventDefault();
      applyAndAdvance(true);
    }
  }

  function fillNextSlot(choice) {
    const arr = rg.mode === 'key' ? rg.config.answer_key : rg.responses;
    let idx = arr.findIndex((v) => !v);
    if (idx === -1) return;
    arr[idx] = choice;
    if (rg.mode === 'key') {
      saveAnswerConfig(rg.exam.id, rg.config);
    }
    render();
  }

  function clearLastFilledSlot() {
    const arr = rg.mode === 'key' ? rg.config.answer_key : rg.responses;
    for (let i = arr.length - 1; i >= 0; i--) {
      if (arr[i]) {
        arr[i] = '';
        if (rg.mode === 'key') saveAnswerConfig(rg.exam.id, rg.config);
        render();
        return;
      }
    }
  }

  function applyAndAdvance(goNext = true) {
    const st = rg.students[rg.studentIdx];
    if (!st) return;
    const res = calcResult();
    if (res.keyed === 0) {
      showToast('กรุณาตั้งเฉลยอย่างน้อย 1 ข้อก่อนตรวจครับ');
      rg.mode = 'key';
      render();
      return;
    }
    if (typeof onApplyScore === 'function') {
      onApplyScore(st.id, res.clampedTotal, res);
    }
    const maxNote = res.total > res.examMax ? ` (ปรับไม่เกินเต็ม ${res.examMax})` : '';
    showToast(`ให้คะแนน ${st.nickname} = ${res.clampedTotal}/${res.examMax}${maxNote}`);
    if (goNext && rg.studentIdx < rg.students.length - 1) {
      rg.studentIdx++;
      resetCurrentResponses();
      render();
    } else {
      resetCurrentResponses();
      render();
    }
  }

  function render() {
    const mount = $('rapid-grader-body');
    const titleEl = $('rapid-grader-title');
    if (!mount || !rg.exam) return;
    const st = rg.students[rg.studentIdx];
    const cfg = rg.config;
    const res = calcResult();
    const minPass = Number(((Number(rg.exam.max_score) * Number(rg.exam.pass_percent || 50)) / 100).toFixed(2));
    const willPass = res.clampedTotal >= minPass;

    if (titleEl) {
      titleEl.textContent = `กดเฉลยเร็ว ก–ง · ${rg.exam.title}`;
    }

    const mismatchWarn = Math.abs(res.cfgMax - res.examMax) > 0.001
      ? `<div class="alert alert-warn" style="margin-bottom:10px; font-size:0.8125rem;">รวมจากโครงสร้างข้อ (${res.cfgMax}) ไม่ตรงคะแนนเต็มรายการสอบ (${res.examMax}) — ตรวจจำนวนข้อหรือคะแนนต่อข้ออีกครั้งครับ</div>`
      : '';

    const modeTabs = `
      <div class="subtab-bar" style="max-width:none; margin-bottom:12px;">
        <button type="button" class="subtab-btn ${rg.mode === 'grade' ? 'active' : ''}" data-rg-mode="grade">ตรวจนักเรียน</button>
        <button type="button" class="subtab-btn ${rg.mode === 'key' ? 'active' : ''}" data-rg-mode="key">ตั้งเฉลย (${res.keyed}/${cfg.mc_count} ข้อ)</button>
      </div>`;

    if (rg.mode === 'key') {
      const rowsHtml = Array.from({ length: cfg.mc_count }, (_, i) => {
        const cur = cfg.answer_key[i] || '';
        return `
          <div class="rg-row">
            <span class="rg-qno tabular">${i + 1}</span>
            <div class="rg-choices">
              ${CHOICES.map((ch) => `
                <button type="button" class="rg-btn ${cur === ch ? 'active-key' : ''}" data-rg-key="${i}:${ch}" aria-pressed="${cur === ch}">${ch}</button>
              `).join('')}
            </div>
          </div>`;
      }).join('');

      mount.innerHTML = `
        ${modeTabs}
        <p class="muted" style="margin:0 0 10px; font-size:0.8125rem;">
          เฉลยเก็บไว้บนเครื่องนี้ (กดคีย์ <strong>1–4</strong> หรือ <strong>ก–ง</strong> เพื่อกรอกต่อเนื่องได้) ·
          แชร์ข้ามเครื่องได้ผ่านปุ่มคัดลอก JSON ด้านล่าง
        </p>
        <div class="form-row" style="margin-bottom:10px;">
          <div class="form-group" style="margin-bottom:0;">
            <label class="form-label" for="rg-mc-count">จำนวนข้อกา (1–50)</label>
            <input id="rg-mc-count" type="number" inputmode="numeric" min="1" max="50" value="${cfg.mc_count}" class="form-input tabular" />
          </div>
          <div class="form-group" style="margin-bottom:0;">
            <label class="form-label" for="rg-pts-q">คะแนน/ข้อ</label>
            <input id="rg-pts-q" type="number" inputmode="decimal" step="0.25" min="0.25" max="20" value="${cfg.points_per_q}" class="form-input tabular" />
          </div>
          <div class="form-group" style="margin-bottom:0;">
            <label class="form-label" for="rg-w-max">ข้อเขียนเต็ม</label>
            <input id="rg-w-max" type="number" inputmode="decimal" step="0.5" min="0" max="200" value="${cfg.written_max}" class="form-input tabular" />
          </div>
        </div>
        ${mismatchWarn}
        <div class="rg-grid">${rowsHtml}</div>
        <div style="display:flex; gap:8px; flex-wrap:wrap; margin-top:12px;">
          <button type="button" class="btn btn-primary" style="flex:1;" data-rg-mode="grade">เสร็จแล้ว เริ่มตรวจนักเรียน</button>
          <button type="button" class="btn btn-secondary btn-sm" id="rg-copy-json-btn">คัดลอก JSON</button>
          <button type="button" class="btn btn-secondary btn-sm" id="rg-paste-json-btn">วาง JSON</button>
          <button type="button" class="btn btn-secondary btn-sm" id="rg-clear-key-btn">ล้างเฉลย</button>
        </div>
      `;
    } else {
      const rowsHtml = Array.from({ length: cfg.mc_count }, (_, i) => {
        const key = cfg.answer_key[i] || '';
        const ans = rg.responses[i] || '';
        let stateCls = '';
        if (ans && key) stateCls = ans === key ? 'is-right' : 'is-wrong';
        return `
          <div class="rg-row ${stateCls}">
            <span class="rg-qno tabular">${i + 1}</span>
            <div class="rg-choices">
              ${CHOICES.map((ch) => {
                const selected = ans === ch;
                const btnCls = selected ? (key ? (ans === key ? 'active-right' : 'active-wrong') : 'active-key') : '';
                return `<button type="button" class="rg-btn ${btnCls}" data-rg-ans="${i}:${ch}" aria-pressed="${selected}">${ch}</button>`;
              }).join('')}
            </div>
            <span class="rg-key-hint muted">${key ? `เฉลย ${key}` : '—'}</span>
          </div>`;
      }).join('');

      mount.innerHTML = `
        ${modeTabs}
        ${mismatchWarn}
        <div class="rg-student-bar">
          <button type="button" class="btn btn-secondary btn-sm" id="rg-prev-stu" ${rg.studentIdx <= 0 ? 'disabled' : ''} aria-label="นักเรียนก่อนหน้า">ก่อนหน้า</button>
          <select id="rg-stu-select" class="form-select" style="flex:1;" aria-label="เลือกนักเรียน">
            ${rg.students.map((s, idx) => `
              <option value="${idx}" ${idx === rg.studentIdx ? 'selected' : ''}>เลขที่ ${s.seat_no} — ${escapeHtml(s.nickname)} (${escapeHtml(s.full_name)})</option>
            `).join('')}
          </select>
          <button type="button" class="btn btn-secondary btn-sm" id="rg-next-stu" ${rg.studentIdx >= rg.students.length - 1 ? 'disabled' : ''} aria-label="นักเรียนถัดไป">ถัดไป</button>
        </div>

        <div class="rg-score-strip">
          <div>
            <span class="muted" style="font-size:0.8125rem;">ข้อกาถูก</span>
            <div class="tabular" style="font-weight:700; font-size:1.125rem;">${res.correct}/${res.keyed} ข้อ (${res.mcScore})</div>
          </div>
          ${cfg.written_max > 0 ? `
            <div style="display:flex; align-items:center; gap:6px;">
              <label for="rg-written-input" class="muted" style="font-size:0.8125rem; white-space:nowrap;">ข้อเขียน</label>
              <input id="rg-written-input" type="number" inputmode="decimal" step="0.5" min="0" max="${cfg.written_max}" value="${escapeHtml(rg.writtenScore)}" placeholder="/${cfg.written_max}" class="score-input tabular" />
            </div>` : ''}
          <div style="text-align:right;">
            <span class="muted" style="font-size:0.8125rem;">รวมคะแนน</span>
            <div id="rg-live-total" class="tabular" style="font-weight:700; font-size:1.25rem; color:${willPass ? 'var(--st-done-fg)' : 'var(--st-inc-fg)'};">
              ${res.clampedTotal}/${res.examMax}
            </div>
          </div>
        </div>

        <div class="rg-grid">${rowsHtml}</div>

        <div style="display:flex; gap:8px; flex-wrap:wrap; margin-top:12px;">
          <button type="button" class="btn btn-secondary btn-sm" id="rg-clear-ans-btn">ล้างคำตอบ</button>
          <button type="button" class="btn btn-primary" style="flex:1;" id="rg-apply-next-btn">
            ใส่คะแนน${st ? ` ${escapeHtml(st.nickname)}` : ''} ${rg.studentIdx < rg.students.length - 1 ? '& ไปคนถัดไป' : '(คนสุดท้าย)'}
          </button>
        </div>
        <p class="muted" style="margin:8px 0 0; font-size:0.75rem;">
          คีย์ลัด: กด <strong>1/2/3/4</strong> หรือ <strong>ก/ข/ค/ง</strong> เพื่อไล่ข้อ · <strong>Backspace</strong> ลบข้อล่าสุด · <strong>Enter</strong> ใส่คะแนนแล้วไปคนถัดไป (อย่าลืมกด "บันทึกคะแนนสอบทั้งหมด" หลังตรวจเสร็จ)
        </p>
      `;
    }

    bindBodyEvents(mount);
  }

  function bindBodyEvents(mount) {
    mount.querySelectorAll('[data-rg-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        rg.mode = btn.dataset.rgMode;
        render();
      });
    });

    const mcInp = $('rg-mc-count');
    const ptsInp = $('rg-pts-q');
    const wMaxInp = $('rg-w-max');
    const applyCfgInputs = () => {
      rg.config = saveAnswerConfig(rg.exam.id, {
        mc_count: mcInp ? mcInp.value : rg.config.mc_count,
        points_per_q: ptsInp ? ptsInp.value : rg.config.points_per_q,
        written_max: wMaxInp ? wMaxInp.value : rg.config.written_max,
        answer_key: rg.config.answer_key
      });
      rg.responses = rg.responses.slice(0, rg.config.mc_count);
      while (rg.responses.length < rg.config.mc_count) rg.responses.push('');
      render();
    };
    if (mcInp) mcInp.addEventListener('change', applyCfgInputs);
    if (ptsInp) ptsInp.addEventListener('change', applyCfgInputs);
    if (wMaxInp) wMaxInp.addEventListener('change', applyCfgInputs);

    mount.querySelectorAll('[data-rg-key]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const [iStr, ch] = btn.dataset.rgKey.split(':');
        const idx = Number(iStr);
        rg.config.answer_key[idx] = rg.config.answer_key[idx] === ch ? '' : ch;
        saveAnswerConfig(rg.exam.id, rg.config);
        render();
      });
    });

    mount.querySelectorAll('[data-rg-ans]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const [iStr, ch] = btn.dataset.rgAns.split(':');
        const idx = Number(iStr);
        rg.responses[idx] = rg.responses[idx] === ch ? '' : ch;
        render();
      });
    });

    const clearKeyBtn = $('rg-clear-key-btn');
    if (clearKeyBtn) clearKeyBtn.addEventListener('click', () => {
      rg.config.answer_key = Array(rg.config.mc_count).fill('');
      saveAnswerConfig(rg.exam.id, rg.config);
      render();
    });

    const copyJsonBtn = $('rg-copy-json-btn');
    if (copyJsonBtn) copyJsonBtn.addEventListener('click', async () => {
      const payload = JSON.stringify({
        title: rg.exam.title,
        topic: rg.exam.topic,
        ...rg.config
      }, null, 2);
      try {
        await navigator.clipboard.writeText(payload);
        showToast('คัดลอก JSON เฉลยแล้ว (นำไปวางในหน้าสแกน A5 หรือแชทออกข้อสอบได้)');
      } catch (_) {
        window.prompt('คัดลอก JSON นี้:', payload);
      }
    });

    const pasteJsonBtn = $('rg-paste-json-btn');
    if (pasteJsonBtn) pasteJsonBtn.addEventListener('click', () => {
      const raw = window.prompt('วาง JSON เฉลยจากแชทออกข้อสอบ หรือจากเครื่องอื่น:');
      if (!raw) return;
      try {
        const parsed = JSON.parse(raw);
        rg.config = saveAnswerConfig(rg.exam.id, parsed);
        rg.responses = Array(rg.config.mc_count).fill('');
        showToast('นำเข้าเฉลยเรียบร้อยแล้ว');
        render();
      } catch (_) {
        showToast('รูปแบบ JSON ไม่ถูกต้อง');
      }
    });

    const stuSel = $('rg-stu-select');
    if (stuSel) stuSel.addEventListener('change', (e) => {
      rg.studentIdx = Number(e.target.value) || 0;
      resetCurrentResponses();
      render();
    });

    const prevBtn = $('rg-prev-stu');
    if (prevBtn) prevBtn.addEventListener('click', () => {
      if (rg.studentIdx > 0) {
        rg.studentIdx--;
        resetCurrentResponses();
        render();
      }
    });

    const nextBtn = $('rg-next-stu');
    if (nextBtn) nextBtn.addEventListener('click', () => {
      if (rg.studentIdx < rg.students.length - 1) {
        rg.studentIdx++;
        resetCurrentResponses();
        render();
      }
    });

    const wInp = $('rg-written-input');
    if (wInp) wInp.addEventListener('input', () => {
      rg.writtenScore = wInp.value;
      const res = calcResult();
      const totalEl = $('rg-live-total');
      if (totalEl) {
        const minPass = Number(((Number(rg.exam.max_score) * Number(rg.exam.pass_percent || 50)) / 100).toFixed(2));
        totalEl.textContent = `${res.clampedTotal}/${res.examMax}`;
        totalEl.style.color = res.clampedTotal >= minPass ? 'var(--st-done-fg)' : 'var(--st-inc-fg)';
      }
    });

    const clearAnsBtn = $('rg-clear-ans-btn');
    if (clearAnsBtn) clearAnsBtn.addEventListener('click', () => {
      resetCurrentResponses();
      render();
    });

    const applyBtn = $('rg-apply-next-btn');
    if (applyBtn) applyBtn.addEventListener('click', () => applyAndAdvance(true));
  }

  return { open, close };
}
