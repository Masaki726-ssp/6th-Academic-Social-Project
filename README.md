# Online OMR Exam Grader (Firebase Real-time Sync)

เว็บแอปพลิเคชันระบบตรวจกระดาษคำตอบออนไลน์สไตล์ ZipGrade / EvalBee / School Bright Grade พัฒนาด้วย HTML5, Tailwind CSS, Vanilla JS (ES6+), OpenCV.js และ **Firebase Firestore** สำหรับซิงก์ข้อมูลชุดข้อสอบ รายชื่อนักเรียน และผลคะแนนแบบเรียลไทม์ข้ามทุกอุปกรณ์ พร้อม Deploy บน **GitHub Pages** หรือ **Vercel**

---

## 1. โครงสร้างโฟลเดอร์โปรเจกต์

```text
online-omr-grader-firebase/
├── index.html              # หน้า Login + App Shell 6 เมนู (Sidebar + Mobile Bottom Nav)
├── css/
│   └── style.css           # ธีมสีแดง-เหลือง (Academic Red & Gold) + @media print A4/A5 & Report
├── js/
│   ├── firebase-config.js  # เชื่อมต่อและซิงก์ข้อมูล Firebase Firestore แบบเรียลไทม์ (onSnapshot)
│   ├── sheet-generator.js  # สร้างกระดาษคำตอบ A4/A5 พร้อมมาร์กเกอร์ 4 มุม รหัสนักเรียน และ QR
│   ├── omr.js              # กล้องสดจับ 4 มุม, Auto-Scan, Perspective Transform, Multi-Correct/Free
│   └── app.js              # ระบบ Login (SA62026), จัดการข้อสอบ/นักเรียน, วิเคราะห์ผล และ Export
└── README.md               # คู่มือการติดตั้ง GitHub Pages และ Firebase Firestore
```

### บัญชีเข้าสู่ระบบหลัก
- **Username:** `SA62026`
- **Password:** `SA62026`

---

## 2. วิธีผูก Firebase Firestore เพื่อซิงก์ข้อมูลข้ามอุปกรณ์ (ฟรี 100%)

1. เข้าไปที่ [Firebase Console](https://console.firebase.google.com/) แล้วกด **Create a project** (ตั้งชื่อเช่น `omr-exam-grader`)
2. ที่เมนูด้านซ้ายเลือก **Build > Firestore Database > Create database** เลือกโหมด **Start in test mode** (หรือตั้ง Rules ด้านล่าง) และเลือก Region เป็น `asia-southeast1` (Singapore)
3. ไปที่ไอคอนฟันเฟือง **Project Settings > General > Your apps** กดไอคอนเว็บ **`</>`** เพื่อลงทะเบียน Web App แล้วคัดลอกค่า `firebaseConfig` (`apiKey`, `authDomain`, `projectId`, `storageBucket`, `messagingSenderId`, `appId`)
4. **วิธีใส่ค่า Config (เลือกได้ 2 วิธี):**
   - **วิธีถาวร (แนะนำสำหรับทีม):** นำค่า `firebaseConfig` ไปวางแทนที่ในตัวแปร `DEFAULT_FIREBASE_CONFIG` ในไฟล์ `js/firebase-config.js` ก่อนอัปโหลดขึ้น GitHub (ทำให้ทุกเครื่องที่เปิดเว็บเชื่อมต่อฐานข้อมูลเดียวกันทันที)
   - **วิธีกรอกผ่านหน้าเว็บ:** กดปุ่ม **"ตั้งค่า Firebase"** บนหน้า Login หรือแถบด้านบนของเว็บแล้ววางค่าลงไปได้ทันที

### ตัวอย่าง Firestore Security Rules
```javascript
rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {
    match /omr_workspaces/{workspaceId}/{document=**} {
      allow read, write: if true;
    }
  }
}
```

---

## 3. วิธีอัปโหลดขึ้น GitHub และเปิดใช้ GitHub Pages

1. แตกไฟล์ `.zip` โปรเจกต์นี้บนเครื่องของคุณ
2. สร้าง Repository ใหม่บน GitHub (เลือกเป็น **Public**)
3. กด **uploading an existing file** แล้วลากไฟล์ทั้งหมด (`index.html`, `README.md`, โฟลเดอร์ `css/` และ `js/`) มาวาง จากนั้นกด **Commit changes**
4. ไปที่แท็บ **Settings > Pages** ตรง **Branch** เลือก **`main`** โฟลเดอร์ **`/ (root)`** แล้วกด **Save**
5. รอประมาณ 1–2 นาที เปิดลิงก์ `https://<username>.github.io/<repo-name>/` ผ่าน HTTPS เพื่อเข้าใช้งานกล้องสแกนบนมือถือและซิงก์คะแนนข้ามเครื่องได้ทันที
