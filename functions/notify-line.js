import { cors, ok, err, preflight, authUser, secretOk, isAdminId } from './_shared.js';

export async function onRequestOptions() { return preflight(); }

/**
 * POST /notify-line
 * Body: { type: "checkout"|"return", record: {...} }
 * ส่งข้อมูลไปยัง selfbot (helper.py) ผ่าน HTTP webhook
 */
export async function onRequestPost(context) {
  const { request, env } = context;
  const o = env.ALLOWED_ORIGIN;
  try {
    const body = await request.json();
    const { type, record, secret } = body;

    // เดิมใครก็เรียกได้ → สั่งให้ selfbot โพสต์ข้อความปลอมเข้ากลุ่มไลน์ได้ ตอนนี้ต้องเป็น Admin หรือมี secret
    const caller = await authUser(request, env, null);
    if (!secretOk(env, secret) && !isAdminId(env, caller)) return err('Unauthorized', 403, o);

    if (!type || !record) return err('Missing type or record', 400, o);

    const selfbotUrl = env.SELFBOT_WEBHOOK_URL;
    const selfbotSecret = env.SELFBOT_SECRET;

    if (!selfbotUrl) return err('SELFBOT_WEBHOOK_URL not configured', 500, o);

    // ส่งข้อมูลไปยัง selfbot
    const resp = await fetch(selfbotUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Selfbot-Secret': selfbotSecret || ''
      },
      body: JSON.stringify({ type, record })
    });

    if (!resp.ok) {
      const txt = await resp.text();
      return err(`selfbot error: ${txt}`, 502, o);
    }

    return ok({ success: true }, o);
  } catch (e) {
    return err(e.message, 500, o);
  }
}
