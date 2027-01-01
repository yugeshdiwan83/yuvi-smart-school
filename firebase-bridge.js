/**
 * ============================================================================
 * SMART SCHOOL - FIREBASE FIRESTORE BRIDGE (firebase-bridge.js)
 * ============================================================================
 * यह फ़ाइल आपके पुराने ऐप के सभी API कॉल्स (Cloudflare Worker / Apps Script)
 * को बिना डिज़ाइन बदले सीधे Firebase Firestore से 1 सेकंड से भी कम में चलाती है।
 * AI प्रश्न निर्माण और PDF अपलोड सुरक्षित रूप से पुराने बैकएंड पर ही जाते हैं।
 */
(function () {
  "use strict";

  const FALLBACK_URL = window.SMART_SCHOOL_FALLBACK_API || "https://smart-school-api.yugeshdiwan83.workers.dev";
  const ADMIN_PIN = String(window.SMART_SCHOOL_ADMIN_PIN || "13200300011");
  const RESET_CODES = window.SMART_SCHOOL_RESET_CODES || { teacher: "teacher0123", student: "student0123" };
  const DEFAULT_TEACHER_IDS = window.SMART_SCHOOL_DEFAULT_TEACHER_IDS || [];

  const PASSTHROUGH_ACTIONS = new Set([
    "generateStatelessMCQs",
    "extractBookQuestionsFromImage"
  ]);

  const DOCS_10_LIST = [
    "अंकसूची", "टीसी (TC)", "आधार कार्ड", "जाति प्रमाणपत्र", "निवास प्रमाणपत्र",
    "आय प्रमाणपत्र", "बैंक पासबुक", "पासपोर्ट साइज फ़ोटो", "जन्म प्रमाणपत्र", "राशन कार्ड"
  ];
  const DOCS_9_LIST = DOCS_10_LIST.filter(d => d !== "टीसी (TC)");

  const STUDENT_DEFAULT_HEADERS = [
    "Roll Number", "Registration No", "Student Name", "Father Name", "Mother Name",
    "Class", "Date of Birth", "CAT", "Gender", "Adm. No", "Adm. Date",
    "APAAR", "MOBILE", "AADHAAR", "Name As per AADHAAR", "Academic", "Progression Status"
  ];

  // =========================================================================
  // 1. FIREBASE INITIALIZATION
  // =========================================================================
  let db = null;
  let firebaseReady = false;

  function initFirebase() {
    if (firebaseReady && db) return db;
    const cfg = window.SMART_SCHOOL_FIREBASE_CONFIG;
    if (!cfg || !cfg.apiKey || cfg.apiKey === "YOUR_FIREBASE_API_KEY" || !cfg.projectId || cfg.projectId === "YOUR_PROJECT_ID") {
      console.warn("[FirebaseBridge] firebase-config.js में अभी Firebase Config सेट नहीं है। पुराना बैकएंड इस्तेमाल होगा।");
      return null;
    }
    if (typeof firebase === "undefined" || !firebase.firestore) {
      console.warn("[FirebaseBridge] Firebase SDK लोड नहीं हुआ।");
      return null;
    }
    if (!firebase.apps.length) {
      firebase.initializeApp(cfg);
    }
    db = firebase.firestore();
    try {
      db.enablePersistence({ synchronizeTabs: true }).catch(() => {});
    } catch (e) {}
    firebaseReady = true;
    window.SMART_SCHOOL_DB = db;
    return db;
  }

  // =========================================================================
  // 2. COMMON HELPERS
  // =========================================================================
  function normalize(v) {
    return String(v == null ? "" : v).trim();
  }

  function classDigits(v) {
    const raw = normalize(v).toLowerCase();
    const m = raw.match(/\d+/);
    if (m) return String(Number(m[0]));
    const roman = { ix: "9", x: "10", xi: "11", xii: "12" };
    return roman[raw] || "";
  }

  function normalizeClassForSheet(clsRaw) {
    const d = classDigits(clsRaw);
    if (["9", "10", "11", "12"].includes(d)) return d + " th";
    return normalize(clsRaw) || "9 th";
  }

  function getCurrentAcademicSession() {
    const now = new Date();
    const y = now.getFullYear();
    const m = now.getMonth();
    const startYear = m >= 3 ? y : y - 1;
    return startYear + "-" + String(startYear + 1).slice(-2);
  }

  function safeDocKey(str) {
    return normalize(str).replace(/[\/\\.#$\[\]\s]+/g, "_").replace(/_+/g, "_").replace(/^_|_$/g, "") || "default";
  }

  function formatNowIN() {
    const d = new Date();
    const pad = n => String(n).padStart(2, "0");
    return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  }

  function makeSalt() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID().replace(/-/g, "");
    return Math.random().toString(36).slice(2) + Date.now().toString(36);
  }

  async function hashPassword(password, salt) {
    const text = String(salt) + String(password);
    if (window.crypto && crypto.subtle) {
      const data = new TextEncoder().encode(text);
      const hashBuf = await crypto.subtle.digest("SHA-256", data);
      return Array.from(new Uint8Array(hashBuf)).map(b => b.toString(16).padStart(2, "0")).join("");
    }
    // Fallback simple SHA-like hash if crypto.subtle unavailable on insecure context
    let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
    for (let i = 0; i < text.length; i++) {
      const ch = text.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761);
      h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    return (h1 >>> 0).toString(16).padStart(8, "0") + (h2 >>> 0).toString(16).padStart(8, "0");
  }

  function phoneticNormalize(str) {
    return String(str || "").toLowerCase()
      .replace(/sh/g, "s").replace(/ph/g, "f").replace(/kh/g, "k").replace(/gh/g, "g")
      .replace(/ch/g, "c").replace(/jh/g, "j").replace(/th/g, "t").replace(/dh/g, "d")
      .replace(/bh/g, "b").replace(/aa/g, "a").replace(/ee/g, "i").replace(/oo/g, "u")
      .replace(/w/g, "v").replace(/y/g, "i").replace(/z/g, "j")
      .replace(/(.)\1+/g, "$1").trim();
  }

  function getEditDistance(a, b) {
    if (!a.length) return b.length;
    if (!b.length) return a.length;
    const m = [];
    for (let i = 0; i <= b.length; i++) m[i] = [i];
    for (let j = 0; j <= a.length; j++) m[0][j] = j;
    for (let i = 1; i <= b.length; i++) {
      for (let j = 1; j <= a.length; j++) {
        m[i][j] = b[i - 1] === a[j - 1]
          ? m[i - 1][j - 1]
          : Math.min(m[i - 1][j - 1] + 1, m[i][j - 1] + 1, m[i - 1][j] + 1);
      }
    }
    return m[b.length][a.length];
  }

  function normalizeQuestionText(txt) {
    return String(txt || "").toLowerCase()
      .replace(/[।.,?!:;'"()\[\]\-–—]/g, "")
      .replace(/\s+/g, " ").trim();
  }

  function getField(row, names) {
    if (!row || typeof row !== "object") return "";
    const keys = Object.keys(row);
    for (const target of names) {
      if (row[target] !== undefined) return normalize(row[target]);
      const low = target.toLowerCase();
      const hit = keys.find(k => k.trim().toLowerCase() === low);
      if (hit) return normalize(row[hit]);
    }
    return "";
  }

  // =========================================================================
  // 3. FIRESTORE DATA ACCESS HELPERS
  // =========================================================================
  async function getDocData(collection, docId, defaultVal = {}) {
    const snap = await db.collection(collection).doc(docId).get();
    return snap.exists ? snap.data() : defaultVal;
  }

  async function setDocData(collection, docId, data, merge = false) {
    await db.collection(collection).doc(docId).set(data, { merge });
  }

  function normalizeRowsList(d, fallbackHeaders) {
    const hdrs = Array.isArray(d.headers) && d.headers.length ? d.headers : fallbackHeaders;
    const raw = Array.isArray(d.rows) ? d.rows
      : (Array.isArray(d.students) ? d.students
      : (Array.isArray(d.teachers) ? d.teachers : []));
    const rows = raw.map(item => {
      if (Array.isArray(item)) {
        const obj = {};
        hdrs.forEach((h, i) => { obj[h] = item[i] != null ? String(item[i]) : ""; });
        return obj;
      }
      return item && typeof item === "object" ? item : {};
    });
    return { headers: hdrs, rows };
  }

  async function getAllStudents(filterClass = "") {
    const cls = classDigits(filterClass);
    const classesToLoad = cls && ["9", "10", "11", "12"].includes(cls) ? [cls] : ["9", "10", "11", "12"];
    const snaps = await Promise.all(classesToLoad.map(c => db.collection("student_rosters").doc("class_" + c).get()));
    let headers = STUDENT_DEFAULT_HEADERS.slice();
    const rows = [];
    for (const snap of snaps) {
      if (!snap.exists) continue;
      const d = snap.data() || {};
      const parsed = normalizeRowsList(d, STUDENT_DEFAULT_HEADERS);
      if (parsed.headers.length > headers.length) headers = parsed.headers;
      parsed.rows.forEach(r => rows.push(r));
    }
    return { headers, rows };
  }

  async function getAllowedTeacherIds() {
    const set = new Set(DEFAULT_TEACHER_IDS.map(normalize));
    try {
      const [cfgDoc, tDoc] = await Promise.all([
        getDocData("school_meta", "config", { teacherIds: [] }),
        getDocData("school_meta", "teachers", { rows: [], teacherIds: [] })
      ]);
      if (Array.isArray(cfgDoc.teacherIds)) cfgDoc.teacherIds.forEach(id => { if (normalize(id)) set.add(normalize(id)); });
      if (Array.isArray(tDoc.teacherIds)) tDoc.teacherIds.forEach(id => { if (normalize(id)) set.add(normalize(id)); });
      const parsed = normalizeRowsList(tDoc, []);
      parsed.rows.forEach(r => {
        const emp = getField(r, ["employee code", "Employee Code", "User ID", "Teacher ID"]);
        if (emp) set.add(emp);
      });
    } catch (e) {}
    return set;
  }

  async function getSessionInfo(sessionToken) {
    const token = normalize(sessionToken);
    if (!token) return null;
    try {
      const snap = await db.collection("school_sessions").doc(token).get();
      if (snap.exists) {
        const s = snap.data();
        if (!s.expiresAt || s.expiresAt > Date.now()) return s;
      }
    } catch (e) {}
    return null;
  }

  async function requireTeacher(sessionToken) {
    const sess = await getSessionInfo(sessionToken);
    const allowed = await getAllowedTeacherIds();
    if (!sess || sess.role !== "teacher" || !allowed.has(normalize(sess.identity))) {
      throw new Error("शिक्षक लॉगिन समाप्त है। दोबारा लॉगिन करें।");
    }
    return normalize(sess.identity);
  }

  async function verifyStudentSession(sessionToken) {
    const sess = await getSessionInfo(sessionToken);
    if (!sess || sess.role !== "student") {
      return { success: false, message: "विद्यार्थी लॉगिन समाप्त है। दोबारा लॉगिन करें।" };
    }
    const accDoc = await getDocData("school_data", "user_accounts", { rows: [] });
    const account = (accDoc.rows || []).find(a =>
      normalize(a.Role).toLowerCase() === "student" && normalize(a.Mobile) === normalize(sess.identity)
    );
    if (!account) return { success: false, message: "विद्यार्थी का खाता नहीं मिला।" };

    const { rows } = await getAllStudents();
    const sName = normalize(account["Full Name"]).toLowerCase();
    const fName = normalize(account["Father Name"]).toLowerCase();

    const matches = rows.filter(r =>
      getField(r, ["Student Name"]).toLowerCase() === sName &&
      getField(r, ["Father Name"]).toLowerCase() === fName
    );
    if (matches.length === 0) return { success: false, message: "विद्यार्थी का स्कूल रिकॉर्ड नहीं मिला।" };
    if (matches.length > 1) return { success: false, message: "एक से अधिक रिकॉर्ड मिले। कृपया स्कूल से संपर्क करें।" };

    const r = matches[0];
    return {
      success: true,
      student: {
        rollNumber: getField(r, ["Roll Number"]),
        registrationNo: getField(r, ["Registration No"]),
        admissionNo: getField(r, ["Adm. No", "Admission No"]),
        studentName: getField(r, ["Student Name"]),
        fatherName: getField(r, ["Father Name"]),
        motherName: getField(r, ["Mother Name"]),
        dob: getField(r, ["Date of Birth", "DOB"]),
        category: getField(r, ["CAT", "Category"]),
        className: getField(r, ["Class"]),
        stream: getField(r, ["Academic"])
      }
    };
  }

  // =========================================================================
  // 4. LOGIN ATTEMPT RATE LIMITING (5 attempts / 15 min)
  // =========================================================================
  const MAX_LOGIN_ATTEMPTS = 5;
  const BLOCK_MS = 15 * 60 * 1000;

  function getLoginFailKey(role, identity) {
    return "ss_fail_" + role + "_" + normalize(identity).toLowerCase();
  }
  function getLoginAttempts(role, identity) {
    try {
      const raw = JSON.parse(localStorage.getItem(getLoginFailKey(role, identity)) || "null");
      if (!raw || Date.now() > raw.until) return 0;
      return raw.count || 0;
    } catch (e) { return 0; }
  }
  function recordFailedLogin(role, identity) {
    const count = getLoginAttempts(role, identity) + 1;
    localStorage.setItem(getLoginFailKey(role, identity), JSON.stringify({ count, until: Date.now() + BLOCK_MS }));
    return count;
  }
  function clearLoginAttempts(role, identity) {
    localStorage.removeItem(getLoginFailKey(role, identity));
  }

  // =========================================================================
  // 5. ACTION HANDLERS (100% PARITY WITH Code.gs, api.gs, Distribution, BookQuiz)
  // =========================================================================
  const handlers = {
    async signupTeacher(p) {
      const id = normalize(p.id);
      const password = String(p.password || "");
      if (!id || !password) return { success: false, message: "शिक्षक आईडी और पासवर्ड भरें।" };
      const allowed = await getAllowedTeacherIds();
      if (!allowed.has(id)) return { success: false, message: "यह शिक्षक आईडी अधिकृत सूची में नहीं है।" };
      if (password.length < 6) return { success: false, message: "पासवर्ड कम से कम 6 अक्षरों का रखें।" };

      const accDoc = await getDocData("school_data", "user_accounts", { rows: [] });
      const rows = Array.isArray(accDoc.rows) ? accDoc.rows : [];
      if (rows.some(a => normalize(a.Role).toLowerCase() === "teacher" && normalize(a["User ID"]) === id)) {
        return { success: false, message: "इस आईडी का खाता पहले से बना है।" };
      }

      const salt = makeSalt();
      const hash = await hashPassword(password, salt);
      rows.push({
        Role: "teacher", "User ID": id, "Full Name": "", "Father Name": "",
        Mobile: "", "Password Hash": hash, Salt: salt, "Created At": formatNowIN()
      });
      await setDocData("school_data", "user_accounts", { rows, updatedAt: formatNowIN() });
      return { success: true, message: "शिक्षक खाता बन गया।" };
    },

    async signupStudent(p) {
      const name = normalize(p.name);
      const father = normalize(p.father);
      const mobile = normalize(p.mobile);
      const password = String(p.password || "");
      if (!name || !father || !mobile || !password) return { success: false, message: "सभी जानकारी भरना जरूरी है।" };
      if (!/^\d{10}$/.test(mobile)) return { success: false, message: "10 अंकों का मोबाइल नंबर भरें।" };
      if (password.length < 6) return { success: false, message: "पासवर्ड कम से कम 6 अक्षरों का रखें।" };

      const { rows: students } = await getAllStudents();
      const matched = students.some(r =>
        getField(r, ["Student Name"]).toLowerCase() === name.toLowerCase() &&
        getField(r, ["Father Name"]).toLowerCase() === father.toLowerCase()
      );
      if (!matched) return { success: false, message: "नाम और पिता का नाम स्कूल रिकॉर्ड से मेल नहीं खाते।" };

      const accDoc = await getDocData("school_data", "user_accounts", { rows: [] });
      const rows = Array.isArray(accDoc.rows) ? accDoc.rows : [];
      if (rows.some(a => normalize(a.Role).toLowerCase() === "student" && normalize(a.Mobile) === mobile)) {
        return { success: false, message: "इस मोबाइल का खाता पहले से बना है।" };
      }

      const salt = makeSalt();
      const hash = await hashPassword(password, salt);
      rows.push({
        Role: "student", "User ID": "", "Full Name": name, "Father Name": father,
        Mobile: mobile, "Password Hash": hash, Salt: salt, "Created At": formatNowIN()
      });
      await setDocData("school_data", "user_accounts", { rows, updatedAt: formatNowIN() });
      return { success: true, message: "विद्यार्थी खाता बन गया।" };
    },

    async loginUser(p) {
      const role = normalize(p.role).toLowerCase();
      const identity = normalize(p.identity);
      const password = String(p.password || "");
      if (!["teacher", "student"].includes(role)) return { success: false, message: "भूमिका सही नहीं है।" };
      if (!identity || !password) return { success: false, message: "आईडी/मोबाइल और पासवर्ड भरें।" };
      if (getLoginAttempts(role, identity) >= MAX_LOGIN_ATTEMPTS) {
        return { success: false, message: "बहुत बार गलत पासवर्ड दर्ज हुआ। कृपया 15 मिनट बाद दोबारा प्रयास करें।" };
      }

      const accDoc = await getDocData("school_data", "user_accounts", { rows: [] });
      const account = (accDoc.rows || []).find(a =>
        normalize(a.Role).toLowerCase() === role &&
        (role === "teacher" ? normalize(a["User ID"]) === identity : normalize(a.Mobile) === identity)
      );
      if (!account) return { success: false, message: "खाता नहीं मिला। पहले साइन अप करें।" };

      const computed = await hashPassword(password, normalize(account.Salt));
      if (computed !== normalize(account["Password Hash"])) {
        const c = recordFailedLogin(role, identity);
        const rem = MAX_LOGIN_ATTEMPTS - c;
        return {
          success: false,
          message: rem > 0 ? `पासवर्ड गलत है। ${rem} और प्रयास शेष।` : "बहुत बार गलत पासवर्ड दर्ज हुआ। 15 मिनट बाद दोबारा प्रयास करें।"
        };
      }
      clearLoginAttempts(role, identity);

      if (role === "teacher") {
        const allowed = await getAllowedTeacherIds();
        if (!allowed.has(normalize(account["User ID"]))) {
          return { success: false, message: "इस शिक्षक आईडी को अनुमति नहीं है।" };
        }
      }

      const sessionToken = makeSalt() + makeSalt();
      const displayName = normalize(account["Full Name"]) || normalize(account["User ID"]) || "उपयोगकर्ता";
      await setDocData("school_sessions", sessionToken, {
        role,
        identity: role === "teacher" ? normalize(account["User ID"]) : normalize(account.Mobile),
        name: displayName,
        fatherName: normalize(account["Father Name"]),
        createdAt: Date.now(),
        expiresAt: Date.now() + 24 * 60 * 60 * 1000
      });

      return { success: true, sessionToken, role, name: displayName, message: "लॉगिन सफल हुआ।" };
    },

    async resetPassword(p) {
      const role = normalize(p.role).toLowerCase();
      const identity = normalize(p.identity);
      const resetCode = normalize(p.resetCode);
      const newPassword = String(p.newPassword || "");
      if (!["teacher", "student"].includes(role)) return { success: false, message: "भूमिका सही नहीं है।" };
      if (!identity || !resetCode || !newPassword) return { success: false, message: "सभी जानकारी भरें।" };
      if (resetCode !== RESET_CODES[role]) return { success: false, message: "रीसेट कोड गलत है।" };
      if (newPassword.length < 6) return { success: false, message: "नया पासवर्ड कम से कम 6 अक्षरों का रखें।" };

      const accDoc = await getDocData("school_data", "user_accounts", { rows: [] });
      const rows = Array.isArray(accDoc.rows) ? accDoc.rows : [];
      const idx = rows.findIndex(a =>
        normalize(a.Role).toLowerCase() === role &&
        (role === "teacher" ? normalize(a["User ID"]) === identity : normalize(a.Mobile) === identity)
      );
      if (idx < 0) return { success: false, message: "इस पहचान से कोई खाता नहीं मिला।" };

      const salt = makeSalt();
      rows[idx]["Password Hash"] = await hashPassword(newPassword, salt);
      rows[idx].Salt = salt;
      await setDocData("school_data", "user_accounts", { rows, updatedAt: formatNowIN() });
      return { success: true, message: "पासवर्ड बदल गया। अब नए पासवर्ड से लॉगिन करें।" };
    },

    async getSchoolData(p) {
      const sess = await getSessionInfo(p.sessionToken);
      if (!sess) return { success: false, message: "लॉगिन समाप्त है। दोबारा लॉगिन करें।" };

      const [{ rows: students }, noticeDoc, attSnap] = await Promise.all([
        getAllStudents(),
        getDocData("school_data", "notices", { rows: [] }),
        db.collection("attendance_logs").get()
      ]);

      let attCount = 0;
      attSnap.forEach(doc => {
        const d = doc.data();
        if (Array.isArray(d.rows)) attCount += d.rows.length;
      });

      const out = {
        success: true,
        role: sess.role,
        students: students.length,
        attendance: attCount,
        notices: (noticeDoc.rows || []).length
      };

      if (sess.role === "student") {
        try {
          const stCheck = await verifyStudentSession(p.sessionToken);
          if (stCheck.success) {
            const st = stCheck.student;
            const sRoll = normalize(st.rollNumber);
            const sCls = classDigits(st.className);
            const sName = normalize(st.studentName).toLowerCase();
            const byDate = {};
            attSnap.forEach(doc => {
              const d = doc.data();
              if (sCls && classDigits(d.className) !== sCls) return;
              (d.rows || []).forEach(r => {
                const rRoll = getField(r, ["Roll Number"]);
                const rName = getField(r, ["Student Name"]).toLowerCase();
                if ((sRoll && rRoll === sRoll) || (sName && rName === sName)) {
                  const dt = getField(r, ["Date"]) || d.date || doc.id;
                  byDate[dt] = getField(r, ["Attendance Status", "Status"]);
                }
              });
            });
            let presentDays = 0, absentDays = 0, leaveDays = 0;
            Object.values(byDate).forEach(stVal => {
              if (stVal === "उपस्थित") presentDays++;
              else if (stVal === "अनुपस्थित") absentDays++;
              else if (stVal === "अवकाश") leaveDays++;
            });
            const totalDays = presentDays + absentDays + leaveDays;
            out.myAttendance = {
              studentName: st.studentName,
              className: sCls,
              totalDays, presentDays, absentDays, leaveDays,
              percent: totalDays > 0 ? Math.round((presentDays / totalDays) * 1000) / 10 : 0
            };
          }
        } catch (e) {}
      }
      return out;
    },

    async searchStudents(p) {
      await requireTeacher(p.sessionToken);
      const query = normalize(p.query).toLowerCase();
      const clsFilter = classDigits(p.className);
      if (!query) return { success: false, message: "नाम या रोल नंबर भरें।", students: [], headers: [] };

      const { headers, rows } = await getAllStudents(clsFilter);
      const queryPhon = phoneticNormalize(query);
      const isNum = /^\d+$/.test(query);
      const scored = [];

      for (const row of rows) {
        if (clsFilter && classDigits(getField(row, ["Class"])) !== clsFilter) continue;
        const rollVal = getField(row, ["Roll Number"]).toLowerCase();
        const regVal = getField(row, ["Registration No"]).toLowerCase();
        const nameVal = getField(row, ["Student Name"]).toLowerCase();
        let score = 999;

        if (isNum) {
          if (rollVal === query || regVal === query) score = 0;
        } else {
          const namePhon = phoneticNormalize(nameVal);
          if (nameVal.includes(query) || regVal === query) score = 0;
          else if (queryPhon && namePhon.includes(queryPhon)) score = 1;
          else if (queryPhon.length >= 3) {
            for (const w of nameVal.split(/\s+/)) {
              const wp = phoneticNormalize(w);
              if (!wp) continue;
              const dist = getEditDistance(queryPhon, wp);
              const maxAllowed = queryPhon.length <= 5 ? 1 : 2;
              if (Math.abs(wp.length - queryPhon.length) <= maxAllowed && dist <= maxAllowed) {
                score = 2 + dist;
                break;
              }
            }
          }
        }
        if (score < 999) {
          scored.push({ score, row: headers.map(h => normalize(row[h])) });
        }
      }

      scored.sort((a, b) => a.score - b.score);
      const students = scored.slice(0, 50).map(x => x.row);
      return {
        success: true, headers, students,
        message: students.length ? "रिकॉर्ड मिल गए।" : "कोई रिकॉर्ड नहीं मिला।"
      };
    },

    async getGoswaraData(p) {
      await requireTeacher(p.sessionToken);
      const { rows } = await getAllStudents();
      const students = [];
      for (const row of rows) {
        const name = getField(row, ["Student Name"]);
        if (!name) continue;
        const clsNum = parseInt(classDigits(getField(row, ["Class"])), 10);
        if (![9, 10, 11, 12].includes(clsNum)) continue;

        const gText = getField(row, ["Gender"]).toUpperCase();
        let gender = "";
        if (["M", "MALE", "BOY", "BOYS", "बालक", "लड़का"].includes(gText)) gender = "boys";
        else if (["F", "FEMALE", "GIRL", "GIRLS", "बालिका", "लड़की"].includes(gText)) gender = "girls";

        const cText = getField(row, ["CAT", "Category"]).toUpperCase();
        let category = "";
        if (cText.includes("PVTG")) category = "PVTG";
        else if (cText === "ST") category = "ST";
        else if (cText === "SC") category = "SC";
        else if (cText === "OBC") category = "OBC";

        students.push({
          roll: getField(row, ["Roll Number"]),
          name,
          father: getField(row, ["Father Name"]),
          className: String(clsNum),
          gender,
          category,
          academic: getField(row, ["Academic"]).toLowerCase()
        });
      }

      const makeSummary = list => {
        const r = { total: list.length, boys: 0, girls: 0, stBoys: 0, stGirls: 0, scBoys: 0, scGirls: 0, obcBoys: 0, obcGirls: 0, pvtgBoys: 0, pvtgGirls: 0 };
        list.forEach(s => {
          if (s.gender === "boys") r.boys++;
          if (s.gender === "girls") r.girls++;
          if (s.category === "ST" && s.gender === "boys") r.stBoys++;
          if (s.category === "ST" && s.gender === "girls") r.stGirls++;
          if (s.category === "SC" && s.gender === "boys") r.scBoys++;
          if (s.category === "SC" && s.gender === "girls") r.scGirls++;
          if (s.category === "OBC" && s.gender === "boys") r.obcBoys++;
          if (s.category === "OBC" && s.gender === "girls") r.obcGirls++;
          if (s.category === "PVTG" && s.gender === "boys") r.pvtgBoys++;
          if (s.category === "PVTG" && s.gender === "girls") r.pvtgGirls++;
        });
        return r;
      };

      return {
        success: true,
        summary: makeSummary(students),
        classes: [9, 10, 11, 12].map(c => ({
          className: String(c),
          summary: makeSummary(students.filter(s => s.className === String(c)))
        })),
        students
      };
    },

    async getTeacherDetails(p) {
      await requireTeacher(p.sessionToken);
      const tDoc = await getDocData("school_meta", "teachers", { headers: [], rows: [] });
      const parsed = normalizeRowsList(tDoc, []);
      const headers = parsed.headers;
      const teachers = parsed.rows.map(r => headers.map(h => normalize(r[h])));
      return {
        success: true,
        headers,
        teachers,
        message: teachers.length ? "शिक्षक विवरण मिल गया।" : "अभी शिक्षक डेटा भरा नहीं गया है।"
      };
    },

    async getAttendanceStudents(p) {
      await requireTeacher(p.sessionToken);
      const cls = classDigits(p.className);
      if (!["9", "10", "11", "12"].includes(cls)) throw new Error("कक्षा 9 से 12 के बीच चुनें।");
      const { rows } = await getAllStudents(cls);
      const students = rows
        .filter(r => getField(r, ["Student Name"]))
        .map(r => ({
          rollNumber: getField(r, ["Roll Number"]),
          studentName: getField(r, ["Student Name"]),
          fatherName: getField(r, ["Father Name"]),
          className: getField(r, ["Class"]) || cls
        }))
        .sort((a, b) => a.rollNumber.localeCompare(b.rollNumber, "en", { numeric: true }));
      return { success: true, className: p.className, students };
    },

    async saveStudentAttendance(p) {
      const teacherId = await requireTeacher(p.sessionToken);
      const cls = classDigits(p.className);
      const date = normalize(p.date);
      const records = Array.isArray(p.records) ? p.records : [];
      if (!["9", "10", "11", "12"].includes(cls)) throw new Error("कक्षा सही नहीं है।");
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("तारीख सही नहीं है।");
      if (!records.length) throw new Error("उपस्थिति रिकॉर्ड नहीं मिले।");

      const allowed = ["उपस्थित", "अनुपस्थित", "अवकाश"];
      const now = formatNowIN();
      const rows = records.map(rec => {
        if (!normalize(rec.rollNumber) || !allowed.includes(normalize(rec.status))) {
          throw new Error("किसी विद्यार्थी की उपस्थिति अधूरी है।");
        }
        return {
          Date: date,
          Class: p.className,
          "Roll Number": normalize(rec.rollNumber),
          "Student Name": normalize(rec.studentName),
          "Father Name": normalize(rec.fatherName),
          "Attendance Status": normalize(rec.status),
          "Marked By": teacherId,
          "Saved At": now
        };
      });

      await setDocData("attendance_logs", `${date}_c${cls}`, {
        date, className: cls, rows, updatedBy: teacherId, updatedAt: now
      });
      return { success: true, message: "उपस्थिति सुरक्षित हो गई।", saved: rows.length };
    },

    async getAbsentStudents(p) {
      await requireTeacher(p.sessionToken);
      const cls = classDigits(p.className);
      const date = normalize(p.date);
      const doc = await getDocData("attendance_logs", `${date}_c${cls}`, { rows: [] });
      const students = (doc.rows || [])
        .filter(r => getField(r, ["Attendance Status", "Status"]) === "अनुपस्थित")
        .map(r => ({
          rollNumber: getField(r, ["Roll Number"]),
          studentName: getField(r, ["Student Name"]),
          fatherName: getField(r, ["Father Name"])
        }));
      return { success: true, className: p.className, date, students };
    },

    async getNotices(p) {
      const sess = await getSessionInfo(p.sessionToken);
      if (!sess) return { success: false, message: "लॉगिन समाप्त है। दोबारा लॉगिन करें।", notices: [] };
      const doc = await getDocData("school_data", "notices", { rows: [] });
      const notices = (doc.rows || []).slice().reverse().map(r => ({
        id: getField(r, ["Notice ID", "id"]),
        title: getField(r, ["Notice Title", "title"]),
        details: getField(r, ["Notice Details", "details"]),
        date: getField(r, ["Notice Date", "date"]),
        addedBy: getField(r, ["Added By", "addedBy"])
      }));
      return {
        success: true,
        notices,
        message: notices.length ? "सूचनाएँ मिल गईं।" : "अभी कोई सूचना उपलब्ध नहीं है।"
      };
    },

    async addNotice(p) {
      const teacherId = await requireTeacher(p.sessionToken);
      const title = normalize(p.title), details = normalize(p.details), date = normalize(p.date);
      if (!title || !details || !date) throw new Error("सूचना का शीर्षक, विवरण और तारीख भरें।");
      const doc = await getDocData("school_data", "notices", { rows: [] });
      const rows = Array.isArray(doc.rows) ? doc.rows : [];
      const noticeId = "NOTICE-" + Date.now();
      rows.push({
        "Notice ID": noticeId,
        "Notice Title": title,
        "Notice Details": details,
        "Notice Date": date,
        "Added By": teacherId
      });
      await setDocData("school_data", "notices", { rows, updatedAt: formatNowIN() });
      return { success: true, noticeId, message: "सूचना सफलतापूर्वक जारी हो गई।" };
    },

    async getSubjectMasterList(p) {
      await requireTeacher(p.sessionToken);
      const cls = classDigits(p.className) || normalize(p.className);
      const stream = normalize(p.stream) || "सामान्य";
      const doc = await getDocData("school_data", "subjects", { rows: [] });
      const subjects = (doc.rows || [])
        .filter(r => {
          const rCls = classDigits(getField(r, ["Class"])) || getField(r, ["Class"]);
          const rStream = getField(r, ["Stream"]);
          const rAct = getField(r, ["Active"]).toUpperCase();
          return rCls === cls && (["9", "10"].includes(cls) || rStream === stream) && (rAct === "" || rAct === "YES");
        })
        .map(r => ({
          subject: getField(r, ["Subject"]),
          subjectType: getField(r, ["Subject Type"]),
          choiceGroup: getField(r, ["Choice Group"])
        }));
      return { success: true, subjects };
    },

    async getExamMasterList(p) {
      await requireTeacher(p.sessionToken);
      const doc = await getDocData("school_data", "exams", { rows: [] });
      return { success: true, exams: doc.rows || [] };
    },

    async getHomeworkNotes(p) {
      let isTeacher = false;
      let cls = normalize(p.className), stream = normalize(p.stream);
      try {
        await requireTeacher(p.sessionToken);
        isTeacher = true;
      } catch (e) {
        const st = await verifyStudentSession(p.sessionToken);
        if (!st.success) throw new Error("लॉगिन समाप्त है। दोबारा लॉगिन करें।");
        cls = st.student.className;
        stream = st.student.stream;
      }
      const doc = await getDocData("school_data", "homework", { rows: [] });
      return (doc.rows || [])
        .filter(r =>
          (classDigits(getField(r, ["Class"])) === classDigits(cls) || getField(r, ["Class"]) === cls) &&
          (!normalize(stream) || getField(r, ["Stream"]) === normalize(stream))
        )
        .map(r => ({
          homeworkId: getField(r, ["Homework ID"]),
          type: getField(r, ["Type"]),
          className: getField(r, ["Class"]),
          stream: getField(r, ["Stream"]),
          subject: getField(r, ["Subject"]),
          title: getField(r, ["Title"]),
          details: getField(r, ["Details"]),
          date: getField(r, ["Date"]),
          addedBy: getField(r, ["Added By"]),
          fileId: getField(r, ["File ID"]),
          fileUrl: getField(r, ["File URL"]),
          fileName: getField(r, ["File Name"])
        }));
    },

    async saveHomeworkNote(p, originalFetch) {
      const teacherId = await requireTeacher(p.sessionToken);
      let fileId = "", fileUrl = "", fileName = normalize(p.pdfName);
      // यदि PDF संलग्न है, तो Google Drive अपलोड के लिए पुराने बैकएंड से सुरक्षित अपलोड कराएँ
      if (p.pdfBase64 && originalFetch) {
        try {
          const resp = await originalFetch(FALLBACK_URL, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ action: "saveHomeworkNote", ...p })
          });
          const j = await resp.json();
          if (j && j.success && j.data) {
            fileUrl = j.data.fileUrl || "";
          }
        } catch (e) {}
      }
      const id = "HN-" + Date.now();
      const doc = await getDocData("school_data", "homework", { rows: [] });
      const rows = Array.isArray(doc.rows) ? doc.rows : [];
      rows.push({
        "Homework ID": id, Type: normalize(p.type), Class: normalize(p.className),
        Stream: normalize(p.stream), Title: normalize(p.title), Details: normalize(p.details),
        Date: normalize(p.date), "Added By": teacherId, Subject: normalize(p.subject),
        "File ID": fileId, "File URL": fileUrl, "File Name": fileName
      });
      await setDocData("school_data", "homework", { rows, updatedAt: formatNowIN() });
      return { success: true, message: "जानकारी सफलतापूर्वक जोड़ दी गई।", homeworkId: id, fileUrl };
    },

    async getFeeSettings(p) {
      const sess = normalize(p.session) || getCurrentAcademicSession();
      const doc = await getDocData("school_data", "fee_settings", { rows: [] });
      const match = (doc.rows || []).find(r => getField(r, ["Session"]) === sess);
      if (match) {
        return {
          session: sess,
          admFees: {
            "9": Number(getField(match, ["Class9_Regular_Adm"])) || 500,
            "10": Number(getField(match, ["Class10_Adm"])) || 500,
            "11": Number(getField(match, ["Class11_Adm"])) || 500,
            "12": Number(getField(match, ["Class12_Adm"])) || 500
          },
          examFees: {
            "10": Number(getField(match, ["Class10_Exam"])) || 300,
            "12": Number(getField(match, ["Class12_Exam"])) || 300
          }
        };
      }
      return {
        session: sess,
        admFees: { "9": 500, "10": 500, "11": 500, "12": 500 },
        examFees: { "10": 300, "12": 300 }
      };
    },

    async getSchoolFeesSingleData(p) {
      const sess = normalize(p.session) || getCurrentAcademicSession();
      const cls = classDigits(p.className) || normalize(p.className);
      const feeType = normalize(p.feeType) || "Admission";
      const docId = `${safeDocKey(sess)}_${cls}_${safeDocKey(feeType)}`;
      const doc = await getDocData("school_fees", docId, { rows: [] });
      const records = (doc.rows || []).map(r => ({
        feeId: getField(r, ["FeeId"]),
        session: getField(r, ["Session"]) || sess,
        className: getField(r, ["Class"]) || cls,
        feeType: getField(r, ["FeeType"]) || feeType,
        studentName: getField(r, ["StudentName"]),
        fatherName: getField(r, ["FatherName"]),
        standardFee: Number(getField(r, ["StandardFee"])) || 0,
        concession: Number(getField(r, ["Concession"])) || 0,
        netPayable: Number(getField(r, ["NetPayable"])) || 0,
        totalPaid: Number(getField(r, ["TotalPaid"])) || 0,
        balanceDue: Number(getField(r, ["BalanceDue"])) || 0,
        paymentDate: getField(r, ["PaymentDate"]),
        status: getField(r, ["Status"]) || "अदत्त",
        isLocked: r.IsLocked === true || String(r.IsLocked).toUpperCase() === "TRUE",
        updatedBy: getField(r, ["UpdatedBy"]),
        updatedAt: getField(r, ["UpdatedAt"]),
        studentType: getField(r, ["StudentType"]) || "Fresh"
      }));
      return { success: true, records };
    },

    async saveStudentFeeSingleRecord(p) {
      const rec = p.record || {};
      if (!rec.studentName || !rec.session || !rec.className || !rec.feeType) {
        return { success: false, message: "विद्यार्थी का नाम, सत्र, कक्षा और फीस प्रकार अनिवार्य हैं।" };
      }
      const cls = classDigits(rec.className) || normalize(rec.className);
      if ((cls === "9" || cls === "11") && rec.feeType === "Exam") {
        return { success: false, message: "कक्षा 9वीं और 11वीं में परीक्षा शुल्क लागू नहीं होता है।" };
      }
      const feeId = normalize(rec.feeId) || ("FEE_" + Date.now());
      const stdFee = Number(rec.standardFee) || 0;
      const conc = Number(rec.concession) || 0;
      const netPayable = Math.max(0, stdFee - conc);
      const totalPaid = Number(rec.totalPaid) || 0;
      const balanceDue = Math.max(0, netPayable - totalPaid);
      let status = "अदत्त";
      if (balanceDue === 0 && totalPaid > 0) status = "पूर्ण जमा";
      else if (totalPaid > 0 && balanceDue > 0) status = "आंशिक बकाया";

      const docId = `${safeDocKey(rec.session)}_${cls}_${safeDocKey(rec.feeType)}`;
      const doc = await getDocData("school_fees", docId, { rows: [] });
      const rows = Array.isArray(doc.rows) ? doc.rows : [];
      const rowObj = {
        FeeId: feeId, Session: rec.session, Class: cls, FeeType: rec.feeType,
        StudentName: normalize(rec.studentName), FatherName: normalize(rec.fatherName),
        StandardFee: stdFee, Concession: conc, NetPayable: netPayable,
        TotalPaid: totalPaid, BalanceDue: balanceDue, PaymentDate: normalize(rec.paymentDate),
        Status: status, IsLocked: rec.isLocked === true,
        UpdatedBy: normalize(rec.updatedBy) || "शिक्षक", UpdatedAt: formatNowIN(),
        StudentType: cls === "9" ? (rec.studentType || "Fresh") : "Fresh"
      };
      const idx = rows.findIndex(r => getField(r, ["FeeId"]) === feeId);
      if (idx >= 0) rows[idx] = rowObj; else rows.push(rowObj);
      await setDocData("school_fees", docId, { session: rec.session, className: cls, feeType: rec.feeType, rows, updatedAt: formatNowIN() });
      return { success: true, message: `${rec.studentName} का रिकॉर्ड सुरक्षित व लॉक हो गया!`, feeId, balanceDue, status };
    },

    async getAdmissionDocsData(p) {
      const targetSession = normalize(p.session) || getCurrentAcademicSession();
      const targetDigits = classDigits(p.className) || "9";
      const { rows } = await getAllStudents(targetDigits);
      const sameSchoolStudents = rows
        .filter(r => getField(r, ["Student Name"]))
        .map(r => ({
          rollNumber: getField(r, ["Roll Number"]),
          regNo: getField(r, ["Registration No"]),
          studentName: getField(r, ["Student Name"]),
          fatherName: getField(r, ["Father Name"]),
          motherName: getField(r, ["Mother Name"]),
          className: targetDigits,
          mobile: getField(r, ["MOBILE", "Mobile"]),
          admNo: getField(r, ["Adm. No"]),
          admDate: getField(r, ["Adm. Date"]),
          progressionStatus: getField(r, ["Progression Status"])
        }));

      const [oldDoc, newDoc] = await Promise.all([
        getDocData("admission_docs", `${safeDocKey(targetSession)}_${targetDigits}_SAME_SCHOOL`, { rows: [] }),
        getDocData("admission_docs", `${safeDocKey(targetSession)}_${targetDigits}_NEW_ADMISSION`, { rows: [] })
      ]);

      const sameSchoolDocMap = {};
      (oldDoc.rows || []).forEach(item => {
        const key = (normalize(item.RollNumber) || (normalize(item.StudentName) + "_" + normalize(item.FatherName))).toUpperCase();
        sameSchoolDocMap[key] = item;
      });

      return {
        session: targetSession,
        className: targetDigits,
        sameSchoolStudents,
        sameSchoolDocMap,
        newAdmissionRecords: newDoc.rows || []
      };
    },

    async saveNewAdmissionAndDocs(p) {
      const payload = p.payload || p;
      if (normalize(payload.adminPin) !== ADMIN_PIN) {
        throw new Error("अमान्य Admin PIN! नई प्रवेश प्रविष्टि केवल अधिकृत एडमिन PIN से ही संभव है।");
      }
      const studentName = normalize(payload.studentName);
      const fatherName = normalize(payload.fatherName);
      if (!studentName || !fatherName) throw new Error("विद्यार्थी का नाम और पिता का नाम अनिवार्य है।");

      const session = normalize(payload.session) || getCurrentAcademicSession();
      const cls = classDigits(payload.className) || "9";
      const submittedDocs = Array.isArray(payload.submittedDocs) ? payload.submittedDocs : [];
      const missingDocs = DOCS_10_LIST.filter(d => !submittedDocs.includes(d));
      if (normalize(payload.otherPendingDoc)) missingDocs.push(normalize(payload.otherPendingDoc));
      const docStatus = missingDocs.length === 0 ? "COMPLETE" : "PENDING";
      const nowStr = formatNowIN();
      const docId = normalize(payload.docId) || ("NEW_" + Date.now());

      if (!payload.isEditOnly) {
        const stDoc = await getDocData("student_rosters", "class_" + cls, { headers: STUDENT_DEFAULT_HEADERS, rows: [] });
        const rows = Array.isArray(stDoc.rows) ? stDoc.rows : [];
        rows.push({
          "Roll Number": payload.rollNumber || "",
          "Registration No": payload.regNo || "",
          "Student Name": studentName,
          "Father Name": fatherName,
          "Mother Name": payload.motherName || "",
          "Class": normalizeClassForSheet(cls),
          "Date of Birth": payload.dob || "",
          "CAT": payload.category || "",
          "Gender": payload.gender || "",
          "Adm. No": payload.admNo || "",
          "Adm. Date": payload.admDate || "",
          "APAAR": payload.apaar || "",
          "MOBILE": payload.mobile || "",
          "AADHAAR": payload.aadhaar || "",
          "Name As per AADHAAR": payload.nameAsPerAadhaar || studentName,
          "Academic": session,
          "Progression Status": "New Admission"
        });
        await setDocData("student_rosters", "class_" + cls, { headers: stDoc.headers || STUDENT_DEFAULT_HEADERS, rows, updatedAt: nowStr });
      }

      const key = `${safeDocKey(session)}_${cls}_NEW_ADMISSION`;
      const dDoc = await getDocData("admission_docs", key, { rows: [] });
      const dRows = Array.isArray(dDoc.rows) ? dDoc.rows : [];
      const rowObj = {
        DocId: docId, EntryType: "NEW_ADMISSION", Session: session, Class: cls,
        RollNumber: payload.rollNumber || "", RegNo: payload.regNo || "",
        StudentName: studentName, FatherName: fatherName, MotherName: payload.motherName || "",
        Mobile: payload.mobile || "", AdmNo: payload.admNo || "", AdmDate: payload.admDate || "",
        ProgressionStatus: "New Admission", SubmittedDocs: submittedDocs.join(", "),
        MissingDocs: missingDocs.join(", "), DocStatus: docStatus,
        RefDate: payload.refDate || "", DueDate: payload.dueDate || "",
        UpdatedBy: ADMIN_PIN, UpdatedAt: nowStr
      };
      const idx = dRows.findIndex(r => r.DocId === docId);
      if (idx >= 0) dRows[idx] = rowObj; else dRows.push(rowObj);
      await setDocData("admission_docs", key, { session, className: cls, entryType: "NEW_ADMISSION", rows: dRows, updatedAt: nowStr });
      return { docId, session, className: cls, docStatus, missingDocs, updatedAt: nowStr };
    },

    async saveStudentDocChecklist(p) {
      const rec = p.record || p;
      const studentName = normalize(rec.studentName);
      if (!studentName) throw new Error("विद्यार्थी का नाम आवश्यक है।");
      const session = normalize(rec.session) || getCurrentAcademicSession();
      const cls = classDigits(rec.className) || "9";
      const submittedDocs = Array.isArray(rec.submittedDocs) ? rec.submittedDocs : [];
      const missingDocs = DOCS_9_LIST.filter(d => !submittedDocs.includes(d));
      const docStatus = missingDocs.length === 0 ? "COMPLETE" : "PENDING";
      const nowStr = formatNowIN();
      const rollKey = normalize(rec.rollNumber) || (studentName + "_" + normalize(rec.fatherName));
      const docId = normalize(rec.docId) || ("OLD_" + cls + "_" + rollKey);

      const key = `${safeDocKey(session)}_${cls}_SAME_SCHOOL`;
      const dDoc = await getDocData("admission_docs", key, { rows: [] });
      const dRows = Array.isArray(dDoc.rows) ? dDoc.rows : [];
      const rowObj = {
        DocId: docId, EntryType: "SAME_SCHOOL", Session: session, Class: cls,
        RollNumber: rec.rollNumber || "", RegNo: rec.regNo || "",
        StudentName: studentName, FatherName: normalize(rec.fatherName), MotherName: normalize(rec.motherName),
        Mobile: rec.mobile || "", AdmNo: rec.admNo || "", AdmDate: rec.admDate || "",
        ProgressionStatus: rec.progressionStatus || "Same School", SubmittedDocs: submittedDocs.join(", "),
        MissingDocs: missingDocs.join(", "), DocStatus: docStatus,
        RefDate: rec.refDate || "", DueDate: rec.dueDate || "",
        UpdatedBy: normalize(rec.updatedBy) || "Teacher", UpdatedAt: nowStr
      };
      const idx = dRows.findIndex(r => r.DocId === docId);
      if (idx >= 0) dRows[idx] = rowObj; else dRows.push(rowObj);
      await setDocData("admission_docs", key, { session, className: cls, entryType: "SAME_SCHOOL", rows: dRows, updatedAt: nowStr });
      return { docId, docStatus, missingDocs, updatedAt: nowStr };
    },

    // --- EXAM RESULTS MODULE ---
    async _parseExamStudents(examName, academicSession) {
      const sess = normalize(academicSession || "2026-27").replace("-", "_");
      const isAnnual = examName === "वार्षिक_परीक्षा" || examName === "Annual";
      let tabName = "HalfYearly_" + sess;
      if (examName === "त्रैमासिक_परीक्षा" || examName === "Quarterly") tabName = "Quarterly_" + sess;
      else if (isAnnual) tabName = "Annual_" + sess;

      const doc = await getDocData("exam_results", tabName, null);
      if (!doc || !Array.isArray(doc.rows) || !doc.rows.length) {
        throw new Error(`इस परीक्षा (${tabName}) का डेटा अभी अपलोड नहीं है।`);
      }

      const headers = Array.isArray(doc.headers) ? doc.headers : Object.keys(doc.rows[0] || {});
      const list = [];
      for (const r of doc.rows) {
        const vals = headers.map(h => r[h]);
        const roll = normalize(vals[0]);
        if (!roll) continue;
        const cls = normalize(vals[1]);
        if (isAnnual && cls !== "9वीं" && cls !== "11वीं") continue;
        const stream = normalize(vals[2]);
        const subjects = [], failedSubjects = [];
        for (let s = 0; s < 6; s++) {
          const base = 5 + s * 3;
          const sName = normalize(vals[base]);
          const sMax = Number(vals[base + 1]) || 0;
          const sDisp = normalize(vals[base + 2]);
          if (sName && sMax > 0) {
            const passMin = Math.round(sMax * 0.33);
            const isAbs = sDisp === "" || sDisp.toUpperCase() === "AB";
            const numM = isAbs ? null : Number(sDisp);
            const ok = !isAbs && !isNaN(numM) && numM >= passMin;
            if (!ok) failedSubjects.push(`${sName} (${isAbs ? "AB" : numM}/${sMax})`);
            subjects.push({ name: sName, max: sMax, passMin, marks: isAbs ? "AB" : numM, status: ok ? "PASS" : "FAIL" });
          }
        }
        list.push({
          roll, className: cls, stream,
          streamGroup: stream.startsWith("विज्ञान") ? "विज्ञान" : stream,
          name: normalize(vals[3]), father: normalize(vals[4]),
          subjects, failedSubjects,
          maxMarks: Number(vals[23]) || 0,
          totalMarks: Number(vals[24]) || 0,
          percentage: normalize(vals[25]),
          result: normalize(vals[26]),
          division: normalize(vals[27]),
          rank: normalize(vals[28])
        });
      }
      return { students: list, isAnnual };
    },

    async getExamRollResult(p) {
      const { students } = await handlers._parseExamStudents(p.examName, p.academicSession);
      const sess = await getSessionInfo(p.sessionToken);
      const allowed = await getAllowedTeacherIds();
      const isTeacher = Boolean(sess && sess.role === "teacher" && allowed.has(normalize(sess.identity)));

      if (isTeacher) {
        const qRaw = normalize(p.roll);
        if (!qRaw) throw new Error("कृपया रोल नंबर या विद्यार्थी का नाम दर्ज करें।");
        if (/^\d+$/.test(qRaw)) {
          const found = students.find(st => st.roll === qRaw);
          if (!found) throw new Error("रोल नंबर " + qRaw + " का रिकॉर्ड नहीं मिला।");
          return { student: found };
        }
        const qLow = qRaw.toLowerCase();
        const qPhon = phoneticNormalize(qLow);
        const scored = [];
        students.forEach(st => {
          const sLow = st.name.toLowerCase();
          const sPhon = phoneticNormalize(sLow);
          let sc = -1;
          if (sLow === qLow) sc = 0;
          else if (sLow.includes(qLow)) sc = 1;
          else if (qPhon && sPhon.includes(qPhon)) sc = 2;
          else if (qPhon.length >= 3) {
            const dist = getEditDistance(qPhon, sPhon.split(" ")[0] || sPhon);
            if (dist <= 2) sc = 3 + dist;
          }
          if (sc >= 0) scored.push({ sc, st });
        });
        if (!scored.length) throw new Error(`नाम "${qRaw}" से कोई रिकॉर्ड नहीं मिला।`);
        scored.sort((a, b) => a.sc - b.sc || a.st.name.length - b.st.name.length);
        if (scored.length === 1) return { student: scored[0].st };
        return {
          multiple: true,
          matches: scored.map(i => ({ roll: i.st.roll, name: i.st.name, father: i.st.father, className: i.st.className, stream: i.st.stream }))
        };
      }

      const stCheck = await verifyStudentSession(p.sessionToken);
      if (!stCheck.success) throw new Error(stCheck.message || "लॉगिन समाप्त है। दोबारा लॉगिन करें।");
      const vStu = stCheck.student;
      const pool = students.filter(st => classDigits(st.className) === classDigits(vStu.className));
      const vName = phoneticNormalize(vStu.studentName);
      const vFather = phoneticNormalize(vStu.fatherName);
      let hit = pool.find(st => phoneticNormalize(st.name) === vName && phoneticNormalize(st.father) === vFather);
      if (!hit && vStu.rollNumber) hit = pool.find(st => st.roll === vStu.rollNumber);
      if (!hit) throw new Error("आपका रिकॉर्ड इस परीक्षा शीट से मेल नहीं खा सका। कृपया कक्षा शिक्षक से संपर्क करें।");
      return { student: hit };
    },

    async getExamTop3(p) {
      const { students, isAnnual } = await handlers._parseExamStudents(p.examName, p.academicSession);
      return { top3: students.filter(st => ["1st", "2nd", "3rd"].includes(st.rank)), isAnnual };
    },

    async getExamSummaryGoswara(p) {
      const { students, isAnnual } = await handlers._parseExamStudents(p.examName, p.academicSession);
      const makeB = (className, stream) => ({ className, stream: stream || "", total: 0, pass: 0, fail: 0, first: 0, second: 0, third: 0, passPct: 0 });
      const school = makeB("ALL", "");
      const clsList = isAnnual ? ["9वीं", "11वीं"] : ["9वीं", "10वीं", "11वीं", "12वीं"];
      const clsMap = {}; clsList.forEach(c => clsMap[c] = makeB(c, ""));
      const stKeys = isAnnual
        ? [["11वीं", "कला"], ["11वीं", "वाणिज्य"], ["11वीं", "विज्ञान"]]
        : [["11वीं", "कला"], ["11वीं", "वाणिज्य"], ["11वीं", "विज्ञान"], ["12वीं", "कला"], ["12वीं", "वाणिज्य"], ["12वीं", "विज्ञान"]];
      const stMap = {}; stKeys.forEach(k => stMap[k[0] + "|" + k[1]] = makeB(k[0], k[1]));

      students.forEach(st => {
        const targets = [school];
        if (clsMap[st.className]) targets.push(clsMap[st.className]);
        if (stMap[st.className + "|" + st.streamGroup]) targets.push(stMap[st.className + "|" + st.streamGroup]);
        targets.forEach(b => {
          b.total++;
          if (st.result === "PASS") {
            b.pass++;
            if (st.division === "FIRST") b.first++;
            else if (st.division === "SECOND") b.second++;
            else if (st.division === "THIRD") b.third++;
          } else b.fail++;
        });
      });
      const finish = b => { b.passPct = b.total > 0 ? Number(((b.pass / b.total) * 100).toFixed(1)) : 0; return b; };
      return {
        schoolSummary: finish(school),
        classSummary: clsList.map(c => finish(clsMap[c])),
        streamSummary: stKeys.map(k => finish(stMap[k[0] + "|" + k[1]])),
        students
      };
    },

    async getPast3YearsResult() {
      const doc = await getDocData("school_data", "past3years_result", { rows: [] });
      const records = (doc.rows || []).map(r => {
        let parsed = {};
        try { parsed = typeof r.DataJSON === "string" ? JSON.parse(r.DataJSON || "{}") : (r.DataJSON || {}); } catch (e) {}
        return {
          session: normalize(r.Session),
          passPercent: normalize(r.PassPercent),
          data: parsed,
          isLocked: r.IsLocked === true || String(r.IsLocked).toUpperCase() === "TRUE",
          updatedBy: normalize(r.UpdatedBy)
        };
      });
      return { records };
    },

    async savePast3YearsResult(p) {
      const sessKey = normalize(p.session);
      if (!sessKey) throw new Error("कृपया सत्र चुनें।");
      const doc = await getDocData("school_data", "past3years_result", { rows: [] });
      const rows = Array.isArray(doc.rows) ? doc.rows : [];
      const rowObj = {
        Session: sessKey,
        PassPercent: normalize(p.passPercent),
        DataJSON: JSON.stringify(p.data || {}),
        IsLocked: Boolean(p.isLocked),
        UpdatedBy: normalize(p.updatedBy) || "शिक्षक",
        UpdatedAt: new Date().toISOString()
      };
      const idx = rows.findIndex(r => normalize(r.Session) === sessKey);
      if (idx >= 0) rows[idx] = rowObj; else rows.push(rowObj);
      await setDocData("school_data", "past3years_result", { rows, updatedAt: formatNowIN() });
      return { message: `सत्र ${sessKey} का रिकॉर्ड सुरक्षित व लॉक हो गया!` };
    },

    // --- DISTRIBUTION (TEXTBOOK & CYCLE) ---
    async getDistributionRosterAndRecords(p) {
      await requireTeacher(p.sessionToken);
      const session = normalize(p.session);
      const scheme = normalize(p.scheme || "TEXTBOOK").toUpperCase();
      const cls = scheme === "CYCLE" ? "9" : (classDigits(p.className) || "9");
      if (!session) throw new Error("शैक्षणिक सत्र आवश्यक है।");

      const goswara = await handlers.getGoswaraData(p);
      const students = (goswara.students || [])
        .filter(s => s.className === cls && (scheme !== "CYCLE" || s.gender === "girls"))
        .sort((a, b) => a.name.localeCompare(b.name, "hi"));

      const docId = `${scheme}_${safeDocKey(session)}_${cls}`;
      const doc = await getDocData("distribution_records", docId, { rows: [] });
      const savedMap = {};
      (doc.rows || []).forEach(r => {
        const key = normalize(r.StudentName) + "|" + normalize(r.FatherName);
        savedMap[key] = r;
      });

      const merged = students.map((st, idx) => {
        const ex = savedMap[st.name + "|" + st.father] || {};
        if (scheme === "CYCLE") {
          return {
            recordId: ex.RecordId || `CY_${session}_${idx + 1}`,
            rollNo: st.roll, studentName: st.name, fatherName: st.father, category: st.category || "सामान्य",
            eligibility: ex.Eligibility || "पात्र", cycleBrand: ex.CycleBrand || "",
            chassisNo: ex.ChassisNo || "", distributionDate: ex.DistributionDate || "",
            status: ex.Status || "लंबित", remarks: ex.Remarks || ""
          };
        }
        return {
          recordId: ex.RecordId || `TB_${session}_${cls}_${idx + 1}`,
          rollNo: st.roll, studentName: st.name, fatherName: st.father, category: st.category || "सामान्य",
          gender: st.gender, bookCount: ex.BookCount !== undefined ? ex.BookCount : "",
          distributionDate: ex.DistributionDate || "", status: ex.Status || "शेष", remarks: ex.Remarks || ""
        };
      });
      return { success: true, session, className: cls, scheme, records: merged };
    },

    async saveDistributionRecords(p) {
      await requireTeacher(p.sessionToken);
      const session = normalize(p.session);
      const scheme = normalize(p.scheme || "TEXTBOOK").toUpperCase();
      const cls = scheme === "CYCLE" ? "9" : (classDigits(p.className) || "9");
      const records = Array.isArray(p.records) ? p.records : [];
      const updatedBy = normalize(p.updatedBy) || "शिक्षक";
      const nowStr = formatNowIN();
      if (!session || !records.length) throw new Error("सुरक्षित करने के लिए कोई रिकॉर्ड उपलब्ध नहीं है।");

      const rows = records.filter(r => normalize(r.studentName)).map((rec, idx) => {
        if (scheme === "CYCLE") {
          return {
            RecordId: rec.recordId || `CY_${session}_${Date.now()}_${idx}`,
            Session: session, Class: "9", RollNo: normalize(rec.rollNo),
            StudentName: normalize(rec.studentName), FatherName: normalize(rec.fatherName),
            Category: normalize(rec.category), Eligibility: normalize(rec.eligibility) || "पात्र",
            CycleBrand: normalize(rec.cycleBrand), ChassisNo: normalize(rec.chassisNo),
            DistributionDate: normalize(rec.distributionDate), Status: normalize(rec.status) || "लंबित",
            Remarks: normalize(rec.remarks), UpdatedBy: updatedBy, UpdatedAt: nowStr
          };
        }
        return {
          RecordId: rec.recordId || `TB_${session}_${cls}_${Date.now()}_${idx}`,
          Session: session, Class: cls, RollNo: normalize(rec.rollNo),
          StudentName: normalize(rec.studentName), FatherName: normalize(rec.fatherName),
          Category: normalize(rec.category), Gender: normalize(rec.gender),
          BookCount: rec.bookCount !== "" && rec.bookCount != null ? Number(rec.bookCount) : "",
          DistributionDate: normalize(rec.distributionDate), Status: normalize(rec.status) || "शेष",
          Remarks: normalize(rec.remarks), UpdatedBy: updatedBy, UpdatedAt: nowStr
        };
      });
      await setDocData("distribution_records", `${scheme}_${safeDocKey(session)}_${cls}`, { session, className: cls, scheme, rows, updatedAt: nowStr });
      return { success: true, message: "वितरण रिकॉर्ड सफलतापूर्वक सुरक्षित हो गया है।" };
    },

    // --- BOOK QUIZ & WHATSAPP TEST ---
    async saveBookQuestionsToBank(p) {
      const cls = normalize(p.className), stream = normalize(p.stream) || "General";
      const subject = normalize(p.subject), chapter = normalize(p.chapter);
      const createdBy = normalize(p.createdBy) || "Teacher";
      const questions = Array.isArray(p.questions) ? p.questions : [];
      if (!cls || !subject || !chapter) throw new Error("कक्षा, विषय और पाठ का नाम अनिवार्य है।");
      if (!questions.length) throw new Error("सहेजने के लिए कम से कम एक प्रश्न चुनें।");

      const docId = `${safeDocKey(cls)}_${safeDocKey(subject)}`;
      const doc = await getDocData("quiz_questions", docId, { rows: [] });
      const rows = Array.isArray(doc.rows) ? doc.rows : [];
      const existingSet = new Set();
      let chapterCount = 0;
      rows.forEach(r => {
        if (normalize(r.Chapter).toLowerCase() === chapter.toLowerCase()) {
          chapterCount++;
          existingSet.add(normalizeQuestionText(r.Question));
        }
      });

      const nowStr = formatNowIN();
      let savedCount = 0, skippedDuplicates = 0;
      questions.forEach((q, idx) => {
        const qText = normalize(q.question), qAns = normalize(q.answer);
        if (!qText || !qAns) return;
        const norm = normalizeQuestionText(qText);
        if (existingSet.has(norm)) { skippedDuplicates++; return; }
        existingSet.add(norm);
        const qType = normalize(q.type || "MCQ").toUpperCase();
        const opts = Array.isArray(q.options) ? q.options : [];
        rows.push({
          QuestionId: `BQ_${Date.now()}_${idx + 1}`,
          Class: cls, Stream: stream, Subject: subject, Chapter: chapter, Type: qType,
          Question: qText,
          OptionA: qType === "MCQ" ? normalize(opts[0]) : "",
          OptionB: qType === "MCQ" ? normalize(opts[1]) : "",
          OptionC: qType === "MCQ" ? normalize(opts[2]) : "",
          OptionD: qType === "MCQ" ? normalize(opts[3]) : "",
          Answer: qAns, CreatedBy: createdBy, CreatedAt: nowStr
        });
        savedCount++;
      });

      await setDocData("quiz_questions", docId, { className: cls, subject, rows, updatedAt: nowStr });
      return { savedCount, skippedDuplicates, totalInChapter: chapterCount + savedCount };
    },

    async getBookChaptersList(p) {
      const cls = normalize(p.className), stream = normalize(p.stream), subject = normalize(p.subject);
      const snap = await db.collection("quiz_questions").get();
      const chapterMap = {};
      snap.forEach(doc => {
        const rows = (doc.data() || {}).rows || [];
        rows.forEach(r => {
          if (cls && normalize(r.Class) !== cls) return;
          if (stream && stream !== "General" && normalize(r.Stream) !== stream) return;
          if (subject && normalize(r.Subject).toLowerCase() !== subject.toLowerCase()) return;
          const ch = normalize(r.Chapter);
          if (ch) chapterMap[ch] = (chapterMap[ch] || 0) + 1;
        });
      });
      return { chapters: Object.keys(chapterMap).map(ch => ({ chapter: ch, questionCount: chapterMap[ch] })) };
    },

    async getBookQuestionsByChapter(p) {
      const cls = normalize(p.className), stream = normalize(p.stream), subject = normalize(p.subject), chapter = normalize(p.chapter);
      const snap = await db.collection("quiz_questions").get();
      const questions = [];
      snap.forEach(doc => {
        const rows = (doc.data() || {}).rows || [];
        rows.forEach(r => {
          if (cls && normalize(r.Class) !== cls) return;
          if (stream && stream !== "General" && normalize(r.Stream) !== stream) return;
          if (subject && normalize(r.Subject).toLowerCase() !== subject.toLowerCase()) return;
          if (chapter && normalize(r.Chapter).toLowerCase() !== chapter.toLowerCase()) return;
          const qType = normalize(r.Type || "MCQ");
          const opts = qType === "MCQ" ? [r.OptionA, r.OptionB, r.OptionC, r.OptionD].map(normalize).filter(Boolean) : [];
          questions.push({
            questionId: normalize(r.QuestionId), className: normalize(r.Class),
            stream: normalize(r.Stream), subject: normalize(r.Subject), chapter: normalize(r.Chapter),
            type: qType, question: normalize(r.Question), options: opts, answer: normalize(r.Answer)
          });
        });
      });
      return { questions };
    },

    async createWhatsAppBookTest(p) {
      const title = normalize(p.title), cls = normalize(p.className), stream = normalize(p.stream) || "General";
      const subject = normalize(p.subject), chapter = normalize(p.chapter);
      const durationMinutes = Math.max(1, parseInt(p.durationMinutes, 10) || 15);
      const showAnswers = p.showAnswers === false ? "NO" : "YES";
      const createdBy = normalize(p.createdBy) || "Teacher";
      const questionIds = Array.isArray(p.questionIds) ? p.questionIds : [];
      if (!title || !cls || !subject || !questionIds.length) {
        throw new Error("परीक्षा का शीर्षक, कक्षा, विषय और कम से कम एक प्रश्न चुनना अनिवार्य है।");
      }

      const doc = await getDocData("school_data", "published_tests", { rows: [] });
      const rows = Array.isArray(doc.rows) ? doc.rows : [];
      const existing = new Set(rows.map(r => normalize(r.TestCode).toUpperCase()));
      const chars = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
      let testCode = "";
      for (let a = 0; a < 25; a++) {
        let c = "";
        for (let i = 0; i < 5; i++) c += chars[Math.floor(Math.random() * chars.length)];
        if (!existing.has(c)) { testCode = c; break; }
      }
      if (!testCode) testCode = "T" + String(Date.now()).slice(-4);

      rows.push({
        TestCode: testCode, Title: title, Class: cls, Stream: stream, Subject: subject, Chapter: chapter,
        DurationMinutes: durationMinutes, QuestionIdsJson: JSON.stringify(questionIds),
        TotalMarks: questionIds.length, ShowAnswersAfterSubmit: showAnswers,
        CreatedBy: createdBy, CreatedAt: formatNowIN(), IsActive: "YES"
      });
      await setDocData("school_data", "published_tests", { rows, updatedAt: formatNowIN() });
      return { testCode, title, className: cls, subject, chapter, durationMinutes, totalQuestions: questionIds.length, totalMarks: questionIds.length };
    },

    async getPublicBookTest(p) {
      const code = normalize(p.testCode).toUpperCase();
      if (!code) throw new Error("परीक्षा कोड अमान्य है।");
      const tDoc = await getDocData("school_data", "published_tests", { rows: [] });
      const testRow = (tDoc.rows || []).find(r => normalize(r.TestCode).toUpperCase() === code);
      if (!testRow) throw new Error("यह परीक्षा लिंक उपलब्ध नहीं है या कोड गलत है।");
      if (normalize(testRow.IsActive).toUpperCase() === "NO") throw new Error("शिक्षक द्वारा यह परीक्षा बंद कर दी गई है।");

      const questionIds = JSON.parse(testRow.QuestionIdsJson || "[]");
      const qSnap = await db.collection("quiz_questions").get();
      const qMap = {};
      qSnap.forEach(doc => {
        ((doc.data() || {}).rows || []).forEach(r => {
          const id = normalize(r.QuestionId);
          const qType = normalize(r.Type || "MCQ");
          qMap[id] = {
            questionId: id, type: qType, question: normalize(r.Question),
            options: qType === "MCQ" ? [r.OptionA, r.OptionB, r.OptionC, r.OptionD].map(normalize).filter(Boolean) : []
          };
        });
      });
      const orderedQuestions = questionIds.map(id => qMap[id]).filter(Boolean);
      return {
        testCode: code, title: normalize(testRow.Title), className: normalize(testRow.Class),
        stream: normalize(testRow.Stream), subject: normalize(testRow.Subject), chapter: normalize(testRow.Chapter),
        durationMinutes: Number(testRow.DurationMinutes) || 15,
        totalMarks: orderedQuestions.length, questions: orderedQuestions
      };
    },

    async submitPublicBookTest(p) {
      const code = normalize(p.testCode).toUpperCase();
      const studentName = normalize(p.studentName), fatherName = normalize(p.fatherName);
      const studentClass = normalize(p.studentClass), timeTakenSec = Number(p.timeTakenSec) || 0;
      const studentAnswers = (p.answers && typeof p.answers === "object") ? p.answers : {};
      if (!code || !studentName || !fatherName) throw new Error("विद्यार्थी का नाम और पिता का नाम अनिवार्य है।");

      const tDoc = await getDocData("school_data", "published_tests", { rows: [] });
      const testRow = (tDoc.rows || []).find(r => normalize(r.TestCode).toUpperCase() === code);
      if (!testRow) throw new Error("परीक्षा रिकॉर्ड नहीं मिला।");

      const questionIds = JSON.parse(testRow.QuestionIdsJson || "[]");
      const showAnswers = normalize(testRow.ShowAnswersAfterSubmit || "YES").toUpperCase() !== "NO";
      const qSnap = await db.collection("quiz_questions").get();
      const qMap = {};
      qSnap.forEach(doc => {
        ((doc.data() || {}).rows || []).forEach(r => { qMap[normalize(r.QuestionId)] = r; });
      });

      let score = 0, totalMarks = 0;
      const review = [];
      questionIds.forEach(id => {
        const q = qMap[id];
        if (!q) return;
        totalMarks++;
        const given = normalize(studentAnswers[id]);
        const correct = normalize(q.Answer);
        const isCorrect = normalizeQuestionText(given) !== "" && normalizeQuestionText(given) === normalizeQuestionText(correct);
        if (isCorrect) score++;
        review.push({
          questionId: id, question: normalize(q.Question),
          studentAnswer: given || "(छोड़ा गया)",
          correctAnswer: showAnswers ? correct : "", isCorrect
        });
      });

      const percentage = totalMarks > 0 ? Math.round((score / totalMarks) * 100) : 0;
      const resultId = "RES_" + Date.now();
      const nowStr = formatNowIN();

      const rDoc = await getDocData("quiz_results", code, { rows: [] });
      const rRows = Array.isArray(rDoc.rows) ? rDoc.rows : [];
      rRows.push({
        ResultId: resultId, TestCode: code, TestTitle: normalize(testRow.Title), Class: normalize(testRow.Class),
        StudentName: studentName, FatherName: fatherName, StudentClass: studentClass || normalize(testRow.Class),
        Score: score, TotalMarks: totalMarks, Percentage: percentage + "%",
        TimeTakenSec: timeTakenSec, AnswersJson: JSON.stringify(studentAnswers), SubmittedAt: nowStr
      });
      await setDocData("quiz_results", code, { testCode: code, rows: rRows, updatedAt: nowStr });
      return { resultId, testCode: code, testTitle: normalize(testRow.Title), studentName, score, totalMarks, percentage, showAnswers, review };
    },

    async getBookTestResults(p) {
      const code = normalize(p.testCode).toUpperCase();
      const tDoc = await getDocData("school_data", "published_tests", { rows: [] });
      const meta = {};
      (tDoc.rows || []).forEach(r => {
        meta[normalize(r.TestCode).toUpperCase()] = { stream: normalize(r.Stream), subject: normalize(r.Subject) };
      });

      const results = [];
      const pushRows = rows => {
        (rows || []).forEach(r => {
          const rc = normalize(r.TestCode).toUpperCase();
          const m = meta[rc] || { stream: "", subject: "" };
          results.push({
            resultId: normalize(r.ResultId), testCode: rc, testTitle: normalize(r.TestTitle),
            className: normalize(r.Class), stream: m.stream, subject: m.subject,
            studentName: normalize(r.StudentName), fatherName: normalize(r.FatherName),
            studentClass: normalize(r.StudentClass), score: Number(r.Score) || 0,
            totalMarks: Number(r.TotalMarks) || 0, percentage: normalize(r.Percentage),
            timeTakenSec: Number(r.TimeTakenSec) || 0, submittedAt: normalize(r.SubmittedAt)
          });
        });
      };

      if (code) {
        const d = await getDocData("quiz_results", code, { rows: [] });
        pushRows(d.rows);
      } else {
        const snap = await db.collection("quiz_results").get();
        snap.forEach(doc => pushRows((doc.data() || {}).rows));
      }
      return { results };
    }
  };

  // =========================================================================
  // 6. TRANSPARENT FETCH INTERCEPTOR
  // =========================================================================
  const originalFetch = window.fetch.bind(window);
  window.fetch = async function (input, init) {
    const url = typeof input === "string" ? input : (input && input.url) || "";
    const isTargetApi = url.includes("smart-school-api.yugeshdiwan83.workers.dev");
    const method = (init && init.method ? init.method : "GET").toUpperCase();

    if (!isTargetApi || method !== "POST" || !init || !init.body) {
      return originalFetch(input, init);
    }

    let payload;
    try {
      payload = JSON.parse(init.body);
    } catch (e) {
      return originalFetch(input, init);
    }

    const action = payload && payload.action;
    if (!action || PASSTHROUGH_ACTIONS.has(action) || !handlers[action]) {
      return originalFetch(input, init);
    }

    if (!initFirebase()) {
      return originalFetch(input, init);
    }

    try {
      const data = await handlers[action](payload, originalFetch);
      return new Response(JSON.stringify({ success: true, data }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    } catch (err) {
      return new Response(JSON.stringify({ success: false, message: err && err.message ? err.message : String(err) }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    }
  };
})();
