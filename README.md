<div align="center">

# 🚗 ระบบบันทึกการใช้รถ

**บันทึกการใช้รถ · แจ้งเตือนเข้ากลุ่ม LINE · บล็อกอัตโนมัติเมื่อลืมคืน**

`LINE LIFF` · `Cloudflare Pages Functions` · `D1 (SQLite)` · `R2` · `Python selfbot`

</div>

---

## 📑 สารบัญ

1. [ระบบนี้ทำอะไรได้](#-ระบบนี้ทำอะไรได้)
2. [ภาพรวมสถาปัตยกรรม](#-ภาพรวมสถาปัตยกรรม)
3. [โครงสร้างโปรเจกต์](#-โครงสร้างโปรเจกต์)
4. [หน้าเว็บ](#-หน้าเว็บ)
5. [API Endpoints](#-api-endpoints)
6. [ฐานข้อมูล](#-ฐานข้อมูล)
7. [Flow การทำงานหลัก](#-flow-การทำงานหลัก)
8. [กติกา 24 ชั่วโมง และโหมดต่างจังหวัด](#-กติกา-24-ชั่วโมง-และโหมดต่างจังหวัด)
9. [Selfbot (fn.py)](#-selfbot-fnpy)
   - [ทางเลือก: ShareTargetPicker (ไม่ใช้ VPS)](#-ทางเลือก-sharetargetpicker-ไม่ใช้-vps)
10. [ผู้ที่ออกแล้ว: ปกปิดข้อมูลในหน้าประวัติ](#-ผู้ที่ออกแล้ว-ปกปิดข้อมูลในหน้าประวัติ)
11. [PDPA และการยินยอม](#-pdpa-และการยินยอม)
12. [การติดตั้งและ Deploy](#-การติดตั้งและ-deploy)
13. [ตั้งค่า (Config / Secrets)](#-ตั้งค่า-config--secrets)
14. [แก้ปัญหาที่พบบ่อย](#-แก้ปัญหาที่พบบ่อย)
15. [ประวัติการอัปเดต](#-ประวัติการอัปเดต)

---

## ✨ ระบบนี้ทำอะไรได้

| กลุ่ม | ความสามารถ |
|---|---|
| 👤 **ผู้ใช้ (พนักงาน)** | สมัครใช้งานผ่าน LINE · บันทึกการใช้รถ (ทะเบียน, เลขไมล์, สาเหตุ, ปลายทางบนแผนที่) · ถ่ายรูปเลขไมล์ (บังคับ) · จับเวลาใช้รถ · คืนรถพร้อมพิกัด GPS |
| 👑 **ผู้ดูแล (Admin)** | แดชบอร์ดสถิติ · อนุมัติ/ปฏิเสธคำขอสมัคร · จัดการผู้ใช้ (แก้ไข, ระงับ, ปลดบล็อก) · ดู/แก้/ลบประวัติ · ทำรายการแทนผู้ใช้ · **เปิด-ปิดโหมดใช้งานรถต่างจังหวัด** |
| 🤖 **อัตโนมัติ (Selfbot)** | ส่งการ์ดแจ้งเตือนออกรถ/คืนรถเข้ากลุ่ม LINE · เตือนเมื่อใช้ครบ 23 ชม. · บล็อกอัตโนมัติเมื่อเกิน 24 ชม. · รายงานสรุปรายวัน/สัปดาห์/เดือน |
| 📲 **ทางเลือกไม่ใช้ VPS** | สวิตช์ใน admin เปลี่ยนช่องทางแจ้งเตือนเป็น **ShareTargetPicker** ให้ผู้ใช้เลือกกลุ่มแชร์การ์ดเอง ไม่ต้องมี selfbot |
| 📊 **สาธารณะ** | หน้าประวัติการใช้รถ ค้นหา/กรอง/Export CSV ดูรูปเลขไมล์ |
| 🙈 **ผู้ที่ออกแล้ว** | ระบุวันที่ลาออก/ฝึกงานจบใน admin → ครบ 15 วัน หน้าประวัติเปลี่ยนรูปเป็นอีโมจิสุ่ม (ไม่ซ้ำกัน) และเบลอเบอร์โทร `081-***-****` |
| 🔒 **PDPA** | ข้อกำหนดและการยินยอมตอนสมัคร พร้อมบันทึกเวอร์ชันและเวลาที่ยินยอม |

---

## 🏗 ภาพรวมสถาปัตยกรรม

```mermaid
flowchart LR
    subgraph Client["📱 ผู้ใช้"]
        LIFF["index.html<br/>(LINE LIFF)"]
        ADM["admin.html"]
        HIS["history.html"]
    end

    subgraph CF["☁️ Cloudflare Pages"]
        FN["Functions<br/>(/functions/*.js)"]
        D1[("D1<br/>users · records<br/>requests · settings")]
        R2[("R2<br/>รูปเลขไมล์")]
    end

    subgraph Bot["🤖 เซิร์ฟเวอร์ของคุณ"]
        SB["fn.py<br/>(LINE selfbot + Flask)"]
    end

    LINE["💬 กลุ่ม LINE"]

    LIFF --> FN
    ADM --> FN
    HIS --> FN
    FN <--> D1
    FN <--> R2
    FN -- "webhook<br/>checkout / return / announce" --> SB
    SB -- "poll ทุก 30 นาที<br/>/get-car-status" --> FN
    SB -- "block-user · get-report · get-blocked" --> FN
    SB --> LINE
```

- **เว็บ + API** อยู่บน Cloudflare Pages (โฟลเดอร์ `public/` คือหน้าเว็บ, `functions/` คือ API)
- **Selfbot** รันบนเครื่องของคุณ เชื่อมกับเว็บสองทาง: เว็บยิง webhook มาหา selfbot และ selfbot ดึงข้อมูลจากเว็บด้วย `SELFBOT_SECRET`

---

## 📁 โครงสร้างโปรเจกต์

```
FN-D1-v3/
├── public/                      ← หน้าเว็บ (static)
│   ├── index.html               ← LIFF App หลัก: สมัคร / บันทึกใช้รถ / คืนรถ
│   ├── admin.html               ← หน้าจัดการ Admin
│   ├── history.html             ← ประวัติการใช้รถ (สาธารณะ)
│   ├── privacy.html             ← นโยบายความเป็นส่วนตัว (PDPA)
│   └── proof.html               ← แบบฟอร์ม PROOF สั่งงาน (แยกอิสระ ไม่เกี่ยวกับระบบรถ)
│
├── functions/                   ← API (Cloudflare Pages Functions)
│   ├── _shared.js               ← CORS, ok/err, ตั้งค่าระบบ (settings), โหมดต่างจังหวัด
│   │
│   ├── get-user.js              ← ข้อมูลผู้ใช้/สิทธิ์
│   ├── user-request.js          ← สมัครใช้งาน (+บันทึกการยินยอม PDPA)
│   ├── update-user.js           ← อัปเดตรูปโปรไฟล์
│   ├── log-login.js             ← บันทึกเวลาเข้าใช้ล่าสุด
│   │
│   ├── save-record.js           ← บันทึกการใช้รถ (ออกรถ)
│   ├── update-return-status.js  ← คืนรถ
│   ├── get-pending-record.js    ← รายการที่ค้างของผู้ใช้ + สถานะโหมดต่างจังหวัด
│   ├── get-records.js           ← ประวัติทั้งหมด (history/admin)
│   ├── upload-photo.js          ← อัปโหลดรูปเลขไมล์ → R2
│   ├── get-photo.js             ← ดึงรูปจาก R2
│   │
│   ├── admin-action.js          ← คำสั่ง Admin ทั้งหมด (approve, toggle, outstation ฯลฯ)
│   ├── block-user.js            ← บล็อกผู้ใช้ (เรียกโดย selfbot)
│   ├── unblock-user.js          ← ปลดบล็อกตามชื่อ
│   ├── get-blocked.js           ← รายชื่อผู้ใช้ที่ถูกบล็อก
│   │
│   ├── get-car-status.js        ← สถานะรถที่ใช้อยู่ (active / overdue) สำหรับ selfbot
│   ├── get-report.js            ← สรุปรายงาน daily / weekly / monthly
│   └── notify-line.js           ← ส่งแจ้งเตือนผ่าน selfbot
│
├── schema.sql                   ← สร้างตาราง D1 + migrations
├── wrangler.toml                ← Cloudflare config (D1, R2, ตัวแปร)
├── package.json
└── README.md
```

> 💡 ไฟล์ selfbot `fn.py` อยู่นอกโปรเจกต์นี้ (รันบนเครื่อง/VPS ของคุณ) — ดูหัวข้อ [Selfbot](#-selfbot-fnpy)

---

## 🖥 หน้าเว็บ

| URL | ไฟล์ | ผู้ใช้ | หน้าที่ |
|---|---|---|---|
| `/` | `index.html` | พนักงาน (ผ่าน LINE) | สมัคร → รออนุมัติ → บันทึกใช้รถ → จับเวลา → คืนรถ |
| `/admin` | `admin.html` | Admin เท่านั้น | จัดการระบบทั้งหมด (ดูตารางด้านล่าง) |
| `/history` | `history.html` | ทุกคน | ตารางประวัติ ค้นหา กรอง Export CSV รูปเลขไมล์ รีเฟรชอัตโนมัติ |
| `/privacy` | `privacy.html` | ทุกคน | นโยบายความเป็นส่วนตัว |
| `/proof` | `proof.html` | ภายในทีมกราฟิก | ฟอร์ม PROOF สั่งงาน (คนละระบบ) |

**หน้า Admin มี 5 แท็บ**

| แท็บ | ทำอะไรได้ |
|---|---|
| 📊 แดชบอร์ด | สถิติรวม · **สวิตช์โหมดใช้งานรถต่างจังหวัด** |
| 📝 คำขอสมัคร | อนุมัติ / ปฏิเสธ |
| 👥 ผู้ใช้งาน | แก้ไขข้อมูล · ระงับ/เปิดใช้ · ปลดบล็อก · รีเซ็ต LIFF |
| 🗂️ รายการใช้รถ | ดู แก้ไข ลบ บังคับคืนรถ · ดูรูปเลขไมล์ |
| 🧾 บันทึกแทน | บันทึกการใช้รถ/คืนรถแทนผู้ใช้ |

---

## 🔌 API Endpoints

**สัญลักษณ์การยืนยันตัวตน:** 🌐 เปิดสาธารณะ · 🔑 ต้องมี `secret` (SELFBOT_SECRET) · 👑 Admin (`requestingUserId` หรือ `secret`)

| Method | Path | Auth | หน้าที่ |
|---|---|:-:|---|
| GET | `/get-user?userId=` | 🌐 | ข้อมูลผู้ใช้และสิทธิ์ (Admin เข้าครั้งแรกจะถูกสร้างอัตโนมัติ) |
| POST | `/user-request` | 🌐 | `check` ตรวจคำขอที่รออยู่ · `submit` ส่งคำขอสมัคร (**ต้องส่ง `consent`**) |
| POST | `/update-user` | 🌐 | อัปเดตรูปโปรไฟล์ |
| POST | `/log-login` | 🌐 | บันทึกเวลาเข้าใช้ล่าสุด |
| POST | `/upload-photo` | 🌐 | อัปโหลดรูปเลขไมล์ไป R2 (JPG/PNG/GIF/WEBP, ≤10MB) |
| GET | `/get-photo?key=` | 🌐 | ดึงรูปจาก R2 |
| POST | `/save-record` | 🌐 | บันทึกการใช้รถ (ปฏิเสธถ้าผู้ใช้ถูกบล็อก) |
| POST | `/update-return-status` | 🌐 | คืนรถ (ปฏิเสธถ้าผู้ใช้ถูกบล็อก) |
| GET | `/get-pending-record?userId=` | 🌐 | รายการที่ยังไม่คืน + `outstation` + `notify_mode` |
| GET | `/get-records` | 🌐 | ประวัติ (`userId`, `status`, `limit`, `offset`) · ผู้ที่ออกแล้วครบ 15 วันจะได้ `avatarEmoji` และเบอร์ที่ถูกเบลอ |
| POST | `/admin-action` | 👑 | `load` `approve` `reject` `save` `toggle` `records` `force-return` `delete-record` `edit-record` `proxy-save-record` `proxy-return` `get-active-records` `reset-liff` `unblock` `get-outstation` `set-outstation` `get-notify-mode` `set-notify-mode` |
| GET | `/get-car-status?secret=` | 🔑 | รถที่ใช้อยู่ (`active`, `overdue`, `outstation_mode`, `notify_mode`, `automation_paused`) |
| POST | `/block-user` | 🔑 | บล็อกผู้ใช้ (ถูกข้ามเมื่อเปิดโหมดต่างจังหวัด) |
| POST | `/unblock-user` | 🔑 | ปลดบล็อกตามชื่อ |
| GET | `/get-blocked?secret=` | 🔑 | รายชื่อผู้ใช้ที่ถูกบล็อก |
| GET | `/get-report?period=&secret=` | 🔑 | รายงาน `daily` / `weekly` / `monthly` |
| POST | `/notify-line` | 🔑 | ส่งแจ้งเตือนผ่าน selfbot |

---

## 🗄 ฐานข้อมูล

```mermaid
erDiagram
    users ||--o{ records : "ใช้รถ"
    users ||--o| requests : "สมัคร"

    users {
        text user_id PK "LINE User ID"
        text name
        text nickname
        text phone
        text department
        text role "pending / user / admin"
        text status "pending / active / blocked / inactive"
        text picture_url
        text consent_version "PDPA"
        text consent_at "PDPA"
    }
    records {
        text id PK
        text user_id FK
        text car "ทะเบียน"
        text mileage
        text reason
        text route_text "ปลายทาง (JSON)"
        real total_distance
        text photo_key "R2"
        text return_status "pending / returned"
        text returned_at
        text return_location "GPS (JSON)"
        text timestamp "เวลาออกรถ"
    }
    requests {
        text id PK
        text user_id UK
        text full_name
        text status "pending"
        text consent_version "PDPA"
        text consent_at "PDPA"
    }
    settings {
        text key PK "เช่น outstation_mode"
        text value
        text updated_at
        text updated_by
    }
```

| ตาราง | เก็บอะไร |
|---|---|
| `users` | ผู้ใช้ทั้งหมด พร้อมสิทธิ์ (`role`) และสถานะ (`status`) |
| `records` | บันทึกการใช้รถทุกครั้ง ตั้งแต่ออกจนคืน |
| `requests` | คำขอสมัครที่รอ Admin อนุมัติ |
| `settings` | ตั้งค่าระบบแบบ key/value (สร้างอัตโนมัติ) เช่น `outstation_mode` = `1`/`0`, `notify_mode` = `selfbot`/`picker` |

---

## 🔄 Flow การทำงานหลัก

### 1) สมัครใช้งาน

```mermaid
sequenceDiagram
    actor U as พนักงาน
    participant L as index.html (LIFF)
    participant F as /user-request
    actor A as Admin

    U->>L: เปิดผ่าน LINE (ดึงชื่อ+รูปจาก LIFF)
    L->>U: ฟอร์มสมัคร + ข้อกำหนด PDPA
    U->>L: กรอกข้อมูล + ติ๊กยินยอม
    L->>F: submit (formData + consent)
    F-->>L: success (บันทึกเวอร์ชัน+เวลายินยอม)
    A->>F: อนุมัติผ่าน /admin
    Note over U,A: ผู้ใช้เข้าใช้งานได้
```

### 2) ออกรถ → คืนรถ

```mermaid
sequenceDiagram
    actor U as พนักงาน
    participant L as index.html
    participant F as Functions
    participant R as R2
    participant D as D1
    participant S as selfbot
    participant G as กลุ่ม LINE

    U->>L: เลือกรถ, เลขไมล์, สาเหตุ, ปลายทาง, ถ่ายรูปไมล์
    L->>F: POST /upload-photo
    F->>R: เก็บรูป → photoKey
    L->>F: POST /save-record
    F->>D: INSERT records (pending)
    F-)S: webhook type=checkout
    S->>G: การ์ด "บันทึกการใช้รถ"

    Note over U,L: ...ใช้รถ (จับเวลา)...

    U->>L: กดดึงตำแหน่ง GPS → กดคืนรถ
    L->>F: POST /update-return-status
    F->>D: UPDATE → returned
    F-)S: webhook type=return
    S->>G: การ์ด "แจ้งเตือนการคืนรถ"
```

### 3) ลืมคืนรถ (กติกาปกติ)

```mermaid
flowchart TD
    A["selfbot เช็คทุก 30 นาที<br/>GET /get-car-status"] --> B{"โหมดต่างจังหวัด<br/>เปิดอยู่?"}
    B -- "ใช่" --> Z["ไม่ทำอะไร<br/>(ไม่เตือน ไม่บล็อก)"]
    B -- "ไม่" --> C{"ใช้ไปกี่ชั่วโมง?"}
    C -- "23 – 24 ชม." --> D["⏰ ส่งการ์ดเตือน 'เหลือ 1 ชม.'"]
    C -- "เกิน 24 ชม." --> E["POST /block-user<br/>🚫 บล็อก + ส่งการ์ดแจ้ง"]
    E --> F["Admin ปลดบล็อกด้วย<br/>!unblock หรือหน้า /admin"]
```

---

## 🧭 กติกา 24 ชั่วโมง และโหมดต่างจังหวัด

| | โหมดปกติ (ปิด) | โหมดต่างจังหวัด (เปิด) |
|---|---|---|
| ใช้รถเกิน 24 ชม. | ถูกบล็อกอัตโนมัติ | **ไม่ถูกบล็อก** |
| คืนรถเกิน 24 ชม. | คืนไม่ได้ถ้าถูกบล็อก | **คืนได้ ไม่จำกัดชั่วโมง** |
| แจ้งเตือน 23 ชม. / ลืมคืน | ส่งเข้ากลุ่ม | **ไม่ส่ง** |
| ผลกับผู้ใช้ | — | **ทุกคนพร้อมกัน** |

**วิธีเปิด/ปิด**
- 🖥 หน้า `/admin` → แท็บแดชบอร์ด → สวิตช์ "โหมดใช้งานรถต่างจังหวัด" (มีหน้าต่างยืนยัน)
- 💬 LINE: `!outstation on` · `!outstation off` · `!outstation` (ดูสถานะ) — เฉพาะ admin ที่อยู่ใน `admid`

**เมื่อสถานะเปลี่ยน** ระบบส่งประกาศเข้ากลุ่ม LINE อัตโนมัติ และหน้า `index.html` แสดงแถบ "🧭 โหมดใช้งานรถต่างจังหวัดเปิดอยู่" (รีเฟรชสถานะทุก 5 นาที)

**ข้อควรระวัง**
- ⚠️ ขณะเปิดโหมด ระบบไม่เตือนรถที่ค้างนาน — อย่าลืมปิดเมื่อไม่จำเป็น
- ⚠️ ถ้าปิดโหมดตอนที่ยังมีรถค้างเกิน 24 ชม. รอบเช็กถัดไป (≤30 นาที) จะบล็อกและเตือนคนนั้นทันที ควรให้คืนรถก่อนปิด
- ผู้ใช้ที่ถูกบล็อกอยู่ก่อนเปิดโหมด ยังคืนรถไม่ได้ (ต้องให้ Admin ปลดบล็อก)

---

## 🤖 Selfbot (fn.py)

โปรแกรม Python แยกต่างหาก (LINE selfbot + Flask webhook) ทำหน้าที่ส่งข้อความเข้าไลน์และคุมกติกาอัตโนมัติ

**ส่วนที่เกี่ยวกับระบบรถ**

| ส่วน | หน้าที่ |
|---|---|
| Webhook `POST /webhook` (port 5000) | รับ `checkout`, `return`, `overdue_alert`, `announce` จากเว็บ แล้วส่ง Flex เข้ากลุ่ม ตรวจ header `X-Selfbot-Secret` |
| `check_near_overdue()` | ทุก 30 นาที เตือน 23 ชม. และบล็อกเมื่อเกิน 24 ชม. (ข้ามเมื่อ `outstation_mode`) |
| Scheduler รายงาน | ส่งรายงานรายสัปดาห์ (เสาร์ 18:00) และรายเดือน (วันที่ 1 เวลา 08:00) |

**คำสั่งในไลน์ (สำหรับ admin ใน `admid`)**

| คำสั่ง | ทำอะไร |
|---|---|
| `!cars` | ดูสถานะรถที่ใช้อยู่ตอนนี้ |
| `!report daily` / `weekly` / `monthly` | ส่งรายงานสรุป |
| `!blocked` | รายชื่อผู้ถูกบล็อก |
| `!unblock <ชื่อ>` | ปลดบล็อก (และรีเซ็ต LIFF) |
| `!resetliff <ชื่อ>` | รีเซ็ต LIFF session |
| `!info <ชื่อ>` | ดูข้อมูลผู้ใช้ |
| `!notify_register <MID>` | ส่งการ์ดแจ้งอนุมัติสมัครให้ผู้ใช้ |
| `!outstation` `on` / `off` | โหมดต่างจังหวัด |
| `!check_system` | ทดสอบเชื่อมต่อเว็บ/Flex ทั้งหมด |
| `!ping` | เช็กว่าบอทออนไลน์ |

> เมื่อเว็บ deploy ใหม่ ต้อง **ไม่ลืมอัปเดต `SELFBOT_WEBHOOK_URL`** ถ้าใช้ cloudflared quick tunnel เพราะลิงก์เปลี่ยนทุกครั้งที่รันใหม่ (ต้องต่อท้ายด้วย `/webhook`)

### 📲 ทางเลือก: ShareTargetPicker (ไม่ใช้ VPS)

ถ้าบริษัทไม่อยากเช่า VPS รัน `fn.py` ให้สลับช่องทางแจ้งเตือนได้จากหน้า `/admin` → แดชบอร์ด → สวิตช์ **"แจ้งเตือนเข้ากลุ่ม LINE ด้วย ShareTargetPicker"** (ปิด = ใช้ selfbot เหมือนเดิม · เปิด = ใช้ ShareTargetPicker) ค่าเก็บใน `settings.notify_mode` มีผลกับผู้ใช้ทุกคน

| | 🤖 Selfbot (ปิดสวิตช์) | 📲 ShareTargetPicker (เปิดสวิตช์) |
|---|---|---|
| ต้องมี VPS / `fn.py` | ต้องมี | **ไม่ต้อง** |
| การ์ดออกรถ/คืนรถเข้ากลุ่ม | ส่งอัตโนมัติ | ผู้ใช้กดเลือกกลุ่มแชร์เองตอนบันทึก/คืนรถ (การ์ดส่งในนามผู้ใช้) |
| เตือน 23 ชม. / ประกาศ / รายงานสรุป | อัตโนมัติ | **ไม่มี** |
| บล็อกเมื่อเกิน 24 ชม. | selfbot ตรวจทุก 30 นาที | เว็บตรวจตอนมีคนเปิดใช้ระบบ/บันทึกรถ/เปิดหน้า admin (ผลเหมือนกัน แต่ไม่ได้เกิดทันทีที่ครบ 24 ชม.) |
| คำสั่งในไลน์ (`!cars`, `!unblock` ฯลฯ) | ใช้ได้ | ไม่มี (ใช้หน้า `/admin` แทน) |

**ตั้งค่าก่อนเปิดใช้งาน**
1. ไปที่ [LINE Developers Console](https://developers.line.biz/console/) → เลือกช่อง → แท็บ **LIFF** → เปิด **Share Target Picker** (ต้องกดยอมรับเงื่อนไข และใช้เวลาประมาณ 10 วินาทีกว่าจะมีผล)
2. เปิดระบบผ่านแอป LINE แล้วทดลองบันทึก/คืนรถ ควรมีหน้าต่างให้เลือกกลุ่ม

**วิธีทำงาน:** การเรียก ShareTargetPicker ต้องเกิดจากการกดของผู้ใช้โดยตรง จึงสร้างการ์ดฝั่งหน้าเว็บ (`index.html`) แล้วเปิดหน้าต่างเลือกกลุ่ม **ก่อน** อัปโหลดรูป/บันทึกข้อมูล ถ้าผู้ใช้กดยกเลิกจะมีคำถามว่าจะไปต่อโดยไม่แชร์หรือไม่ และถ้าใช้งานนอกแอป LINE หรือแชร์ไม่ได้ ระบบจะบันทึกให้ตามปกติพร้อมแจ้งเตือน

**ถ้าใช้ `fn.py` อยู่และสลับมาโหมดนี้:** เว็บส่ง `automation_paused: true` ให้ `fn.py` งดเตือน/บล็อก (ต้อง patch ด้วย `apply_outstation_patch.py` เวอร์ชันล่าสุด) และจะหยุด webhook ไป selfbot ทันที

---

## 🙈 ผู้ที่ออกแล้ว: ปกปิดข้อมูลในหน้าประวัติ

เมื่อพนักงานลาออกหรือนักศึกษาฝึกงานจบ ให้ Admin **ระบุวันที่ออก** ที่หน้า `/admin` → แท็บผู้ใช้งาน → แก้ไข → **สถานะการทำงาน = ออกแล้ว** + เลือกวันที่

| ช่วงเวลา | สิ่งที่เกิดขึ้น |
|---|---|
| ทันทีที่บันทึกวันที่ออก | บัญชีถูก **ปิดใช้งาน** (`inactive`) · ระบบกำหนดอีโมจิประจำตัวให้ (ไม่ซ้ำกับคนอื่นที่ออกไปแล้ว) |
| วันที่ออก + 0 ถึง 14 วัน | หน้า `/history` ยังแสดงรูปโปรไฟล์และเบอร์โทรเต็มตามเดิม |
| ครบ 15 วัน (เริ่ม 00:00 น. เวลาไทย) | รูปโปรไฟล์ → **อีโมจิสุ่ม** · เบอร์โทร `081-123-4567` → `081-***-****` |

ตัวอย่าง: ออกวันที่ 1 ธ.ค. → เห็นข้อมูลเต็มถึงสิ้นวันที่ 15 ธ.ค. และเริ่มปกปิดตั้งแต่ 16 ธ.ค.

**วิธีทำงาน**
- ปกปิดฝั่งเซิร์ฟเวอร์ใน `get-records.js` ข้อมูลจริงไม่ถูกส่งไปหน้าสาธารณะ ไม่ต้องมีตัวตั้งเวลา (คำนวณจากวันที่ออกทุกครั้งที่โหลดหน้า)
- เก็บใน `users.left_at` (วันที่ออก) และ `users.anon_emoji` (อีโมจิ) · คอลัมน์ถูกเพิ่มให้อัตโนมัติ
- หน้า `/admin` ยังเห็นข้อมูลจริงครบ และในรายชื่อผู้ใช้มีป้ายบอกวันที่ออกกับสถานะการปกปิด
- **กลับมาทำงาน** ทำได้ 2 ทาง: กดปุ่ม **"เปิดใช้"** ในรายชื่อผู้ใช้ (ยกเลิกสถานะออกแล้วให้อัตโนมัติ) หรือเปลี่ยนสถานะการทำงานในหน้าแก้ไขกลับเป็น "ยังทำงาน / ฝึกงานอยู่" → รูปและเบอร์กลับมาแสดงเต็มทันที และอีโมจิถูกคืนให้คนอื่นใช้ได้ (ถ้าแก้ในหน้าแก้ไข ต้องเลือกสถานะบัญชีเป็น active เอง)
- เบอร์ 9 หลัก (เช่น `02-123-4567`) จะแสดงเป็น `02-***-****`
- ถ้าผู้ที่ออกแล้วมากกว่าจำนวนอีโมจิในชุด (177 แบบ) อีโมจิจะเริ่มซ้ำ

> ⚠️ การปกปิดนี้ทำที่ **หน้าแสดงผลสาธารณะ** เท่านั้น ข้อมูลยังเก็บอยู่ในฐานข้อมูลตามระยะเวลาเก็บข้อมูลในนโยบาย PDPA และชื่อ-นามสกุลยังแสดงตามเดิม (แก้ได้ถ้าต้องการปกปิดชื่อด้วย)

---

## 🔒 PDPA และการยินยอม

- ตอนสมัคร (`index.html`) มีกล่องสรุปข้อมูลที่เก็บ + ช่องติ๊กยินยอม (ไม่ติ๊กไว้ให้) + ลิงก์ไป `/privacy`
- ฝั่งเซิร์ฟเวอร์ `user-request.js` **ปฏิเสธการสมัครที่ไม่มี `consent.accepted = true`**
- บันทึก `consent_version` และ `consent_at` ใน `requests` และ `users` (คอลัมน์ถูกเพิ่มให้อัตโนมัติ)
- เปลี่ยนเวอร์ชันนโยบายได้ที่ค่าคงที่ `PDPA_VER` ใน `index.html` และข้อความใน `privacy.html`
- ⚠️ ก่อนใช้จริงให้แก้ช่องไฮไลต์เหลืองใน `privacy.html` (ค้นหา `[แก้ไข`): ชื่อบริษัท · ช่องทางติดต่อ · ระยะเวลาเก็บข้อมูล และให้ผู้เชี่ยวชาญด้านกฎหมาย/PDPA ตรวจทาน

---

## 🚀 การติดตั้งและ Deploy

### ครั้งแรก

```bash
# 1) สร้างฐานข้อมูลและที่เก็บรูป
npx wrangler d1 create car-tracker-db            # คัดลอก database_id ไปใส่ wrangler.toml
npx wrangler r2 bucket create car-tracker-photos

# 2) สร้างตารางทั้งหมด
npx wrangler d1 execute car-tracker-db --remote --file=./schema.sql

# 3) deploy
npx wrangler pages deploy public
```

จากนั้นที่ **Cloudflare Dashboard → Pages → โปรเจกต์ → Settings**
- **Functions → D1 bindings:** `DB` → `car-tracker-db`
- **Functions → R2 bindings:** `PHOTOS` → `car-tracker-photos`
- **Environment variables:** ตามตารางในหัวข้อถัดไป

ตั้งค่า `CFG` ใน `public/index.html` (LIFF ID, Google Maps key, พิกัดบริษัท) แล้วลงทะเบียน Endpoint URL ของ LIFF ให้ตรงกับโดเมนเว็บ

### อัปเดต

```bash
npx wrangler pages deploy public
```

### DB เดิมที่เคยใช้เวอร์ชันก่อนหน้า (Migration)

`schema.sql` เก็บ migration ไว้ท้ายไฟล์ ถ้าขึ้น `duplicate column name` แปลว่ามีอยู่แล้ว ข้ามได้

```bash
npx wrangler d1 execute car-tracker-db --remote --command="ALTER TABLE records ADD COLUMN photo_key TEXT;"
```

> ตาราง `settings` และคอลัมน์ `consent_*` ระบบสร้างให้อัตโนมัติเมื่อถูกเรียกใช้ครั้งแรก

---

## ⚙️ ตั้งค่า (Config / Secrets)

| ชื่อ | ที่ตั้งค่า | ใช้ทำอะไร |
|---|---|---|
| `ADMIN_USER_ID` | wrangler.toml / Pages env | LINE User ID ของ Admin หลัก |
| `SELFBOT_MID` | wrangler.toml / Pages env | MID ของบัญชี selfbot (ได้สิทธิ์ admin-action) |
| `ALLOWED_ORIGIN` | wrangler.toml / Pages env | โดเมนเว็บที่อนุญาต CORS |
| `SELFBOT_WEBHOOK_URL` | wrangler.toml / Pages env | URL ของ selfbot ต่อท้ายด้วย `/webhook` |
| `SELFBOT_SECRET` | **Pages env แบบ Secret** | รหัสยืนยันระหว่างเว็บกับ selfbot ต้องตรงกับ `fn.py` |
| `DB` / `PHOTOS` | Bindings | D1 และ R2 |

ฝั่ง selfbot (`fn.py`): `WEB_BASE_URL`, `SELFBOT_SECRET`, `LINE_GROUP_ID`, `LIFF_ID`, `admid` (รายชื่อ admin ที่สั่งคำสั่งได้), `WEBHOOK_PORT`

### 🛡 ข้อแนะนำด้านความปลอดภัย

- เก็บ `SELFBOT_SECRET` เป็น **Secret** ใน Cloudflare อย่าเขียนค่าจริงลง `wrangler.toml` หรือ commit ขึ้น Git
- ย้ายรหัสผ่านไลน์/API key ใน `fn.py` ไปไว้ใน `.env` หรือ environment variable
- จำกัด **Google Maps API key** ด้วย HTTP referrer ให้ใช้ได้เฉพาะโดเมนเว็บของคุณ
- ตั้ง `ALLOWED_ORIGIN` เป็นโดเมนจริงเท่านั้น
- ถ้าเคยเผลอแชร์ secret/รหัสผ่านที่ใดแล้ว ให้ **เปลี่ยนค่าใหม่ทั้งหมด**

---

## 🩺 แก้ปัญหาที่พบบ่อย

| อาการ | สาเหตุที่พบบ่อย | วิธีแก้ |
|---|---|---|
| กดบันทึก/คืนรถแล้ว **ไลน์ไม่เด้ง** | `SELFBOT_WEBHOOK_URL` ผิดหรือ tunnel หมดอายุ · selfbot ดับ | รัน `cloudflared` ใหม่ ใส่ลิงก์ล่าสุด + `/webhook` แล้ว deploy |
| **คืนรถไม่ได้** ขึ้นว่าบัญชีถูกระงับ | ผู้ใช้ถูกบล็อกเพราะเกิน 24 ชม. | Admin ปลดบล็อก (`!unblock` หรือหน้า `/admin`) |
| คืนรถแล้วขึ้น "ไม่พบรายการการใช้รถที่ค้างอยู่" | ถูกคืนไปแล้ว หรือ Admin บังคับคืนไปก่อน | รีเฟรชหน้า · ตรวจที่แท็บรายการใช้รถ |
| ใช้รถนานแล้วหน้า "ไม่พบข้อมูลการใช้รถ" | (แก้แล้วใน v3.3) ข้อมูลในเครื่องถูกลบเมื่อเกิน 24 ชม. | อัปเดต `index.html` ล่าสุด |
| ไม่เห็นแถบ/สวิตช์โหมดต่างจังหวัด | deploy ไม่ครบทุกไฟล์ | deploy ทั้งโปรเจกต์ใหม่ |
| `!outstation` ตอบ "ตั้งค่าไม่สำเร็จ" | เว็บยังไม่ได้ deploy เวอร์ชันที่มี endpoint นี้ | deploy เว็บก่อน |
| ไม่มีหน้าต่างเลือกกลุ่มตอนบันทึก/คืนรถ (โหมดแชร์) | ยังไม่ได้เปิด Share Target Picker ใน LIFF Console · เปิดนอกแอป LINE · LINE เวอร์ชันเก่า | เปิดตามหัวข้อ ShareTargetPicker แล้วเปิดผ่านแอป LINE (ระบบยังบันทึกให้ตามปกติแม้แชร์ไม่ได้) |
| สมัครไม่ได้ ขึ้นให้ยินยอม | ยังไม่ติ๊กช่องยินยอม PDPA | ติ๊กช่องยินยอมแล้วส่งใหม่ |

---

## 📝 ประวัติการอัปเดต

| เวอร์ชัน | สิ่งที่เปลี่ยน |
|---|---|
| **v3.5** | สวิตช์ใน admin สลับช่องทางแจ้งเตือนเป็น **ShareTargetPicker** (ไม่ต้องใช้ VPS) · บังคับกติกา 24 ชม. ฝั่งเว็บเมื่อไม่มี selfbot |
| **v3.6** | ระบุวันที่ลาออก/ฝึกงานจบ → ครบ 15 วันปกปิดรูป (อีโมจิสุ่มไม่ซ้ำ) และเบอร์โทรในหน้าประวัติ |
| **v3.4** | เพิ่มข้อกำหนดและการยินยอม PDPA ตอนสมัคร · หน้า `/privacy` · บันทึกหลักฐานยินยอม |
| **v3.3** | แก้บั๊กคืนรถไม่ได้เมื่อใช้เกิน 24 ชม. (ข้อมูลในเครื่องถูกลบ) · เพิ่มตัวกู้ข้อมูลจากเซิร์ฟเวอร์ |
| **v3.2** | แถบแจ้ง "โหมดต่างจังหวัดเปิดอยู่" ในหน้า index · ประกาศเข้ากลุ่ม LINE เมื่อเปิด/ปิดโหมด |
| **v3.1** | **โหมดใช้งานรถต่างจังหวัด** (สวิตช์ใน admin + คำสั่ง `!outstation`) · ตาราง `settings` |
| **v3.0** | ย้ายรูปเลขไมล์ไป R2 · ระบบ selfbot แจ้งเตือน/บล็อกอัตโนมัติ · รายงานสรุป · ทำรายการแทนผู้ใช้ |

---

<div align="center">
<sub>ระบบบันทึกการใช้รถ · Cloudflare Pages + D1 + R2 + LINE LIFF</sub>
</div>
