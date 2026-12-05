import { cors, ok, err, preflight, getSetting, setSetting, isOutstationMode, getNotifyMode, isPickerMode, enforceOverdue, ensureUserCols, assignAnonEmoji, authUser, secretOk, isAdminId, logAudit, ensureAudit, retentionEligible, purgeUser, notifyGroup } from './_shared.js';

export async function onRequestOptions() { return preflight(); }

async function handlePost(context) {
  const { request, env } = context;
  const o = env.ALLOWED_ORIGIN;
  try {
    const body = await request.json();
    const { action, requestingUserId: claimedId, secret } = body;

    // userId ของผู้สั่ง มาจากบัตรผ่านที่ยืนยันกับ LINE แล้วเท่านั้น (หรือ secret ของ selfbot)
    const requestingUserId = await authUser(request, env, claimedId);
    const isAuthorized = secretOk(env, secret) || isAdminId(env, requestingUserId);
    
    if (!isAuthorized) {
      return err('Unauthorized', 403, o);
    }

    if (action === 'load') {
      await ensureUserCols(env);
      if (await isPickerMode(env)) await enforceOverdue(env);
      const [usersRes, reqRes, statsRes] = await Promise.all([
        env.DB.prepare('SELECT * FROM users ORDER BY created_at DESC').all(),
        env.DB.prepare('SELECT * FROM requests ORDER BY submitted_at DESC').all(),
        env.DB.prepare(`
          SELECT
            COUNT(*) as total_records,
            SUM(total_distance) as total_km,
            SUM(CASE WHEN return_status='pending' THEN 1 ELSE 0 END) as cars_out,
            COUNT(DISTINCT user_id) as total_users
          FROM records
        `).first()
      ]);
      const userMap = {};
      for (const u of usersRes.results) userMap[u.user_id] = u;
      const outstation = await isOutstationMode(env);
      const notifyMode = await getNotifyMode(env);
      const adminNotify = (await getSetting(env, 'admin_notify', '1')) === '1';
      return ok({ userMap, requests: reqRes.results, stats: statsRes, outstation, notifyMode, adminNotify }, o);
    }

    // ── ประวัติการกระทำ + ระยะเก็บข้อมูล PDPA ──
    if (action === 'audit-log') {
      await ensureAudit(env);
      const { results } = await env.DB.prepare('SELECT * FROM audit_log ORDER BY id DESC LIMIT 300').all();
      return ok({ success: true, logs: results }, o);
    }
    if (action === 'get-retention') {
      const months = parseInt(await getSetting(env, 'retention_months', '0'), 10) || 0;
      const el = await retentionEligible(env, months);
      // เตือนเข้ากลุ่ม (ไม่เกินสัปดาห์ละครั้ง) เมื่อมีผู้ถึงกำหนดลบข้อมูล
      if (el.length && (await getSetting(env, 'admin_notify', '1')) === '1') {
        const last = Date.parse(await getSetting(env, 'retention_notified_at', '')) || 0;
        if (Date.now() - last > 7 * 86400000) {
          await setSetting(env, 'retention_notified_at', new Date().toISOString(), 'system');
          await notifyGroup(env, context.waitUntil && context.waitUntil.bind(context), {
            level: 'warning', icon: '🛡️', title: 'มีผู้ถึงกำหนดลบข้อมูล PDPA',
            message: `มี ${el.length} คนที่ออกแล้วและครบ ${months} เดือน ผู้ดูแลกรุณาตรวจและกดลบที่หน้า admin (ตั้งค่าขั้นสูง → PDPA)`, sender: 'ระบบ PDPA'
          });
        }
      }
      return ok({ success: true, months, eligible: el.map(u => ({ userId: u.user_id, name: u.name, leftAt: u.left_at })) }, o);
    }
    // ── ส่งประกาศ (เช่น แจ้งผู้ใช้ว่าอัปเดตระบบอะไรบ้าง) เข้ากลุ่ม LINE ผ่าน selfbot ──
    if (action === 'send-announce') {
      const title = String(body.title || '').trim().slice(0, 80);
      const message = String(body.message || '').trim().slice(0, 1500);
      if (!title || !message) return err('กรุณาใส่หัวข้อและข้อความ', 400, o);
      if (!env.SELFBOT_WEBHOOK_URL) return err('ยังไม่ได้ตั้งค่า SELFBOT_WEBHOOK_URL', 400, o);
      if (await isPickerMode(env)) return err('โหมด ShareTargetPicker ส่งประกาศอัตโนมัติไม่ได้ (ต้องใช้ selfbot)', 400, o);
      let r;
      try {
        r = await fetch(env.SELFBOT_WEBHOOK_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Selfbot-Secret': env.SELFBOT_SECRET || '' },
          body: JSON.stringify({ type: 'announce', record: { level: 'info', icon: '📣', title, message, sender: 'ผู้ดูแลระบบ' } })
        });
      } catch (e) { return err('เชื่อมต่อ selfbot ไม่ได้', 502, o); }
      if (!r.ok) return err('selfbot ตอบกลับผิดพลาด (' + r.status + ')', 502, o);
      return ok({ success: true }, o);
    }
    if (action === 'set-admin-notify') {
      const on = body.enabled === true || body.enabled === 1 || body.enabled === '1';
      await setSetting(env, 'admin_notify', on ? '1' : '0', requestingUserId || 'selfbot');
      return ok({ success: true, adminNotify: on }, o);
    }
    if (action === 'set-retention') {
      const m = Math.max(0, Math.min(120, parseInt(body.months, 10) || 0));
      await setSetting(env, 'retention_months', String(m), requestingUserId || 'selfbot');
      return ok({ success: true, months: m }, o);
    }
    if (action === 'run-retention') {
      const months = parseInt(await getSetting(env, 'retention_months', '0'), 10) || 0;
      const el = await retentionEligible(env, months);
      for (const u of el) await purgeUser(env, u);
      return ok({ success: true, purged: el.length }, o);
    }

    // ── ช่องทางแจ้งเตือน: selfbot (VPS) หรือ ShareTargetPicker ──
    if (action === 'get-notify-mode') {
      return ok({ success: true, notifyMode: await getNotifyMode(env) }, o);
    }

    if (action === 'set-notify-mode') {
      const mode = body.mode === 'picker' ? 'picker' : 'selfbot';
      await setSetting(env, 'notify_mode', mode, requestingUserId || 'selfbot');
      return ok({ success: true, notifyMode: mode }, o);
    }

    // ── โหมดใช้งานรถต่างจังหวัด (มีผลกับผู้ใช้ทุกคน) ──
    if (action === 'get-outstation') {
      return ok({ success: true, outstation: await isOutstationMode(env) }, o);
    }

    if (action === 'set-outstation') {
      const on = body.enabled === true || body.enabled === 1 || body.enabled === '1';
      const was = await isOutstationMode(env);
      await setSetting(env, 'outstation_mode', on ? '1' : '0', requestingUserId || 'selfbot');
      await setSetting(env, 'outstation_changed_at', new Date().toISOString(), requestingUserId || 'selfbot');

      // แจ้งเตือนเข้ากลุ่ม LINE เมื่อสถานะเปลี่ยน (เฉพาะสั่งจากหน้าเว็บ admin;
      // ถ้าสั่งจากไลน์ผ่าน selfbot ด้วย secret → selfbot ส่งประกาศเองอยู่แล้ว จึงไม่ส่งซ้ำ)
      const fromSelfbot = secretOk(env, secret);
      if (on !== was && !fromSelfbot && env.SELFBOT_WEBHOOK_URL && !(await isPickerMode(env))) {
        let adminName = 'ผู้ดูแลระบบ';
        try {
          const u = await env.DB.prepare('SELECT nickname, name FROM users WHERE user_id = ?').bind(requestingUserId).first();
          if (u && (u.nickname || u.name)) adminName = u.nickname || u.name;
        } catch (e) {}
        const payload = {
          type: 'announce',
          record: {
            level: on ? 'warning' : 'success',
            icon: '🧭',
            title: on ? 'เปิดโหมดใช้งานรถต่างจังหวัด' : 'ปิดโหมดใช้งานรถต่างจังหวัด',
            message: on
              ? 'ขณะนี้เปิดโหมดใช้งานรถต่างจังหวัดอยู่ คืนรถเกิน 24 ชั่วโมงได้ ไม่ถูกบล็อก และจะไม่มีการแจ้งเตือนรถเกินกำหนด จนกว่าจะคืนรถ'
              : 'ปิดโหมดใช้งานรถต่างจังหวัดแล้ว กลับมาใช้กติกา 24 ชั่วโมงตามเดิม (เตือนก่อนครบ 1 ชม. และบล็อกอัตโนมัติเมื่อเกินเวลา)',
            sender: adminName
          }
        };
        context.waitUntil(
          fetch(env.SELFBOT_WEBHOOK_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Selfbot-Secret': env.SELFBOT_SECRET || '' },
            body: JSON.stringify(payload)
          }).catch(() => {})
        );
      }
      return ok({ success: true, outstation: on }, o);
    }

    if (action === 'approve') {
      const { userId, userData } = body;
      const now = new Date().toISOString();
      await env.DB.prepare(`
        INSERT INTO users (user_id, name, phone, department, role, status, picture_url, created_at, updated_at)
        VALUES (?, ?, ?, ?, 'user', 'active', ?, ?, ?)
        ON CONFLICT(user_id) DO UPDATE SET
          name=excluded.name, phone=excluded.phone, department=excluded.department,
          role='user', status='active', picture_url=excluded.picture_url, updated_at=excluded.updated_at
      `).bind(userId, userData.name||'ไม่ระบุชื่อ', userData.phone||'', userData.department||'ทั่วไป', userData.pictureUrl||null, now, now).run();
      await env.DB.prepare("UPDATE requests SET status='approved' WHERE user_id=?").bind(userId).run();
      return ok({ success: true }, o);
    }

    if (action === 'reject') {
      await env.DB.prepare("UPDATE requests SET status='rejected' WHERE user_id=?").bind(body.userId).run();
      await env.DB.prepare("UPDATE users SET role='rejected', status='rejected', updated_at=? WHERE user_id=?").bind(new Date().toISOString(), body.userId).run();
      return ok({ success: true }, o);
    }

    if (action === 'save') {
      const { userId, userData } = body;
      await ensureUserCols(env);

      // วันที่ออก / ฝึกงานจบ (YYYY-MM-DD) — ว่าง = ยังทำงานอยู่
      const leftAt = userData.leftAt ? String(userData.leftAt).slice(0, 10) : null;
      if (leftAt && !/^\d{4}-\d{2}-\d{2}$/.test(leftAt)) return err('วันที่ออกไม่ถูกต้อง', 400, o);
      const status = leftAt ? 'inactive' : userData.status;   // ออกแล้ว = ปิดใช้งานบัญชีด้วย

      await env.DB.prepare(`UPDATE users SET name=?, nickname=?, phone=?, department=?, role=?, status=?, left_at=?, updated_at=? WHERE user_id=?`)
        .bind(userData.name, userData.nickname||null, userData.phone, userData.department, userData.role, status, leftAt, new Date().toISOString(), userId).run();

      let anonEmoji = null;
      if (leftAt) anonEmoji = await assignAnonEmoji(env, userId);
      else await env.DB.prepare('UPDATE users SET anon_emoji=NULL WHERE user_id=?').bind(userId).run();  // กลับมาทำงาน → คืนอีโมจิให้คนอื่นใช้ได้
      return ok({ success: true, leftAt, anonEmoji }, o);
    }

    if (action === 'toggle') {
      await ensureUserCols(env);
      const user = await env.DB.prepare('SELECT status, left_at FROM users WHERE user_id=?').bind(body.userId).first();
      if (!user) return err('User not found', 404, o);
      const newStatus = user.status === 'active' ? 'inactive' : 'active';
      const now = new Date().toISOString();
      // เปิดใช้บัญชีของผู้ที่ถูกบันทึกว่า "ออกแล้ว" = กลับมาทำงาน → ยกเลิกสถานะออกแล้ว คืนรูป/เบอร์ในหน้าประวัติ และคืนอีโมจิ
      const rejoined = newStatus === 'active' && !!user.left_at;
      if (rejoined) {
        await env.DB.prepare('UPDATE users SET status=?, left_at=NULL, anon_emoji=NULL, updated_at=? WHERE user_id=?').bind(newStatus, now, body.userId).run();
      } else {
        await env.DB.prepare('UPDATE users SET status=?, updated_at=? WHERE user_id=?').bind(newStatus, now, body.userId).run();
      }
      return ok({ success: true, newStatus, rejoined }, o);
    }

    if (action === 'records') {
      const { results } = await env.DB.prepare(`
        SELECT r.*, u.picture_url, u.department
        FROM records r LEFT JOIN users u ON r.user_id = u.user_id
        ORDER BY r.timestamp DESC
      `).all();
      return ok({ records: results }, o);
    }

    if (action === 'force-return') {
      const { recordId } = body;
      if (!recordId) return err('Missing recordId', 400, o);
      const now = new Date().toISOString();
      await env.DB.prepare(`
        UPDATE records SET return_status='returned', returned_at=?, duration_text='บังคับคืน (Admin)' WHERE id=?
      `).bind(now, recordId).run();
      return ok({ success: true }, o);
    }

    if (action === 'delete-record') {
      const { recordId } = body;
      if (!recordId) return err('Missing recordId', 400, o);
      await env.DB.prepare('DELETE FROM records WHERE id=?').bind(recordId).run();
      return ok({ success: true }, o);
    }

    if (action === 'edit-record') {
      const { recordId, data } = body;
      if (!recordId) return err('Missing recordId', 400, o);
      await env.DB.prepare(`
        UPDATE records SET
          car=?, mileage=?, reason=?, total_distance=?,
          return_status=?, duration_text=?
        WHERE id=?
      `).bind(
        data.car, data.mileage, data.reason,
        parseFloat(data.total_distance) || 0,
        data.return_status, data.duration_text || null,
        recordId
      ).run();
      return ok({ success: true }, o);
    }

    // ── PROXY: สร้างรายการยืมรถแทนพนักงาน ──
    if (action === 'proxy-save-record') {
      const { targetUserId, car, mileage, reason, totalDistance, photoKey } = body;
      if (!targetUserId || !car) return err('Missing required fields', 400, o);
      const user = await env.DB.prepare('SELECT * FROM users WHERE user_id = ?').bind(targetUserId).first();
      if (!user) return err('User not found', 404, o);
      const id = `rec_${Date.now()}`;
      const now = new Date().toISOString();
      await env.DB.prepare(`
        INSERT INTO records
          (id, user_id, name, phone, car, mileage, reason, route_text,
           total_distance, total_time, has_photo, photo_key, return_status, timestamp)
        VALUES (?, ?, ?, ?, ?, ?, ?, '', ?, 0, ?, ?, 'pending', ?)
      `).bind(
        id, targetUserId,
        user.name || 'ไม่ระบุ',
        user.phone || '-',
        car,
        mileage || '0',
        reason || 'บันทึกโดย Admin',
        parseFloat(totalDistance) || 0,
        photoKey ? 1 : 0,
        photoKey || null,
        now
      ).run();
      return ok({ success: true, id }, o);
    }

    // ── PROXY: คืนรถแทนพนักงาน (ระบุ record id หรือ carPlate) ──
    if (action === 'proxy-return') {
      const { recordId, carPlate } = body;
      const now = new Date().toISOString();
      if (recordId) {
        await env.DB.prepare(`
          UPDATE records SET return_status='returned', returned_at=?, duration_text='คืนโดย Admin'
          WHERE id=?
        `).bind(now, recordId).run();
      } else if (carPlate) {
        await env.DB.prepare(`
          UPDATE records SET return_status='returned', returned_at=?, duration_text='คืนโดย Admin'
          WHERE id=(SELECT id FROM records WHERE car=? AND return_status='pending' ORDER BY timestamp DESC LIMIT 1)
        `).bind(now, carPlate).run();
      } else {
        return err('Missing recordId or carPlate', 400, o);
      }
      return ok({ success: true }, o);
    }

    // ── PROXY: ดึงรายการรถที่ pending อยู่ (สำหรับหน้า proxy) ──
    if (action === 'get-active-records') {
      const { results } = await env.DB.prepare(`
        SELECT r.id, r.user_id, r.name, r.car, r.mileage, r.reason, r.timestamp, u.department
        FROM records r
        LEFT JOIN users u ON r.user_id = u.user_id
        WHERE r.return_status = 'pending'
        ORDER BY r.timestamp DESC
      `).all();
      return ok({ records: results }, o);
    }

    // ── RESET LIFF: รีเซ็ต session LIFF ──
    if (action === 'reset-liff') {
      const { userId } = body;
      if (!userId) return err('Missing userId', 400, o);
      
      // อัปเดต updated_at เพื่อให้ LIFF โหลดข้อมูลใหม่
      const now = new Date().toISOString();
      await env.DB.prepare(
        `UPDATE users SET updated_at = ? WHERE user_id = ?`
      ).bind(now, userId).run();
      
      return ok({ success: true, message: 'รีเซ็ต LIFF เรียบร้อยแล้ว' }, o);
    }

    // ── UNBLOCK: ปลดบล็อคผู้ใช้ที่ถูก block (เรียกจาก selfbot หรือ admin panel) ──
    if (action === 'unblock') {
      const { userId, name, nickname } = body;
      const now = new Date().toISOString();
      
      if (userId) {
        await env.DB.prepare(
          `UPDATE users SET status='active', updated_at=? WHERE user_id=? AND status='blocked'`
        ).bind(now, userId).run();
        return ok({ success: true }, o);
      }
      
      // ค้นหาจาก nickname ก่อน (ตรงตัว)
      if (nickname) {
        const user = await env.DB.prepare(
          `SELECT user_id, name, nickname FROM users WHERE nickname = ? AND status='blocked' LIMIT 1`
        ).bind(nickname).first();
        
        if (user) {
          await env.DB.prepare(
            `UPDATE users SET status='active', updated_at=? WHERE user_id=?`
          ).bind(now, user.user_id).run();
          return ok({ success: true, userId: user.user_id, name: user.name, nickname: user.nickname }, o);
        }
      }
      
      // ถ้าไม่เจอ nickname ให้ค้นหาจาก name หรือ nickname แบบ LIKE (ใช้ name ที่ส่งมา)
      if (name) {
        const user = await env.DB.prepare(
          `SELECT user_id, name, nickname FROM users WHERE (name LIKE ? OR nickname LIKE ?) AND status='blocked' LIMIT 1`
        ).bind('%' + name + '%', '%' + name + '%').first();
        
        if (user) {
          await env.DB.prepare(
            `UPDATE users SET status='active', updated_at=? WHERE user_id=?`
          ).bind(now, user.user_id).run();
          return ok({ success: true, userId: user.user_id, name: user.name, nickname: user.nickname }, o);
        }
      }
      
      return ok({ success: false, message: 'ไม่พบผู้ใช้ที่ถูกบล็อค' }, o);
    }

    return err('Invalid action', 400, o);
  } catch (e) {
    return err(e.message, 500, o);
  }
}

// บันทึกประวัติการกระทำที่แก้ไขข้อมูล (เฉพาะคำสั่งที่สำเร็จ)
const AUDITED = {
  approve: 'อนุมัติสมัคร', reject: 'ปฏิเสธคำขอสมัคร', save: 'แก้ไขข้อมูลผู้ใช้', toggle: 'เปิด/ระงับบัญชี',
  unblock: 'ปลดบล็อก', 'force-return': 'บังคับคืนรถ', 'delete-record': 'ลบประวัติการใช้รถ',
  'edit-record': 'แก้ไขประวัติการใช้รถ', 'proxy-save-record': 'บันทึกการใช้รถแทน', 'proxy-return': 'คืนรถแทน',
  'reset-liff': 'รีเซ็ต LIFF', 'set-outstation': 'โหมดต่างจังหวัด', 'set-notify-mode': 'ช่องทางแจ้งเตือน',
  'send-announce': 'ส่งประกาศเข้ากลุ่ม', 'set-admin-notify': 'ตั้งแจ้งเตือนการกระทำแอดมิน', 'set-retention': 'ตั้งระยะเก็บข้อมูล', 'run-retention': 'ลบข้อมูลตามระยะเก็บ'
};

export async function onRequestPost(context) {
  const copy = context.request.clone();            // เก็บสำเนาไว้ก่อน เพราะ handlePost อ่าน body จนหมด
  const res = await handlePost(context);
  try {
    if (res.status !== 200) return res;
    const body = await copy.json();
    const label = AUDITED[body.action];
    if (!label) return res;
    const { env, request } = context;
    const uid = await authUser(request, env, body.requestingUserId);
    let actorName = 'Admin';
    if (secretOk(env, body.secret) && !isAdminId(env, uid)) actorName = 'selfbot (คำสั่งในไลน์)';
    else if (uid) { const a = await env.DB.prepare('SELECT name FROM users WHERE user_id = ?').bind(uid).first(); actorName = (a && a.name) || 'Admin'; }
    let target = body.userId || body.recordId || body.id || null;
    if (body.userId) { const t = await env.DB.prepare('SELECT name FROM users WHERE user_id = ?').bind(body.userId).first(); if (t && t.name) target = t.name; }
    const rj = await res.clone().json().catch(() => ({}));
    const d = [];
    if (body.action === 'save' && body.userData) d.push('สถานะ ' + (body.userData.leftAt ? 'ออกแล้ว ' + body.userData.leftAt : body.userData.status), 'สิทธิ์ ' + body.userData.role);
    if (body.action === 'toggle' && rj.newStatus) d.push('เป็น ' + rj.newStatus + (rj.rejoined ? ' (กลับมาทำงาน)' : ''));
    if (body.action === 'set-outstation') d.push(body.enabled ? 'เปิด' : 'ปิด');
    if (body.action === 'set-notify-mode') d.push(body.mode === 'picker' ? 'ShareTargetPicker' : 'Selfbot');
    if (body.action === 'send-announce') d.push(String(body.title || '').slice(0, 60));
    if (body.action === 'set-retention') d.push(rj.months + ' เดือน');
    if (body.action === 'run-retention') d.push('ลบ ' + rj.purged + ' คน');
    await logAudit(env, { actor: uid || 'selfbot', actorName, action: label, target, detail: d.join(' · ') });

    // แจ้งเตือนเข้ากลุ่ม LINE เฉพาะการกระทำสำคัญ (คำสั่งจากไลน์ไม่ส่งซ้ำ เพราะ selfbot ตอบในแชทอยู่แล้ว)
    const NOTIFY = { 'delete-record': '🗑️', unblock: '🔓', toggle: '⏯️', 'force-return': '🔑', 'run-retention': '🛡️', save: '👋' };
    const isLeft = body.action === 'save' && body.userData && body.userData.leftAt;
    if (NOTIFY[body.action] && (body.action !== 'save' || isLeft) && !actorName.startsWith('selfbot')
        && (await getSetting(env, 'admin_notify', '1')) === '1') {
      await notifyGroup(env, context.waitUntil && context.waitUntil.bind(context), {
        level: body.action === 'delete-record' || body.action === 'run-retention' ? 'warning' : 'info',
        icon: NOTIFY[body.action], title: isLeft ? 'บันทึกว่าออกแล้ว' : label,
        message: ['โดย ' + actorName, target ? 'กับ ' + target : '', isLeft ? 'วันที่ออก ' + body.userData.leftAt : d.join(' · ')].filter(Boolean).join(' · '),
        sender: 'ประวัติการกระทำแอดมิน'
      });
    }
  } catch (e) { /* ไม่ให้ log ทำให้คำสั่งล้ม */ }
  return res;
}
