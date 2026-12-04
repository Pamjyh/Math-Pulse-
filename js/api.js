// ============================================================================
// MathPulse ป.4-6 — v2.1 API Client + SWR Cache + Prefix Invalidation [F4]
// ============================================================================
import { CONFIG } from './config.js?v=2.4';

const TOKEN_KEY = 'mp_teacher_token';
const CACHE_PREFIX = 'mp_cache_v2_';
const REQUEST_TIMEOUT_MS = 30000;

export function getToken() { return localStorage.getItem(TOKEN_KEY) || ''; }
export function setToken(token) { if (token) localStorage.setItem(TOKEN_KEY, token); else localStorage.removeItem(TOKEN_KEY); }
export function clearToken() { localStorage.removeItem(TOKEN_KEY); }

export function getCachedData(key) {
  try {
    const raw = localStorage.getItem(CACHE_PREFIX + key);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !parsed.data) return null;
    if (Date.now() - parsed.ts > 30 * 60 * 1000) return null;
    return parsed.data;
  } catch (_) { return null; }
}

export function setCachedData(key, data) {
  try { localStorage.setItem(CACHE_PREFIX + key, JSON.stringify({ ts: Date.now(), data })); } catch (_) { /* ignore */ }
}

export function clearCacheByPrefix(subPrefix) {
  try {
    const full = CACHE_PREFIX + subPrefix;
    Object.keys(localStorage).forEach((k) => { if (k.startsWith(full)) localStorage.removeItem(k); });
  } catch (_) { /* ignore */ }
}

export function clearAppCache() { clearCacheByPrefix(''); }

export async function apiCall(action, payload = {}, { requireAuth = true } = {}) {
  const body = { action, payload, token: requireAuth ? getToken() : '' };
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT_MS);

  let res;
  try {
    res = await fetch(CONFIG.API_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(body),
      redirect: 'follow',
      signal: ctrl.signal
    });
  } catch (err) {
    if (err && err.name === 'AbortError') throw new Error('การเชื่อมต่อหมดเวลา (เกิน 30 วินาที) กรุณาลองใหม่');
    throw new Error('เชื่อมต่ออินเทอร์เน็ตไม่ได้ กรุณาตรวจสอบสัญญาณแล้วลองใหม่');
  } finally {
    clearTimeout(timer);
  }

  if (!res.ok) throw new Error(`เซิร์ฟเวอร์ตอบกลับผิดพลาด (HTTP ${res.status})`);
  let data;
  try { data = await res.json(); } catch (_) { throw new Error('รูปแบบข้อมูลจาก Apps Script ไม่ถูกต้อง'); }

  if (data && data.code === 'UNAUTHORIZED') {
    clearToken(); clearAppCache();
    window.dispatchEvent(new CustomEvent('mp:unauthorized'));
  }
  return data;
}
