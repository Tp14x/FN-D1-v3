import { cors, ok, err, preflight, authUser, unauthorized } from './_shared.js';

export async function onRequestOptions() { return preflight(); }

export async function onRequestGet(context) {
  const { request, env } = context;
  const o = env.ALLOWED_ORIGIN;
  try {
    const url = new URL(request.url);
    const requestingUserId = await authUser(request, env, url.searchParams.get('userId'));
    if (!requestingUserId) return unauthorized(o);

    // ถ้า Admin เข้าครั้งแรก → สร้าง record อัตโนมัติ
    if (requestingUserId && requestingUserId === env.ADMIN_USER_ID) {
      const existing = await env.DB.prepare('SELECT user_id FROM users WHERE user_id = ?')
        .bind(requestingUserId).first();
      if (!existing) {
        const now = new Date().toISOString();
        await env.DB.prepare(`
          INSERT INTO users (user_id, name, phone, department, role, status, picture_url, created_at, updated_at)
          VALUES (?, 'Admin', '', 'Admin', 'admin', 'active', null, ?, ?)
        `).bind(requestingUserId, now, now).run();
      }
    }

    // คืนเฉพาะข้อมูลของผู้ใช้ที่ขอ (ไม่ส่งข้อมูลคนอื่น เช่น เบอร์โทร ออกไปที่หน้าสาธารณะ)
    const userMap = {};
    if (requestingUserId) {
      const u = await env.DB.prepare('SELECT * FROM users WHERE user_id = ?').bind(requestingUserId).first();
      if (u) {
        userMap[u.user_id] = {
          name: u.name,
          phone: u.phone,
          department: u.department,
          role: u.role,
          status: u.status,
          pictureUrl: u.picture_url,
          updatedAt: u.updated_at,
          consentVersion: u.consent_version || null,
          leftAt: u.left_at || null   // ออกแล้ว (ลาออก / ฝึกงานจบ) — ใช้แสดงข้อความหน้าสิ้นสุดการใช้งาน
        };
      }
    }
    return ok(userMap, o);
  } catch (e) {
    return err(e.message, 500, o);
  }
}
