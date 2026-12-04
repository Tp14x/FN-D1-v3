import { cors, ok, err, preflight, ensureUserCols, maskPhone, isAnonymized, assignAnonEmoji, opaqueUserId } from './_shared.js';

export async function onRequestOptions() { return preflight(); }

export async function onRequestGet(context) {
  const { request, env } = context;
  const o = env.ALLOWED_ORIGIN;
  try {
    await ensureUserCols(env);
    const url = new URL(request.url);
    const userId = url.searchParams.get('userId');
    const limit  = parseInt(url.searchParams.get('limit') || '200');
    const offset = parseInt(url.searchParams.get('offset') || '0');
    const status = url.searchParams.get('status');

    // ✅ ไม่ใช้ r.* เพราะ JOIN อาจ conflict column id
    let query = `
      SELECT
        r.id, r.user_id, r.name, r.phone, r.car, r.mileage,
        r.reason, r.route_text, r.total_distance, r.total_time,
        r.has_photo, r.photo_key, r.return_status, r.returned_at,
        r.duration_text, r.return_location, r.timestamp,
        u.picture_url, u.department, u.left_at, u.anon_emoji
      FROM records r
      LEFT JOIN users u ON r.user_id = u.user_id
    `;
    const params = [];
    const where = [];

    if (userId) { where.push('r.user_id = ?'); params.push(userId); }
    if (status) { where.push('r.return_status = ?'); params.push(status); }
    if (where.length) query += ' WHERE ' + where.join(' AND ');
    query += ' ORDER BY r.timestamp DESC LIMIT ? OFFSET ?';
    params.push(limit, offset);

    const { results } = await env.DB.prepare(query).bind(...params).all();

    // ผู้ที่ออกแล้วและครบ 15 วัน → ปกปิดเบอร์โทร + เปลี่ยนรูปเป็นอีโมจิ (ทำฝั่งเซิร์ฟเวอร์ ไม่ส่งข้อมูลจริงไปหน้าสาธารณะ)
    const emojiOf = {};
    for (const r of results) {
      if (isAnonymized(r.left_at) && !r.anon_emoji && !emojiOf[r.user_id]) {
        emojiOf[r.user_id] = await assignAnonEmoji(env, r.user_id);
      }
    }

    // หน้านี้เป็นหน้าสาธารณะ: ไม่ส่ง LINE userId จริงออกไป (ใช้รหัสแทนที่ย้อนกลับไม่ได้ ไว้นับจำนวนคนที่ไม่ซ้ำ)
    const uidMap = {};
    for (const id of new Set(results.map(r => r.user_id))) uidMap[id] = await opaqueUserId(env, id);

    const formatted = results.map(r => {
      const anon = isAnonymized(r.left_at);
      return {
      _id: r.id,
      name: r.name,
      phone: anon ? maskPhone(r.phone) : r.phone,
      car: r.car,
      mileage: r.mileage,
      reason: r.reason,
      routeText: r.route_text,
      totalDistance: r.total_distance,
      totalTime: r.total_time,
      hasPhoto: r.has_photo === 1,
      photoKey: r.photo_key || null,
      returnStatus: r.return_status,
      returnedAt: r.returned_at,
      durationText: r.duration_text,
      returnLocation: r.return_location ? (() => {
        try { return JSON.parse(r.return_location); } catch { return null; }
      })() : null,
      timestamp: r.timestamp,
      userId: uidMap[r.user_id],
      pictureUrl: anon ? null : (r.picture_url || null),
      avatarEmoji: anon ? (r.anon_emoji || emojiOf[r.user_id] || null) : null,
      department: r.department || null
      };
    });

    const statsRes = await env.DB.prepare(`
      SELECT
        COUNT(*) as total,
        SUM(total_distance) as total_km,
        SUM(CASE WHEN return_status = 'pending' THEN 1 ELSE 0 END) as active
      FROM records
    `).first();

    return ok({ records: formatted, stats: statsRes }, o);
  } catch (e) {
    return err(e.message, 500, o);
  }
}
