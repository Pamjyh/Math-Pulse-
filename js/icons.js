// ============================================================================
// MathPulse ป.4-6 — v3.0 Consistent 1.8px-Stroke Inline SVG Icon System
// ============================================================================

function svg(body, cls = 'ic', size = 18) {
  return `<svg class="${cls}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
}

export const ICON_BRAND = svg('<path d="M4 4v16h16"/><path d="M8 15l4-4 3 3 5-6"/>', 'ic', 20);
export const ICON_CHECK = svg('<polyline points="20 6 9 17 4 12"/>');
export const ICON_PARTIAL = svg('<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>');
export const ICON_MISS = svg('<line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>');
export const ICON_ABSENT = svg('<line x1="5" y1="12" x2="19" y2="12"/>');
export const ICON_CLOCK = svg('<circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15 14"/>');
export const ICON_TAG = svg('<path d="M12 2H4a2 2 0 0 0-2 2v8l9.5 9.5a2.12 2.12 0 0 0 3 0l7-7a2.12 2.12 0 0 0 0-3L12 2Z"/><circle cx="7.5" cy="7.5" r="1.2" fill="currentColor" stroke="none"/>');
export const ICON_SYNC = svg('<path d="M21 12a9 9 0 1 1-2.64-6.36"/><polyline points="21 3 21 9 15 9"/>', 'ic ic-sm', 16);
export const ICON_TV = svg('<rect x="2" y="3" width="20" height="14" rx="2"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="17" x2="12" y2="21"/>', 'ic ic-sm', 16);
export const ICON_LOGOUT = svg('<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/>', 'ic ic-sm', 16);
export const ICON_SEARCH = svg('<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>', 'ic ic-sm', 16);
export const ICON_SHARE = svg('<path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8"/><polyline points="16 6 12 2 8 6"/><line x1="12" y1="2" x2="12" y2="15"/>', 'ic ic-sm', 16);
export const ICON_COPY = svg('<rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>', 'ic ic-sm', 16);
export const ICON_LINK = svg('<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>', 'ic ic-sm', 16);
export const ICON_IMG = svg('<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"/>', 'ic ic-sm', 16);
export const ICON_DOWNLOAD = svg('<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/>', 'ic ic-sm', 16);
export const ICON_PRINT = svg('<polyline points="6 9 6 2 18 2 18 9"/><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><rect x="6" y="14" width="12" height="8"/>', 'ic ic-sm', 16);
export const ICON_PLUS = svg('<line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>', 'ic ic-sm', 16);
export const ICON_TRASH = svg('<polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>', 'ic ic-sm', 16);
export const ICON_STAR = svg('<polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/>');
export const ICON_TREND_UP = svg('<polyline points="22 7 13.5 15.5 8.5 10.5 2 17"/><polyline points="16 7 22 7 22 13"/>');
export const ICON_AWARD = svg('<circle cx="12" cy="8" r="6"/><path d="M15.477 12.89 17 22l-5-3-5 3 1.523-9.11"/>');
export const ICON_EDIT = svg('<path d="M17 3a2.83 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/>', 'ic ic-sm', 16);
export const ICON_RESET = svg('<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/>', 'ic ic-sm', 16);
export const ICON_CHEVRON_RIGHT = svg('<polyline points="9 18 15 12 9 6"/>', 'ic ic-sm', 16);
export const ICON_FULLSCREEN = svg('<polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/>', 'ic ic-sm', 16);
export const ICON_ALERT = svg('<circle cx="12" cy="12" r="9"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/>', 'ic ic-sm', 16);
export const ICON_BOLT = svg('<polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/>', 'ic ic-sm', 16);

export function statusSvgIcon(status) {
  if (status === 'done') return ICON_CHECK;
  if (status === 'incomplete') return ICON_PARTIAL;
  if (status === 'missing') return ICON_MISS;
  if (status === 'absent') return ICON_ABSENT;
  return ICON_CLOCK;
}
