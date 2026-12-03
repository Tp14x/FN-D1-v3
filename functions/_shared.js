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
      'Access-Control-Allow-Headers': 'Content-Type',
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
