// functions/consent.js — ผู้ใช้เดิมกดยินยอมนโยบายความเป็นส่วนตัว (บันทึกเวอร์ชัน + เวลา)
import { ok, err, preflight, authUser, unauthorized } from './_shared.js';

export async function onRequestOptions() { return preflight(); }

export async function onRequestPost(context) {
  const { request, env } = context;
  const o = env.ALLOWED_ORIGIN;
  try {
    const b = await request.json();
    const uid = await authUser(request, env, b.userId);
    if (!uid) return unauthorized(o);
    if (b.accepted !== true || !b.version) return err('กรุณายินยอมก่อน', 400, o);
    for (const c of ['consent_version TEXT', 'consent_at TEXT']) {
      try { await env.DB.prepare(`ALTER TABLE users ADD COLUMN ${c}`).run(); } catch (e) { /* มีอยู่แล้ว */ }
    }
    const now = new Date().toISOString();
    const r = await env.DB.prepare('UPDATE users SET consent_version = ?, consent_at = ?, updated_at = ? WHERE user_id = ?')
      .bind(String(b.version).slice(0, 20), now, now, uid).run();
    if (!(r.meta && r.meta.changes)) return err('ไม่พบบัญชีผู้ใช้', 404, o);
    return ok({ success: true }, o);
  } catch (e) {
    return err(e.message, 500, o);
  }
}
