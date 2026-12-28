// ============================================================================
// MathFlow ป.4-6 — v5.9 1-Week / 1-Month / Term Work-Habit Analytics
// เน้นความสม่ำเสมอในการทำงานและคัดกรองกลุ่มไม่ค่อยทำ/ไม่ได้ทำโดยไม่เพิ่มภาระตรวจย้อนหลัง
// ============================================================================
import { CONFIG } from './config.js?v=3.3';
import { apiCall, getCachedData, isCacheFresh, setCachedData, clearCacheByPrefix } from './api.js?v=5.1';
import {
  renderWeeklyCardHtml, renderClassSummaryCardHtml, renderHabitBarHtml,
  getHabitTierMeta, formatThaiShortDate, exportElementToPng, safeFileSlug
} from './card-export.js?v=5.9';
import { downloadCsv } from './csv-utils.js?v=2.4';
import {
  ICON_SEARCH, ICON_SHARE, ICON_COPY, ICON_IMG, ICON_DOWNLOAD,
  ICON_PRINT, ICON_CHECK, ICON_PARTIAL, ICON_MISS
} from './icons.js?v=3.3';

const ALL_CLASSES_ID = '__ALL__';
const TAG_LABEL = { needs_foundation: 'ซ่อมพื้นฐาน', needs_guidance: 'ครูไกด์', improved: 'ดีขึ้น' };
const STATUS_LABEL = {
  pending: 'รอเช็ก',
  done: 'ทำเรียบร้อย',
  incomplete: 'ทำบ้าง',
  missing: 'ไม่ได้ทำ',
  absent: 'ลา/ขาด'
};
const THAI_MONTHS = ['', 'มกราคม', 'กุมภาพันธ์', 'มีนาคม', 'เมษายน', 'พฤษภาคม', 'มิถุนายน', 'กรกฎาคม', 'สิงหาคม', 'กันยายน', 'ตุลาคม', 'พฤศจิกายน', 'ธันวาคม'];

function addDaysIso(isoDate, deltaDays) {
  const parts = String(isoDate || '').slice(0, 10).split('-').map(Number);
  if (parts.length < 3 || isNaN(parts[0])) return '';
  const d = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2] + deltaDays));
  return d.toISOString().slice(0, 10);
}

function formatThaiMonth(ym) {
  const [y, m] = String(ym || '').split('-').map(Number);
  if (!y || !m) return ym;
  return `${THAI_MONTHS[m] || m} ${y + 543}`;
}

export function createReportsController({ state, $, on, escapeHtml, localTodayIso, copyTextSafe, showToast, showGlobalError, getActiveClasses }) {
  const rep = {
    classId: '',
    periodMode: 'week',        // 'week' | 'month' | 'term'
    weekSubMode: 'by_week',    // 'by_week' | 'last_7d'
    selectedWeek: 0,
    monthSubMode: 'last_4w',   // 'last_4w' | 'last_30d' | 'by_month'
    selectedMonth: '',         // 'YYYY-MM'
    workTypeFilter: 'all',     // 'all' | 'classwork' | 'homework'
    habitFilter: 'all',        // 'all' | 'low_all' | 'none' | 'rare' | 'some' | 'consistent' | 'retake'
    sortBy: 'seat',            // 'seat' | 'habit_asc'
    searchQuery: '',

    rawByClass: {},            // { [classId]: { asgRes, exRes } }
    computedItems: [],
    filteredItems: [],
    periodMeta: { label: '', rangeText: '', workTitles: [] },

    activePreviewItem: null,
    activeProfileItem: null,
    clsShowNames: true,
    clsScope: 'all',           // 'all' | 'filtered'
    loadSeq: 0
  };

  function ensureSelections() {
    const list = getActiveClasses();
    if (!rep.classId || (rep.classId !== ALL_CLASSES_ID && !list.some((c) => c.id === rep.classId))) {
      rep.classId = list.length > 0 ? list[0].id : '';
    }
    if (!rep.selectedWeek) rep.selectedWeek = state.currentWeek || 1;
  }

  function getTargetClasses() {
    const active = getActiveClasses();
    if (rep.classId === ALL_CLASSES_ID) return active;
    return active.filter((c) => c.id === rep.classId);
  }

  function normalizeAsgDate(asg) {
    const raw = String(asg.assigned_date || '').slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
    const termStart = String((state.activeTerm && state.activeTerm.start_date) || '').slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(termStart)) {
      const wk = Math.max(1, Number(asg.week_number || 1));
      return addDaysIso(termStart, (wk - 1) * 7);
    }
    return '';
  }

  function getAvailableMonths(allAssignments) {
    const counts = {};
    allAssignments.forEach((a) => {
      const d = normalizeAsgDate(a);
      if (d.length >= 7) {
        const ym = d.slice(0, 7);
        counts[ym] = (counts[ym] || 0) + 1;
      }
    });
    const keys = Object.keys(counts).sort((a, b) => b.localeCompare(a));
    if (keys.length === 0) {
      const fallback = localTodayIso().slice(0, 7);
      return [{ ym: fallback, count: 0 }];
    }
    return keys.map((ym) => ({ ym, count: counts[ym] }));
  }

  async function loadReportsData() {
    ensureSelections();
    renderClassPills();
    if (!state.activeTerm) {
      $('reports-content').innerHTML = `<div class="empty-state">ยังไม่ได้ตั้งค่าภาคเรียน กรุณาไปที่เมนู <strong>ตั้งค่าและนักเรียน</strong> ก่อนครับ</div>`;
      return;
    }
    const targetClasses = getTargetClasses();
    if (targetClasses.length === 0) {
      $('reports-content').innerHTML = `<div class="empty-state">ยังไม่มีห้องเรียนที่เปิดใช้งาน</div>`;
      return;
    }

    const seq = ++rep.loadSeq;
    let hasAllCached = true;
    let allFresh = true;
    targetClasses.forEach((cls) => {
      const asgKey = `asg_${state.activeTerm.id}_${cls.id}`;
      const exKey = `ex_${state.activeTerm.id}_${cls.id}`;
      const cAsg = getCachedData(asgKey);
      const cEx = getCachedData(exKey);
      if (cAsg && cEx) {
        rep.rawByClass[cls.id] = { asgRes: cAsg, exRes: cEx };
        if (!isCacheFresh(asgKey) || !isCacheFresh(exKey)) allFresh = false;
      } else {
        delete rep.rawByClass[cls.id];
        hasAllCached = false;
        allFresh = false;
      }
    });

    if (hasAllCached) {
      computePeriodReport();
      renderReportsBody();
      if (allFresh) return;
    } else {
      $('reports-content').innerHTML = `<div class="skeleton" style="min-height:220px;"></div>`;
    }

    try {
      const prevSig = JSON.stringify(targetClasses.map((c) => rep.rawByClass[c.id] || null));
      const results = await Promise.all(
        targetClasses.map(async (cls) => {
          const [asgRes, exRes] = await Promise.all([
            apiCall('get_assignments', { term_id: state.activeTerm.id, class_id: cls.id }),
            apiCall('get_exams_and_queue', { term_id: state.activeTerm.id, class_id: cls.id })
          ]);
          return { cls, asgRes, exRes };
        })
      );
      if (seq !== rep.loadSeq) return;

      results.forEach(({ cls, asgRes, exRes }) => {
        if (asgRes && asgRes.ok) setCachedData(`asg_${state.activeTerm.id}_${cls.id}`, asgRes);
        if (exRes && exRes.ok) setCachedData(`ex_${state.activeTerm.id}_${cls.id}`, exRes);
        if (asgRes && asgRes.ok && exRes && exRes.ok) {
          rep.rawByClass[cls.id] = { asgRes, exRes };
        }
      });

      const nextSig = JSON.stringify(targetClasses.map((c) => rep.rawByClass[c.id] || null));
      if (!hasAllCached || prevSig !== nextSig) {
        computePeriodReport();
        renderReportsBody();
      }
    } catch (err) {
      if (seq !== rep.loadSeq) return;
      if (!hasAllCached) {
        showGlobalError(err.message);
        $('reports-content').innerHTML = `
          <div class="empty-state">
            โหลดรายงานไม่สำเร็จ (${escapeHtml(err.message)})<br/>
            <button type="button" class="btn btn-secondary btn-sm" style="margin-top:10px;" id="rep-retry-btn">ลองใหม่</button>
          </div>`;
        const rb = $('rep-retry-btn');
        if (rb) rb.addEventListener('click', loadReportsData);
      }
    }
  }

  function computePeriodReport() {
    const targetClasses = getTargetClasses();
    const today = localTodayIso();
    const allAsgsAcrossSelection = [];
    targetClasses.forEach((cls) => {
      const raw = rep.rawByClass[cls.id];
      if (raw && raw.asgRes && Array.isArray(raw.asgRes.assignments)) {
        allAsgsAcrossSelection.push(...raw.asgRes.assignments);
      }
    });

    const availMonths = getAvailableMonths(allAsgsAcrossSelection);
    if (!rep.selectedMonth || !availMonths.some((m) => m.ym === rep.selectedMonth)) {
      rep.selectedMonth = availMonths[0].ym;
    }

    // กำหนดเงื่อนไขช่วงเวลา 1 สัปดาห์ / 1 เดือน / ทั้งเทอม
    let periodLabel = '';
    let periodRangeText = '';
    const start7d = addDaysIso(today, -6);
    const start30d = addDaysIso(today, -29);
    const curWk = state.currentWeek || 1;
    const min4w = Math.max(1, curWk - 3);

    const matchesDateAndWeek = (isoDate, weekNum) => {
      const d = String(isoDate || '');
      const wk = Number(weekNum || 1);
      if (rep.periodMode === 'week') {
        if (rep.weekSubMode === 'last_7d') return d >= start7d && d <= today;
        return wk === Number(rep.selectedWeek);
      }
      if (rep.periodMode === 'month') {
        if (rep.monthSubMode === 'last_4w') return wk >= min4w && wk <= curWk;
        if (rep.monthSubMode === 'last_30d') return d >= start30d && d <= today;
        return d.slice(0, 7) === rep.selectedMonth;
      }
      return true;
    };

    const matchesPeriod = (asg) => {
      if (rep.workTypeFilter !== 'all' && asg.type !== rep.workTypeFilter) return false;
      return matchesDateAndWeek(normalizeAsgDate(asg), asg.week_number);
    };

    const matchesExamPeriod = (ex) => {
      const rawDate = String(ex.exam_date || '').slice(0, 10);
      const effDate = /^\d{4}-\d{2}-\d{2}$/.test(rawDate)
        ? rawDate
        : normalizeAsgDate({ assigned_date: '', week_number: ex.week_number });
      return matchesDateAndWeek(effDate, ex.week_number);
    };

    if (rep.periodMode === 'week') {
      if (rep.weekSubMode === 'last_7d') {
        periodLabel = 'รอบ 7 วันล่าสุด';
        periodRangeText = `${formatThaiShortDate(start7d)} – ${formatThaiShortDate(today)}`;
      } else {
        periodLabel = `สัปดาห์ที่ ${rep.selectedWeek}`;
        const termStart = String((state.activeTerm && state.activeTerm.start_date) || '').slice(0, 10);
        if (termStart) {
          const wStart = addDaysIso(termStart, (Number(rep.selectedWeek) - 1) * 7);
          const wEnd = addDaysIso(wStart, 4);
          periodRangeText = `${formatThaiShortDate(wStart)} – ${formatThaiShortDate(wEnd)}`;
        }
      }
    } else if (rep.periodMode === 'month') {
      if (rep.monthSubMode === 'last_4w') {
        periodLabel = `รอบ 1 เดือน (สัปดาห์ที่ ${min4w}–${curWk})`;
        periodRangeText = 'รวม 4 สัปดาห์เรียนล่าสุด';
      } else if (rep.monthSubMode === 'last_30d') {
        periodLabel = 'รอบ 30 วันล่าสุด';
        periodRangeText = `${formatThaiShortDate(start30d)} – ${formatThaiShortDate(today)}`;
      } else {
        periodLabel = `เดือน ${formatThaiMonth(rep.selectedMonth)}`;
        periodRangeText = 'ตามปฏิทิน';
      }
    } else {
      periodLabel = `สะสมทั้งเทอม (${(state.activeTerm && state.activeTerm.name) || ''})`;
      periodRangeText = `ทุกสัปดาห์ที่บันทึก`;
    }

    const items = [];
    const uniqueWorkTitles = new Set();

    targetClasses.forEach((cls) => {
      const raw = rep.rawByClass[cls.id] || { asgRes: { assignments: [], submissions: [] }, exRes: { exams: [], attempts: [], retake_queue: [] } };
      const allAsgs = (raw.asgRes && raw.asgRes.assignments) || [];
      const allSubs = (raw.asgRes && raw.asgRes.submissions) || [];
      const allExams = (raw.exRes && raw.exRes.exams) || [];
      const allAttempts = (raw.exRes && raw.exRes.attempts) || [];
      const retakeQueue = (raw.exRes && raw.exRes.retake_queue) || [];

      const scopedAsgs = allAsgs.filter(matchesPeriod).sort((a, b) => {
        const da = normalizeAsgDate(a), db = normalizeAsgDate(b);
        return da.localeCompare(db) || String(a.id).localeCompare(String(b.id));
      });
      scopedAsgs.forEach((a) => uniqueWorkTitles.add(a.title));

      // แผนที่การส่งงานของห้องนี้
      const subMap = {};
      allSubs.forEach((s) => {
        subMap[`${s.assignment_id}__${s.student_id}`] = s;
      });

      const classStudents = state.students
        .filter((s) => s.class_id === cls.id)
        .sort((a, b) => Number(a.seat_no) - Number(b.seat_no));

      classStudents.forEach((st) => {
        let doneCount = 0;
        let partialCount = 0;
        let missedCount = 0;
        let absentCount = 0;
        let pendingCount = 0;
        const periodAssignments = [];
        const praiseTags = [];

        scopedAsgs.forEach((a) => {
          const sub = subMap[`${a.id}__${st.id}`];
          const status = sub ? sub.status : 'pending';
          if (status === 'done') doneCount++;
          else if (status === 'incomplete') partialCount++;
          else if (status === 'missing') missedCount++;
          else if (status === 'absent') absentCount++;
          else pendingCount++;

          if (sub && sub.quick_tag === 'improved') praiseTags.push(a.title);

          periodAssignments.push({
            id: a.id,
            title: a.title,
            type: a.type,
            week_number: a.week_number,
            assigned_date: normalizeAsgDate(a),
            status,
            quick_tag: sub ? (sub.quick_tag || '') : ''
          });
        });

        const checkedCount = doneCount + partialCount + missedCount;
        const habitScore = checkedCount > 0 ? Math.round(((doneCount + 0.5 * partialCount) / checkedCount) * 100) : null;
        const tierMeta = getHabitTierMeta(habitScore, checkedCount, doneCount, partialCount);

        const stuPendingRetakes = retakeQueue.filter((q) => q.student_id === st.id);
        const stuAttempts = allAttempts.filter((a) => a.student_id === st.id);
        const examsThisPeriod = allExams
          .filter(matchesExamPeriod)
          .map((ex) => ({
            ...ex,
            attempts: stuAttempts.filter((a) => a.exam_id === ex.id).sort((x, y) => Number(x.attempt_no) - Number(y.attempt_no))
          }));

        const retakesPassed = examsThisPeriod.filter((ex) =>
          ex.attempts.some((a) => Number(a.attempt_no) > 1 && (a.passed === true || String(a.passed) === 'true'))
        );

        items.push({
          student: { ...st, room_name: st.room_name || cls.room_name },
          term: {
            target_week: rep.selectedWeek,
            total_exams_in_term: allExams.length
          },
          habit: {
            doneCount,
            partialCount,
            missedCount,
            absentCount,
            pendingCount,
            checkedCount,
            habitScore,
            tier: tierMeta.key,
            tierLabel: tierMeta.label
          },
          summary: {
            done_count: doneCount,
            total_countable: checkedCount,
            completion_rate: habitScore ?? 0,
            total_exams_in_term: allExams.length,
            praise_text: praiseTags.length > 0 ? `มีพัฒนาการดีขึ้นในเรื่อง ${praiseTags.slice(0, 2).join(', ')}` : ''
          },
          assignments: periodAssignments,
          exams_this_week: examsThisPeriod,
          pending_retakes: stuPendingRetakes,
          retakes_passed_this_week: retakesPassed
        });
      });
    });

    rep.computedItems = items;
    rep.periodMeta = {
      label: periodLabel,
      rangeText: periodRangeText,
      workTitles: Array.from(uniqueWorkTitles),
      availableMonths: availMonths
    };
  }

  function applyFilterAndSort() {
    const q = rep.searchQuery.trim().toLowerCase();
    const list = rep.computedItems.filter((item) => {
      const h = item.habit;
      if (rep.habitFilter === 'low_all' && h.tier !== 'none' && h.tier !== 'rare') return false;
      if (rep.habitFilter === 'none' && h.tier !== 'none') return false;
      if (rep.habitFilter === 'rare' && h.tier !== 'rare') return false;
      if (rep.habitFilter === 'some' && h.tier !== 'some') return false;
      if (rep.habitFilter === 'consistent' && h.tier !== 'consistent') return false;
      if (rep.habitFilter === 'retake' && (item.pending_retakes || []).length === 0) return false;
      if (q) {
        const st = item.student;
        const hay = `${st.room_name} ${st.seat_no} ${st.nickname} ${st.full_name} ${st.student_code}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    if (rep.sortBy === 'habit_asc') {
      list.sort((a, b) => {
        const sa = a.habit.habitScore === null ? 999 : a.habit.habitScore;
        const sb = b.habit.habitScore === null ? 999 : b.habit.habitScore;
        return sa - sb || String(a.student.room_name).localeCompare(String(b.student.room_name)) || Number(a.student.seat_no) - Number(b.student.seat_no);
      });
    } else {
      list.sort((a, b) => String(a.student.room_name).localeCompare(String(b.student.room_name)) || Number(a.student.seat_no) - Number(b.student.seat_no));
    }

    rep.filteredItems = list;
  }

  function renderClassPills() {
    const pills = $('rep-class-pills');
    if (!pills) return;
    const active = getActiveClasses();
    const allCount = state.students.filter((s) => active.some((c) => c.id === s.class_id)).length;
    pills.innerHTML = [
      ...active.map((c) => `
        <button type="button" class="pill-btn ${c.id === rep.classId ? 'active' : ''} tabular" data-rep-class="${escapeHtml(c.id)}">
          ${escapeHtml(c.room_name)}
        </button>`),
      active.length > 1 ? `
        <button type="button" class="pill-btn ${rep.classId === ALL_CLASSES_ID ? 'active' : ''} tabular" data-rep-class="${ALL_CLASSES_ID}">
          ทุกห้องรวมกัน (${allCount})
        </button>` : ''
    ].join('');

    pills.querySelectorAll('[data-rep-class]').forEach((btn) => {
      btn.addEventListener('click', () => {
        rep.classId = btn.dataset.repClass;
        loadReportsData();
      });
    });
  }

  function renderStudentRowsOnly() {
    applyFilterAndSort();
    const grid = $('report-student-grid');
    if (!grid) return;

    if (rep.filteredItems.length === 0) {
      grid.innerHTML = `<div class="empty-state" style="grid-column:1/-1;">ไม่พบนักเรียนในเงื่อนไขที่เลือก</div>`;
      return;
    }

    const showRoomTag = rep.classId === ALL_CLASSES_ID;

    grid.innerHTML = rep.filteredItems.map((item) => {
      const st = item.student;
      const h = item.habit;
      const tier = getHabitTierMeta(h.habitScore, h.checkedCount, h.doneCount, h.partialCount);
      const pendingRetakes = (item.pending_retakes || []).length;

      const tierPill = h.checkedCount > 0
        ? `<span class="cnt-pill tabular" style="background-color:${tier.bg}; color:${tier.fg}; border-color:${tier.bd};">${escapeHtml(tier.label)} ${h.habitScore}%</span>`
        : `<span class="cnt-pill st-wait">${h.pendingCount > 0 ? 'รอเช็กงาน' : 'ยังไม่มีงาน'}</span>`;

      const dotStrip = item.assignments.slice(-14).map((a) => {
        const cls = a.status === 'done' ? 'st-done' : a.status === 'incomplete' ? 'st-inc' : a.status === 'missing' ? 'st-miss' : a.status === 'absent' ? 'st-abs' : 'st-wait';
        return `<span class="habit-dot ${cls}" title="${escapeHtml(a.title)}: ${escapeHtml(STATUS_LABEL[a.status] || a.status)}"></span>`;
      }).join('');

      return `
        <div class="rep-row">
          <div class="rep-row-head">
            <button type="button" class="rep-row-main" data-open-profile="${escapeHtml(st.id)}" aria-label="ดูรายละเอียดของ ${escapeHtml(st.nickname)}">
              <span class="rep-seat-circle tabular">${showRoomTag ? escapeHtml(st.room_name) : String(st.seat_no).padStart(2, '0')}</span>
              <div class="rep-info">
                <div class="rep-name">${showRoomTag ? `<span class="muted tabular" style="font-size:0.8125rem;">เลขที่ ${escapeHtml(st.seat_no)} ·</span> ` : ''}${escapeHtml(st.nickname)} <span class="muted" style="font-weight:400; font-size:0.8125rem;">${escapeHtml(st.full_name)}</span></div>
                <div class="rep-meta-line">
                  ${tierPill}
                  ${pendingRetakes > 0 ? `<span class="cnt-pill st-miss tabular">รอแก้สอบ ${pendingRetakes}</span>` : ''}
                </div>
              </div>
            </button>
            <button type="button" class="btn btn-secondary btn-sm" data-preview-card="${escapeHtml(st.id)}" aria-label="ดูการ์ดของ ${escapeHtml(st.nickname)}">
              ${ICON_SHARE}
              <span>การ์ด</span>
            </button>
          </div>
          ${renderHabitBarHtml(h.doneCount, h.partialCount, h.missedCount)}
          <div class="habit-breakdown">
            <span class="tabular">
              ${h.checkedCount > 0
                ? `เรียบร้อย ${h.doneCount} · ทำบ้าง ${h.partialCount} · ไม่ได้ทำ ${h.missedCount}${h.absentCount > 0 ? ` · ลา ${h.absentCount}` : ''}`
                : (h.pendingCount > 0 ? `รอเช็ก ${h.pendingCount} ชิ้น` : 'ไม่มีชิ้นงานในช่วงนี้')}
            </span>
            <span class="habit-dot-strip" aria-hidden="true">${dotStrip}</span>
          </div>
        </div>`;
    }).join('');

    grid.querySelectorAll('[data-open-profile]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const found = rep.computedItems.find((x) => x.student.id === btn.dataset.openProfile);
        if (found) openStudentProfileSheet(found);
      });
    });
    grid.querySelectorAll('[data-preview-card]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const found = rep.computedItems.find((x) => x.student.id === btn.dataset.previewCard);
        if (found) openCardPreviewSheet(found);
      });
    });
  }

  function renderReportsBody() {
    const container = $('reports-content');
    if (!container) return;

    if (rep.computedItems.length === 0) {
      container.innerHTML = `<div class="empty-state">ยังไม่มีรายชื่อนักเรียนในกลุ่มที่เลือก</div>`;
      return;
    }

    const totalStu = rep.computedItems.length;
    const checkedItems = rep.computedItems.filter((x) => x.habit.checkedCount > 0);
    const avgHabit = checkedItems.length > 0
      ? Math.round(checkedItems.reduce((acc, x) => acc + x.habit.habitScore, 0) / checkedItems.length)
      : null;

    const cntConsistent = rep.computedItems.filter((x) => x.habit.tier === 'consistent').length;
    const cntSome = rep.computedItems.filter((x) => x.habit.tier === 'some').length;
    const cntRare = rep.computedItems.filter((x) => x.habit.tier === 'rare').length;
    const cntNone = rep.computedItems.filter((x) => x.habit.tier === 'none').length;
    const cntLowAll = cntRare + cntNone;
    const cntRetake = rep.computedItems.filter((x) => (x.pending_retakes || []).length > 0).length;

    const totalDoneAll = rep.computedItems.reduce((a, x) => a + x.habit.doneCount, 0);
    const totalPartAll = rep.computedItems.reduce((a, x) => a + x.habit.partialCount, 0);
    const totalMissAll = rep.computedItems.reduce((a, x) => a + x.habit.missedCount, 0);

    const totalWeeks = (state.activeTerm && Number(state.activeTerm.total_weeks)) || 20;
    const weekOptions = [];
    for (let w = 1; w <= totalWeeks; w++) {
      weekOptions.push(`<option value="${w}" ${w === Number(rep.selectedWeek) ? 'selected' : ''}>สัปดาห์ที่ ${w}${w === state.currentWeek ? ' (ปัจจุบัน)' : ''}</option>`);
    }

    const availMonths = rep.periodMeta.availableMonths || [];
    const monthOptions = availMonths.map((m) => `
      <option value="${escapeHtml(m.ym)}" ${m.ym === rep.selectedMonth ? 'selected' : ''}>${escapeHtml(formatThaiMonth(m.ym))} (${m.count} งาน)</option>
    `).join('');

    let subControlsHtml = '';
    if (rep.periodMode === 'week') {
      subControlsHtml = `
        <select id="rep-week-submode" class="form-select" aria-label="รูปแบบช่วง 1 สัปดาห์">
          <option value="by_week" ${rep.weekSubMode === 'by_week' ? 'selected' : ''}>เลือกตามสัปดาห์เรียน</option>
          <option value="last_7d" ${rep.weekSubMode === 'last_7d' ? 'selected' : ''}>7 วันล่าสุด (ย้อนหลังตามปฏิทิน)</option>
        </select>
        ${rep.weekSubMode === 'by_week' ? `<select id="rep-week-select" class="form-select" aria-label="เลือกสัปดาห์">${weekOptions.join('')}</select>` : ''}
      `;
    } else if (rep.periodMode === 'month') {
      subControlsHtml = `
        <select id="rep-month-submode" class="form-select" aria-label="รูปแบบช่วง 1 เดือน">
          <option value="last_4w" ${rep.monthSubMode === 'last_4w' ? 'selected' : ''}>4 สัปดาห์เรียนล่าสุด</option>
          <option value="last_30d" ${rep.monthSubMode === 'last_30d' ? 'selected' : ''}>30 วันล่าสุด (ตามปฏิทิน)</option>
          <option value="by_month" ${rep.monthSubMode === 'by_month' ? 'selected' : ''}>เลือกตามเดือนปฏิทิน</option>
        </select>
        ${rep.monthSubMode === 'by_month' ? `<select id="rep-month-select" class="form-select" aria-label="เลือกเดือน">${monthOptions}</select>` : ''}
      `;
    }

    const filterLabels = {
      all: 'ทุกคน',
      low_all: 'ไม่ค่อยทำ + ไม่ได้ทำเลย',
      none: 'ไม่ได้ทำงานเลย',
      rare: 'ไม่ค่อยทำงาน',
      some: 'ทำบ้าง',
      consistent: 'สม่ำเสมอ',
      retake: 'มีข้อสอบรอแก้'
    };

    container.innerHTML = `
      <div class="print-only" style="margin-bottom:14px; padding-bottom:10px; border-bottom:2px solid #0F172A;">
        <div style="font-size:1.125rem; font-weight:700;">${escapeHtml(CONFIG.APP_NAME)} · ${escapeHtml(CONFIG.SCHOOL_NAME)}</div>
        <div style="font-size:0.9375rem; margin-top:2px;">
          รายงานความสม่ำเสมอในการทำงาน · ห้อง <strong>${escapeHtml(getRoomDisplayName())}</strong> · <strong>${escapeHtml(rep.periodMeta.label)}</strong>${rep.periodMeta.rangeText ? ` (${escapeHtml(rep.periodMeta.rangeText)})` : ''}
        </div>
        <div style="font-size:0.8125rem; color:#475569; margin-top:2px;">
          กลุ่มที่แสดง: ${escapeHtml(filterLabels[rep.habitFilter] || 'ทุกคน')} · พิมพ์เมื่อ ${escapeHtml(formatThaiShortDate(localTodayIso()))}
        </div>
      </div>

      <div class="period-control-panel no-print">
        <div class="period-row">
          <div class="subtab-bar cols-3" style="margin-bottom:0;">
            <button type="button" class="subtab-btn ${rep.periodMode === 'week' ? 'active' : ''}" data-period-mode="week">ราย 1 สัปดาห์</button>
            <button type="button" class="subtab-btn ${rep.periodMode === 'month' ? 'active' : ''}" data-period-mode="month">ราย 1 เดือน</button>
            <button type="button" class="subtab-btn ${rep.periodMode === 'term' ? 'active' : ''}" data-period-mode="term">สะสมทั้งเทอม</button>
          </div>
          <span class="muted tabular" style="font-size:0.875rem; font-weight:600; display:flex; flex-wrap:wrap; align-items:center; gap:8px;">
            <span>${escapeHtml(rep.periodMeta.label)} · ${rep.periodMeta.workTitles.length} ชิ้นงาน</span>
            ${rep.periodMode === 'term' ? `<button type="button" id="rep-save-snapshot-btn" class="btn btn-primary btn-sm">บันทึกสรุปปลายเทอม (Snapshot)</button>` : ''}
          </span>
        </div>

        <div class="period-row">
          <div class="period-selectors">
            ${subControlsHtml}
            <select id="rep-worktype-select" class="form-select" aria-label="ประเภทงาน">
              <option value="all" ${rep.workTypeFilter === 'all' ? 'selected' : ''}>งานทั้งหมด (ในห้อง + การบ้าน)</option>
              <option value="classwork" ${rep.workTypeFilter === 'classwork' ? 'selected' : ''}>เฉพาะงานในห้องเรียน</option>
              <option value="homework" ${rep.workTypeFilter === 'homework' ? 'selected' : ''}>เฉพาะการบ้าน</option>
            </select>
          </div>
          <div style="display:flex; gap:8px; flex-wrap:wrap;">
            <button type="button" id="open-cls-summary-btn" class="btn btn-primary btn-sm">${ICON_IMG}<span>รูปสรุป PNG</span></button>
            <button type="button" id="copy-parent-portal-btn" class="btn btn-secondary btn-sm">${ICON_COPY}<span>คัดลอกข้อความ LINE</span></button>
            <button type="button" id="export-csv-btn" class="btn btn-secondary btn-sm">${ICON_DOWNLOAD}<span>CSV</span></button>
            <button type="button" id="print-rep-btn" class="btn btn-secondary btn-sm">${ICON_PRINT}<span>พิมพ์</span></button>
          </div>
        </div>
      </div>

      <div class="summary-strip">
        <div class="sum-box">
          <div class="sum-label">ความสม่ำเสมอเฉลี่ย</div>
          <div class="sum-val tabular" style="color:var(--color-primary);">${avgHabit !== null ? `${avgHabit}%` : '–'}</div>
          <div style="margin-top:6px;">${renderHabitBarHtml(totalDoneAll, totalPartAll, totalMissAll)}</div>
        </div>
        <div class="sum-box">
          <div class="sum-label">สม่ำเสมอ (≥80%)</div>
          <div class="sum-val tabular" style="color:var(--st-done-fg);">${cntConsistent} คน</div>
          <div class="sum-sub tabular">ทำบ้าง ${cntSome} คน</div>
        </div>
        <div class="sum-box">
          <div class="sum-label">ไม่ค่อยทำงาน (1–49%)</div>
          <div class="sum-val tabular" style="color:${cntRare > 0 ? 'var(--st-miss-fg)' : 'var(--color-ink)'};">${cntRare} คน</div>
          <div class="sum-sub">ควรชวนสังเกตในคาบ</div>
        </div>
        <div class="sum-box">
          <div class="sum-label">ไม่ได้ทำงานเลย (0%)</div>
          <div class="sum-val tabular" style="color:${cntNone > 0 ? 'var(--st-miss-fg)' : 'var(--color-ink)'};">${cntNone} คน</div>
          <div class="sum-sub tabular">รวมกลุ่มต้องกระตุ้น ${cntLowAll} คน</div>
        </div>
      </div>

      <div class="section-toolbar no-print" style="margin-bottom:10px;">
        <div class="search-wrap">${ICON_SEARCH}<input id="rep-search-input" type="search" class="form-input search-input" placeholder="ค้นหาชื่อเล่น เลขที่ หรือรหัสนักเรียน…" value="${escapeHtml(rep.searchQuery)}" /></div>
        <select id="rep-sort-select" class="form-select" style="width:auto; min-width:210px; min-height:42px;" aria-label="เรียงลำดับรายชื่อ">
          <option value="seat" ${rep.sortBy === 'seat' ? 'selected' : ''}>เรียงตามเลขที่</option>
          <option value="habit_asc" ${rep.sortBy === 'habit_asc' ? 'selected' : ''}>คนที่ไม่ได้ทำงานขึ้นก่อน (% น้อย → มาก)</option>
        </select>
      </div>

      <div class="pill-tabs no-print" style="margin-bottom:12px;">
        <button type="button" class="pill-btn ${rep.habitFilter === 'all' ? 'active' : ''} tabular" data-habit-filter="all">ทุกคน (${totalStu})</button>
        <button type="button" class="pill-btn ${rep.habitFilter === 'low_all' ? 'active' : ''} tabular" data-habit-filter="low_all">ไม่ค่อยทำ + ไม่ได้ทำเลย (${cntLowAll})</button>
        <button type="button" class="pill-btn ${rep.habitFilter === 'none' ? 'active' : ''} tabular" data-habit-filter="none">ไม่ได้ทำงานเลย (${cntNone})</button>
        <button type="button" class="pill-btn ${rep.habitFilter === 'rare' ? 'active' : ''} tabular" data-habit-filter="rare">ไม่ค่อยทำงาน (${cntRare})</button>
        <button type="button" class="pill-btn ${rep.habitFilter === 'some' ? 'active' : ''} tabular" data-habit-filter="some">ทำบ้าง (${cntSome})</button>
        <button type="button" class="pill-btn ${rep.habitFilter === 'consistent' ? 'active' : ''} tabular" data-habit-filter="consistent">สม่ำเสมอ (${cntConsistent})</button>
        <button type="button" class="pill-btn ${rep.habitFilter === 'retake' ? 'active' : ''} tabular" data-habit-filter="retake">รอแก้สอบ (${cntRetake})</button>
      </div>

      <div id="report-student-grid" class="report-grid"></div>
    `;

    // Wire period & filter events
    container.querySelectorAll('[data-period-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        rep.periodMode = btn.dataset.periodMode;
        computePeriodReport();
        renderReportsBody();
      });
    });

    on('rep-week-submode', 'change', (e) => {
      rep.weekSubMode = e.target.value;
      computePeriodReport();
      renderReportsBody();
    });
    on('rep-week-select', 'change', (e) => {
      rep.selectedWeek = Number(e.target.value);
      computePeriodReport();
      renderReportsBody();
    });
    on('rep-month-submode', 'change', (e) => {
      rep.monthSubMode = e.target.value;
      computePeriodReport();
      renderReportsBody();
    });
    on('rep-save-snapshot-btn', 'click', async () => {
      const btn = $('rep-save-snapshot-btn');
      if (!btn || !state.activeTerm) return;
      const ok = window.confirm(`บันทึกสรุปปลายเทอม "${state.activeTerm.name}" ลงฐานข้อมูลใช่หรือไม่?\n(กดอัปเดตซ้ำได้ตลอดก่อนเปิดเทอมใหม่ เมื่อมีเด็กมาตามส่งงาน/สอบซ่อมเพิ่ม)`);
      if (!ok) return;
      btn.disabled = true;
      btn.textContent = 'กำลังบันทึก…';
      try {
        const res = await apiCall('save_term_snapshots', { term_id: state.activeTerm.id });
        if (res && res.ok) {
          showToast(`บันทึกสรุปปลายเทอม ${res.total} คนแล้ว (ใหม่ ${res.inserted_count} · อัปเดต ${res.updated_count})`);
        } else {
          showToast((res && res.error) || 'บันทึกสรุปปลายเทอมไม่สำเร็จ');
        }
      } catch (err) {
        showToast(`บันทึกสรุปปลายเทอมไม่สำเร็จ: ${err.message || err}`);
      } finally {
        btn.disabled = false;
        btn.textContent = 'บันทึกสรุปปลายเทอม (Snapshot)';
      }
    });
    on('rep-month-select', 'change', (e) => {
      rep.selectedMonth = e.target.value;
      computePeriodReport();
      renderReportsBody();
    });
    on('rep-worktype-select', 'change', (e) => {
      rep.workTypeFilter = e.target.value;
      computePeriodReport();
      renderReportsBody();
    });
    on('rep-sort-select', 'change', (e) => {
      rep.sortBy = e.target.value;
      renderStudentRowsOnly();
    });
    on('rep-search-input', 'input', (e) => {
      rep.searchQuery = e.target.value;
      renderStudentRowsOnly();
    });

    container.querySelectorAll('[data-habit-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        rep.habitFilter = btn.dataset.habitFilter;
        container.querySelectorAll('[data-habit-filter]').forEach((b) => b.classList.toggle('active', b.dataset.habitFilter === rep.habitFilter));
        renderStudentRowsOnly();
      });
    });

    on('open-cls-summary-btn', 'click', openClassSummarySheet);
    on('export-csv-btn', 'click', exportPeriodCsv);
    on('print-rep-btn', 'click', () => window.print());
    on('copy-parent-portal-btn', 'click', copySummaryToLine);

    renderStudentRowsOnly();
  }

  function getRoomDisplayName() {
    if (rep.classId === ALL_CLASSES_ID) return 'ทุกห้อง (ป.4–6)';
    const cls = state.classes.find((c) => c.id === rep.classId);
    return cls ? cls.room_name : '';
  }

  async function copySummaryToLine() {
    applyFilterAndSort();
    const url = new URL(CONFIG.PARENT_PORTAL_FILENAME, window.location.href).href;
    const roomLabel = getRoomDisplayName();
    const isFilteredLow = rep.habitFilter === 'low_all' || rep.habitFilter === 'none' || rep.habitFilter === 'rare';

    const lines = [`รายงานความสม่ำเสมอในการทำงาน · ${roomLabel} (${rep.periodMeta.label})`];
    if (isFilteredLow) {
      const names = rep.filteredItems.map((x) => `${rep.classId === ALL_CLASSES_ID ? x.student.room_name + ' ' : ''}เลขที่ ${x.student.seat_no} ${x.student.nickname} (${x.habit.tierLabel} ${x.habit.habitScore ?? 0}%)`);
      lines.push(`กลุ่มที่ควรช่วยกระตุ้นในคาบถัดไป (${names.length} คน):`);
      if (names.length === 0) lines.push('- ไม่มีนักเรียนในกลุ่มนี้');
      else names.forEach((n) => lines.push(`• ${n}`));
    } else {
      const consistentNames = rep.computedItems.filter((x) => x.habit.tier === 'consistent').map((x) => x.student.nickname);
      lines.push(`ช่วงนี้ตรวจแล้ว ${rep.periodMeta.workTitles.length} ชิ้นงาน`);
      if (consistentNames.length > 0) {
        const shown = consistentNames.slice(0, 15).join(', ');
        const more = consistentNames.length > 15 ? ` และอีก ${consistentNames.length - 15} คน` : '';
        lines.push(`ชื่นชมนักเรียนที่ทำงานสม่ำเสมอ (${consistentNames.length} คน): ${shown}${more}`);
      }
      lines.push(`ผู้ปกครองเช็กผลรายบุคคลด้วยเลขประจำตัวนักเรียนได้ที่:\n${url}`);
    }

    try {
      await copyTextSafe(lines.join('\n'));
      showToast(isFilteredLow ? 'คัดลอกรายชื่อกลุ่มที่กรองแล้ว' : 'คัดลอกข้อความสรุปส่ง LINE แล้ว');
    } catch (_) {
      showToast('คัดลอกไม่สำเร็จ');
    }
  }

  function exportPeriodCsv() {
    applyFilterAndSort();
    const source = rep.filteredItems.length > 0 ? rep.filteredItems : rep.computedItems;
    if (source.length === 0) return showToast('ไม่มีข้อมูลสำหรับส่งออก');

    const headers = [
      'ห้อง', 'เลขที่', 'รหัสนักเรียน', 'ชื่อ-นามสกุล', 'ชื่อเล่น', 'ช่วงเวลา',
      'งานที่เช็ก(ชิ้น)', 'ทำเรียบร้อย', 'ทำบ้าง', 'ไม่ได้ทำ', 'ลา/ขาด',
      'ความสม่ำเสมอ(%)', 'ระดับพฤติกรรม', 'ข้อสอบรอแก้(ชุด)'
    ];
    const rows = source.map((item) => {
      const st = item.student, h = item.habit;
      return [
        st.room_name, st.seat_no, st.student_code, st.full_name, st.nickname, rep.periodMeta.label,
        h.checkedCount, h.doneCount, h.partialCount, h.missedCount, h.absentCount,
        h.habitScore === null ? '-' : h.habitScore, h.tierLabel, (item.pending_retakes || []).length
      ];
    });
    downloadCsv(`MathFlow_${safeFileSlug(getRoomDisplayName())}_${safeFileSlug(rep.periodMeta.label)}.csv`, headers, rows);
    showToast('ส่งออกไฟล์ CSV (UTF-8 BOM) สำหรับ Excel แล้ว');
  }

  function openStudentProfileSheet(item) {
    rep.activeProfileItem = item;
    const st = item.student;
    const sheet = $('student-profile-sheet');
    if (!sheet) return;
    $('profile-sheet-title').textContent = `${st.nickname} (${st.full_name})`;
    $('profile-sheet-sub').textContent = `ห้อง ${st.room_name} · เลขที่ ${st.seat_no} · รหัส ${st.student_code}`;
    renderStudentProfileBody();
    sheet.classList.remove('hidden');
  }

  function closeStudentProfileSheet() {
    const sheet = $('student-profile-sheet');
    if (sheet) sheet.classList.add('hidden');
    rep.activeProfileItem = null;
  }

  function renderStudentProfileBody() {
    const body = $('student-profile-body');
    const item = rep.activeProfileItem;
    if (!body || !item) return;

    const st = item.student;
    const raw = rep.rawByClass[st.class_id] || {};
    const allAsgs = (raw.asgRes && raw.asgRes.assignments) || [];
    const allSubs = (raw.asgRes && raw.asgRes.submissions) || [];
    const allExams = (raw.exRes && raw.exRes.exams) || [];
    const allAttempts = (raw.exRes && raw.exRes.attempts) || [];

    const subByAsg = {};
    allSubs.filter((s) => s.student_id === st.id).forEach((s) => { subByAsg[s.assignment_id] = s; });

    let doneCnt = 0, partCnt = 0, missCnt = 0;
    const lowAsgs = [], taggedAsgs = [];
    allAsgs.forEach((a) => {
      const sub = subByAsg[a.id];
      const status = sub ? sub.status : 'pending';
      if (status === 'done') doneCnt++;
      else if (status === 'incomplete') partCnt++;
      else if (status === 'missing') missCnt++;
      if (status === 'missing' || status === 'incomplete') lowAsgs.push({ asg: a, sub, status });
      if (sub && sub.quick_tag && TAG_LABEL[sub.quick_tag]) taggedAsgs.push({ asg: a, tag: TAG_LABEL[sub.quick_tag] });
    });

    const checkedCnt = doneCnt + partCnt + missCnt;
    const termScore = checkedCnt > 0 ? Math.round(((doneCnt + 0.5 * partCnt) / checkedCnt) * 100) : null;
    const termTier = getHabitTierMeta(termScore, checkedCnt, doneCnt, partCnt);

    const stuAttempts = allAttempts.filter((a) => a.student_id === st.id);
    const examRows = allExams.map((ex) => {
      const list = stuAttempts.filter((a) => a.exam_id === ex.id).sort((x, y) => Number(x.attempt_no) - Number(y.attempt_no));
      return { ex, latest: list[list.length - 1] || null };
    });
    const pendingExamCount = examRows.filter((x) => x.latest && (String(x.latest.is_absent) === 'true' || x.latest.is_absent === true || (String(x.latest.passed) !== 'true' && x.latest.passed !== true))).length;

    body.innerHTML = `
      <div class="profile-kpi-grid">
        <div class="profile-kpi">
          <div class="muted" style="font-size:0.75rem;">ความสม่ำเสมอทั้งเทอม</div>
          <strong class="tabular" style="font-size:1.125rem; color:${termTier.fg};">${termScore !== null ? `${termScore}%` : '–'}</strong>
          <div class="muted" style="font-size:0.75rem;">${escapeHtml(termTier.label)}</div>
        </div>
        <div class="profile-kpi">
          <div class="muted" style="font-size:0.75rem;">เรียบร้อย / บ้าง / ไม่ทำ</div>
          <strong class="tabular" style="font-size:1.0625rem;">${doneCnt} / ${partCnt} / ${missCnt}</strong>
          <div class="muted tabular" style="font-size:0.75rem;">จาก ${checkedCnt} ชิ้น</div>
        </div>
        <div class="profile-kpi">
          <div class="muted" style="font-size:0.75rem;">ข้อสอบรอแก้</div>
          <strong class="tabular" style="font-size:1.125rem; color:${pendingExamCount > 0 ? 'var(--st-miss-fg)' : 'var(--st-done-fg)'};">${pendingExamCount} ชุด</strong>
          <div class="muted tabular" style="font-size:0.75rem;">สอบแล้ว ${examRows.length} ชุด</div>
        </div>
      </div>

      <div style="margin-bottom:12px;">${renderHabitBarHtml(doneCnt, partCnt, missCnt, true)}</div>

      <div class="profile-sec-title"><span>บันทึกงานที่ไม่ได้ทำ / ทำบ้างทั้งเทอม (${lowAsgs.length})</span></div>
      ${lowAsgs.length === 0
        ? `<div class="alert alert-ok" style="margin-bottom:8px;">ไม่มีรายการที่ไม่ได้ทำหรือทำบ้างในภาคเรียนนี้</div>`
        : lowAsgs.slice(0, 12).map((entry, idx) => `
          <div class="profile-item">
            <div style="min-width:0; flex:1;">
              <div style="font-weight:700; font-size:0.875rem;">[ส.${escapeHtml(entry.asg.week_number)}] ${escapeHtml(entry.asg.title)}</div>
              <div class="muted" style="font-size:0.75rem;">${entry.asg.type === 'homework' ? 'การบ้าน' : 'งานในห้อง'} · ${escapeHtml(entry.asg.assigned_date)} · <strong>${entry.status === 'missing' ? 'ไม่ได้ทำ' : 'ทำบ้าง'}</strong></div>
            </div>
            <button type="button" class="btn btn-secondary btn-sm" data-quick-clear="${idx}">${ICON_CHECK}<span>ปรับเป็นทำเรียบร้อย</span></button>
          </div>`).join('')}

      <div class="profile-sec-title"><span>ประวัติการสอบทั้งเทอม (${examRows.length})</span></div>
      ${examRows.length === 0
        ? `<p class="muted" style="margin:0 0 8px;">ยังไม่มีรายการสอบในห้องนี้</p>`
        : examRows.map(({ ex, latest }) => {
          let pill = `<span class="cnt-pill st-abs">ยังไม่ได้คีย์</span>`;
          if (latest) {
            const isAbs = String(latest.is_absent) === 'true' || latest.is_absent === true;
            const passed = String(latest.passed) === 'true' || latest.passed === true;
            if (isAbs) pill = `<span class="cnt-pill st-abs">ขาดสอบ</span>`;
            else if (passed) pill = `<span class="cnt-pill st-done tabular">ผ่าน ${latest.score}/${ex.max_score}</span>`;
            else pill = `<span class="cnt-pill st-inc tabular">ได้ ${latest.score}/${ex.max_score} (รอแก้)</span>`;
          }
          return `<div class="profile-item"><div style="min-width:0; flex:1;"><div style="font-weight:600; font-size:0.875rem;">[ส.${escapeHtml(ex.week_number)}] ${escapeHtml(ex.title)}</div><div class="muted" style="font-size:0.75rem;">เรื่อง ${escapeHtml(ex.topic)}</div></div>${pill}</div>`;
        }).join('')}

      ${taggedAsgs.length > 0 ? `
        <div class="profile-sec-title"><span>บันทึกสังเกตพฤติกรรม (${taggedAsgs.length})</span></div>
        ${taggedAsgs.slice(0, 6).map((t) => `<div class="profile-item"><div style="font-size:0.875rem;">[ส.${escapeHtml(t.asg.week_number)}] ${escapeHtml(t.asg.title)}</div><span class="cnt-pill st-inc">${escapeHtml(t.tag)}</span></div>`).join('')}
      ` : ''}

      <button type="button" id="profile-open-card-btn" class="btn btn-primary btn-block" style="margin-top:14px;">ดูการ์ดส่ง LINE (${escapeHtml(rep.periodMeta.label)})</button>
    `;

    body.querySelectorAll('[data-quick-clear]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const entry = lowAsgs[Number(btn.dataset.quickClear)];
        if (entry) quickMarkDone(btn, st, entry.asg, entry.sub);
      });
    });

    const cardBtn = $('profile-open-card-btn');
    if (cardBtn) {
      cardBtn.addEventListener('click', () => {
        const target = rep.computedItems.find((x) => x.student.id === st.id) || item;
        closeStudentProfileSheet();
        openCardPreviewSheet(target);
      });
    }
  }

  async function quickMarkDone(btn, student, asg, existingSub) {
    if (btn.disabled) return;
    btn.disabled = true;
    btn.textContent = 'กำลังบันทึก…';
    try {
      const subPayload = {
        student_id: student.id,
        status: 'done',
        quick_tag: existingSub ? (existingSub.quick_tag || '') : '',
        note: existingSub ? (existingSub.note || '') : ''
      };
      const res = await apiCall('save_assignment_and_submissions', {
        assignment: { id: asg.id, title: asg.title, type: asg.type, topic: asg.topic || '', assigned_date: asg.assigned_date },
        submissions: [subPayload]
      });
      if (!res.ok) {
        showToast(res.error || 'บันทึกไม่สำเร็จ');
        btn.disabled = false;
        btn.textContent = 'ปรับเป็นทำเรียบร้อย';
        return;
      }
      const raw = rep.rawByClass[student.class_id];
      if (raw && raw.asgRes) {
        const subs = raw.asgRes.submissions || [];
        const found = subs.find((s) => s.assignment_id === asg.id && s.student_id === student.id);
        if (found) found.status = 'done';
        else subs.push(Object.assign({ assignment_id: asg.id }, subPayload));
        if (state.activeTerm) setCachedData(`asg_${state.activeTerm.id}_${student.class_id}`, raw.asgRes);
      }
      clearCacheByPrefix('rep_');
      computePeriodReport();
      renderReportsBody();
      const updated = rep.computedItems.find((x) => x.student.id === student.id);
      if (updated) rep.activeProfileItem = updated;
      renderStudentProfileBody();
      showToast(`บันทึก "${asg.title}" ของ ${student.nickname} แล้ว`);
    } catch (err) {
      showToast(err && err.message ? err.message : 'เชื่อมต่อไม่สำเร็จ');
      btn.disabled = false;
      btn.textContent = 'ปรับเป็นทำเรียบร้อย';
    }
  }

  function renderClassSummaryPreview() {
    const mount = $('cls-summary-mount');
    if (!mount) return;
    applyFilterAndSort();
    const list = rep.clsScope === 'filtered' ? rep.filteredItems : rep.computedItems;
    const scopeTitle = rep.clsScope === 'filtered' ? 'รายชื่อเฉพาะกลุ่มที่คัดกรอง' : 'สรุปความสม่ำเสมอทั้งห้อง';
    mount.innerHTML = renderClassSummaryCardHtml(
      list,
      getRoomDisplayName(),
      rep.periodMeta.label,
      CONFIG,
      {
        showNames: rep.clsShowNames,
        scopeTitle,
        periodRangeText: rep.periodMeta.rangeText,
        workTitles: rep.periodMeta.workTitles,
        showRoomTag: rep.classId === ALL_CLASSES_ID
      }
    );
    document.querySelectorAll('[data-cls-privacy]').forEach((b) => {
      b.classList.toggle('active', (b.dataset.clsPrivacy === 'names') === rep.clsShowNames);
    });
    document.querySelectorAll('[data-cls-scope]').forEach((b) => {
      b.classList.toggle('active', b.dataset.clsScope === rep.clsScope);
    });
  }

  function openClassSummarySheet() {
    if (rep.computedItems.length === 0) return showToast('ยังไม่มีข้อมูลนักเรียนในกลุ่มที่เลือก');
    const sheet = $('class-summary-sheet');
    if (!sheet) return;
    rep.clsScope = rep.habitFilter !== 'all' ? 'filtered' : 'all';
    renderClassSummaryPreview();
    sheet.classList.remove('hidden');
  }

  function closeClassSummarySheet() {
    const sheet = $('class-summary-sheet');
    if (sheet) sheet.classList.add('hidden');
  }

  async function handleDownloadClassPng() {
    const cardEl = $('cls-summary-mount') && $('cls-summary-mount').querySelector('.png-card');
    if (!cardEl) return;
    const btn = $('download-cls-png-btn'), prev = btn.textContent;
    btn.disabled = true;
    btn.textContent = 'กำลังสร้างรูป PNG…';
    try {
      const outcome = await exportElementToPng(cardEl, `MathFlow_${safeFileSlug(getRoomDisplayName())}_${safeFileSlug(rep.periodMeta.label)}_4x3.png`, { forceWidth: 960, forceHeight: 720 });
      if (outcome === 'shared') showToast('แชร์รูปสรุปเรียบร้อยแล้ว');
      else if (outcome === 'downloaded') showToast('บันทึกรูปสรุป PNG เรียบร้อย พร้อมส่งเข้า LINE');
    } catch (err) {
      showToast(err.message);
    } finally {
      btn.disabled = false;
      btn.textContent = prev;
    }
  }

  function openCardPreviewSheet(item) {
    rep.activePreviewItem = item;
    $('card-preview-mount').innerHTML = renderWeeklyCardHtml(item, CONFIG, {
      periodLabel: rep.periodMeta.label,
      periodRangeText: rep.periodMeta.rangeText,
      habitStats: item.habit
    });
    $('card-preview-sheet').classList.remove('hidden');
  }

  function closeCardPreviewSheet() {
    $('card-preview-sheet').classList.add('hidden');
    rep.activePreviewItem = null;
  }

  async function handleDownloadPng() {
    if (!rep.activePreviewItem) return;
    const cardEl = $('card-preview-mount').querySelector('.png-card');
    if (!cardEl) return;
    const btn = $('download-png-btn'), prev = btn.textContent;
    btn.disabled = true;
    btn.textContent = 'กำลังสร้างรูป PNG…';
    try {
      const st = rep.activePreviewItem.student;
      const outcome = await exportElementToPng(cardEl, `MathFlow_${safeFileSlug(st.room_name)}_${st.seat_no}_${safeFileSlug(st.nickname)}.png`);
      if (outcome === 'shared') showToast('แชร์รูปการ์ดเรียบร้อยแล้ว');
      else if (outcome === 'downloaded') showToast('บันทึกรูปการ์ด PNG เรียบร้อย พร้อมส่งเข้า LINE');
    } catch (err) {
      showToast(err.message);
    } finally {
      btn.disabled = false;
      btn.textContent = prev;
    }
  }

  function bindEvents() {
    on('close-card-sheet-btn', 'click', closeCardPreviewSheet);
    on('card-preview-sheet', 'click', (e) => { if (e.target === $('card-preview-sheet')) closeCardPreviewSheet(); });
    on('close-profile-sheet-btn', 'click', closeStudentProfileSheet);
    on('student-profile-sheet', 'click', (e) => { if (e.target === $('student-profile-sheet')) closeStudentProfileSheet(); });
    on('close-cls-summary-btn', 'click', closeClassSummarySheet);
    on('class-summary-sheet', 'click', (e) => { if (e.target === $('class-summary-sheet')) closeClassSummarySheet(); });
    on('download-cls-png-btn', 'click', handleDownloadClassPng);
    on('download-png-btn', 'click', handleDownloadPng);

    document.querySelectorAll('[data-cls-privacy]').forEach((btn) => {
      btn.addEventListener('click', () => {
        rep.clsShowNames = btn.dataset.clsPrivacy === 'names';
        renderClassSummaryPreview();
      });
    });
    document.querySelectorAll('[data-cls-scope]').forEach((btn) => {
      btn.addEventListener('click', () => {
        rep.clsScope = btn.dataset.clsScope;
        renderClassSummaryPreview();
      });
    });

    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      const cs = $('card-preview-sheet'); if (cs && !cs.classList.contains('hidden')) closeCardPreviewSheet();
      const ps = $('student-profile-sheet'); if (ps && !ps.classList.contains('hidden')) closeStudentProfileSheet();
      const clsS = $('class-summary-sheet'); if (clsS && !clsS.classList.contains('hidden')) closeClassSummarySheet();
    });
  }

  return { bindEvents, refresh: loadReportsData };
}
