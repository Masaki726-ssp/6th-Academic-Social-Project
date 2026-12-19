/**
 * ============================================================================
 * js/firebase-config.js
 * จัดการการเชื่อมต่อ Firebase Firestore แบบเรียลไทม์ข้ามอุปกรณ์ (Real-time Sync)
 *
 * วิธีตั้งค่าถาวรสำหรับ GitHub Repository ของคุณ:
 * 1. นำค่า firebaseConfig จาก Firebase Console มาวางแทนที่ใน DEFAULT_FIREBASE_CONFIG
 * 2. หรือเปิดเว็บแล้วกดปุ่ม "ตั้งค่า Firebase" เพื่อกรอกค่าผ่านหน้าจอได้ทันที
 * ============================================================================
 */

(function (global) {
  'use strict';

  const CONFIG_STORAGE_KEY = 'omr_firebase_custom_config_v1';
  const WORKSPACE_ROOT = 'omr_workspaces';

  // ใส่ค่า Firebase Config ของคุณที่นี่ (หากเว้นว่าง ระบบจะทำงานด้วย LocalStorage และให้กรอกผ่านหน้าเว็บได้)
  const DEFAULT_FIREBASE_CONFIG = {
  apiKey: "AIzaSyB5AI5tLVipUMTXaOwseafIkLWw5LpUByU",
  authDomain: "th-academic-social-project.firebaseapp.com",
  projectId: "th-academic-social-project",
  storageBucket: "th-academic-social-project.firebasestorage.app",
  messagingSenderId: "379953962448",
  appId: "1:379953962448:web:1ba1e85053fdb89426edd5",
  };

  let db = null;
  let isConnected = false;
  let unsubscribers = [];

  function getStoredConfig() {
    try {
      const saved = localStorage.getItem(CONFIG_STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (parsed && parsed.apiKey && parsed.projectId) return parsed;
      }
    } catch (_) {
      // ignore
    }
    return DEFAULT_FIREBASE_CONFIG;
  }

  function hasValidConfig(cfg) {
    return Boolean(cfg && cfg.apiKey && cfg.projectId && !String(cfg.apiKey).includes('YOUR_'));
  }

  function saveCustomConfig(cfg) {
    localStorage.setItem(CONFIG_STORAGE_KEY, JSON.stringify(cfg));
  }

  function clearCustomConfig() {
    localStorage.removeItem(CONFIG_STORAGE_KEY);
  }

  /**
   * เริ่มต้นเชื่อมต่อ Firebase Firestore (ใช้ Firebase Compat SDK v10 ผ่าน CDN)
   */
  function initFirebase() {
    const cfg = getStoredConfig();
    if (!hasValidConfig(cfg)) {
      isConnected = false;
      db = null;
      return { connected: false, mode: 'local', reason: 'ยังไม่ได้ตั้งค่า Firebase Config' };
    }

    if (typeof global.firebase === 'undefined') {
      isConnected = false;
      db = null;
      return { connected: false, mode: 'local', reason: 'ไม่สามารถโหลด Firebase SDK จาก CDN ได้' };
    }

    try {
      if (global.firebase.apps && global.firebase.apps.length > 0) {
        // ตรวจสอบว่าใช้ projectId เดิมหรือไม่
        const existing = global.firebase.apps[0];
        if (existing.options && existing.options.projectId !== cfg.projectId) {
          existing.delete().catch(() => {});
          global.firebase.initializeApp(cfg);
        }
      } else {
        global.firebase.initializeApp(cfg);
      }

      db = global.firebase.firestore();
      isConnected = true;
      return { connected: true, mode: 'firestore', projectId: cfg.projectId };
    } catch (err) {
      console.error('Firebase init error:', err);
      isConnected = false;
      db = null;
      return { connected: false, mode: 'local', reason: err.message };
    }
  }

  function getCollectionRef(workspaceId, colName) {
    if (!db || !isConnected) return null;
    return db.collection(WORKSPACE_ROOT).doc(workspaceId).collection(colName);
  }

  /**
   * สมัครรับข้อมูลแบบเรียลไทม์ (onSnapshot) สำหรับ exams, students และ results
   * เมื่อเครื่องใดเครื่องหนึ่งบันทึกคะแนนหรือสร้างข้อสอบ เครื่องอื่นจะอัปเดตทันที
   */
  function subscribeWorkspace(workspaceId, handlers = {}) {
    unsubscribeAll();
    if (!db || !isConnected) return false;

    const collections = [
      { name: 'exams', cb: handlers.onExams },
      { name: 'students', cb: handlers.onStudents },
      { name: 'results', cb: handlers.onResults }
    ];

    collections.forEach(({ name, cb }) => {
      const ref = getCollectionRef(workspaceId, name);
      if (!ref || !cb) return;
      const unsub = ref.onSnapshot(
        (snapshot) => {
          const items = [];
          snapshot.forEach((doc) => {
            items.push({ ...doc.data(), _docId: doc.id });
          });
          cb(items);
        },
        (err) => {
          console.error(`Firestore sync error (${name}):`, err);
          if (handlers.onError) handlers.onError(err);
        }
      );
      unsubscribers.push(unsub);
    });

    return true;
  }

  function unsubscribeAll() {
    unsubscribers.forEach((fn) => {
      try { fn(); } catch (_) {}
    });
    unsubscribers = [];
  }

  async function saveDoc(workspaceId, colName, docId, data) {
    const ref = getCollectionRef(workspaceId, colName);
    if (!ref) return false;
    // แปลงข้อมูลให้ปลอดภัยสำหรับ Firestore (ตัด undefined ออก)
    const clean = JSON.parse(JSON.stringify(data));
    await ref.doc(String(docId)).set(clean, { merge: true });
    return true;
  }

  async function deleteDoc(workspaceId, colName, docId) {
    const ref = getCollectionRef(workspaceId, colName);
    if (!ref) return false;
    await ref.doc(String(docId)).delete();
    return true;
  }

  async function batchSaveDocs(workspaceId, colName, items, idField) {
    const ref = getCollectionRef(workspaceId, colName);
    if (!ref || !db) return false;
    // Firestore batch จำกัด 500 รายการต่อรอบ
    for (let i = 0; i < items.length; i += 400) {
      const batch = db.batch();
      const slice = items.slice(i, i + 400);
      slice.forEach((item) => {
        const clean = JSON.parse(JSON.stringify(item));
        const docId = String(item[idField]);
        batch.set(ref.doc(docId), clean, { merge: true });
      });
      await batch.commit();
    }
    return true;
  }

  global.FirebaseSync = {
    getStoredConfig,
    hasValidConfig,
    saveCustomConfig,
    clearCustomConfig,
    initFirebase,
    subscribeWorkspace,
    unsubscribeAll,
    saveDoc,
    deleteDoc,
    batchSaveDocs,
    isConnected: () => isConnected
  };
})(typeof window !== 'undefined' ? window : globalThis);
