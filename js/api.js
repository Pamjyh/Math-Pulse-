// ============================================================================
// MathPulse ป.4-6 — CORS-Safe Google Apps Script API Client (Fixed [F3])
// ============================================================================
import { CONFIG } from './config.js';

const TOKEN_KEY = 'mp_teacher_token';
const REQUEST_TIMEOUT_MS = 20000;

export function getToken() {
  return localStorage.getItem(TOKEN_KEY) || '';
}

export function setToken(token) {
  if (token) {
    localStorage.setItem(TOKEN_KEY, token);
  } else {
    localStorage.removeItem(TOKEN_KEY);
  }
}

export function clearToken() {
  localStorage.removeItem(TOKEN_KEY);
}

/**
 * ส่งคำขอแบบ text/plain เพื่อเลี่ยง CORS Preflight (OPTIONS) + Timeout 20 วินาที [F3]
 */
export async function apiCall(action, payload = {}, { requireAuth = true } = {}) {
  const body = {
    action,
    payload,
    token: requireAuth ? getToken() : ''
  };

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
    if (err && err.name === 'AbortError') {
      throw new Error('การเชื่อมต่อหมดเวลา (เกิน 20 วินาที) กรุณาตรวจสอบสัญญาณแล้วลองใหม่');
    }
    throw new Error('เชื่อมต่ออินเทอร์เน็ตไม่ได้ กรุณาตรวจสอบสัญญาณแล้วลองใหม่');
  } finally {
    clearTimeout(timer);
  }

  if (!res.ok) {
    throw new Error(`เซิร์ฟเวอร์ตอบกลับผิดพลาด (HTTP ${res.status})`);
  }

  let data;
  try {
    data = await res.json();
  } catch (err) {
    throw new Error('รูปแบบข้อมูลจาก Apps Script ไม่ถูกต้อง (กรุณาตรวจสิทธิ์ Deploy เป็น "ทุกคน")');
  }

  if (data && data.code === 'UNAUTHORIZED') {
    clearToken();
    window.dispatchEvent(new CustomEvent('mp:unauthorized'));
  }

  return data;
}
