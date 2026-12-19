/**
 * ============================================================================
 * js/app.js
 * ระบบหลักของ Online OMR Exam Grader (Firebase Firestore Real-time Sync)
 * - Login / Session (SA62026 / SA62026) + Firebase Config Modal
 * - 6 เมนูหลัก: Dashboard, Exams & Keys, Sheet Designer, Scanner, Students, Analytics
 * - รองรับเฉลยถูกหลายข้อ (Multi-Correct), ข้อฟรี (Free), PDF โครงการสังคมวิชาการ,
 *   พิมพ์ติดกัน (ABCD...), นำเข้ารายชื่อ CSV/Excel/Paste และส่งออก Excel/CSV/Print PDF
 * ============================================================================
 */

(function (global) {
  'use strict';

  const AUTH_USER = 'SA62026';
  const AUTH_PASS = 'SA62026';
  const SESSION_KEY = 'omr_grader_session_v1';
  const LOCAL_CACHE_KEY = 'omr_grader_local_cache_v1';

  const THAI_PUA_MAP = {
    '\uF700': '\u0E10', '\uF701': '\u0E34', '\uF702': '\u0E35', '\uF703': '\u0E36',
    '\uF704': '\u0E37', '\uF705': '\u0E48', '\uF706': '\u0E49', '\uF707': '\u0E4A',
    '\uF708': '\u0E4B', '\uF709': '\u0E4C', '\uF70A': '\u0E48', '\uF70B': '\u0E49',
    '\uF70C': '\u0E4A', '\uF70D': '\u0E4B', '\uF70E': '\u0E4C', '\uF70F': '\u0E0D',
    '\uF710': '\u0E31', '\uF711': '\u0E4D', '\uF712': '\u0E47', '\uF713': '\u0E48',
    '\uF714': '\u0E49', '\uF715': '\u0E4A', '\uF716': '\u0E4B', '\uF717': '\u0E4C',
    '\uF718': '\u0E38', '\uF719': '\u0E39', '\uF71A': '\u0E3A'
  };

  function normalizeThaiPDFText(raw) {
    let text = String(raw || '');
    text = text.replace(/[\uF700-\uF71A]/g, (ch) => THAI_PUA_MAP[ch] || ch);
    text = text.replace(/\u0E4D\u0E32/g, '\u0E33');
    return text.replace(/\r\n/g, '\n');
  }

  function choiceCharToIndex(ch, maxChoices = 5) {
    const map = {
      'ก': 0, 'ข': 1, 'ค': 2, 'ง': 3, 'จ': 4,
      'A': 0, 'B': 1, 'C': 2, 'D': 3, 'E': 4,
      'a': 0, 'b': 1, 'c': 2, 'd': 3, 'e': 4
    };
    const idx = map[String(ch || '').trim()];
    return idx !== undefined && idx < maxChoices ? idx : null;
  }

  /**
   * Smart Answer Key Import:
   * 1. รูปแบบไฟล์ PDF โครงการสังคมวิชาการ (`ข้อที่ N. [EXM-...] ... ตัวชี้วัด: ... | เฉลย: ข`)
   * 2. รูปแบบลำดับข้อ (`1. ก 2. ข`, `1A 2B 3C`, `1-ง`)
   * 3. รูปแบบพิมพ์ติดกันไม่มีเลขข้อ (`ABCDABCD...` หรือ `กขคงกขคง...`)
   */
  function parseSmartAnswerKey(rawText, maxChoices = 4) {
    const text = normalizeThaiPDFText(rawText).trim();
    const answers = {};
    const meta = {};
    const skipped = [];

    // 1. รูปแบบข้อสอบโครงการสังคมวิชาการ
    const examBlockRegex = /ข้อที่\s*(\d+)\s*\.?\s*(?:\[(EXM-[A-Z0-9]+)\])?[\s\S]*?(?=ข้อที่\s*\d+\s*\.?|$)/g;
    let blockMatch;
    let structuredCount = 0;

    while ((blockMatch = examBlockRegex.exec(text)) !== null) {
      const qNum = parseInt(blockMatch[1], 10);
      const code = blockMatch[2] || '';
      const block = blockMatch[0];
      if (!qNum || qNum > 200) continue;

      const stdMatch = block.match(/ตัวชี้วัด[ \t]*:[ \t]*([^|\n]+)/);
      const ansMatch = block.match(/เฉลย[ \t]*:[ \t]*([กขคงจA-Ea-e])(?![ก-ฮA-Za-z])/);
      if (ansMatch) {
        const idx = choiceCharToIndex(ansMatch[1], maxChoices);
        if (idx !== null) {
          answers[qNum] = [idx];
          meta[qNum] = { code, standard: stdMatch ? stdMatch[1].trim() : '' };
          structuredCount++;
        }
      } else if (/อัตนัย|พื้นที่สำหรับเขียนคำตอบ|เฉลย[ \t]*:[ \t]*$/m.test(block)) {
        skipped.push(qNum);
      }
    }
    if (structuredCount > 0) return { answers, meta, skipped, mode: 'structured' };

    // 2. รูปแบบมีเลขข้อนำหน้า (`1. ก`, `1A`, `1) B`, `1-C`)
    const numberedRegex = /(?:ข้อ(?:ที่)?\s*)?(\d{1,3})\s*(?:[\.\)\-\:\s]|ตอบ\s*)*([กขคงจA-Ea-e])(?![ก-ฮA-Za-z])/g;
    let m;
    let numberedCount = 0;
    while ((m = numberedRegex.exec(text)) !== null) {
      const qNum = parseInt(m[1], 10);
      const idx = choiceCharToIndex(m[2], maxChoices);
      if (qNum >= 1 && qNum <= 100 && idx !== null) {
        answers[qNum] = [idx];
        numberedCount++;
      }
    }
    if (numberedCount > 0) return { answers, meta, skipped, mode: 'numbered' };

    // 3. รูปแบบพิมพ์ติดกันไม่มีเลขข้อ (เช่น "ABCDABCD..." หรือ "กขคงกขคง")
    const compact = text.replace(/[\s,;|/]+/g, '');
    if (/^[กขคงจA-Ea-e]{2,100}$/.test(compact)) {
      for (let i = 0; i < compact.length; i++) {
        const idx = choiceCharToIndex(compact[i], maxChoices);
        if (idx !== null) answers[i + 1] = [idx];
      }
      return { answers, meta, skipped, mode: 'continuous' };
    }

    return { answers, meta, skipped, mode: 'none' };
  }

  // ==========================================================================
  // State & Local Cache + Firestore Persistence
  // ==========================================================================
  function createDefaultData() {
    return {
      exams: [
        {
          id: 'SOC-2569-01',
          title: 'แบบทดสอบโครงการสังคมวิชาการ (ชุดตัวอย่าง 20 ข้อ)',
          subject: 'สังคมศึกษา ศาสนา และวัฒนธรรม',
          gradeLevel: 'มัธยมศึกษาตอนต้น',
          totalQuestions: 20,
          choicesPerQuestion: 4,
          choiceStyle: 'TH',
          idDigits: 5,
          scorePerItem: 1,
          questionWeights: {},
          answerKey: {
            1: [1], 2: [0], 3: [1], 4: [0], 5: [3], 6: [1], 7: [2], 8: [3], 9: [0], 10: [1],
            11: [3], 12: [3], 13: [1], 14: [3], 15: [2], 16: [0], 17: [3], 18: [3], 19: [0], 20: [2]
          },
          questionMeta: {
            1: { standard: 'มาตรฐาน 1.1 (ความจำ)' },
            2: { standard: 'มาตรฐาน 1.1 (ความเข้าใจ)' }
          },
          createdAt: new Date().toISOString()
        }
      ],
      students: [
        { studentId: '00001', studentName: 'เด็กชายกิตติพงศ์ ใจดี', seatNo: '1', classroom: 'ม.3/1' },
        { studentId: '00002', studentName: 'เด็กหญิงปวีณา รักเรียน', seatNo: '2', classroom: 'ม.3/1' }
      ],
      results: []
    };
  }

  let state = loadLocalCache();
  let activeExamId = state.exams[0] ? state.exams[0].id : null;
  let activeTab = 'dashboard';
  let editingExamId = null;
  let draftAnswerKey = {}; // qNum -> number[] | 'FREE'
  let draftWeights = {};
  let draftMeta = {};
  let pendingScanResult = null;
  let histChart = null;
  let dashChart = null;

  function loadLocalCache() {
    try {
      const raw = localStorage.getItem(LOCAL_CACHE_KEY);
      if (!raw) return createDefaultData();
      const parsed = JSON.parse(raw);
      return {
        exams: Array.isArray(parsed.exams) && parsed.exams.length ? parsed.exams : createDefaultData().exams,
        students: Array.isArray(parsed.students) ? parsed.students : [],
        results: Array.isArray(parsed.results) ? parsed.results : []
      };
    } catch (_) {
      return createDefaultData();
    }
  }

  function saveLocalCache() {
    try {
      localStorage.setItem(LOCAL_CACHE_KEY, JSON.stringify(state));
    } catch (e) {
      console.warn('Local cache save warning:', e);
    }
  }

  function getWorkspaceId() {
    return localStorage.getItem(SESSION_KEY) || AUTH_USER;
  }

  function getActiveExam() {
    return state.exams.find((e) => e.id === activeExamId) || state.exams[0] || null;
  }

  function lookupStudentById(sid) {
    if (!sid) return null;
    const clean = String(sid).trim();
    const unpadded = clean.replace(/^0+/, '');
    return state.students.find((s) => {
      const target = String(s.studentId || '').trim();
      return target === clean || (unpadded && target.replace(/^0+/, '') === unpadded);
    }) || null;
  }

  function escapeHtml(str) {
    return String(str || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function notify(icon, title, text = '') {
    if (typeof global.Swal !== 'undefined') {
      global.Swal.fire({
        icon, title, text,
        confirmButtonColor: '#991b1b',
        timer: icon === 'success' ? 2000 : undefined,
        showConfirmButton: icon !== 'success'
      });
    } else {
      alert(title + (text ? '\n' + text : ''));
    }
  }

  // ==========================================================================
  // 1. Authentication (SA62026 / SA62026) & Firebase Sync Connection
  // ==========================================================================
  function checkSession() {
    const user = localStorage.getItem(SESSION_KEY);
    const loginView = document.getElementById('loginView');
    const appShell = document.getElementById('appShell');

    if (user === AUTH_USER) {
      loginView.classList.add('hidden');
      appShell.classList.remove('hidden');
      document.getElementById('loggedInUserBadge').textContent = user;
      connectCloudSync();
      syncAllExamDropdowns();
      switchTab(activeTab);
    } else {
      loginView.classList.remove('hidden');
      appShell.classList.add('hidden');
    }
  }

  function handleLoginSubmit(e) {
    e.preventDefault();
    const u = document.getElementById('loginUsername').value.trim();
    const p = document.getElementById('loginPassword').value.trim();
    if (u === AUTH_USER && p === AUTH_PASS) {
      localStorage.setItem(SESSION_KEY, AUTH_USER);
      checkSession();
      notify('success', 'เข้าสู่ระบบสำเร็จ', `ยินดีต้อนรับบัญชี ${AUTH_USER}`);
    } else {
      notify('error', 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง', 'กรุณาใช้บัญชีหลัก Username: SA62026 / Password: SA62026');
    }
  }

  function logout() {
    if (global.OMREngine && global.OMREngine.isCameraActive()) stopScannerCameraUI();
    if (global.FirebaseSync) global.FirebaseSync.unsubscribeAll();
    localStorage.removeItem(SESSION_KEY);
    checkSession();
  }

  function updateSyncStatusBadge(status) {
    const el = document.getElementById('cloudSyncBadge');
    if (!el) return;
    if (status.connected) {
      el.textContent = `Firebase Sync: ออนไลน์ (${status.projectId})`;
      el.className = 'text-xs font-semibold px-2.5 py-1 rounded-full bg-green-100 text-green-800 border border-green-300';
    } else {
      el.textContent = 'โหมดออฟไลน์ (LocalStorage) • กดตั้งค่า Firebase';
      el.className = 'text-xs font-semibold px-2.5 py-1 rounded-full bg-amber-100 text-amber-900 border border-amber-300';
    }
  }

  function connectCloudSync() {
    if (!global.FirebaseSync) return;
    const status = global.FirebaseSync.initFirebase();
    updateSyncStatusBadge(status);

    if (status.connected) {
      const ws = getWorkspaceId();
      global.FirebaseSync.subscribeWorkspace(ws, {
        onExams: (items) => {
          if (items.length > 0) {
            state.exams = items.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
            if (!state.exams.some((e) => e.id === activeExamId)) activeExamId = state.exams[0].id;
            saveLocalCache();
            syncAllExamDropdowns();
            refreshCurrentTab();
          } else {
            // อัปโหลดชุดตัวอย่างขึ้น Firestore ครั้งแรก
            global.FirebaseSync.batchSaveDocs(ws, 'exams', state.exams, 'id').catch(console.error);
          }
        },
        onStudents: (items) => {
          state.students = items.sort((a, b) => String(a.studentId || '').localeCompare(String(b.studentId || '')));
          saveLocalCache();
          if (activeTab === 'students' || activeTab === 'dashboard') refreshCurrentTab();
        },
        onResults: (items) => {
          state.results = items.sort((a, b) => String(b.scannedAt || '').localeCompare(String(a.scannedAt || '')));
          saveLocalCache();
          if (activeTab === 'analytics' || activeTab === 'dashboard') refreshCurrentTab();
        },
        onError: (err) => {
          notify('warning', 'ซิงก์ Firebase ขัดข้อง', `ตรวจสอบ Firestore Rules ใน Firebase Console (${err.message})`);
        }
      });
    }
  }

  function openFirebaseModal() {
    const cfg = global.FirebaseSync.getStoredConfig();
    document.getElementById('fbApiKey').value = cfg.apiKey || '';
    document.getElementById('fbAuthDomain').value = cfg.authDomain || '';
    document.getElementById('fbProjectId').value = cfg.projectId || '';
    document.getElementById('fbStorageBucket').value = cfg.storageBucket || '';
    document.getElementById('fbMessagingSenderId').value = cfg.messagingSenderId || '';
    document.getElementById('fbAppId').value = cfg.appId || '';
    document.getElementById('firebaseModal').classList.remove('hidden');
  }

  function closeFirebaseModal() {
    document.getElementById('firebaseModal').classList.add('hidden');
  }

  function saveFirebaseModalConfig(e) {
    e.preventDefault();
    const cfg = {
      apiKey: document.getElementById('fbApiKey').value.trim(),
      authDomain: document.getElementById('fbAuthDomain').value.trim(),
      projectId: document.getElementById('fbProjectId').value.trim(),
      storageBucket: document.getElementById('fbStorageBucket').value.trim(),
      messagingSenderId: document.getElementById('fbMessagingSenderId').value.trim(),
      appId: document.getElementById('fbAppId').value.trim()
    };
    if (!cfg.apiKey || !cfg.projectId) {
      notify('warning', 'กรุณากรอก apiKey และ projectId เป็นอย่างน้อย');
      return;
    }
    global.FirebaseSync.saveCustomConfig(cfg);
    closeFirebaseModal();
    connectCloudSync();
    notify('success', 'บันทึกค่า Firebase แล้ว!', 'ระบบเริ่มซิงก์ข้อมูลกับ Firebase Firestore แบบเรียลไทม์');
  }

  // ==========================================================================
  // 2. Navigation (6 Menus)
  // ==========================================================================
  function switchTab(tab) {
    activeTab = tab;
    if (tab !== 'scanner' && global.OMREngine && global.OMREngine.isCameraActive()) {
      stopScannerCameraUI();
    }
    document.querySelectorAll('.tab-section').forEach((s) => s.classList.toggle('hidden', s.id !== `tab-${tab}`));
    document.querySelectorAll('[data-tab]').forEach((b) => b.classList.toggle('active', b.getAttribute('data-tab') === tab));
    refreshCurrentTab();
  }

  function refreshCurrentTab() {
    if (activeTab === 'dashboard') renderDashboard();
    else if (activeTab === 'exams') renderExamList();
    else if (activeTab === 'sheet') renderSheetTab();
    else if (activeTab === 'scanner') renderScannerTab();
    else if (activeTab === 'students') renderStudentTable();
    else if (activeTab === 'analytics') renderAnalyticsTab();
  }

  function syncAllExamDropdowns() {
    ['sheetExamSelect', 'scannerExamSelect', 'analyticsExamSelect'].forEach((id) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.innerHTML = state.exams
        .map((ex) => `<option value="${ex.id}" ${ex.id === activeExamId ? 'selected' : ''}>${escapeHtml(ex.title)} (${ex.totalQuestions} ข้อ)</option>`)
        .join('');
    });
  }

  function setActiveExam(id) {
    activeExamId = id;
    syncAllExamDropdowns();
    refreshCurrentTab();
  }

  // ==========================================================================
  // 3. Menu 1: Dashboard
  // ==========================================================================
  function renderDashboard() {
    document.getElementById('dashTotalExams').textContent = state.exams.length;
    document.getElementById('dashTotalStudents').textContent = state.students.length;
    document.getElementById('dashTotalScans').textContent = state.results.length;

    const avgPct = state.results.length
      ? Math.round((state.results.reduce((a, r) => a + (Number(r.percentage) || 0), 0) / state.results.length) * 10) / 10
      : 0;
    document.getElementById('dashAvgPercent').textContent = `${avgPct}%`;

    const recentBody = document.getElementById('dashRecentScans');
    const recent = state.results.slice(0, 6);
    recentBody.innerHTML = recent.length
      ? recent.map((r) => {
          const ex = state.exams.find((e) => e.id === r.examId);
          return `
            <tr class="border-b border-slate-100 text-xs">
              <td class="py-2 px-2 font-mono font-bold">${escapeHtml(r.studentId)}</td>
              <td class="py-2 px-2">${escapeHtml(r.studentName)}</td>
              <td class="py-2 px-2 text-slate-500">${escapeHtml(ex ? ex.title.slice(0, 28) : r.examId)}</td>
              <td class="py-2 px-2 text-right font-bold text-red-800">${r.score}/${r.maxScore} (${r.percentage}%)</td>
            </tr>`;
        }).join('')
      : `<tr><td colspan="4" class="text-center py-6 text-slate-400 text-xs">ยังไม่มีประวัติการสแกนข้อสอบ</td></tr>`;

    // กราฟจำนวนการตรวจแยกตามชุดข้อสอบ
    const canvas = document.getElementById('dashExamBarCanvas');
    if (canvas && typeof global.Chart !== 'undefined') {
      if (dashChart) dashChart.destroy();
      const labels = state.exams.slice(0, 6).map((e) => e.title.slice(0, 18));
      const counts = state.exams.slice(0, 6).map((e) => state.results.filter((r) => r.examId === e.id).length);
      dashChart = new global.Chart(canvas.getContext('2d'), {
        type: 'bar',
        data: { labels, datasets: [{ label: 'จำนวนกระดาษที่ตรวจแล้ว', data: counts, backgroundColor: '#991b1b', borderRadius: 6 }] },
        options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } }, scales: { y: { beginAtZero: true, ticks: { stepSize: 1 } } } }
      });
    }
  }

  // ==========================================================================
  // 4. Menu 2: Exams & Smart Answer Key (Multi-Correct + Free Item + PDF/Regex)
  // ==========================================================================
  function resetExamEditor() {
    editingExamId = null;
    draftAnswerKey = {};
    draftWeights = {};
    draftMeta = {};
    document.getElementById('examEditorHeading').textContent = 'สร้างชุดข้อสอบใหม่';
    document.getElementById('examTitleInput').value = '';
    document.getElementById('examSubjectInput').value = 'สังคมศึกษา ศาสนา และวัฒนธรรม';
    document.getElementById('examGradeInput').value = 'มัธยมศึกษาตอนต้น';
    document.getElementById('examTotalQInput').value = '40';
    document.getElementById('examChoicesInput').value = '4';
    document.getElementById('examChoiceStyleInput').value = 'TH';
    document.getElementById('examIdDigitsInput').value = '5';
    document.getElementById('examScorePerItemInput').value = '1';
    document.getElementById('smartKeyTextarea').value = '';
    renderAnswerKeyGrid();
  }

  function loadExamToEditor(id) {
    const ex = state.exams.find((e) => e.id === id);
    if (!ex) return;
    editingExamId = ex.id;
    draftAnswerKey = {};
    Object.entries(ex.answerKey || {}).forEach(([k, v]) => {
      draftAnswerKey[k] = v === 'FREE' ? 'FREE' : (Array.isArray(v) ? [...v] : [Number(v)]);
    });
    draftWeights = { ...(ex.questionWeights || {}) };
    draftMeta = { ...(ex.questionMeta || {}) };

    document.getElementById('examEditorHeading').textContent = `แก้ไขชุดข้อสอบ (${ex.id})`;
    document.getElementById('examTitleInput').value = ex.title || '';
    document.getElementById('examSubjectInput').value = ex.subject || '';
    document.getElementById('examGradeInput').value = ex.gradeLevel || '';
    document.getElementById('examTotalQInput').value = String(ex.totalQuestions || 40);
    document.getElementById('examChoicesInput').value = String(ex.choicesPerQuestion || 4);
    document.getElementById('examChoiceStyleInput').value = ex.choiceStyle || 'TH';
    document.getElementById('examIdDigitsInput').value = String(ex.idDigits || 5);
    document.getElementById('examScorePerItemInput').value = String(ex.scorePerItem || 1);
    renderAnswerKeyGrid();
    document.getElementById('examEditorCard').scrollIntoView({ behavior: 'smooth' });
  }

  function renderAnswerKeyGrid() {
    const grid = document.getElementById('answerKeyGrid');
    if (!grid) return;
    const totalQ = Math.max(1, Math.min(100, parseInt(document.getElementById('examTotalQInput').value, 10) || 40));
    const numChoices = parseInt(document.getElementById('examChoicesInput').value, 10) === 5 ? 5 : 4;
    const style = document.getElementById('examChoiceStyleInput').value === 'EN' ? 'EN' : 'TH';
    const defW = parseFloat(document.getElementById('examScorePerItemInput').value) || 1;
    const labels = global.SheetGenerator.CHOICE_LABELS[style].slice(0, numChoices);

    let html = '';
    for (let q = 1; q <= totalQ; q++) {
      const val = draftAnswerKey[q];
      const isFree = val === 'FREE';
      const arr = Array.isArray(val) ? val : [];
      const w = draftWeights[q] !== undefined ? draftWeights[q] : defW;

      const btns = labels.map((lbl, idx) => `
        <button type="button" class="key-choice-btn ${!isFree && arr.includes(idx) ? 'selected' : ''}"
          onclick="OMRApp.toggleDraftAnswer(${q}, ${idx})">${lbl}</button>
      `).join('');

      html += `
        <div class="flex items-center justify-between gap-1.5 p-2 rounded-lg border border-slate-200 bg-slate-50/70">
          <div class="flex items-center gap-1.5">
            <span class="w-6 text-right font-heading font-bold text-xs text-slate-700">${q}.</span>
            <div class="flex items-center gap-1">${btns}</div>
          </div>
          <div class="flex items-center gap-1">
            <button type="button" class="key-free-btn ${isFree ? 'active' : ''}" title="ให้คะแนนฟรีทุกคน" onclick="OMRApp.toggleFreeItem(${q})">ฟรี</button>
            <input type="number" min="0.5" max="100" step="0.5" value="${w}" title="คะแนนข้อ ${q}"
              onchange="OMRApp.setDraftWeight(${q}, this.value)"
              class="w-12 text-center text-xs py-1 rounded border border-slate-300 bg-white"/>
          </div>
        </div>`;
    }
    grid.innerHTML = html;
    const filled = Object.keys(draftAnswerKey).filter((k) => Number(k) <= totalQ && (draftAnswerKey[k] === 'FREE' || (Array.isArray(draftAnswerKey[k]) && draftAnswerKey[k].length > 0))).length;
    document.getElementById('answerKeyCountBadge').textContent = `ตั้งเฉลยแล้ว ${filled} / ${totalQ} ข้อ`;
  }

  // กดซ้ำเพื่อเพิ่ม/ลบคำตอบถูกหลายข้อได้ในข้อเดียว
  function toggleDraftAnswer(qNum, choiceIdx) {
    let curr = draftAnswerKey[qNum];
    if (!Array.isArray(curr)) curr = [];
    if (curr.includes(choiceIdx)) {
      curr = curr.filter((x) => x !== choiceIdx);
    } else {
      curr = [...curr, choiceIdx].sort((a, b) => a - b);
    }
    draftAnswerKey[qNum] = curr;
    renderAnswerKeyGrid();
  }

  function toggleFreeItem(qNum) {
    draftAnswerKey[qNum] = draftAnswerKey[qNum] === 'FREE' ? [] : 'FREE';
    renderAnswerKeyGrid();
  }

  function setDraftWeight(qNum, val) {
    const n = parseFloat(val);
    if (!isNaN(n) && n > 0) draftWeights[qNum] = n;
  }

  function applySmartKeyImport() {
    const raw = document.getElementById('smartKeyTextarea').value;
    if (!raw.trim()) return notify('warning', 'กรุณาวางข้อความเฉลยก่อน');
    const numChoices = parseInt(document.getElementById('examChoicesInput').value, 10) === 5 ? 5 : 4;
    const parsed = parseSmartAnswerKey(raw, numChoices);
    const keys = Object.keys(parsed.answers).map(Number);
    if (keys.length === 0) {
      return notify('error', 'ไม่พบรูปแบบเฉลย', 'รองรับ 1. ก 2. ข, 1A 2B 3C, ABCD... หรือข้อความจากไฟล์เฉลย PDF');
    }
    const maxQ = Math.min(100, Math.max(...keys));
    document.getElementById('examTotalQInput').value = String(maxQ);
    draftAnswerKey = { ...draftAnswerKey, ...parsed.answers };
    draftMeta = { ...draftMeta, ...parsed.meta };
    renderAnswerKeyGrid();
    const skipTxt = parsed.skipped.length ? ` (ข้ามข้ออัตนัยข้อ ${parsed.skipped.join(', ')})` : '';
    notify('success', `นำเข้าเฉลยสำเร็จ ${keys.length} ข้อ!`, `พร้อมตั้งค่าจำนวนข้อเป็น ${maxQ} ข้อ${skipTxt}`);
  }

  async function handleExamPDFImport(file) {
    if (!file || typeof global.pdfjsLib === 'undefined') return;
    try {
      const pdf = await global.pdfjsLib.getDocument({ data: await file.arrayBuffer() }).promise;
      let fullText = '';
      for (let i = 1; i <= pdf.numPages; i++) {
        const page = await pdf.getPage(i);
        const content = await page.getTextContent();
        fullText += content.items.map((it) => it.str).join(' ') + '\n';
      }
      const numChoices = parseInt(document.getElementById('examChoicesInput').value, 10) === 5 ? 5 : 4;
      const parsed = parseSmartAnswerKey(fullText, numChoices);
      const keys = Object.keys(parsed.answers).map(Number);
      if (keys.length === 0) return notify('warning', 'ไม่พบเฉลยในไฟล์ PDF นี้');
      const maxQ = Math.min(100, Math.max(...keys));
      document.getElementById('examTotalQInput').value = String(maxQ);
      if (!document.getElementById('examTitleInput').value.trim()) {
        document.getElementById('examTitleInput').value = file.name.replace(/\.pdf$/i, '');
      }
      draftAnswerKey = { ...parsed.answers };
      draftMeta = { ...parsed.meta };
      renderAnswerKeyGrid();
      const skipTxt = parsed.skipped.length ? ` และข้ามข้ออัตนัยข้อ ${parsed.skipped.join(', ')}` : '';
      notify('success', `อ่าน PDF เฉลยสำเร็จ ${keys.length} ข้อ!`, `ปรับเป็น ${maxQ} ข้ออัตโนมัติ${skipTxt}`);
    } catch (err) {
      notify('error', 'อ่านไฟล์ PDF ไม่สำเร็จ', err.message);
    }
  }

  async function saveExamFromEditor(e) {
    e.preventDefault();
    const title = document.getElementById('examTitleInput').value.trim();
    if (!title) return notify('warning', 'กรุณาระบุชื่อชุดข้อสอบ');

    const totalQuestions = Math.max(1, Math.min(100, parseInt(document.getElementById('examTotalQInput').value, 10) || 40));
    const choicesPerQuestion = parseInt(document.getElementById('examChoicesInput').value, 10) === 5 ? 5 : 4;
    const choiceStyle = document.getElementById('examChoiceStyleInput').value === 'EN' ? 'EN' : 'TH';
    const idDigits = Math.max(2, Math.min(6, parseInt(document.getElementById('examIdDigitsInput').value, 10) || 5));
    const scorePerItem = parseFloat(document.getElementById('examScorePerItemInput').value) || 1;

    const cleanKey = {};
    for (let q = 1; q <= totalQuestions; q++) {
      if (draftAnswerKey[q] === 'FREE') cleanKey[q] = 'FREE';
      else if (Array.isArray(draftAnswerKey[q]) && draftAnswerKey[q].length > 0) {
        cleanKey[q] = draftAnswerKey[q].filter((c) => c < choicesPerQuestion);
      }
    }

    const examObj = {
      id: editingExamId || `EXM-${Date.now().toString(36).toUpperCase().slice(-6)}`,
      title,
      subject: document.getElementById('examSubjectInput').value.trim(),
      gradeLevel: document.getElementById('examGradeInput').value.trim(),
      totalQuestions, choicesPerQuestion, choiceStyle, idDigits, scorePerItem,
      questionWeights: { ...draftWeights },
      answerKey: cleanKey,
      questionMeta: { ...draftMeta },
      createdAt: new Date().toISOString()
    };

    const idx = state.exams.findIndex((ex) => ex.id === examObj.id);
    if (idx >= 0) state.exams[idx] = examObj;
    else state.exams.unshift(examObj);
    activeExamId = examObj.id;
    saveLocalCache();

    if (global.FirebaseSync && global.FirebaseSync.isConnected()) {
      await global.FirebaseSync.saveDoc(getWorkspaceId(), 'exams', examObj.id, examObj);
    }

    syncAllExamDropdowns();
    renderExamList();
    notify('success', 'บันทึกชุดข้อสอบเรียบร้อยแล้ว!', global.FirebaseSync.isConnected() ? 'ซิงก์ขึ้น Firebase แล้ว' : 'บันทึกในเครื่องแล้ว');
  }

  async function deleteExam(id) {
    if (state.exams.length <= 1) return notify('warning', 'ต้องมีชุดข้อสอบอย่างน้อย 1 ชุด');
    const ok = typeof global.Swal !== 'undefined'
      ? (await global.Swal.fire({ icon: 'warning', title: 'ลบชุดข้อสอบนี้?', showCancelButton: true, confirmButtonColor: '#b91c1c', confirmButtonText: 'ลบเลย', cancelButtonText: 'ยกเลิก' })).isConfirmed
      : confirm('ลบชุดข้อสอบนี้?');
    if (!ok) return;

    state.exams = state.exams.filter((e) => e.id !== id);
    if (activeExamId === id) activeExamId = state.exams[0].id;
    saveLocalCache();
    if (global.FirebaseSync && global.FirebaseSync.isConnected()) {
      await global.FirebaseSync.deleteDoc(getWorkspaceId(), 'exams', id);
    }
    syncAllExamDropdowns();
    renderExamList();
  }

  function renderExamList() {
    const el = document.getElementById('examListContainer');
    if (!el) return;
    el.innerHTML = state.exams.map((ex) => {
      const scanCnt = state.results.filter((r) => r.examId === ex.id).length;
      return `
        <div class="p-3.5 rounded-xl border ${ex.id === activeExamId ? 'border-red-700 bg-red-50/40' : 'border-slate-200 bg-white'} space-y-2">
          <div class="flex items-center justify-between gap-2">
            <span class="px-2 py-0.5 text-[11px] font-bold rounded bg-red-800 text-amber-200">${escapeHtml(ex.id)}</span>
            <span class="text-xs text-slate-500">ตรวจแล้ว ${scanCnt} คน</span>
          </div>
          <div class="font-heading font-semibold text-sm text-slate-900">${escapeHtml(ex.title)}</div>
          <div class="text-xs text-slate-500">${escapeHtml(ex.subject)} • ${ex.totalQuestions} ข้อ (${ex.choicesPerQuestion} ตัวเลือก • รหัส ${ex.idDigits || 5} หลัก)</div>
          <div class="flex flex-wrap gap-1.5 pt-1">
            <button type="button" class="btn-secondary text-xs py-1 px-2.5" onclick="OMRApp.loadExamToEditor('${ex.id}')">แก้ไขเฉลย</button>
            <button type="button" class="btn-gold text-xs py-1 px-2.5" onclick="OMRApp.setActiveExam('${ex.id}');OMRApp.switchTab('sheet')">กระดาษคำตอบ</button>
            <button type="button" class="btn-primary text-xs py-1 px-2.5" onclick="OMRApp.setActiveExam('${ex.id}');OMRApp.switchTab('scanner')">สแกนตรวจ</button>
            <button type="button" class="text-xs px-2 py-1 rounded text-red-700 border border-red-200 hover:bg-red-50" onclick="OMRApp.deleteExam('${ex.id}')">ลบ</button>
          </div>
        </div>`;
    }).join('');
  }

  // ==========================================================================
  // 5. Menu 3: Answer Sheet Designer
  // ==========================================================================
  function renderSheetTab() {
    syncAllExamDropdowns();
    const exam = getActiveExam();
    const container = document.getElementById('sheetPreviewContainer');
    if (!exam || !container) return;
    global.SheetGenerator.renderAnswerSheet(container, exam, {
      paperSize: document.getElementById('sheetPaperSizeSelect').value || 'A4',
      orgName: document.getElementById('sheetOrgNameInput').value || 'ฝ่ายวิชาการและการวัดประเมินผล โครงการสังคมวิชาการ',
      examDate: document.getElementById('sheetDateInput').value || '',
      showQR: document.getElementById('sheetShowQRCheckbox').checked,
      idDigits: exam.idDigits || 5
    });
  }

  // ==========================================================================
  // 6. Menu 4: OMR Scanner (Live Camera + Batch Upload + Manual Override)
  // ==========================================================================
  function renderScannerTab() {
    syncAllExamDropdowns();
    const exam = getActiveExam();
    if (exam) {
      document.getElementById('scannerActiveExamInfo').textContent = `${exam.title} • ${exam.totalQuestions} ข้อ (${exam.choicesPerQuestion} ตัวเลือก • รหัส ${exam.idDigits || 5} หลัก)`;
    }
    const badge = document.getElementById('cvEngineBadge');
    const ready = global.OMREngine.checkOpenCVReady();
    badge.textContent = ready ? 'OpenCV.js พร้อมใช้งาน' : 'Canvas CV พร้อมใช้งาน (กำลังโหลด OpenCV.js...)';
    badge.className = ready
      ? 'text-xs font-semibold px-2.5 py-1 rounded-full bg-green-100 text-green-800'
      : 'text-xs font-semibold px-2.5 py-1 rounded-full bg-amber-100 text-amber-800';
  }

  async function startScannerCameraUI() {
    const videoEl = document.getElementById('cameraVideo');
    const overlayCanvas = document.getElementById('liveOverlayCanvas');
    const statusPill = document.getElementById('scannerStatusPill');
    try {
      await global.OMREngine.startLiveCamera(videoEl, overlayCanvas, {
        getAdaptiveOffset: () => parseInt(document.getElementById('adaptiveOffsetSlider').value, 10) || 12,
        isAutoScanEnabled: () => document.getElementById('autoScanCheckbox').checked,
        onStatus: (st) => {
          statusPill.textContent = st.text;
          statusPill.classList.toggle('locked', st.locked);
          statusPill.classList.remove('hidden');
        },
        onAutoCapture: (vid) => captureAndGradeFromVideo(vid)
      });
      document.getElementById('cameraPlaceholder').classList.add('hidden');
      document.getElementById('btnStartCamera').classList.add('hidden');
      document.getElementById('btnCaptureNow').classList.remove('hidden');
      document.getElementById('btnStopCamera').classList.remove('hidden');
    } catch (err) {
      if (typeof global.Swal !== 'undefined') {
        const res = await global.Swal.fire({
          icon: 'error',
          title: err.code === 'PERMISSION_DENIED' ? 'ไม่ได้รับสิทธิ์ใช้งานกล้อง' : 'ไม่สามารถเปิดกล้องได้',
          text: err.message,
          showCancelButton: true,
          confirmButtonColor: '#991b1b',
          confirmButtonText: 'สลับไปอัปโหลดรูปภาพแทน',
          cancelButtonText: 'ปิด'
        });
        if (res.isConfirmed) document.getElementById('batchPhotoInput').click();
      } else {
        alert(err.message);
      }
    }
  }

  function stopScannerCameraUI() {
    global.OMREngine.stopLiveCamera(document.getElementById('cameraVideo'), document.getElementById('liveOverlayCanvas'));
    document.getElementById('cameraPlaceholder').classList.remove('hidden');
    document.getElementById('scannerStatusPill').classList.add('hidden');
    document.getElementById('btnStartCamera').classList.remove('hidden');
    document.getElementById('btnCaptureNow').classList.add('hidden');
    document.getElementById('btnStopCamera').classList.add('hidden');
  }

  function getScanOptions() {
    return {
      fillThreshold: (parseInt(document.getElementById('fillThresholdSlider').value, 10) || 36) / 100,
      adaptiveOffset: parseInt(document.getElementById('adaptiveOffsetSlider').value, 10) || 12,
      paperSize: document.getElementById('scannerPaperSizeSelect').value || 'A4'
    };
  }

  function captureAndGradeFromVideo(vid) {
    const exam = getActiveExam();
    if (!exam) return;
    try {
      const res = global.OMREngine.gradeImageSource(vid || document.getElementById('cameraVideo'), exam, getScanOptions());
      showPendingScanResult(res, exam);
    } catch (err) {
      notify('warning', 'ยังไม่สามารถอ่านกระดาษคำตอบได้', err.message);
    }
  }

  async function handleBatchPhotoUpload(fileList) {
    const exam = getActiveExam();
    if (!exam || !fileList || !fileList.length) return;
    const files = Array.from(fileList);

    if (files.length === 1) {
      try {
        const img = await loadImageFile(files[0]);
        showPendingScanResult(global.OMREngine.gradeImageSource(img, exam, getScanOptions()), exam);
      } catch (err) {
        notify('error', `ตรวจภาพ "${files[0].name}" ไม่สำเร็จ`, err.message);
      }
      return;
    }

    let okCount = 0;
    const failed = [];
    const newRecords = [];
    let lastRes = null;

    for (const file of files) {
      try {
        const img = await loadImageFile(file);
        const res = global.OMREngine.gradeImageSource(img, exam, getScanOptions());
        const stu = lookupStudentById(res.studentId);
        const rec = {
          scanId: `SCN-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
          examId: exam.id,
          studentId: res.studentId || file.name.replace(/\.[^.]+$/, ''),
          studentName: stu ? stu.studentName : `นักเรียน (${res.studentId || file.name})`,
          classroom: stu ? stu.classroom : '',
          score: res.score, maxScore: res.maxScore, percentage: res.percentage,
          correctCount: res.correctCount, wrongCount: res.wrongCount,
          blankCount: res.blankCount, multiCount: res.multiCount,
          answers: res.answers,
          scannedAt: new Date().toISOString()
        };
        state.results.unshift(rec);
        newRecords.push(rec);
        lastRes = res;
        okCount++;
      } catch (err) {
        failed.push(`${file.name}: ${err.message}`);
      }
    }

    saveLocalCache();
    if (global.FirebaseSync && global.FirebaseSync.isConnected() && newRecords.length) {
      await global.FirebaseSync.batchSaveDocs(getWorkspaceId(), 'results', newRecords, 'scanId');
    }
    if (lastRes) showPendingScanResult(lastRes, exam);
    notify(failed.length ? 'warning' : 'success', `ตรวจแบบกลุ่มเสร็จสิ้น ${okCount}/${files.length} รูป`, failed.length ? failed.slice(0, 3).join('\n') : 'ซิงก์ผลคะแนนทั้งหมดเรียบร้อย');
  }

  function loadImageFile(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('ไม่สามารถเปิดไฟล์ภาพได้')); };
      img.src = url;
    });
  }

  function showPendingScanResult(res, exam) {
    pendingScanResult = { ...res, examId: exam.id };
    document.getElementById('scanResultPanel').classList.remove('hidden');
    document.getElementById('gradedPreviewImg').src = res.gradedImageDataUrl;
    document.getElementById('scanScoreDisplay').textContent = `${res.score} / ${res.maxScore}`;
    document.getElementById('scanPercentDisplay').textContent = `${res.percentage}%`;
    document.getElementById('scanBreakdownDisplay').textContent = `ถูก ${res.correctCount} • ผิด ${res.wrongCount} • ว่าง/ซ้ำ ${res.blankCount + res.multiCount} (${res.engineUsed})`;

    const stu = lookupStudentById(res.studentId);
    document.getElementById('overrideStudentId').value = res.studentId || '';
    document.getElementById('overrideStudentName').value = stu ? stu.studentName : '';
    document.getElementById('overrideClassroom').value = stu ? (stu.classroom || '') : '';
    renderManualOverrideGrid(exam, pendingScanResult);
    document.getElementById('scanResultPanel').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  function renderManualOverrideGrid(exam, res) {
    const grid = document.getElementById('manualOverrideGrid');
    const labels = global.SheetGenerator.CHOICE_LABELS[exam.choiceStyle || 'TH'].slice(0, exam.choicesPerQuestion);
    let html = '';
    for (let q = 1; q <= exam.totalQuestions; q++) {
      const stuAns = res.answers[q];
      const ev = global.OMREngine.evaluateAnswer(exam, q, stuAns, false);
      const cls = ev.status === 'correct' ? 'bg-green-100 text-green-800 border-green-300'
        : ev.status === 'wrong' ? 'bg-red-100 text-red-800 border-red-300'
        : 'bg-amber-100 text-amber-900 border-amber-300';
      const opts = [`<option value="">ว่าง</option>`].concat(
        labels.map((l, idx) => `<option value="${idx}" ${stuAns === idx ? 'selected' : ''}>${l}</option>`)
      ).join('');
      html += `<div class="flex items-center justify-between gap-1 px-2 py-1 rounded border text-xs ${cls}">
        <span class="font-bold">${q}.</span>
        <select onchange="OMRApp.overrideAnswer(${q}, this.value)" class="bg-white border border-slate-300 rounded px-1 py-0.5 text-slate-900 font-semibold">${opts}</select>
      </div>`;
    }
    grid.innerHTML = html;
  }

  function overrideAnswer(qNum, val) {
    if (!pendingScanResult) return;
    const exam = state.exams.find((e) => e.id === pendingScanResult.examId) || getActiveExam();
    pendingScanResult.answers[qNum] = val === '' ? null : parseInt(val, 10);

    let score = 0, maxScore = 0, correct = 0, wrong = 0, blank = 0;
    for (let q = 1; q <= exam.totalQuestions; q++) {
      const ev = global.OMREngine.evaluateAnswer(exam, q, pendingScanResult.answers[q], false);
      maxScore += ev.weight; score += ev.earned;
      if (ev.status === 'correct') correct++;
      else if (ev.status === 'wrong') wrong++;
      else blank++;
    }
    pendingScanResult.score = Math.round(score * 100) / 100;
    pendingScanResult.maxScore = Math.round(maxScore * 100) / 100;
    pendingScanResult.percentage = maxScore > 0 ? Math.round((score / maxScore) * 10000) / 100 : 0;
    pendingScanResult.correctCount = correct; pendingScanResult.wrongCount = wrong; pendingScanResult.blankCount = blank; pendingScanResult.multiCount = 0;

    document.getElementById('scanScoreDisplay').textContent = `${pendingScanResult.score} / ${pendingScanResult.maxScore}`;
    document.getElementById('scanPercentDisplay').textContent = `${pendingScanResult.percentage}%`;
    document.getElementById('scanBreakdownDisplay').textContent = `ถูก ${correct} • ผิด ${wrong} • ว่าง ${blank} (แก้ไขด้วยมือ)`;
    renderManualOverrideGrid(exam, pendingScanResult);
  }

  async function savePendingScanResult() {
    if (!pendingScanResult) return;
    const sid = document.getElementById('overrideStudentId').value.trim() || 'ไม่ระบุ';
    const rec = {
      scanId: `SCN-${Date.now().toString(36)}`,
      examId: pendingScanResult.examId,
      studentId: sid,
      studentName: document.getElementById('overrideStudentName').value.trim() || `นักเรียน (${sid})`,
      classroom: document.getElementById('overrideClassroom').value.trim(),
      score: pendingScanResult.score, maxScore: pendingScanResult.maxScore, percentage: pendingScanResult.percentage,
      correctCount: pendingScanResult.correctCount, wrongCount: pendingScanResult.wrongCount,
      blankCount: pendingScanResult.blankCount, multiCount: pendingScanResult.multiCount,
      answers: { ...pendingScanResult.answers },
      scannedAt: new Date().toISOString()
    };

    state.results.unshift(rec);
    saveLocalCache();
    if (global.FirebaseSync && global.FirebaseSync.isConnected()) {
      await global.FirebaseSync.saveDoc(getWorkspaceId(), 'results', rec.scanId, rec);
    }

    pendingScanResult = null;
    document.getElementById('scanResultPanel').classList.add('hidden');
    notify('success', 'บันทึกคะแนนเรียบร้อย!', `${rec.studentName}: ${rec.score}/${rec.maxScore} คะแนน`);
  }

  // ==========================================================================
  // 7. Menu 5: Student Management (Add / CSV / Paste from Excel)
  // ==========================================================================
  function renderStudentTable() {
    const tbody = document.getElementById('studentsTableBody');
    document.getElementById('studentCountBadge').textContent = `${state.students.length} คน`;
    if (!state.students.length) {
      tbody.innerHTML = `<tr><td colspan="5" class="text-center py-6 text-slate-400">ยังไม่มีรายชื่อนักเรียน</td></tr>`;
      return;
    }
    tbody.innerHTML = state.students.map((s) => `
      <tr class="border-b border-slate-100 hover:bg-slate-50 text-sm">
        <td class="py-2 px-3 font-mono font-bold text-red-900">${escapeHtml(s.studentId)}</td>
        <td class="py-2 px-3 font-medium">${escapeHtml(s.studentName)}</td>
        <td class="py-2 px-3 text-slate-600">${escapeHtml(s.seatNo || '-')}</td>
        <td class="py-2 px-3 text-slate-600">${escapeHtml(s.classroom || '-')}</td>
        <td class="py-2 px-3 text-right">
          <button type="button" class="text-xs text-red-600 hover:underline" onclick="OMRApp.deleteStudent('${escapeHtml(s.studentId)}')">ลบ</button>
        </td>
      </tr>`).join('');
  }

  async function addSingleStudent(e) {
    e.preventDefault();
    const stu = {
      studentId: document.getElementById('stuIdInput').value.trim(),
      studentName: document.getElementById('stuNameInput').value.trim(),
      seatNo: document.getElementById('stuSeatInput').value.trim(),
      classroom: document.getElementById('stuClassInput').value.trim()
    };
    if (!stu.studentId || !stu.studentName) return notify('warning', 'กรุณากรอกรหัสนักเรียนและชื่อ-นามสกุล');

    const idx = state.students.findIndex((s) => s.studentId === stu.studentId);
    if (idx >= 0) state.students[idx] = stu;
    else state.students.push(stu);
    saveLocalCache();
    if (global.FirebaseSync && global.FirebaseSync.isConnected()) {
      await global.FirebaseSync.saveDoc(getWorkspaceId(), 'students', stu.studentId, stu);
    }
    e.target.reset();
    renderStudentTable();
    notify('success', 'บันทึกข้อมูลนักเรียนแล้ว');
  }

  async function importStudentsFromText() {
    const raw = document.getElementById('pasteStudentsTextarea').value.trim();
    if (!raw) return notify('warning', 'กรุณาวางรายชื่อจาก Excel หรือ CSV ก่อน');
    const lines = raw.split(/\r?\n/).filter((l) => l.trim());
    const added = [];
    lines.forEach((line) => {
      const cols = line.includes('\t') ? line.split('\t') : line.split(',');
      const sid = (cols[0] || '').trim();
      const sname = (cols[1] || '').trim();
      if (!sid || !sname || /รหัส|student/i.test(sid)) return;
      added.push({
        studentId: sid,
        studentName: sname,
        seatNo: (cols[2] || '').trim(),
        classroom: (cols[3] || '').trim()
      });
    });
    if (!added.length) return notify('warning', 'ไม่พบข้อมูลที่นำเข้าได้', 'รูปแบบแต่ละบรรทัด: รหัสนักเรียน, ชื่อ-นามสกุล, เลขที่, ห้อง');

    added.forEach((stu) => {
      const idx = state.students.findIndex((s) => s.studentId === stu.studentId);
      if (idx >= 0) state.students[idx] = stu;
      else state.students.push(stu);
    });
    saveLocalCache();
    if (global.FirebaseSync && global.FirebaseSync.isConnected()) {
      await global.FirebaseSync.batchSaveDocs(getWorkspaceId(), 'students', added, 'studentId');
    }
    document.getElementById('pasteStudentsTextarea').value = '';
    renderStudentTable();
    notify('success', `นำเข้ารายชื่อนักเรียน ${added.length} คนสำเร็จ!`);
  }

  async function importStudentsFromFile(file) {
    if (!file || typeof global.XLSX === 'undefined') return;
    try {
      const wb = global.XLSX.read(await file.arrayBuffer(), { type: 'array' });
      const rows = global.XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { defval: '' });
      const added = [];
      rows.forEach((r) => {
        const keys = Object.keys(r);
        const sid = String(r[keys.find((k) => /รหัส|id/i.test(k)) || keys[0]] || '').trim();
        const sname = String(r[keys.find((k) => /ชื่อ|name/i.test(k)) || keys[1]] || '').trim();
        const seat = String(r[keys.find((k) => /เลขที่|seat|no/i.test(k)) || keys[2]] || '').trim();
        const room = String(r[keys.find((k) => /ห้อง|ชั้น|class/i.test(k)) || keys[3]] || '').trim();
        if (sid && sname) added.push({ studentId: sid, studentName: sname, seatNo: seat, classroom: room });
      });
      if (!added.length) return notify('warning', 'ไม่พบรายชื่อในไฟล์');
      added.forEach((stu) => {
        const idx = state.students.findIndex((s) => s.studentId === stu.studentId);
        if (idx >= 0) state.students[idx] = stu;
        else state.students.push(stu);
      });
      saveLocalCache();
      if (global.FirebaseSync && global.FirebaseSync.isConnected()) {
        await global.FirebaseSync.batchSaveDocs(getWorkspaceId(), 'students', added, 'studentId');
      }
      renderStudentTable();
      notify('success', `นำเข้ารายชื่อจากไฟล์สำเร็จ ${added.length} คน!`);
    } catch (err) {
      notify('error', 'อ่านไฟล์รายชื่อไม่สำเร็จ', err.message);
    }
  }

  async function deleteStudent(sid) {
    state.students = state.students.filter((s) => s.studentId !== sid);
    saveLocalCache();
    if (global.FirebaseSync && global.FirebaseSync.isConnected()) {
      await global.FirebaseSync.deleteDoc(getWorkspaceId(), 'students', sid);
    }
    renderStudentTable();
  }

  // ==========================================================================
  // 8. Menu 6: Results & Analytics + Export Excel / CSV / Print PDF Report
  // ==========================================================================
  function computeAnalytics(exam, results) {
    const n = results.length;
    let maxPossible = 0;
    for (let q = 1; q <= exam.totalQuestions; q++) {
      maxPossible += (exam.questionWeights && Number(exam.questionWeights[q])) || Number(exam.scorePerItem) || 1;
    }
    const scores = results.map((r) => Number(r.score) || 0);
    const mean = n ? scores.reduce((a, b) => a + b, 0) / n : 0;
    const sd = n ? Math.sqrt(scores.reduce((a, s) => a + Math.pow(s - mean, 2), 0) / n) : 0;
    const max = n ? Math.max(...scores) : 0;
    const min = n ? Math.min(...scores) : 0;

    const labels = global.SheetGenerator.CHOICE_LABELS[exam.choiceStyle || 'TH'].slice(0, exam.choicesPerQuestion);
    const items = [];
    for (let q = 1; q <= exam.totalQuestions; q++) {
      const counts = new Array(exam.choicesPerQuestion).fill(0);
      let correct = 0, blank = 0;
      results.forEach((r) => {
        const ans = r.answers ? r.answers[q] : null;
        if (ans === null || ans === undefined || ans < 0 || ans >= exam.choicesPerQuestion) blank++;
        else counts[ans]++;
        if (global.OMREngine.evaluateAnswer(exam, q, ans, false).status === 'correct') correct++;
      });
      const rawKey = exam.answerKey ? exam.answerKey[q] : null;
      const keyLabel = rawKey === 'FREE' ? 'ฟรี'
        : Array.isArray(rawKey) ? rawKey.map((i) => labels[i] || '').join('/') : (labels[rawKey] || '-');
      items.push({
        qNum: q, keyLabel, counts, blank, correct,
        p: n ? Math.round((correct / n) * 100) / 100 : 0,
        standard: (exam.questionMeta && exam.questionMeta[q] && exam.questionMeta[q].standard) || ''
      });
    }

    const sortedByP = [...items].sort((a, b) => b.p - a.p);
    return {
      n, maxPossible,
      mean: Math.round(mean * 100) / 100,
      sd: Math.round(sd * 100) / 100,
      max, min, items, labels,
      easiest: n ? sortedByP[0] : null,
      hardest: n ? sortedByP[sortedByP.length - 1] : null
    };
  }

  function renderAnalyticsTab() {
    syncAllExamDropdowns();
    const exam = getActiveExam();
    if (!exam) return;
    const results = state.results.filter((r) => r.examId === exam.id);
    const an = computeAnalytics(exam, results);

    document.getElementById('anMean').textContent = `${an.mean} / ${an.maxPossible}`;
    document.getElementById('anSD').textContent = an.sd;
    document.getElementById('anMaxMin').textContent = `${an.max} / ${an.min}`;
    document.getElementById('anHighlight').textContent = an.easiest
      ? `ถูกมากสุด: ข้อ ${an.easiest.qNum} (${Math.round(an.easiest.p * 100)}%) • ผิดมากสุด: ข้อ ${an.hardest.qNum} (${Math.round((1 - an.hardest.p) * 100)}%)`
      : 'ยังไม่มีข้อมูลการตรวจ';

    // ตารางผลคะแนนนักเรียน
    const tbody = document.getElementById('analyticsResultsBody');
    tbody.innerHTML = results.length
      ? results.map((r, i) => `
          <tr class="border-b border-slate-100 text-sm">
            <td class="py-2 px-3 text-slate-500">${i + 1}</td>
            <td class="py-2 px-3 font-mono font-bold">${escapeHtml(r.studentId)}</td>
            <td class="py-2 px-3 font-medium">${escapeHtml(r.studentName)}</td>
            <td class="py-2 px-3 text-slate-600">${escapeHtml(r.classroom || '-')}</td>
            <td class="py-2 px-3 text-right font-bold text-red-800">${r.score}/${r.maxScore}</td>
            <td class="py-2 px-3 text-right">${r.percentage}%</td>
            <td class="py-2 px-3 text-right no-print">
              <button type="button" class="text-xs text-red-600 hover:underline" onclick="OMRApp.deleteResult('${r.scanId}')">ลบ</button>
            </td>
          </tr>`).join('')
      : `<tr><td colspan="7" class="text-center py-6 text-slate-400">ยังไม่มีผลการตรวจสำหรับชุดข้อสอบนี้</td></tr>`;

    // ตารางวิเคราะห์รายข้อ
    document.getElementById('itemAnalysisHead').innerHTML = `
      <tr class="bg-red-900 text-white text-xs">
        <th class="py-2 px-2">ข้อ</th><th class="py-2 px-2">เฉลย</th><th class="py-2 px-2">ตอบถูก (%)</th>
        ${an.labels.map((l) => `<th class="py-2 px-2">เลือก ${l}</th>`).join('')}
        <th class="py-2 px-2 text-left">ตัวชี้วัด</th>
      </tr>`;
    document.getElementById('itemAnalysisBody').innerHTML = an.items.map((it) => `
      <tr class="border-b border-slate-100 text-xs text-center">
        <td class="py-1.5 px-2 font-bold">${it.qNum}</td>
        <td class="py-1.5 px-2 font-bold text-red-800">${it.keyLabel}</td>
        <td class="py-1.5 px-2 font-semibold">${Math.round(it.p * 100)}% (p=${it.p.toFixed(2)})</td>
        ${it.counts.map((c) => `<td class="py-1.5 px-2">${c}</td>`).join('')}
        <td class="py-1.5 px-2 text-left text-slate-500">${escapeHtml(it.standard || '-')}</td>
      </tr>`).join('');

    // กราฟ Histogram
    const canvas = document.getElementById('analyticsHistCanvas');
    if (canvas && typeof global.Chart !== 'undefined') {
      if (histChart) histChart.destroy();
      const bins = ['0-20%', '21-40%', '41-60%', '61-80%', '81-100%'];
      const data = [0, 0, 0, 0, 0];
      results.forEach((r) => {
        const p = Number(r.percentage) || 0;
        if (p <= 20) data[0]++; else if (p <= 40) data[1]++; else if (p <= 60) data[2]++; else if (p <= 80) data[3]++; else data[4]++;
      });
      histChart = new global.Chart(canvas.getContext('2d'), {
        type: 'bar',
        data: { labels: bins, datasets: [{ label: 'จำนวนนักเรียน', data, backgroundColor: ['#dc2626', '#ea580c', '#d97706', '#eab308', '#16a34a'], borderRadius: 6 }] },
        options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } }, scales: { y: { beginAtZero: true, ticks: { stepSize: 1 } } } }
      });
    }
  }

  async function deleteResult(scanId) {
    state.results = state.results.filter((r) => r.scanId !== scanId);
    saveLocalCache();
    if (global.FirebaseSync && global.FirebaseSync.isConnected()) {
      await global.FirebaseSync.deleteDoc(getWorkspaceId(), 'results', scanId);
    }
    renderAnalyticsTab();
  }

  function exportExcel() {
    const exam = getActiveExam();
    if (!exam || typeof global.XLSX === 'undefined') return;
    const results = state.results.filter((r) => r.examId === exam.id);
    const an = computeAnalytics(exam, results);

    const s1 = results.map((r, i) => ({
      'ลำดับ': i + 1, 'รหัสนักเรียน': r.studentId, 'ชื่อ-นามสกุล': r.studentName, 'ห้อง': r.classroom || '-',
      'คะแนน': r.score, 'เต็ม': r.maxScore, 'ร้อยละ': r.percentage, 'ถูก': r.correctCount, 'ผิด': r.wrongCount
    }));
    const s2 = an.items.map((it) => {
      const row = { 'ข้อ': it.qNum, 'เฉลย': it.keyLabel, 'ค่าความยากง่าย (p)': it.p, 'ตัวชี้วัด': it.standard || '-' };
      an.labels.forEach((l, i) => { row[`เลือก ${l}`] = it.counts[i]; });
      return row;
    });

    const wb = global.XLSX.utils.book_new();
    global.XLSX.utils.book_append_sheet(wb, global.XLSX.utils.json_to_sheet(s1.length ? s1 : [{ 'หมายเหตุ': 'ไม่มีข้อมูล' }]), 'คะแนนนักเรียน');
    global.XLSX.utils.book_append_sheet(wb, global.XLSX.utils.json_to_sheet(s2), 'วิเคราะห์รายข้อ');
    global.XLSX.writeFile(wb, `OMR_Report_${exam.id}.xlsx`);
  }

  function exportCSV() {
    const exam = getActiveExam();
    if (!exam) return;
    const results = state.results.filter((r) => r.examId === exam.id);
    const lines = ['"ลำดับ","รหัสนักเรียน","ชื่อ-นามสกุล","ห้อง","คะแนน","เต็ม","ร้อยละ"'];
    results.forEach((r, i) => lines.push(`"${i + 1}","${r.studentId}","${r.studentName}","${r.classroom || ''}","${r.score}","${r.maxScore}","${r.percentage}"`));
    const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `OMR_Scores_${exam.id}.csv`;
    a.click();
  }

  function printSummaryReport() {
    document.body.classList.remove('printing-sheet');
    document.body.classList.add('printing-report');
    window.print();
    setTimeout(() => document.body.classList.remove('printing-report'), 500);
  }

  // ==========================================================================
  // 9. Init
  // ==========================================================================
  function init() {
    if (typeof global.pdfjsLib !== 'undefined') {
      global.pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
    }

    document.getElementById('loginForm').addEventListener('submit', handleLoginSubmit);
    document.getElementById('firebaseConfigForm').addEventListener('submit', saveFirebaseModalConfig);
    document.getElementById('examEditorForm').addEventListener('submit', saveExamFromEditor);
    document.getElementById('singleStudentForm').addEventListener('submit', addSingleStudent);

    document.querySelectorAll('[data-tab]').forEach((b) => b.addEventListener('click', () => switchTab(b.getAttribute('data-tab'))));
    ['sheetExamSelect', 'scannerExamSelect', 'analyticsExamSelect'].forEach((id) => {
      document.getElementById(id).addEventListener('change', (e) => setActiveExam(e.target.value));
    });
    ['examTotalQInput', 'examChoicesInput', 'examChoiceStyleInput', 'examScorePerItemInput'].forEach((id) => {
      document.getElementById(id).addEventListener('change', renderAnswerKeyGrid);
    });
    ['sheetPaperSizeSelect', 'sheetOrgNameInput', 'sheetDateInput', 'sheetShowQRCheckbox'].forEach((id) => {
      document.getElementById(id).addEventListener('change', renderSheetTab);
    });

    document.getElementById('examPdfFileInput').addEventListener('change', (e) => { if (e.target.files[0]) handleExamPDFImport(e.target.files[0]); e.target.value = ''; });
    document.getElementById('batchPhotoInput').addEventListener('change', (e) => { if (e.target.files.length) handleBatchPhotoUpload(e.target.files); e.target.value = ''; });
    document.getElementById('studentFileInput').addEventListener('change', (e) => { if (e.target.files[0]) importStudentsFromFile(e.target.files[0]); e.target.value = ''; });

    document.getElementById('fillThresholdSlider').addEventListener('input', (e) => { document.getElementById('fillThresholdVal').textContent = `${e.target.value}%`; });
    document.getElementById('adaptiveOffsetSlider').addEventListener('input', (e) => { document.getElementById('adaptiveOffsetVal').textContent = e.target.value; });
    document.getElementById('overrideStudentId').addEventListener('input', (e) => {
      const stu = lookupStudentById(e.target.value);
      if (stu) {
        document.getElementById('overrideStudentName').value = stu.studentName;
        document.getElementById('overrideClassroom').value = stu.classroom || '';
      }
    });

    resetExamEditor();
    checkSession();
  }

  document.addEventListener('DOMContentLoaded', init);

  global.OMRApp = {
    parseSmartAnswerKey, switchTab, setActiveExam, logout, openFirebaseModal, closeFirebaseModal,
    resetExamEditor, loadExamToEditor, toggleDraftAnswer, toggleFreeItem, setDraftWeight, applySmartKeyImport, deleteExam,
    startScannerCameraUI, stopScannerCameraUI, captureAndGradeFromVideo, overrideAnswer, savePendingScanResult,
    importStudentsFromText, deleteStudent, deleteResult, exportExcel, exportCSV, printSummaryReport
  };
})(typeof window !== 'undefined' ? window : globalThis);
