// ============================================================================
// MathPulse ป.4-6 — v2.9 Weekly PNG Card + Complete Whole-Class Summary PNG
// อัปเดต v2.9: เพิ่มข้อมูลการสอบ/แก้ข้อสอบ และรายชื่อชิ้นงาน/ข้อสอบในรูปรวมทั้งห้อง
// ============================================================================

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function formatThaiShortDate(iso) {
  if (!iso) return '';
  const p = String(iso).slice(0, 10).split('-').map(Number);
  if (p.length < 3 || isNaN(p[0])) return iso;
  const months = ['', 'ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];
  return `${p[2]} ${months[p[1]] || ''} ${p[0] + 543}`;
}

export function renderWeeklyCardHtml(report, config) {
  const stu = report.student || {};
  const term = report.term || {};
  const sum = report.summary || {};
  const assignments = report.assignments || [];
  const examsThisWeek = report.exams_this_week || [];
  const pendingRetakes = report.pending_retakes || [];
  const retakesPassed = report.retakes_passed_this_week || [];

  const hasAnyAssignments = Number(sum.total_countable || 0) > 0;
  const pendingWorkCount = assignments.filter((a) => a.status === 'pending').length;
  const hasAnyExamData = examsThisWeek.length > 0 || pendingRetakes.length > 0 || retakesPassed.length > 0 || Number(sum.total_exams_in_term || 0) > 0;
  // ป้องกันขึ้น 'ผ่านเกณฑ์ครบ ✓' เมื่อสร้างข้อสอบแล้วแต่ยังไม่ได้กรอกคะแนน [F2]
  const hasUnscoredWeekExam = examsThisWeek.some((e) => !(e.attempts && e.attempts.length > 0));

  let examStatusVal = 'ยังไม่มีการสอบ';
  let examStatusColor = '#64748B';
  let examStatusSub = 'รอการสอบตามแผนการสอน';
  if (pendingRetakes.length > 0) {
    examStatusVal = `รอแก้ ${pendingRetakes.length} ชุด`;
    examStatusColor = '#B45309';
    examStatusSub = retakesPassed.length > 0 ? `แก้ผ่านสัปดาห์นี้ ${retakesPassed.length} ชุด` : 'เกณฑ์ผ่าน ≥ 50%';
  } else if (hasUnscoredWeekExam) {
    examStatusVal = 'รอประกาศผล';
    examStatusColor = '#64748B';
    examStatusSub = 'คุณครูกำลังตรวจและบันทึกคะแนน';
  } else if (hasAnyExamData) {
    examStatusVal = 'ผ่านเกณฑ์ครบ ✓';
    examStatusColor = '#047857';
    examStatusSub = retakesPassed.length > 0 ? `แก้ผ่านสัปดาห์นี้ ${retakesPassed.length} ชุด 🎉` : 'เกณฑ์ผ่าน ≥ 50%';
  }

  const actionItems = [];
  assignments
    .filter((a) => a.status === 'missing' || a.status === 'incomplete')
    .forEach((a) => {
      const label = a.status === 'missing' ? 'ยังไม่ส่ง' : 'ทำไม่ครบ/ต้องแก้';
      actionItems.push(`${a.type === 'homework' ? 'การบ้าน' : 'งานในห้อง'}: ${a.title} (${label})`);
    });
  pendingRetakes.forEach((q) => {
    const detail = q.latest_is_absent ? 'ขาดสอบ-รอสอบย้อนหลัง' : `ได้ ${q.latest_score}/${q.max_score} รอแก้`;
    actionItems.push(`แก้ข้อสอบ: ${q.title || q.exam_title} (${detail})`);
  });

  const shownActions = actionItems.slice(0, 3);
  const extraCount = Math.max(0, actionItems.length - 3);

  let trendHtml = '';
  if (hasAnyAssignments && sum.prev_week_rate !== null && sum.prev_week_rate !== undefined) {
    const diff = Math.round((sum.completion_rate - sum.prev_week_rate) * 10) / 10;
    if (diff > 0) trendHtml = `<span style="color:#047857; font-weight:700;">▲ +${diff}%</span>`;
    else if (diff < 0) trendHtml = `<span style="color:#BE123C; font-weight:700;">▼ ${diff}%</span>`;
  }

  const weekRange = term.week_start
    ? `${formatThaiShortDate(term.week_start)} – ${formatThaiShortDate(term.school_week_end || term.week_end)}`
    : '';

  const praiseText = String(sum.praise_text || '').trim();

  return `
    <div class="png-card" style="line-height:1.75;">
      <div class="png-card-banner">
        <div>
          <div class="png-brand">${esc(config.APP_NAME)} · ${esc(config.SCHOOL_NAME)}</div>
          <div class="png-stu-name">${esc(stu.full_name)}</div>
          <div class="png-stu-meta tabular">ห้อง ${esc(stu.room_name)} · เลขที่ ${esc(stu.seat_no)} · ${esc(weekRange)}</div>
        </div>
        <div class="png-week-pill tabular">สัปดาห์ที่ ${esc(term.target_week || 1)}</div>
      </div>

      <div class="png-card-body">
        <div class="png-kpi-row">
          <div class="png-kpi">
            <div class="png-kpi-label">การส่งงานสัปดาห์นี้</div>
            <div class="png-kpi-val tabular" style="color:${hasAnyAssignments ? '#0F172A' : '#64748B'};">
              ${hasAnyAssignments ? `${esc(sum.done_count)} / ${esc(sum.total_countable)} ชิ้น` : (pendingWorkCount > 0 ? 'รอครูตรวจ' : 'ยังไม่มีงาน')}
            </div>
            <div class="png-kpi-sub tabular">
              ${hasAnyAssignments ? `คิดเป็น ${esc(sum.completion_rate)}% ${trendHtml ? '· ' + trendHtml : ''}` : (pendingWorkCount > 0 ? `มีงานใหม่รอตรวจ ${pendingWorkCount} ชิ้น` : 'รอคุณครูบันทึกงาน')}
            </div>
          </div>
          <div class="png-kpi">
            <div class="png-kpi-label">สถานะการสอบ</div>
            <div class="png-kpi-val tabular" style="color:${examStatusColor};">${examStatusVal}</div>
            <div class="png-kpi-sub">${examStatusSub}</div>
          </div>
        </div>

        ${praiseText ? `
          <div class="png-box png-box-praise">
            <div class="png-box-title">🌟 จุดเด่นสัปดาห์นี้</div>
            <div>${esc(praiseText)}</div>
          </div>
        ` : ''}

        ${shownActions.length > 0 ? `
          <div class="png-box png-box-action">
            <div class="png-box-title">📌 ภารกิจที่ต้องช่วยกันเคลียร์สัปดาห์หน้า</div>
            <ul class="png-action-list">
              ${shownActions.map((txt) => `<li>${esc(txt)}</li>`).join('')}
            </ul>
            ${extraCount > 0 ? `<div style="font-size:0.82rem; margin-top:4px; font-weight:600;">และอีก ${extraCount} รายการ</div>` : ''}
          </div>
        ` : (hasAnyAssignments || hasAnyExamData ? `
          <div class="png-box png-box-clear">
            <div class="png-box-title">✅ ไม่มีงานค้างหรือข้อสอบรอแก้</div>
            <div>ขอบคุณผู้ปกครองที่ช่วยดูแลและให้กำลังใจน้องครับ</div>
          </div>
        ` : `
          <div class="png-box" style="background:#F8FAFC; color:#475569; border:1px solid #E2E8F0;">
            ${pendingWorkCount > 0 ? `คุณครูสั่งงานแล้ว ${pendingWorkCount} ชิ้น กำลังรอตรวจและบันทึกผลครับ` : `ยังไม่มีการบันทึกงานหรือการสอบในสัปดาห์ที่ ${esc(term.target_week || 1)}`}
          </div>
        `)}
      </div>
    </div>
  `;
}

export async function exportElementToPng(element, filename) {
  if (!window.html2canvas) throw new Error('ไม่พบไลบรารี html2canvas');
  if (document.fonts && document.fonts.ready) await document.fonts.ready;
  const canvas = await window.html2canvas(element, { scale: 2, useCORS: true, backgroundColor: '#FFFFFF', logging: false });
  const blob = await new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('สร้างรูปภาพไม่สำเร็จ'))), 'image/png'));

  if (typeof File !== 'undefined' && navigator.canShare) {
    const file = new File([blob], filename, { type: 'image/png' });
    if (navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({ files: [file], title: filename });
        return 'shared';
      } catch (err) {
        if (err && err.name === 'AbortError') return 'cancelled';
      }
    }
  }

  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1500);
  return 'downloaded';
}

export function renderClassSummaryCardHtml(reports, roomName, weekNumber, config, { showNames = true } = {}) {
  const list = Array.isArray(reports) ? reports : [];
  const total = list.length;
  const maxWork = Math.max(0, ...list.map((r) => Number((r.summary && r.summary.total_countable) || 0)));
  const doneAllCount = list.filter((r) => {
    const s = r.summary || {};
    return Number(s.total_countable || 0) > 0 && Number(s.done_count || 0) === Number(s.total_countable || 0);
  }).length;

  // รวบรวมรายชื่อชิ้นงานและข้อสอบประจำสัปดาห์ + สถานะการสอบทั้งห้อง (v2.9)
  const firstRep = list[0] || {};
  const firstTerm = firstRep.term || {};
  const weekAsgTitles = (firstRep.assignments || []).map((a) => a.title).filter(Boolean);
  const weekExamTitles = (firstRep.exams_this_week || []).map((e) => e.title).filter(Boolean);
  const totalExamsInTerm = Math.max(0, ...list.map((r) => Number((r.summary && r.summary.total_exams_in_term) || 0)));
  const hasAnyExamInClass = totalExamsInTerm > 0 || weekExamTitles.length > 0 || list.some((r) => (r.pending_retakes || []).length > 0 || (r.retakes_passed_this_week || []).length > 0);
  // แยกเด็กที่ยังไม่มีคะแนนสอบสัปดาห์นี้ออกจากกลุ่มผ่านครบ เพื่อป้องกันขึ้น 'สอบ ✓' ผิดพลาด [F2]
  const isUnscoredWeekExam = (r) => (r.exams_this_week || []).some((e) => !(e.attempts && e.attempts.length > 0));
  const examPendingStuCount = list.filter((r) => (r.pending_retakes || []).length > 0).length;
  const examUnscoredStuCount = list.filter((r) => (r.pending_retakes || []).length === 0 && isUnscoredWeekExam(r)).length;
  const examPassStuCount = Math.max(0, total - examPendingStuCount - examUnscoredStuCount);

  const weekRange = firstTerm.week_start
    ? `${formatThaiShortDate(firstTerm.week_start)} – ${formatThaiShortDate(firstTerm.school_week_end || firstTerm.week_end)}`
    : '';

  const metaLines = [];
  if (weekAsgTitles.length > 0) {
    const shown = weekAsgTitles.slice(0, 3).join(', ') + (weekAsgTitles.length > 3 ? ` (+${weekAsgTitles.length - 3})` : '');
    metaLines.push(`<div><strong>งานสัปดาห์นี้ (${weekAsgTitles.length}):</strong> ${esc(shown)}</div>`);
  }
  if (weekExamTitles.length > 0) {
    metaLines.push(`<div><strong>สอบสัปดาห์นี้ (${weekExamTitles.length}):</strong> ${esc(weekExamTitles.join(', '))}</div>`);
  } else if (hasAnyExamInClass) {
    metaLines.push(`<div><strong>สถานะข้อสอบสะสม:</strong> ผ่านครบ ${examPassStuCount}/${total} คน${examPendingStuCount > 0 ? ` · รอแก้ ${examPendingStuCount} คน` : ''}${examUnscoredStuCount > 0 ? ` · รอผล ${examUnscoredStuCount} คน` : ''}</div>`);
  } else {
    metaLines.push(`<div><strong>การสอบ:</strong> ยังไม่มีการสอบในสัปดาห์นี้</div>`);
  }

  const rowsHtml = list.map((r) => {
    const st = r.student || {};
    const sum = r.summary || {};
    const hasWork = Number(sum.total_countable || 0) > 0;
    const hasUncheckedWork = !hasWork && (r.assignments || []).some((a) => a.status === 'pending');
    const isAllAbsent = maxWork > 0 && !hasWork && !hasUncheckedWork && (r.assignments || []).length > 0;
    const pendingWorkCnt = (r.assignments || []).filter((a) => a.status === 'missing' || a.status === 'incomplete').length;
    const pendingExamCnt = (r.pending_retakes || []).length;
    const passedRetakeCnt = (r.retakes_passed_this_week || []).length;

    let workBadge = `<span class="cls-png-st cls-st-none">ไม่มีงาน</span>`;
    if (hasUncheckedWork) workBadge = `<span class="cls-png-st cls-st-wait-pend">รอตรวจ</span>`;
    else if (isAllAbsent) workBadge = `<span class="cls-png-st cls-st-none">ลา/ขาด</span>`;
    if (hasWork) {
      workBadge = pendingWorkCnt === 0
        ? `<span class="cls-png-st cls-st-ok">✓ ครบ</span>`
        : `<span class="cls-png-st cls-st-wait tabular">รอส่ง ${pendingWorkCnt}</span>`;
    }

    let examBadge = '';
    if (pendingExamCnt > 0) {
      examBadge = `<span class="cls-png-st cls-st-exam-wait tabular">แก้สอบ ${pendingExamCnt}</span>`;
    } else if (passedRetakeCnt > 0) {
      examBadge = `<span class="cls-png-st cls-st-ok">แก้ผ่าน 🎉</span>`;
    } else if (isUnscoredWeekExam(r)) {
      examBadge = `<span class="cls-png-st cls-st-none">รอผลสอบ</span>`;
    } else if (hasAnyExamInClass) {
      examBadge = `<span class="cls-png-st cls-st-exam-ok">สอบ ✓</span>`;
    }

    const label = showNames ? esc(st.nickname) : `เลขที่ ${esc(st.seat_no)}`;
    return `<div class="cls-png-row"><div class="cls-png-left"><span class="cls-png-seat tabular">${String(st.seat_no).padStart(2, '0')}</span><span class="cls-png-name">${label}</span></div><div class="cls-png-badges">${workBadge}${examBadge}</div></div>`;
  }).join('');

  // ระบุชัดเจนว่ายอดสอบบนหัวการ์ดเป็นสอบสัปดาห์นี้หรือสะสมทั้งเทอม [F4]
  const examHeaderMeta = weekExamTitles.length > 0
    ? ` · สอบสัปดาห์นี้ ${weekExamTitles.length} ชุด`
    : (totalExamsInTerm > 0 ? ` · สอบสะสม ${totalExamsInTerm} ชุด` : '');

  return `
    <div class="png-card" style="line-height:1.5;">
      <div class="png-card-banner" style="padding:14px 16px;">
        <div>
          <div class="png-brand">${esc(config.APP_NAME)} · ${esc(config.SCHOOL_NAME)}</div>
          <div class="png-stu-name" style="font-size:1.12rem;">สรุปงานและสอบ ห้อง ${esc(roomName)}</div>
          <div class="png-stu-meta tabular">สัปดาห์ที่ ${esc(weekNumber)}${weekRange ? ' · ' + esc(weekRange) : ''}${maxWork > 0 ? ` · งาน ${maxWork} ชิ้น` : (weekAsgTitles.length > 0 ? ` · งาน ${weekAsgTitles.length} ชิ้น (รอตรวจ)` : '')}${examHeaderMeta}</div>
        </div>
        <div class="png-week-pill tabular">${maxWork > 0 ? `ส่งครบ ${doneAllCount}/${total} คน` : `${total} คน`}</div>
      </div>
      <div class="png-card-body" style="padding:12px 14px;">
        <div class="cls-png-meta-box">${metaLines.join('')}</div>
        <div class="cls-png-grid">${rowsHtml}</div>
        <div class="cls-png-foot">ผู้ปกครองเช็กชื่องานที่ค้างและคะแนนสอบรายบุคคลได้จากลิงก์ผู้ปกครองด้วย "เลขประจำตัวนักเรียน" ครับ</div>
      </div>
    </div>
  `;
}
