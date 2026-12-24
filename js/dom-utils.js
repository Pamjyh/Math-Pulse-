// ============================================================================
// MathFlow ป.4-6 — v5.9 Shared DOM & Collection Utilities
// Single source of truth for escaping, clipboard, toast, and class helpers
// ============================================================================

export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

export async function copyText(text) {
  if (navigator.clipboard && window.isSecureContext) {
    await navigator.clipboard.writeText(text);
    return true;
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.cssText = 'position:fixed;left:-9999px;opacity:0;';
  document.body.appendChild(ta);
  ta.select();
  const ok = document.execCommand('copy');
  document.body.removeChild(ta);
  if (!ok) throw new Error('เบราว์เซอร์ไม่อนุญาตให้คัดลอกอัตโนมัติ');
  return true;
}

let toastTimer = null;
export function showToast(msg, elId = 'toast', ms = 2800) {
  const el = document.getElementById(elId);
  if (!el) return;
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), ms);
}

export function getActiveClasses(classes) {
  const list = Array.isArray(classes) ? classes : [];
  const active = list.filter((c) => String(c.is_pilot_active) === 'true' || c.is_pilot_active === true);
  return active.length > 0 ? active : list;
}

export function getClassStudents(students, classId) {
  return (Array.isArray(students) ? students : [])
    .filter((s) => s.class_id === classId)
    .sort((a, b) => Number(a.seat_no) - Number(b.seat_no));
}
