import { cors, ok, err, preflight, authUser, unauthorized } from './_shared.js';

export async function onRequestOptions() { return preflight(); }

export async function onRequestPost(context) {
  const { request, env } = context;
  const o = env.ALLOWED_ORIGIN;
  try {
    const { userId: claimedUserId, pictureUrl } = await request.json();
    const userId = await authUser(request, env, claimedUserId);
    if (!userId) return unauthorized(o);

    await env.DB.prepare(
      'UPDATE users SET picture_url = ?, updated_at = ? WHERE user_id = ?'
    ).bind(pictureUrl, new Date().toISOString(), userId).run();

    return ok({ success: true }, o);
  } catch (e) {
    return err(e.message, 500, o);
  }
}

export async function onRequestGet(context) {
  const { request, env } = context;
  const o = env.ALLOWED_ORIGIN;
  try {
    // เดิมคืนข้อมูลผู้ใช้ทั้งแถว (รวมเบอร์โทร) ให้ใครก็ได้ที่รู้ userId → ไม่คืนข้อมูลแล้ว
    return ok({ status: 'ok' }, o);
  } catch (e) {
    return err(e.message, 500, o);
  }
}
