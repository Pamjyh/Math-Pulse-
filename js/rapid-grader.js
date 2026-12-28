// ============================================================================
// MathFlow ป.4-6 — Rapid Answer-Key Tap Grader (ก ข ค ง + Written + Audit Trail)
// Local-first key & per-student trail shared with A5 OMR Scanner
// ============================================================================
import { apiCall } from './api.js?v=5.1';
import { enqueueSyncItem } from './sync-queue.js?v=5.11';
import {
  loadExamTrail,
  saveExamTrail,
  saveStudentTrail,
  getStudentTrail,
  clearExamTrail,
  formatThaiShortTime,
  computeItemAnalysis,
  exportTrailCsv
} from './grading-trail.js?v=5.11';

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

export function saveAnswerConfig(examId, cfg, { syncRemote = true } = {}) {
  const norm = normalizeAnswerConfig(cfg);
  const nextStr = JSON.stringify(norm);
  let changed = true;
  try {
    const prevStr = localStorage.getItem(KEY_PREFIX + examId);
    if (prevStr === nextStr) {
      changed = false;
    } else {
      localStorage.setItem(KEY_PREFIX + examId, nextStr);
    }
  } catch (_) { /* ignore quota */ }
  if (changed && syncRemote && examId && typeof apiCall === 'function') {
    const payload = { exam_id: examId, config: norm };
    const dKey = `cfg:${examId}`;
    apiCall('save_exam_config', payload)
      .then((r) => {
        if (!r || !r.ok) {
          if (!r || r.code !== 'UNAUTHORIZED') enqueueSyncItem('save_exam_config', payload, dKey);
        }
      })
      .catch(() => {
        enqueueSyncItem('save_exam_config', payload, dKey);
      });
  }
  return norm;
}

export function normalizeRetestTemplates(raw, mcCount) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out = {};
  let count = 0;
  for (const [k, v] of Object.entries(raw)) {
    const qNo = Math.round(Number(k));
    if (!Number.isFinite(qNo) || qNo < 1 || qNo > mcCount) continue;
    if (!v || typeof v !== 'object' || typeof v.text !== 'string' || !v.text.trim()) continue;
    const entry = {
      skill: typeof v.skill === 'string' ? v.skill.trim().slice(0, 60) : '',
      text: v.text.trim().slice(0, 300),
      unit: typeof v.unit === 'string' ? v.unit.trim().slice(0, 30) : ''
    };
    if (Array.isArray(v.pick)) {
      const cleanPick = v.pick
        .filter((row) => Array.isArray(row) && row.length >= 1 && row.length <= 4 && row.every((n) => Number.isFinite(Number(n))))
        .map((row) => row.map((n) => Number(n)))
        .slice(0, 30);
      if (cleanPick.length > 0) entry.pick = cleanPick;
    }
    if (typeof v.ans === 'string' && v.ans.trim()) {
      const cleanAns = v.ans.trim().slice(0, 120);
      if (/^[a-d0-9+\-*/().\s]+$/i.test(cleanAns)) entry.ans = cleanAns;
    }
    out[String(qNo)] = entry;
    count++;
  }
  return count > 0 ? out : null;
}

export function normalizeWrittenItems(raw) {
  if (!Array.isArray(raw)) return null;
  const out = [];
  for (let i = 0; i < raw.length && out.length < 15; i++) {
    const v = raw[i];
    if (!v || typeof v !== 'object' || typeof v.text !== 'string' || !v.text.trim()) continue;
    const item = {
      num: Math.max(1, Math.min(99, Math.round(Number(v.num) || (out.length + 1)))),
      text: v.text.trim().slice(0, 400),
      pts: Math.max(0, Math.min(50, Number(v.pts) || 0)),
      lines: Math.max(1, Math.min(12, Math.round(Number(v.lines) || 3)))
    };
    out.push(item);
  }
  return out.length > 0 ? out : null;
}

export function normalizeDriveUrl(raw) {
  if (typeof raw !== 'string') return '';
  const url = raw.trim();
  if (/^https:\/\/(drive|docs)\.google\.com\/[^\s"'<>]+$/i.test(url)) return url.slice(0, 500);
  return '';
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
  const norm = {
    mc_count: mcCount,
    points_per_q: pointsPerQ,
    written_max: writtenMax,
    answer_key: cleanKey
  };
  const templates = normalizeRetestTemplates(cfg.retest_templates, mcCount);
  if (templates) norm.retest_templates = templates;
  const writtenItems = normalizeWrittenItems(cfg.written_items);
  if (writtenItems) norm.written_items = writtenItems;
  const driveUrl = normalizeDriveUrl(cfg.drive_url);
  if (driveUrl) norm.drive_url = driveUrl;
  return norm;
}

export function createRapidGraderController({ $, escapeHtml, showToast, confirmAction, onApplyScore, onRecalculateAll }) {
  const rg = {
    exam: null,
    students: [],
    studentIdx: 0,
    config: null,
    responses: [],
    writtenScore: '',
    currentTrailMeta: null, // { source, checkedAt, savedLen, drift }
    mode: 'grade', // 'grade' | 'key' | 'analysis'
    isOpen: false,
    keyListenerAttached: false
  };

  function getSheet() { return $('rapid-grader-sheet'); }

  function loadCurrentStudentState() {
    const st = rg.students[rg.studentIdx];
    if (!st || !rg.exam) {
      rg.responses = Array(rg.config.mc_count).fill('');
      rg.writtenScore = '';
      rg.currentTrailMeta = null;
      return;
    }
    const saved = getStudentTrail(rg.exam.id, st.id, rg.config.mc_count);
    if (saved) {
      rg.responses = saved.responses;
      rg.writtenScore = (saved.writtenScore === null || saved.writtenScore === undefined) ? '' : String(saved.writtenScore);
      rg.currentTrailMeta = {
        source: saved.source,
        checkedAt: saved.checkedAt,
        savedLen: saved.savedLen,
        drift: saved.drift
      };
    } else {
      rg.responses = Array(rg.config.mc_count).fill('');
      rg.writtenScore = '';
      rg.currentTrailMeta = null;
    }
  }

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
    loadCurrentStudentState();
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

  function handleKeydown(e) {
    if (!rg.isOpen || rg.mode === 'analysis') return;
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
    const idx = arr.findIndex((v) => !v);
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

    // Save per-student grading audit trail (preserve explicit 0 vs blank null)
    const hasWrittenInput = rg.config.written_max > 0 && String(rg.writtenScore ?? '').trim() !== '';
    const { ok: trailSaved } = saveStudentTrail(rg.exam.id, st.id, {
      responses: rg.responses,
      writtenScore: hasWrittenInput ? res.wNum : null,
      source: 'rapid',
      mcCount: rg.config.mc_count
    });
    if (!trailSaved) {
      showToast('พื้นที่เบราว์เซอร์เต็ม — บันทึกร่องรอยการตรวจไม่ได้');
    }

    if (typeof onApplyScore === 'function') {
      onApplyScore(st.id, res.clampedTotal, res);
    }
    const maxNote = res.total > res.examMax ? ` (ปรับไม่เกินเต็ม ${res.examMax})` : '';
    showToast(`บันทึก ${st.nickname} = ${res.clampedTotal}/${res.examMax}${maxNote}`);

    if (goNext && rg.studentIdx < rg.students.length - 1) {
      rg.studentIdx++;
    }
    loadCurrentStudentState();
    render();
  }

  function render() {
    const mount = $('rapid-grader-body');
    const titleEl = $('rapid-grader-title');
    if (!mount || !rg.exam) return;
    const st = rg.students[rg.studentIdx];
    const cfg = rg.config;
    const res = calcResult();
    const trailMap = loadExamTrail(rg.exam.id);
    const gradedCount = rg.students.filter((s) => Boolean(trailMap[s.id])).length;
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
        <button type="button" class="subtab-btn ${rg.mode === 'grade' ? 'active' : ''}" data-rg-mode="grade">ตรวจ (${gradedCount}/${rg.students.length})</button>
        <button type="button" class="subtab-btn ${rg.mode === 'key' ? 'active' : ''}" data-rg-mode="key">ตั้งเฉลย (${res.keyed}/${cfg.mc_count})</button>
        <button type="button" class="subtab-btn ${rg.mode === 'analysis' ? 'active' : ''}" data-rg-mode="analysis">วิเคราะห์รายข้อ</button>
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

        const tplCount = cfg.retest_templates ? Object.keys(cfg.retest_templates).length : 0;
        const tplPill = tplCount > 0
          ? `<span class="brand-badge tabular" style="background:#DCFCE7; color:#166534;">โจทย์แก้ใหม่: ${tplCount} ข้อ</span>`
          : `<span class="brand-badge" style="background:#F1F5F9; color:#64748B;">ยังไม่มีโจทย์แก้ใหม่</span>`;
        mount.innerHTML = `
        ${modeTabs}
        <p class="muted" style="margin:0 0 10px; font-size:0.8125rem; display:flex; flex-wrap:wrap; align-items:center; gap:6px;">
          <span>กดคีย์ <strong>1–4</strong> หรือ <strong>ก–ง</strong> เพื่อกรอกต่อเนื่อง · เฉลยซิงก์ข้ามทุกเครื่องผ่าน Google Sheets อัตโนมัติ</span>
          ${tplPill}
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
          <button type="button" class="btn btn-secondary btn-sm" id="rg-recalc-all-btn">คำนวณคะแนนใหม่ทั้งห้อง</button>
          <button type="button" class="btn btn-secondary btn-sm" id="rg-copy-json-btn">คัดลอก JSON</button>
          <button type="button" class="btn btn-secondary btn-sm" id="rg-paste-json-btn">วาง JSON</button>
          <button type="button" class="btn btn-secondary btn-sm" id="rg-clear-key-btn">ล้างเฉลย</button>
        </div>
        <div id="rg-json-panel" class="hidden" style="margin-top:10px; padding:10px; border:1px solid var(--color-border); border-radius:10px; background:var(--color-surface-subtle);">
          <label class="form-label" for="rg-json-textarea" style="margin-bottom:6px; display:block;">วาง JSON เฉลย + retest_templates (ไม่จำกัดความยาว)</label>
          <textarea id="rg-json-textarea" class="form-textarea" rows="6" placeholder='{"mc_count":10,"answer_key":[...],"retest_templates":{...}}' spellcheck="false" style="font-family:ui-monospace,monospace; font-size:0.8rem;"></textarea>
          <div style="display:flex; gap:8px; margin-top:8px;">
            <button type="button" class="btn btn-primary btn-sm" id="rg-json-apply-btn">นำเข้าและซิงก์ขึ้น Sheets</button>
            <button type="button" class="btn btn-secondary btn-sm" id="rg-json-cancel-btn">ยกเลิก</button>
          </div>
        </div>
      `;
    } else if (rg.mode === 'analysis') {
      const ia = computeItemAnalysis(trailMap, cfg.answer_key, cfg.mc_count);
      const reviewItems = ia.items.filter((x) => x.needsReview);
      const topWeakSkills = ia.totalGraded > 0
        ? [...ia.items]
            .filter((x) => x.pct < 70 && x.answered > 0)
            .sort((a, b) => a.pct - b.pct)
            .slice(0, 3)
            .map((x) => {
              const tpl = cfg.retest_templates && cfg.retest_templates[String(x.qNo)];
              const label = tpl && tpl.skill ? tpl.skill : `ข้อ ${x.qNo}`;
              return `${escapeHtml(label)} (ผิด ${100 - x.pct}%)`;
            })
        : [];
      const topSkillsBanner = topWeakSkills.length > 0
        ? `<div class="alert alert-warn" style="margin:0 0 10px; font-size:0.8125rem;"><strong>ทักษะที่ควรทวนต้นคาบหน้า:</strong> ${topWeakSkills.join(' · ')}</div>`
        : '';
      mount.innerHTML = `
        ${modeTabs}
        ${topSkillsBanner}
        <div class="rg-score-strip">
          <div>
            <span class="muted" style="font-size:0.8125rem;">ร่องรอยการตรวจที่บันทึกไว้</span>
            <div class="tabular" style="font-weight:700; font-size:1.125rem;">${ia.totalGraded}/${rg.students.length} คน</div>
          </div>
          <div style="text-align:right;">
            <span class="muted" style="font-size:0.8125rem;">ข้อที่ควรทบทวน (&lt; 50% ถูก)</span>
            <div class="tabular" style="font-weight:700; font-size:1.125rem; color:${reviewItems.length > 0 ? 'var(--st-miss-fg)' : 'var(--st-done-fg)'};">${reviewItems.length} ข้อ</div>
          </div>
        </div>
        ${ia.totalGraded === 0 ? `
          <div class="empty-state">ยังไม่มีร่องรอยการตรวจ — เมื่อกดบันทึกนักเรียนในแท็บ "ตรวจ" หรือจากหน้าสแกน A5 ผลวิเคราะห์จะขึ้นที่นี่อัตโนมัติครับ</div>
        ` : `
          <div class="rg-ia-list">
            ${ia.items.map((it) => {
              const pct = it.pctCorrect;
              const barColor = pct === null ? 'var(--color-border-strong)' : (pct >= 70 ? 'var(--st-done-bar)' : (pct >= 50 ? 'var(--st-inc-bar)' : 'var(--st-miss-bar)'));
              const distractorTxt = it.topDistractor ? `ตัวลวงยอดนิยม: ${it.topDistractor} (${it.topDistractorCount} คน)` : '';
              return `
                <div class="rg-ia-row ${it.needsReview ? 'is-review' : ''}">
                  <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; margin-bottom:4px;">
                    <div style="font-weight:700; font-size:0.875rem;">
                      ข้อ ${it.qNo} ${it.key ? `<span class="muted" style="font-weight:500;">(เฉลย ${it.key})</span>` : ''}
                    </div>
                    <div class="tabular" style="font-size:0.8125rem; font-weight:700; color:${it.needsReview ? 'var(--st-miss-fg)' : 'var(--color-ink)'};">
                      ${pct === null ? `ตอบ ${it.answered} คน` : `ถูก ${pct}% (${it.correct}/${it.answered})`}
                    </div>
                  </div>
                  <div class="rg-ia-bar"><div class="rg-ia-fill" style="width:${pct ?? 0}%; background:${barColor};"></div></div>
                  <div class="muted" style="font-size:0.75rem; margin-top:4px; display:flex; justify-content:space-between; gap:8px; flex-wrap:wrap;">
                    <span>ก:${it.dist['ก']} · ข:${it.dist['ข']} · ค:${it.dist['ค']} · ง:${it.dist['ง']}${it.blank > 0 ? ` · เว้น:${it.blank}` : ''}</span>
                    <span>${distractorTxt}</span>
                  </div>
                </div>`;
            }).join('')}
          </div>
        `}
        <div style="display:flex; gap:8px; flex-wrap:wrap; margin-top:12px;">
          <button type="button" class="btn btn-primary btn-sm" id="rg-export-trail-csv-btn">ส่งออก CSV รายข้อ</button>
          <button type="button" class="btn btn-danger btn-sm" id="rg-clear-trail-btn">ล้างร่องรอยทั้งชุด</button>
        </div>
      `;
    } else {
      const meta = rg.currentTrailMeta;
      const trailBadge = meta
        ? `<span class="rg-trail-badge">✓ ตรวจแล้ว · ${meta.source === 'omr' ? 'สแกน A5' : 'กดเร็ว'}${meta.checkedAt ? ` ${formatThaiShortTime(meta.checkedAt)}` : ''}</span>`
        : `<span class="muted" style="font-size:0.75rem;">ยังไม่มีร่องรอยการตรวจ</span>`;

      const driftWarn = (meta && meta.drift)
        ? `<div class="alert alert-warn" style="margin-bottom:8px; font-size:0.75rem;">จำนวนข้อที่เคยบันทึก (${meta.savedLen} ข้อ) ต่างจากตั้งค่าปัจจุบัน (${cfg.mc_count} ข้อ) กรุณาตรวจสอบก่อนบันทึกซ้ำ</div>`
        : '';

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
              <option value="${idx}" ${idx === rg.studentIdx ? 'selected' : ''}>เลขที่ ${s.seat_no} — ${escapeHtml(s.nickname)} (${escapeHtml(s.full_name)})${trailMap[s.id] ? ' ✓' : ''}</option>
            `).join('')}
          </select>
          <button type="button" class="btn btn-secondary btn-sm" id="rg-next-stu" ${rg.studentIdx >= rg.students.length - 1 ? 'disabled' : ''} aria-label="นักเรียนถัดไป">ถัดไป</button>
        </div>
        <div style="margin-bottom:8px; display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap;">
          ${trailBadge}
          <span class="muted tabular" style="font-size:0.75rem;">ตอบแล้ว ${res.answered}/${cfg.mc_count} ข้อ</span>
        </div>
        ${driftWarn}

        <div class="rg-score-strip">
          <div>
            <span class="muted" style="font-size:0.8125rem;">ข้อกาถูก</span>
            <div class="tabular" style="font-weight:700; font-size:1.125rem;">${res.correct}/${res.keyed} ข้อ (${res.mcScore})</div>
          </div>
          ${cfg.written_max > 0 ? `
            <div style="display:flex; align-items:center; gap:6px;">
              <label for="rg-written-input" class="muted" style="font-size:0.8125rem; white-space:nowrap;">ข้อเขียน (/${cfg.written_max})</label>
              <input id="rg-written-input" type="number" inputmode="decimal" step="0.5" min="0" max="${cfg.written_max}" value="${escapeHtml(rg.writtenScore)}" placeholder="/${cfg.written_max}" class="score-input tabular" />
            </div>` : `
            <button type="button" class="btn btn-secondary btn-sm" id="rg-enable-written-btn">+ ข้อเขียน</button>`}
          <div style="text-align:right;">
            <span class="muted" style="font-size:0.8125rem;">รวมคะแนน</span>
            <div id="rg-live-total" class="tabular" style="font-weight:700; font-size:1.25rem; color:${willPass ? 'var(--st-done-fg)' : 'var(--st-inc-fg)'};">
              ${res.clampedTotal}/${res.examMax}
            </div>
          </div>
        </div>

        <div class="rg-grid">${rowsHtml}</div>

        <div style="display:flex; gap:8px; flex-wrap:wrap; margin-top:12px;">
          <button type="button" class="btn btn-secondary btn-sm" id="rg-clear-ans-btn">ล้างบนจอ</button>
          <button type="button" class="btn btn-primary" style="flex:1;" id="rg-apply-next-btn">
            บันทึก${st ? ` ${escapeHtml(st.nickname)}` : ''} ${rg.studentIdx < rg.students.length - 1 ? '& ไปคนถัดไป' : '(คนสุดท้าย)'}
          </button>
        </div>
        <p class="muted" style="margin:8px 0 0; font-size:0.75rem;">
          คีย์ลัด: กด <strong>1/2/3/4</strong> หรือ <strong>ก/ข/ค/ง</strong> เพื่อไล่ข้อ · <strong>Backspace</strong> ลบข้อล่าสุด · <strong>Enter</strong> บันทึกแล้วไปคนถัดไป (อย่าลืมกด "บันทึกคะแนนสอบทั้งหมด" ในหน้าหลักเพื่อส่งขึ้น Google Sheets)
        </p>
      `;
    }

    bindBodyEvents(mount);
  }

  function bindBodyEvents(mount) {
    mount.querySelectorAll('[data-rg-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        rg.mode = btn.dataset.rgMode;
        if (rg.mode === 'grade') loadCurrentStudentState();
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
      loadCurrentStudentState();
      render();
    };
    if (mcInp) mcInp.addEventListener('change', applyCfgInputs);
    if (ptsInp) ptsInp.addEventListener('change', applyCfgInputs);
    if (wMaxInp) wMaxInp.addEventListener('change', applyCfgInputs);

    const enableWrittenBtn = $('rg-enable-written-btn');
    if (enableWrittenBtn) enableWrittenBtn.addEventListener('click', () => {
      const raw = window.prompt('กำหนดคะแนนข้อเขียนเต็ม (เช่น 5 หรือ 10):', '5');
      if (raw === null) return;
      const val = Math.max(0, Math.min(200, Number(raw) || 0));
      if (val <= 0) return;
      rg.config = saveAnswerConfig(rg.exam.id, { ...rg.config, written_max: val });
      render();
      const inp = $('rg-written-input');
      if (inp) inp.focus();
    });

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

    const recalcBtn = $('rg-recalc-all-btn');
    if (recalcBtn) recalcBtn.addEventListener('click', async () => {
      if (typeof onRecalculateAll !== 'function') return showToast('ไม่พบฟังก์ชันคำนวณคะแนนใหม่');
      const ok = confirmAction
        ? await confirmAction('คำนวณคะแนนใหม่ทั้งห้อง?', 'ระบบจะคิดคะแนนข้อกาใหม่ทุกคนตามเฉลยล่าสุด โดยคงคะแนนข้อเขียนเดิมไว้ แล้วซิงก์ขึ้น Google Sheets')
        : window.confirm('คำนวณคะแนนใหม่ทั้งห้องตามเฉลยล่าสุด?');
      if (!ok) return;
      recalcBtn.disabled = true;
      recalcBtn.textContent = 'กำลังคำนวณ…';
      try {
        await onRecalculateAll({ exam: rg.exam, config: rg.config, students: rg.students });
      } finally {
        recalcBtn.disabled = false;
        recalcBtn.textContent = 'คำนวณคะแนนใหม่ทั้งห้อง';
      }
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
    const jsonPanel = $('rg-json-panel');
    const jsonArea = $('rg-json-textarea');
    const jsonCancelBtn = $('rg-json-cancel-btn');
    const jsonApplyBtn = $('rg-json-apply-btn');
    if (pasteJsonBtn && jsonPanel && jsonArea) {
      pasteJsonBtn.addEventListener('click', () => {
        jsonPanel.classList.toggle('hidden');
        if (!jsonPanel.classList.contains('hidden')) jsonArea.focus();
      });
    }
    if (jsonCancelBtn && jsonPanel) {
      jsonCancelBtn.addEventListener('click', () => jsonPanel.classList.add('hidden'));
    }
    if (jsonApplyBtn && jsonArea) {
      jsonApplyBtn.addEventListener('click', async () => {
        const raw = jsonArea.value.trim();
        if (!raw) return showToast('กรุณาวาง JSON ก่อนกดนำเข้า');
        let parsed;
        try {
          parsed = JSON.parse(raw);
        } catch (err) {
          return showToast(`รูปแบบ JSON ไม่ถูกต้อง: ${err.message}`);
        }
        const candidate = normalizeAnswerConfig(parsed);
        if (JSON.stringify(candidate).length > 40000) {
          return showToast('JSON ใหญ่เกิน 40,000 ตัวอักษร กรุณาย่อข้อความหรือเอาข้อมูลเกินออก');
        }
        const norm = saveAnswerConfig(rg.exam.id, candidate, { syncRemote: false });
        rg.config = norm;
        const tplCount = norm.retest_templates ? Object.keys(norm.retest_templates).length : 0;
        const wrCount = norm.written_items ? norm.written_items.length : 0;
        const keyCount = norm.answer_key.filter(Boolean).length;
        jsonApplyBtn.disabled = true;
        jsonApplyBtn.textContent = 'กำลังซิงก์…';
        let syncNote = '';
        try {
          const r = await apiCall('save_exam_config', { exam_id: rg.exam.id, config: norm });
          syncNote = r && r.ok ? 'และซิงก์ขึ้น Google Sheets แล้ว' : '(ซิงก์ไม่สำเร็จ: ' + ((r && r.error) || 'ไม่ทราบสาเหตุ') + ')';
        } catch (_) {
          syncNote = '(บันทึกในเครื่องแล้ว แต่ซิงก์ขึ้น Sheets ไม่สำเร็จ)';
        }
        loadCurrentStudentState();
        showToast(`นำเข้าเฉลย ${keyCount} ข้อ · โจทย์แก้ใหม่ ${tplCount} ข้อ${wrCount ? ` · ข้อเขียนหลัง A5 ${wrCount} ข้อ` : ''} ${syncNote}`);
        render();
      });
    }

    // Item analysis & trail backup/export controls
    const exportTrailBtn = $('rg-export-trail-csv-btn');
    if (exportTrailBtn) exportTrailBtn.addEventListener('click', () => {
      const trail = loadExamTrail(rg.exam.id);
      const count = exportTrailCsv(rg.exam.title, rg.students, trail, rg.config.answer_key, rg.config.mc_count);
      showToast(count > 0 ? `ดาวน์โหลด CSV ร่องรอย ${count} คนเรียบร้อยแล้ว` : 'ยังไม่มีร่องรอยการตรวจให้ส่งออก');
    });

    const clearTrailBtn = $('rg-clear-trail-btn');
    if (clearTrailBtn) clearTrailBtn.addEventListener('click', async () => {
      const msg = 'ต้องการล้างร่องรอยการตรวจรายข้อทั้งหมดของข้อสอบชุดนี้ใช่หรือไม่? (คะแนนรวมที่บันทึกไว้ใน Google Sheets จะยังอยู่)';
      const ok = confirmAction ? await confirmAction('ล้างร่องรอยการตรวจ?', msg) : window.confirm(msg);
      if (!ok) return;
      clearExamTrail(rg.exam.id);
      loadCurrentStudentState();
      showToast('ล้างร่องรอยการตรวจแล้ว');
      render();
    });

    const stuSel = $('rg-stu-select');
    if (stuSel) stuSel.addEventListener('change', (e) => {
      rg.studentIdx = Number(e.target.value) || 0;
      loadCurrentStudentState();
      render();
    });

    const prevBtn = $('rg-prev-stu');
    if (prevBtn) prevBtn.addEventListener('click', () => {
      if (rg.studentIdx > 0) {
        rg.studentIdx--;
        loadCurrentStudentState();
        render();
      }
    });

    const nextBtn = $('rg-next-stu');
    if (nextBtn) nextBtn.addEventListener('click', () => {
      if (rg.studentIdx < rg.students.length - 1) {
        rg.studentIdx++;
        loadCurrentStudentState();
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
      rg.responses = Array(rg.config.mc_count).fill('');
      rg.writtenScore = '';
      render();
    });

    const applyBtn = $('rg-apply-next-btn');
    if (applyBtn) applyBtn.addEventListener('click', () => applyAndAdvance(true));
  }

  return { open, close };
}
