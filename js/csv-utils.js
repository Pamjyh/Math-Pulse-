// ============================================================================
// MathPulse ป.4-6 — Stage 4: CSV Export Utility (UTF-8 BOM + Formula Safe [F4])
// ============================================================================

/**
 * ป้องกัน CSV Formula Injection ใน Excel (=, +, -, @, Tab, CR)
 */
export function sanitizeCsvCell(val) {
  const s = String(val ?? '');
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return `"${safe.replace(/"/g, '""')}"`;
}

/**
 * ดาวน์โหลดไฟล์ CSV เข้ารหัส UTF-8 with BOM (\uFEFF) เปิดภาษาไทยใน Excel ไม่เพี้ยน
 */
export function downloadCsv(filename, headers, rows) {
  const lines = [
    headers.map(sanitizeCsvCell).join(','),
    ...rows.map((row) => row.map(sanitizeCsvCell).join(','))
  ];
  const csvContent = '\uFEFF' + lines.join('\r\n');
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
