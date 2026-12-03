// ============================================================================
// MathPulse ป.4-6 — Stage 4 (Fixed [F2]): Weekly Report Card & Web Share PNG
// ============================================================================

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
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
  const pendingRetakes = report.pending_retakes || [];
  const retakesPassed = report.retakes_passed_this_week || [];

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
  if (sum.prev_week_rate !== null && sum.prev_week_rate !== undefined) {
    const diff = Math.round((sum.completion_rate - sum.prev_week_rate) * 10) / 10;
    if (diff > 0) trendHtml = `<span style="color:#15803D; font-weight:700;">▲ +${diff}% จากสัปดาห์ก่อน</span>`;
    else if (diff < 0) trendHtml = `<span style="color:#B91C1C; font-weight:700;">▼ ${diff}% จากสัปดาห์ก่อน</span>`;
    else trendHtml = `<span style="color:#475569;">เท่าเดิมจากสัปดาห์ก่อน</span>`;
  }

  const weekRange = term.week_start
    ? `${formatThaiShortDate(term.week_start)} – ${formatThaiShortDate(term.school_week_end || term.week_end)}`
    : '';

  return `
    <div class="png-card" style="line-height:1.75;">
      <div class="png-card-top">
        <div>
          <div class="png-brand">${esc(config.APP_NAME)} · ${esc(config.SCHOOL_NAME)}</div>
          <div class="png-sub">รายงานผลการเรียนวิชาคณิตศาสตร์ รายสัปดาห์</div>
        </div>
        <div class="png-week-pill tabular">สัปดาห์ที่ ${esc(term.target_week || 1)}</div>
      </div>

      <div class="png-student-bar">
        <div>
          <div class="png-stu-name">${esc(stu.full_name)}</div>
          <div class="png-stu-meta tabular">ห้อง ${esc(stu.room_name)} · เลขที่ ${esc(stu.seat_no)} · ${esc(weekRange)}</div>
        </div>
      </div>

      <div class="png-kpi-row">
        <div class="png-kpi">
          <div class="png-kpi-label">ส่งงานสัปดาห์นี้</div>
          <div class="png-kpi-val tabular">${esc(sum.done_count || 0)} / ${esc(sum.total_countable || 0)} ชิ้น</div>
          <div class="png-kpi-sub tabular">${esc(sum.completion_rate || 0)}% ${trendHtml ? '· ' + trendHtml : ''}</div>
        </div>
        <div class="png-kpi">
          <div class="png-kpi-label">สถานะข้อสอบ</div>
          <div class="png-kpi-val tabular" style="color:${pendingRetakes.length > 0 ? '#B45309' : '#15803D'};">
            ${pendingRetakes.length > 0 ? `รอแก้ ${pendingRetakes.length} ชุด` : 'ผ่านครบ ✓'}
          </div>
          <div class="png-kpi-sub">
            ${retakesPassed.length > 0 ? `แก้ผ่านสัปดาห์นี้ ${retakesPassed.length} ชุด 🎉` : 'เกณฑ์ผ่าน ≥ 50%'}
          </div>
        </div>
      </div>

      <div class="png-box png-box-praise">
        <div class="png-box-title">🌟 จุดเด่นสัปดาห์นี้</div>
        <div>${esc(sum.praise_text || 'ร่วมเรียนรู้ในห้องเรียนได้ดี')}</div>
      </div>

      ${shownActions.length > 0 ? `
        <div class="png-box png-box-action">
          <div class="png-box-title">📌 ภารกิจที่ต้องช่วยกันเคลียร์สัปดาห์หน้า</div>
          <ul class="png-action-list">
            ${shownActions.map((txt) => `<li>${esc(txt)}</li>`).join('')}
          </ul>
          ${extraCount > 0 ? `<div style="font-size:0.82rem; margin-top:4px; font-weight:600;">และอีก ${extraCount} รายการ (ดูครบทั้งหมดได้ในลิงก์ผู้ปกครอง)</div>` : ''}
        </div>
      ` : `
        <div class="png-box png-box-clear">
          <div class="png-box-title">✅ ไม่มีงานค้างหรือข้อสอบรอแก้</div>
          <div>ขอบคุณผู้ปกครองที่ช่วยดูแลและให้กำลังใจน้องครับ</div>
        </div>
      `}
    </div>
  `;
}

/**
 * แปลง DOM เป็น PNG ความละเอียดสูง รองรับ Web Share API สำหรับ iOS/Android ส่งเข้า LINE ใน 1 แตะ [F2]
 */
export async function exportElementToPng(element, filename) {
  if (!window.html2canvas) {
    throw new Error('ไม่พบไลบรารี html2canvas กรุณาตรวจสอบการเชื่อมต่ออินเทอร์เน็ต');
  }
  if (document.fonts && document.fonts.ready) {
    await document.fonts.ready;
  }
  const canvas = await window.html2canvas(element, {
    scale: 2,
    useCORS: true,
    backgroundColor: '#FFFFFF',
    logging: false
  });

  const blob = await new Promise((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('สร้างไฟล์รูปภาพไม่สำเร็จ'))), 'image/png');
  });

  // มือถือ iOS/Android ที่รองรับ Web Share API: เปิดเมนูแชร์เข้า LINE / บันทึกรูปภาพได้ทันที [F2]
  if (typeof File !== 'undefined' && navigator.canShare) {
    const file = new File([blob], filename, { type: 'image/png' });
    if (navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({ files: [file], title: filename });
        return 'shared';
      } catch (err) {
        if (err && err.name === 'AbortError') return 'cancelled';
        // ถ้า share ล้มเหลวให้ fallback ไปดาวน์โหลดปกติ
      }
    }
  }

  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1500);
  return 'downloaded';
}
