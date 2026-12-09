// functions/attendance.js — ตอกบัตรเข้า/ออกงาน · ลาป่วย · สรุปสำหรับ HR/บัญชี
import { ok, err, preflight, authUser, unauthorized, isAdminId, getSetting, setSetting, logAudit } from './_shared.js';

// ค่าเริ่มต้น (แก้ได้ในแท็บ HR ของหน้า /attendance) — พิกัดออฟฟิศเริ่มต้น = ที่ตั้งบริษัทในหน้าใช้รถ
const DEF = { workStart: '09:00', workEnd: '18:00', lunchMin: 60, lateGrace: 5, halfDayHours: 5, otMin: 30,
  workDays: '1,2,3,4,5', holidays: '', officeLat: 14.975719186601136, officeLng: 102.1254756236624, radius: 150, geoRequired: 1 };
const BKK = 7 * 3600000;
const bkkDate = (ms) => new Date(ms + BKK).toISOString().slice(0, 10);
const bkkMin = (iso) => { const d = new Date(Date.parse(iso) + BKK); return d.getUTCHours() * 60 + d.getUTCMinutes(); };
const hhmm = (m) => String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
const toMin = (s) => { const [h, m] = String(s).split(':').map(Number); return (h || 0) * 60 + (m || 0); };
const meters = (a, b, c, d) => { const R = 6371000, r = Math.PI / 180, x = (c - a) * r, y = (d - b) * r;
  const h = Math.sin(x / 2) ** 2 + Math.cos(a * r) * Math.cos(c * r) * Math.sin(y / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(h)); };

let ready = false;
async function ensure(env) {
  if (ready) return;
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS attendance (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL, work_date TEXT NOT NULL, in_at TEXT, in_lat REAL, in_lng REAL, in_dist REAL, out_at TEXT, out_lat REAL, out_lng REAL, out_dist REAL, note TEXT, UNIQUE(user_id, work_date))").run();
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS leaves (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL, leave_date TEXT NOT NULL, type TEXT DEFAULT 'sick', reason TEXT, created_at TEXT, UNIQUE(user_id, leave_date))").run();
  ready = true;
}
async function getS(env) {
  try { return { ...DEF, ...JSON.parse(await getSetting(env, 'attendance_settings', '{}')) }; } catch (e) { return { ...DEF }; }
}

// สรุปสถานะของ 1 วัน: normal ปกติ · late สาย · half ครึ่งวัน · leave ลาป่วย · absent ขาด · offday ทำงานวันหยุด · working กำลังทำงาน · noout ลืมตอกออก
function evalDay(S, rec, leave, date, today, workday) {
  if (leave) return { date, status: 'leave', net: 0, ot: 0, late: false };
  if (!rec) return workday && date < today ? { date, status: 'absent', net: 0, ot: 0, late: false } : null;
  const inM = bkkMin(rec.in_at), base = { date, in: hhmm(inM), out: '', net: 0, ot: 0, late: false };
  if (!rec.out_at) return { ...base, status: date === today ? 'working' : 'noout' };
  const outM = bkkMin(rec.out_at), span = Math.max(0, outM - inM);
  const net = Math.max(0, span - (span >= 300 ? S.lunchMin : 0));
  const o = { ...base, out: hhmm(outM), net: +(net / 60).toFixed(2) };
  if (!workday) return { ...o, status: 'offday', ot: o.net };
  const end = toMin(S.workEnd), otm = outM > end ? outM - end : 0;
  o.ot = otm >= S.otMin ? +(otm / 60).toFixed(2) : 0;
  o.late = inM > toMin(S.workStart) + S.lateGrace;
  o.status = net < S.halfDayHours * 60 ? 'half' : (o.late ? 'late' : 'normal');
  return o;
}

const lastDay = (month) => { const [y, m] = month.split('-').map(Number); return new Date(Date.UTC(y, m, 0)).getUTCDate(); };
const monthRange = (month) => [month + '-01', month + '-' + String(lastDay(month)).padStart(2, '0')];

// รายการสรุปรายคน ระหว่างวันที่ from ถึง to (ใช้ทั้งรายเดือนและรายงวดเงินเดือน)
async function rangeData(env, S, from, to, onlyUid) {
  await ensure(env);
  const today = bkkDate(Date.now());
  const hol = new Set(String(S.holidays).split(/[\s,]+/).filter(Boolean));
  const wd = new Set(String(S.workDays).split(',').map(Number));
  const q = (t, c) => env.DB.prepare(`SELECT * FROM ${t} WHERE ${c} BETWEEN ? AND ?${onlyUid ? ' AND user_id = ?' : ''}`);
  const bind = (st) => (onlyUid ? st.bind(from, to, onlyUid) : st.bind(from, to));
  const recs = (await bind(q('attendance', 'work_date')).all()).results || [];
  const lvs = (await bind(q('leaves', 'leave_date')).all()).results || [];
  const us = onlyUid
    ? [(await env.DB.prepare('SELECT user_id, name, created_at, status FROM users WHERE user_id = ?').bind(onlyUid).first())].filter(Boolean)
    : ((await env.DB.prepare("SELECT user_id, name, created_at, status FROM users WHERE role != 'pending' AND user_id NOT LIKE 'purged%'").all()).results || []);
  const dates = [];
  for (let t = Date.parse(from + 'T00:00:00Z'); t <= Date.parse(to + 'T00:00:00Z'); t += 86400000) dates.push(new Date(t).toISOString().slice(0, 10));
  const out = [];
  for (const u of us) {
    const R = new Map(recs.filter(r => r.user_id === u.user_id).map(r => [r.work_date, r]));
    const L = new Map(lvs.filter(l => l.user_id === u.user_id).map(l => [l.leave_date, l]));
    if (!onlyUid && u.status !== 'active' && !R.size && !L.size) continue;
    const join = String(u.created_at || '').slice(0, 10), days = [];
    for (const date of dates) {
      const workday = wd.has(new Date(date + 'T00:00:00Z').getUTCDay()) && !hol.has(date);
      const e = evalDay(S, R.get(date), L.get(date), date, today, workday && (!join || date >= join));
      if (e) { if (L.get(date)) e.reason = L.get(date).reason || ''; days.push(e); }
    }
    const c = (s) => days.filter(x => x.status === s).length, sum = (k) => +days.reduce((a, x) => a + (x[k] || 0), 0).toFixed(2);
    out.push({ userId: u.user_id, name: u.name, days, sum: {
      normal: c('normal'), late: days.filter(x => x.late).length, half: c('half'), leave: c('leave'), absent: c('absent'),
      noout: c('noout'), offday: c('offday'), hours: sum('net'), ot: sum('ot') } });
  }
  return out;
}

// ปิดงวด: เก็บตัวเลขสรุปไว้ แล้วเตือนถ้าภายหลังข้อมูลเปลี่ยน (เช่น HR แก้เวลาหลังส่งบัญชีไปแล้ว)
const sig = (s) => [s.normal, s.late, s.half, s.leave, s.absent, s.noout, s.offday, s.hours, s.ot].join('|');
const ckey = (from, to) => `att_close:${from}:${to}`;
async function closeInfo(env, from, to, users) {
  try {
    const raw = await getSetting(env, ckey(from, to), '');
    if (!raw) return null;
    const c = JSON.parse(raw), cur = new Map(users.map(u => [u.userId, u]));
    const ids = new Set([...Object.keys(c.sums), ...cur.keys()]);
    const changed = [...ids].filter(id => (cur.has(id) ? sig(cur.get(id).sum) : '') !== (c.sums[id] || '')).map(id => c.names[id] || (cur.get(id) && cur.get(id).name) || id);
    return { by: c.by, at: c.at, changed };
  } catch (e) { return null; }
}

const isoAt = (date, hm) => new Date(date + 'T' + hm + ':00+07:00').toISOString();

export async function onRequestOptions() { return preflight(); }

export async function onRequestPost(context) {
  const { request, env } = context;
  const o = env.ALLOWED_ORIGIN;
  try {
    const b = await request.json();
    const uid = await authUser(request, env, b.userId);
    if (!uid) return unauthorized(o);
    await ensure(env);
    const S = await getS(env), admin = isAdminId(env, uid), now = Date.now(), today = bkkDate(now);
    const pub = { workStart: S.workStart, workEnd: S.workEnd, officeLat: S.officeLat, officeLng: S.officeLng, radius: S.radius, geoRequired: S.geoRequired };
    const me = await env.DB.prepare('SELECT user_id, name, status FROM users WHERE user_id = ?').bind(uid).first();

    if (b.action === 'status') {
      const rec = await env.DB.prepare('SELECT * FROM attendance WHERE user_id = ? AND work_date = ?').bind(uid, today).first();
      const lv = await env.DB.prepare('SELECT * FROM leaves WHERE user_id = ? AND leave_date = ?').bind(uid, today).first();
      return ok({ success: true, name: me && me.name, active: !!me && me.status === 'active', admin, today, settings: pub,
        in: rec && rec.in_at ? hhmm(bkkMin(rec.in_at)) : null, out: rec && rec.out_at ? hhmm(bkkMin(rec.out_at)) : null, leave: !!lv }, o);
    }

    if (b.action === 'clock') {
      if (!me || me.status !== 'active') return err('บัญชีนี้ยังไม่พร้อมใช้งาน (ต้องสมัครและรอแอดมินอนุมัติก่อน)', 403, o);
      const type = b.type === 'out' ? 'out' : 'in', lat = Number(b.lat), lng = Number(b.lng);
      let d = null;
      if (Number.isFinite(lat) && Number.isFinite(lng)) d = Math.round(meters(S.officeLat, S.officeLng, lat, lng));
      if (S.geoRequired && (d === null || d > S.radius)) {
        return err(d === null ? 'ไม่พบตำแหน่ง กรุณาเปิด GPS แล้วลองใหม่' : `คุณอยู่ห่างจากออฟฟิศ ${d} เมตร (ต้องอยู่ในรัศมี ${S.radius} เมตร)`, 403, o);
      }
      if ((await env.DB.prepare('SELECT 1 x FROM leaves WHERE user_id = ? AND leave_date = ?').bind(uid, today).first()))
        return err('วันนี้คุณแจ้งลาป่วยไว้แล้ว หากต้องการตอกบัตรให้ยกเลิกการลาก่อน', 400, o);
      const iso = new Date(now).toISOString();
      const rec = await env.DB.prepare('SELECT * FROM attendance WHERE user_id = ? AND work_date = ?').bind(uid, today).first();
      if (type === 'in') {
        if (rec && rec.in_at) return err('วันนี้ตอกบัตรเข้างานไปแล้วเมื่อ ' + hhmm(bkkMin(rec.in_at)), 400, o);
        await env.DB.prepare('INSERT INTO attendance (user_id, work_date, in_at, in_lat, in_lng, in_dist) VALUES (?,?,?,?,?,?)').bind(uid, today, iso, lat || null, lng || null, d).run();
      } else {
        if (!rec || !rec.in_at) return err('ยังไม่ได้ตอกบัตรเข้างานวันนี้', 400, o);
        await env.DB.prepare('UPDATE attendance SET out_at=?, out_lat=?, out_lng=?, out_dist=? WHERE id=?').bind(iso, lat || null, lng || null, d, rec.id).run();
      }
      return ok({ success: true, type, time: hhmm(bkkMin(iso)), distance: d }, o);
    }

    if (b.action === 'leave' || b.action === 'leave-cancel') {
      const date = String(b.date || '');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return err('วันที่ไม่ถูกต้อง', 400, o);
      if (b.action === 'leave-cancel') {
        if (date < today) return err('ยกเลิกการลาย้อนหลังไม่ได้ ติดต่อ HR', 400, o);
        await env.DB.prepare('DELETE FROM leaves WHERE user_id = ? AND leave_date = ?').bind(uid, date).run();
        return ok({ success: true }, o);
      }
      if (!me || me.status !== 'active') return err('บัญชีนี้ยังไม่พร้อมใช้งาน', 403, o);
      if (date < bkkDate(now - 3 * 86400000) || date > bkkDate(now + 30 * 86400000)) return err('แจ้งลาได้ย้อนหลัง 3 วัน และล่วงหน้า 30 วัน', 400, o);
      if ((await env.DB.prepare('SELECT 1 x FROM attendance WHERE user_id = ? AND work_date = ?').bind(uid, date).first()))
        return err('วันนั้นมีการตอกบัตรแล้ว แจ้งลาไม่ได้ (ติดต่อ HR)', 400, o);
      await env.DB.prepare("INSERT INTO leaves (user_id, leave_date, type, reason, created_at) VALUES (?,?,?,?,?) ON CONFLICT(user_id, leave_date) DO UPDATE SET reason=excluded.reason")
        .bind(uid, date, 'sick', String(b.reason || '').slice(0, 300), new Date(now).toISOString()).run();
      return ok({ success: true }, o);
    }

    const month = /^\d{4}-\d{2}$/.test(b.month || '') ? b.month : today.slice(0, 7);
    if (b.action === 'month') {
      const [mf, mt] = monthRange(month);
      const r = (await rangeData(env, S, mf, mt, uid))[0];
      return ok({ success: true, month, days: r ? r.days : [], sum: r ? r.sum : null }, o);
    }

    // ── เฉพาะ HR / แอดมิน ──
    if (!admin) return err('เฉพาะ HR/แอดมิน', 403, o);
    const dre = /^\d{4}-\d{2}-\d{2}$/;
    let from = String(b.from || ''), to = String(b.to || '');
    if (!dre.test(from) || !dre.test(to)) [from, to] = monthRange(month);
    if (to < from || Date.parse(to) - Date.parse(from) > 62 * 86400000) return err('ช่วงวันที่ไม่ถูกต้อง (ไม่เกิน 62 วัน)', 400, o);
    if (b.action === 'report') {
      const users = await rangeData(env, S, from, to, null);
      return ok({ success: true, from, to, settings: S, users, closed: await closeInfo(env, from, to, users) }, o);
    }
    if (b.action === 'close-period') {
      const users = await rangeData(env, S, from, to, null);
      const c = { by: (me && me.name) || 'HR', at: new Date(now).toISOString(), sums: {}, names: {} };
      users.forEach(u => { c.sums[u.userId] = sig(u.sum); c.names[u.userId] = u.name; });
      await setSetting(env, ckey(from, to), JSON.stringify(c), uid);
      await logAudit(env, { actor: uid, actorName: me && me.name, action: 'ปิดงวดการเข้างาน', detail: `${from} ถึง ${to} · ${users.length} คน` });
      return ok({ success: true, closed: { by: c.by, at: c.at, changed: [] } }, o);
    }
    if (b.action === 'reopen-period') {
      await setSetting(env, ckey(from, to), '', uid);
      await logAudit(env, { actor: uid, actorName: me && me.name, action: 'ยกเลิกการปิดงวดการเข้างาน', detail: `${from} ถึง ${to}` });
      return ok({ success: true }, o);
    }
    if (b.action === 'set-settings') {
      const n = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d), t = (v, d) => (/^\d{1,2}:\d{2}$/.test(v || '') ? v : d);
      const ns = { workStart: t(b.workStart, S.workStart), workEnd: t(b.workEnd, S.workEnd), lunchMin: n(b.lunchMin, S.lunchMin),
        lateGrace: n(b.lateGrace, S.lateGrace), halfDayHours: n(b.halfDayHours, S.halfDayHours), otMin: n(b.otMin, S.otMin),
        workDays: String(b.workDays ?? S.workDays).replace(/[^0-6,]/g, ''), holidays: String(b.holidays ?? S.holidays).replace(/[^\d,\-\s]/g, '').slice(0, 1500),
        officeLat: n(b.officeLat, S.officeLat), officeLng: n(b.officeLng, S.officeLng), radius: Math.max(20, n(b.radius, S.radius)), geoRequired: b.geoRequired ? 1 : 0 };
      await setSetting(env, 'attendance_settings', JSON.stringify(ns), uid);
      await logAudit(env, { actor: uid, actorName: me && me.name, action: 'ตั้งค่าระบบตอกบัตร', detail: `รัศมี ${ns.radius} ม. · ${ns.workStart}-${ns.workEnd}` });
      return ok({ success: true, settings: ns }, o);
    }
    if (b.action === 'fix') {
      const date = String(b.date || ''), tu = String(b.userId || '');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !tu) return err('ข้อมูลไม่ครบ', 400, o);
      if (!b.inTime) { await env.DB.prepare('DELETE FROM attendance WHERE user_id = ? AND work_date = ?').bind(tu, date).run(); }
      else {
        const i = isoAt(date, b.inTime), ou = b.outTime ? isoAt(date, b.outTime) : null;
        await env.DB.prepare("INSERT INTO attendance (user_id, work_date, in_at, out_at, note) VALUES (?,?,?,?,?) ON CONFLICT(user_id, work_date) DO UPDATE SET in_at=excluded.in_at, out_at=excluded.out_at, note=excluded.note")
          .bind(tu, date, i, ou, 'HR แก้ไข').run();
      }
      const t = await env.DB.prepare('SELECT name FROM users WHERE user_id = ?').bind(tu).first();
      await logAudit(env, { actor: uid, actorName: me && me.name, action: 'HR แก้เวลาตอกบัตร', target: t && t.name, detail: `${date} ${b.inTime || 'ลบ'}${b.outTime ? '–' + b.outTime : ''}` });
      return ok({ success: true }, o);
    }
    return err('Unknown action', 400, o);
  } catch (e) {
    return err(e.message, 500, o);
  }
}
