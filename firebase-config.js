/**
 * ============================================================
 * SMART SCHOOL - FIREBASE CONFIGURATION (READY TO USE)
 * ============================================================
 */
window.SMART_SCHOOL_FIREBASE_CONFIG = {
  apiKey: "AIzaSyCedFeLIBthGcBjwoYYKXbwyBvlmyxcugo",
  authDomain: "yuvi-smart-school.firebaseapp.com",
  projectId: "yuvi-smart-school",
  storageBucket: "yuvi-smart-school.firebasestorage.app",
  messagingSenderId: "229973588405",
  appId: "1:229973588405:web:cd95d057c77ef5636b41fc",
  measurementId: "G-PJCF95YF3E"
};

// एडमिन पैनल (admin.html) और नए प्रवेश का सुरक्षित PIN
window.SMART_SCHOOL_ADMIN_PIN = "13200300011";

// पासवर्ड रीसेट कोड (Code.gs के अनुसार)
window.SMART_SCHOOL_RESET_CODES = {
  teacher: "teacher0123",
  student: "student0123"
};

// डिफ़ॉल्ट अधिकृत शिक्षक आईडी (admin.html में शिक्षक जोड़ने पर स्वतः अपडेट होती हैं)
window.SMART_SCHOOL_DEFAULT_TEACHER_IDS = [
  "20200060052", "20200070722", "20200060008", "20200070731",
  "66200460013", "20200060021", "6200490030", "11200770431",
  "08200160038", "20200070723", "20200060024", "11200770186",
  "20200060053", "20200060005", "20200100452", "13200300011"
];

// पुराना Cloudflare Worker URL (केवल AI क्विज़ और PDF अपलोड सुरक्षित रखने हेतु)
window.SMART_SCHOOL_FALLBACK_API = "https://smart-school-api.yugeshdiwan83.workers.dev";
