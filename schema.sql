-- ===================================================
-- Car Usage Tracker - Cloudflare D1 Schema
-- รันใน D1 Console ก่อน deploy
-- ===================================================

CREATE TABLE IF NOT EXISTS users (
  user_id     TEXT PRIMARY KEY,
  name        TEXT,
  nickname    TEXT,
  phone       TEXT,
  department  TEXT DEFAULT 'รออนุมัติ',
  role        TEXT DEFAULT 'pending',
  status      TEXT DEFAULT 'pending',
  picture_url TEXT,
  created_at  TEXT DEFAULT (datetime('now','localtime')),
  updated_at  TEXT DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS records (
  id              TEXT PRIMARY KEY,
  user_id         TEXT,
  name            TEXT,
  phone           TEXT,
  car             TEXT,
  mileage         TEXT,
  reason          TEXT,
  route_text      TEXT,
  total_distance  REAL DEFAULT 0,
  total_time      REAL DEFAULT 0,
  has_photo       INTEGER DEFAULT 0,
  photo_key       TEXT,
  return_status   TEXT DEFAULT 'pending',
  returned_at     TEXT,
  duration_text   TEXT,
  return_location TEXT,
  timestamp       TEXT DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS requests (
  id           TEXT PRIMARY KEY,
  user_id      TEXT UNIQUE,
  display_name TEXT,
  picture_url  TEXT,
  full_name    TEXT,
  phone        TEXT,
  department   TEXT,
  status       TEXT DEFAULT 'pending',
  submitted_at TEXT DEFAULT (datetime('now','localtime'))
);

CREATE INDEX IF NOT EXISTS idx_records_timestamp ON records(timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_records_car       ON records(car);
CREATE INDEX IF NOT EXISTS idx_records_user      ON records(user_id);
CREATE INDEX IF NOT EXISTS idx_records_status    ON records(return_status);
CREATE INDEX IF NOT EXISTS idx_requests_user     ON requests(user_id);

-- ===================================================
-- Migration: เพิ่ม photo_key (รัน 1 ครั้ง บน DB ที่มีอยู่แล้ว)
-- ===================================================
ALTER TABLE records ADD COLUMN photo_key TEXT;

-- ===================================================
-- Migration: ตั้งค่าระบบ (เช่น โหมดใช้งานรถต่างจังหวัด)
-- ฟังก์ชันจะสร้างตารางนี้ให้อัตโนมัติ แต่รันเองได้เช่นกัน
-- ===================================================
CREATE TABLE IF NOT EXISTS settings (
  key        TEXT PRIMARY KEY,
  value      TEXT,
  updated_at TEXT,
  updated_by TEXT
);

-- ===================================================
-- Migration: หลักฐานการยินยอม PDPA ตอนสมัคร
-- (user-request.js เพิ่มคอลัมน์ให้อัตโนมัติ รันเองได้เช่นกัน; ถ้าขึ้น duplicate column แปลว่ามีแล้ว)
-- ===================================================
ALTER TABLE requests ADD COLUMN consent_version TEXT;
ALTER TABLE requests ADD COLUMN consent_at TEXT;
ALTER TABLE users ADD COLUMN consent_version TEXT;
ALTER TABLE users ADD COLUMN consent_at TEXT;

-- ===================================================
-- Migration: ผู้ที่ออกแล้ว (ลาออก/ฝึกงานจบ) — ปกปิดข้อมูลในหน้าประวัติหลัง 15 วัน
-- (ระบบเพิ่มคอลัมน์ให้อัตโนมัติ รันเองได้เช่นกัน; ถ้าขึ้น duplicate column แปลว่ามีแล้ว)
-- ===================================================
ALTER TABLE users ADD COLUMN left_at TEXT;      -- วันที่ออก YYYY-MM-DD
ALTER TABLE users ADD COLUMN anon_emoji TEXT;   -- อีโมจิแทนรูปโปรไฟล์ (ไม่ซ้ำกัน)

-- ===================================================
-- Migration: ประวัติการกระทำของแอดมิน (ระบบสร้างให้อัตโนมัติ รันเองได้เช่นกัน)
-- ===================================================
CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT, actor TEXT, actor_name TEXT, action TEXT, target TEXT, detail TEXT
);
