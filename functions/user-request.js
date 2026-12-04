import { cors, ok, err, preflight, authUser, unauthorized } from './_shared.js';

export async function onRequestOptions() { return preflight(); }

// เพิ่มคอลัมน์เก็บหลักฐานการยินยอม PDPA (ถ้ายังไม่มี) — ทำครั้งเดียวต่อ isolate
let consentCols = false;
async function ensureConsentColumns(env) {
  if (consentCols) return;
  for (const t of ['requests', 'users']) {
    for (const c of ['consent_version TEXT', 'consent_at TEXT']) {
      try { await env.DB.prepare(`ALTER TABLE ${t} ADD COLUMN ${c}`).run(); } catch (e) { /* มีอยู่แล้ว */ }
    }
  }
  consentCols = true;
}

export async function onRequestPost(context) {
  const { request, env } = context;
  const o = env.ALLOWED_ORIGIN;
  try {
    const body = await request.json();
    const { action, userId: claimedUserId, displayName, pictureUrl, formData, consent } = body;
    const userId = await authUser(request, env, claimedUserId);
    if (!userId) return unauthorized(o);

    // ตรวจสอบ request ที่รออยู่
    if (action === 'check') {
      const row = await env.DB.prepare(
        "SELECT id FROM requests WHERE user_id = ? AND status = 'pending'"
      ).bind(userId).first();
      return ok({ exists: !!row }, o);
    }

    // ส่งคำขอสมัคร
    if (action === 'submit') {
      if (!userId || !formData?.fullName || !formData?.phone || !formData?.department) {
        return err('ข้อมูลไม่ครบถ้วน', 400, o);
      }

      // ต้องยินยอม PDPA ก่อนสมัคร (ตรวจฝั่งเซิร์ฟเวอร์ด้วย)
      if (!consent || consent.accepted !== true || !consent.version) {
        return err('กรุณายินยอมข้อกำหนดและนโยบายความเป็นส่วนตัวก่อนสมัคร', 400, o);
      }
      await ensureConsentColumns(env);
      const consentVersion = String(consent.version).slice(0, 20);

      // ตรวจสอบซ้ำ
      const existing = await env.DB.prepare('SELECT id FROM requests WHERE user_id = ?')
        .bind(userId).first();
      if (existing) return ok({ duplicate: true }, o);

      const now = new Date().toISOString();
      const id = `req_${Date.now()}`;

      // เพิ่มใน requests
      await env.DB.prepare(`
        INSERT INTO requests (id, user_id, display_name, picture_url, full_name, nickname, phone, department, status, submitted_at, consent_version, consent_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)
      `).bind(id, userId, displayName || null, pictureUrl || null,
        formData.fullName, formData.nickname||null, formData.phone, formData.department, now, consentVersion, now).run();

      // เพิ่มใน users ด้วย role=pending
      const userExists = await env.DB.prepare('SELECT user_id FROM users WHERE user_id = ?')
        .bind(userId).first();
      if (!userExists) {
        await env.DB.prepare(`
          INSERT INTO users (user_id, name, nickname, phone, department, role, status, picture_url, created_at, updated_at, consent_version, consent_at)
          VALUES (?, ?, ?, ?, ?, 'pending', 'pending', ?, ?, ?, ?, ?)
        `).bind(userId, formData.fullName, formData.nickname||null, formData.phone, formData.department,
          pictureUrl || null, now, now, consentVersion, now).run();
      }

      return ok({ success: true }, o);
    }

    return err('Invalid action', 400, o);
  } catch (e) {
    return err(e.message, 500, o);
  }
}
