// functions/_shared.js - Shared utilities for Cloudflare Pages Functions

export const cors = (origin) => ({
  'Access-Control-Allow-Origin': origin || '*',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Content-Type': 'application/json'
});

export function ok(data, origin) {
  return new Response(JSON.stringify(data), { status: 200, headers: cors(origin) });
}

export function err(message, status = 400, origin) {
  return new Response(JSON.stringify({ success: false, error: message }), { status, headers: cors(origin) });
}

export function preflight() {
  return new Response('', {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS'
    }
  });
}

// ── Settings (global, key/value) ──
// ตาราง settings จะถูกสร้างอัตโนมัติถ้ายังไม่มี (ไม่ต้องรัน migration เอง)
let settingsReady = false;
export async function ensureSettings(env) {
  if (settingsReady) return;
  await env.DB.prepare(
    "CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT, updated_at TEXT, updated_by TEXT)"
  ).run();
  settingsReady = true;
}

export async function getSetting(env, key, fallback = null) {
  try {
    await ensureSettings(env);
    const row = await env.DB.prepare('SELECT value FROM settings WHERE key = ?').bind(key).first();
    return row ? row.value : fallback;
  } catch (e) {
    return fallback;
  }
}

export async function setSetting(env, key, value, by) {
  await ensureSettings(env);
  await env.DB.prepare(`
    INSERT INTO settings (key, value, updated_at, updated_by) VALUES (?, ?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at, updated_by=excluded.updated_by
  `).bind(key, String(value), new Date().toISOString(), by || null).run();
}

// โหมดใช้งานรถต่างจังหวัด: เปิด = ไม่บล็อก/ไม่แจ้งเตือนเกิน 24 ชม.
export async function isOutstationMode(env) {
  return (await getSetting(env, 'outstation_mode', '0')) === '1';
}

// ── ช่องทางแจ้งเตือนเข้ากลุ่ม LINE ──
// 'selfbot' = ใช้ fn.py บน VPS (ค่าเริ่มต้น)
// 'picker'  = ใช้ ShareTargetPicker ผู้ใช้เลือกกลุ่มแชร์เองจากหน้า LIFF (ไม่ต้องมี VPS)
export async function getNotifyMode(env) {
  return (await getSetting(env, 'notify_mode', 'selfbot')) === 'picker' ? 'picker' : 'selfbot';
}
export async function isPickerMode(env) {
  return (await getNotifyMode(env)) === 'picker';
}

// โหมด picker ไม่มี selfbot คอยบล็อก → บังคับกติกา 24 ชม. ตอนมีคนใช้งานระบบแทน
// (บล็อกผู้ใช้ที่มีรถค้างเกิน 24 ชม.) ไม่ทำเมื่อเปิดโหมดต่างจังหวัด
export async function enforceOverdue(env, userId = null) {
  if (await isOutstationMode(env)) return 0;
  const now = new Date().toISOString();
  const sql = `
    UPDATE users SET status = 'blocked', updated_at = ?
    WHERE status = 'active' AND user_id IN (
      SELECT user_id FROM records
      WHERE return_status = 'pending'
        AND (julianday('now') - julianday(timestamp)) * 24 >= 24
        ${userId ? 'AND user_id = ?' : ''}
    )`;
  const stmt = env.DB.prepare(sql);
  const res = await (userId ? stmt.bind(now, userId) : stmt.bind(now)).run();
  return res.meta?.changes || 0;
}

// ── ผู้ที่ออกแล้ว (ลาออก / ฝึกงานจบ): ปกปิดข้อมูลในหน้าประวัติหลังครบ 15 วัน ──
export const ANON_DAYS = 15;

// อีโมจิสำหรับแทนรูปโปรไฟล์ (สัตว์/พืช/อาหาร/ของ ไม่ใช้รูปคน) — สุ่มให้ไม่ซ้ำกับคนอื่นที่ออกไปแล้ว
const EMOJI_POOL = Array.from(new Set(
  ('🐶🐱🐭🐹🐰🦊🐻🐼🐨🐯🦁🐮🐷🐸🐵🐔🐧🐦🐤🦆🦅🦉🦇🐺🐗🐴🦄🐝🐛🦋🐌🐞🐜🦗🦂🐢🐍🦎🐙🦑🦐🦞🦀🐡🐠🐟🐬🐳🐋🦈🐊🐅🐆🦓🦍🐘🦏🐪🐫🦒🦘🐃🐂🐄🐎🐖🐏🐑🦙🐐🦌🐕🐩🐈🦃🦚🦜🦢🦩🐇🦝🦨🦡🦦🦥🐁🐀🦔' +
   '🌵🌲🌳🌴🌱🌿🍀🍁🍂🍄🌻🌼🌷🌹🌸🌺🍎🍊🍋🍌🍉🍇🍓🍒🍑🥭🍍🥥🥝🍅🥑🌽🥕🥔🍞🧀🍕🍔🍟🌭🍿🍩🍪🎂🍰🧁🍫🍬🍭🍵🧃' +
   '⚽🏀🏈⚾🎾🏐🎱🎯🎲🎸🎺🎻🥁🎨🎧🚲⛵🚁🚀🌈⭐🌙⛄🔥💧🎈🎁🔔🔑🧭🎩🧢🎒🔭🧲🪁🪀🧩').match(/\p{Extended_Pictographic}/gu)
));

let userColsReady = false;
// เพิ่มคอลัมน์ left_at (วันที่ออก YYYY-MM-DD) และ anon_emoji (ถ้ายังไม่มี) — ทำครั้งเดียวต่อ isolate
export async function ensureUserCols(env) {
  if (userColsReady) return;
  for (const c of ['left_at TEXT', 'anon_emoji TEXT']) {
    try { await env.DB.prepare(`ALTER TABLE users ADD COLUMN ${c}`).run(); } catch (e) { /* มีอยู่แล้ว */ }
  }
  userColsReady = true;
}

// 081-123-4567 → 081-***-**** (เบลอ 7 ตัวหลัง) · เบอร์ 9 หลัก 02-123-4567 → 02-***-****
export function maskPhone(p) {
  const raw = String(p == null ? '' : p);
  const d = raw.replace(/\D/g, '');
  if (!d) return raw;
  if (d.length === 10) return d.slice(0, 3) + '-***-****';
  if (d.length === 9) return d.slice(0, 2) + '-***-****';
  return d.slice(0, 3) + '-' + '*'.repeat(Math.max(d.length - 3, 3));
}

// ครบ 15 วันนับจากวันที่ออก (เวลาไทย 00:00 ของวันที่ออก) → เริ่มปกปิด
export function isAnonymized(leftAt, now = Date.now()) {
  if (!leftAt) return false;
  const t = Date.parse(String(leftAt).slice(0, 10) + 'T00:00:00+07:00');
  if (Number.isNaN(t)) return false;
  return now >= t + ANON_DAYS * 86400000;
}

// กำหนดอีโมจิประจำตัวให้ผู้ที่ออกแล้ว (ถาวร ไม่ซ้ำกับคนอื่น ยกเว้นอีโมจิหมดชุด)
export async function assignAnonEmoji(env, userId) {
  const cur = await env.DB.prepare('SELECT anon_emoji FROM users WHERE user_id = ?').bind(userId).first();
  if (cur && cur.anon_emoji) return cur.anon_emoji;
  const { results } = await env.DB.prepare('SELECT anon_emoji FROM users WHERE anon_emoji IS NOT NULL').all();
  const used = new Set((results || []).map(r => r.anon_emoji));
  const free = EMOJI_POOL.filter(e => !used.has(e));
  const pool = free.length ? free : EMOJI_POOL;
  const pick = pool[Math.floor(Math.random() * pool.length)];
  await env.DB.prepare('UPDATE users SET anon_emoji = ? WHERE user_id = ? AND anon_emoji IS NULL').bind(pick, userId).run();
  const after = await env.DB.prepare('SELECT anon_emoji FROM users WHERE user_id = ?').bind(userId).first();
  return (after && after.anon_emoji) || pick;
}

// ═══════════════════════════════════════════════════════════
// 🔐 ยืนยันตัวตนด้วย LINE
//   1) หน้าเว็บส่ง LIFF access token มาที่ /auth-login
//   2) เซิร์ฟเวอร์ถาม LINE ว่า token นี้เป็นของใคร (ตรวจว่าออกให้ช่อง LINE ของเราจริง)
//   3) ออก "บัตรผ่าน" (session) ที่เซ็นด้วย HMAC อายุ 6 ชม. ให้หน้าเว็บส่งมาใน header Authorization
//   4) ทุก API ใช้ userId จากบัตรผ่านเท่านั้น — ไม่เชื่อ userId ที่หน้าเว็บส่งมาเองอีกต่อไป
// ตั้ง AUTH_ENFORCE=0 ใน env เพื่อกลับไปโหมดเดิม (เชื่อ userId จากหน้าเว็บ) กรณีฉุกเฉิน
// ═══════════════════════════════════════════════════════════
const te = new TextEncoder();
const b64uBytes = (bytes) => {
  let s = '';
  for (const c of bytes) s += String.fromCharCode(c);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
const fromB64u = (str) => {
  let s = str.replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  return Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
};

async function sessionKey(env) {
  const secret = env.SESSION_SECRET || env.SELFBOT_SECRET;
  if (!secret) throw new Error('ยังไม่ได้ตั้งค่า SESSION_SECRET หรือ SELFBOT_SECRET');
  return crypto.subtle.importKey('raw', te.encode('session-v1:' + secret),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}

export async function issueSession(env, userId, ttlSec = 6 * 3600) {
  const payload = b64uBytes(te.encode(JSON.stringify({ u: userId, exp: Math.floor(Date.now() / 1000) + ttlSec })));
  const sig = await crypto.subtle.sign('HMAC', await sessionKey(env), te.encode(payload));
  return payload + '.' + b64uBytes(new Uint8Array(sig));
}

// อ่านบัตรผ่านจาก header → userId (หรือ null ถ้าไม่มี/ปลอม/หมดอายุ)
export async function readSession(request, env) {
  const m = (request.headers.get('Authorization') || '').match(/^Bearer\s+(.+)$/i);
  if (!m) return null;
  const [payload, sig] = m[1].split('.');
  if (!payload || !sig) return null;
  try {
    const good = await crypto.subtle.verify('HMAC', await sessionKey(env), fromB64u(sig), te.encode(payload));
    if (!good) return null;
    const data = JSON.parse(new TextDecoder().decode(fromB64u(payload)));
    if (!data.u || !(data.exp > Date.now() / 1000)) return null;
    return data.u;
  } catch (e) {
    return null;
  }
}

export const authEnforced = (env) => String(env.AUTH_ENFORCE == null ? '1' : env.AUTH_ENFORCE) !== '0';

// userId ที่เชื่อถือได้ของคำขอนี้: ใช้จากบัตรผ่านเสมอ · โหมดเดิม (AUTH_ENFORCE=0) ถึงยอมรับ userId ที่หน้าเว็บส่งมา
export async function authUser(request, env, claimedUserId = null) {
  const sid = await readSession(request, env);
  if (sid) return sid;
  if (!authEnforced(env)) return claimedUserId || null;
  return null;
}

export const unauthorized = (origin) => err('กรุณาเข้าสู่ระบบด้วย LINE ใหม่อีกครั้ง', 401, origin);

// เปรียบเทียบ secret ของ selfbot — ปฏิเสธเสมอถ้าฝั่งเซิร์ฟเวอร์ยังไม่ได้ตั้งค่า secret
export const secretOk = (env, s) => !!env.SELFBOT_SECRET && typeof s === 'string' && s === env.SELFBOT_SECRET;

// ADMIN_USER_ID ใส่ได้หลายคน คั่นด้วยเครื่องหมายจุลภาค (,) เช่น Uaaa...,Ubbb...
export const adminIds = (env) => String(env.ADMIN_USER_ID || '').split(',').map((s) => s.trim()).filter(Boolean);
export const isAdminId = (env, userId) => !!userId && (adminIds(env).includes(userId) || (!!env.SELFBOT_MID && env.SELFBOT_MID === userId));

// รหัสแทนผู้ใช้ที่ย้อนกลับเป็น LINE userId ไม่ได้ — ใช้ในหน้า history สาธารณะ (นับจำนวนคนที่ไม่ซ้ำ)
export async function opaqueUserId(env, userId) {
  const d = await crypto.subtle.digest('SHA-256', te.encode('uid:' + (env.SELFBOT_SECRET || '') + ':' + userId));
  return Array.from(new Uint8Array(d)).slice(0, 8).map((b) => b.toString(16).padStart(2, '0')).join('');
}

// ═══ ประวัติการกระทำของแอดมิน (audit log) ═══
let auditReady = false;
export async function ensureAudit(env) {
  if (auditReady) return;
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS audit_log (id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT, actor TEXT, actor_name TEXT, action TEXT, target TEXT, detail TEXT)").run();
  auditReady = true;
}
export async function logAudit(env, { actor, actorName, action, target, detail }) {
  try {
    await ensureAudit(env);
    await env.DB.prepare('INSERT INTO audit_log (at, actor, actor_name, action, target, detail) VALUES (?,?,?,?,?,?)')
      .bind(new Date().toISOString(), actor || null, actorName || null, action, target || null, detail || null).run();
  } catch (e) { /* ไม่ให้การบันทึก log ทำให้คำสั่งหลักล้ม */ }
}

// ═══ ระยะเก็บข้อมูลผู้ที่ออกแล้ว (PDPA) ═══
// ผู้ที่มี left_at และครบ N เดือนนับจากวันที่ออก (ยังไม่ถูกลบข้อมูล)
export async function retentionEligible(env, months) {
  if (!(months > 0)) return [];
  await ensureUserCols(env);
  const { results } = await env.DB.prepare(
    "SELECT user_id, name, left_at, anon_emoji FROM users WHERE left_at IS NOT NULL AND user_id NOT LIKE 'purged%'"
  ).all();
  const now = Date.now();
  return (results || []).filter((u) => {
    const d = new Date(String(u.left_at).slice(0, 10) + 'T00:00:00+07:00');
    if (Number.isNaN(d.getTime())) return false;
    d.setMonth(d.getMonth() + months);
    return d.getTime() <= now;
  });
}

// ลบข้อมูลส่วนบุคคลถาวร: ชื่อ เบอร์ รูปโปรไฟล์ รูปเลขไมล์(R2) พิกัดปลายทาง คำขอสมัคร และเปลี่ยน LINE userId เป็นรหัสแทน
// (ประวัติการใช้รถยังอยู่เป็นสถิติแบบไม่ระบุตัวตน)
export async function purgeUser(env, u) {
  // คอลัมน์ยินยอม PDPA อาจยังไม่ถูกสร้าง (สร้างตอนมีคนสมัคร/ยินยอมครั้งแรก)
  for (const c of ['consent_version TEXT', 'consent_at TEXT']) {
    try { await env.DB.prepare(`ALTER TABLE users ADD COLUMN ${c}`).run(); } catch (e) { /* มีอยู่แล้ว */ }
  }
  const newId = 'purged_' + (await opaqueUserId(env, u.user_id));
  const label = 'อดีตผู้ใช้ ' + (u.anon_emoji || '');
  const { results } = await env.DB.prepare('SELECT photo_key FROM records WHERE user_id = ? AND photo_key IS NOT NULL').bind(u.user_id).all();
  await env.DB.batch([
    env.DB.prepare("UPDATE records SET user_id=?, name=?, phone='-', route_text=NULL, return_location=NULL, photo_key=NULL, has_photo=0 WHERE user_id=?").bind(newId, label, u.user_id),
    env.DB.prepare('DELETE FROM requests WHERE user_id=?').bind(u.user_id),
    env.DB.prepare("UPDATE users SET user_id=?, name=?, nickname=NULL, phone='', picture_url=NULL, department='-', status='inactive', consent_version=NULL, consent_at=NULL, updated_at=? WHERE user_id=?")
      .bind(newId, label, new Date().toISOString(), u.user_id)
  ]);
  // ข้อมูลตอกบัตร/ลาป่วย (ตารางอาจยังไม่ถูกสร้าง): เปลี่ยนเป็นรหัสแทน ลบพิกัด GPS และเหตุผลการลา
  for (const sql of [
    'UPDATE attendance SET user_id=?, in_lat=NULL, in_lng=NULL, out_lat=NULL, out_lng=NULL, note=NULL WHERE user_id=?',
    'UPDATE leaves SET user_id=?, reason=NULL WHERE user_id=?'
  ]) { try { await env.DB.prepare(sql).bind(newId, u.user_id).run(); } catch (e) { /* ยังไม่มีตาราง */ } }
  // ลบรูปจาก R2 หลังฐานข้อมูลสำเร็จเท่านั้น (ถ้าฐานข้อมูลล้ม รูปจะไม่หายไปก่อน)
  if (env.PHOTOS) for (const r of results || []) { try { await env.PHOTOS.delete(r.photo_key); } catch (e) {} }
}

// ส่งประกาศเข้ากลุ่ม LINE ผ่าน selfbot (webhook type=announce) — ไม่ส่งถ้าไม่มี selfbot หรือใช้โหมด ShareTargetPicker
export async function notifyGroup(env, waitUntil, { level = 'info', icon = '🔔', title, message, sender = 'ระบบ' }) {
  try {
    if (!env.SELFBOT_WEBHOOK_URL || (await isPickerMode(env))) return;
    const p = fetch(env.SELFBOT_WEBHOOK_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Selfbot-Secret': env.SELFBOT_SECRET || '' },
      body: JSON.stringify({ type: 'announce', record: { level, icon, title, message, sender } })
    }).catch(() => {});
    if (waitUntil) waitUntil(p); else await p;
  } catch (e) { /* การแจ้งเตือนล้มไม่กระทบคำสั่งหลัก */ }
}
