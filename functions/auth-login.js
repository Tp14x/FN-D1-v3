// functions/auth-login.js — แลก LIFF access token เป็น "บัตรผ่าน" (session) หลังยืนยันกับ LINE
import { ok, err, preflight, issueSession } from './_shared.js';

export async function onRequestOptions() { return preflight(); }

export async function onRequestPost(context) {
  const { request, env } = context;
  const o = env.ALLOWED_ORIGIN;
  try {
    const { accessToken } = await request.json();
    if (!accessToken || typeof accessToken !== 'string') return err('Missing accessToken', 400, o);

    const channelId = env.LINE_CHANNEL_ID;
    if (!channelId) return err('ยังไม่ได้ตั้งค่า LINE_CHANNEL_ID บนเซิร์ฟเวอร์', 500, o);

    // 1) ตรวจว่า token ถูกออกให้ช่อง LINE ของเราจริง และยังไม่หมดอายุ
    const v = await fetch('https://api.line.me/oauth2/v2.1/verify?access_token=' + encodeURIComponent(accessToken));
    const vd = await v.json().catch(() => ({}));
    if (!v.ok || String(vd.client_id) !== String(channelId) || !(vd.expires_in > 0)) {
      return err('ยืนยันตัวตนกับ LINE ไม่สำเร็จ', 401, o);
    }

    // 2) ถาม LINE ว่า token นี้เป็นของใคร
    const p = await fetch('https://api.line.me/v2/profile', { headers: { Authorization: 'Bearer ' + accessToken } });
    const pd = await p.json().catch(() => ({}));
    if (!p.ok || !pd.userId) return err('ยืนยันตัวตนกับ LINE ไม่สำเร็จ', 401, o);

    // 3) ออกบัตรผ่าน 6 ชม.
    const ttl = 6 * 3600;
    const token = await issueSession(env, pd.userId, ttl);
    return ok({
      success: true, token, expiresIn: ttl,
      userId: pd.userId, displayName: pd.displayName || '', pictureUrl: pd.pictureUrl || null
    }, o);
  } catch (e) {
    return err(e.message, 500, o);
  }
}
