(function () {
  /* =========================================================
     1. ऑटोमैटिक ग्लोबल गोल लोडर (सभी API कॉल पर अपने आप चलेगा)
     ========================================================= */
  if (!document.getElementById("ssGlobalLoaderStyle")) {
    var lStyle = document.createElement("style");
    lStyle.id = "ssGlobalLoaderStyle";
    lStyle.textContent = [
      "@media screen {",
      "  .ss-loader-backdrop {",
      "    position: fixed !important;",
      "    inset: 0 !important;",
      "    z-index: 999999 !important;",
      "    display: flex !important;",
      "    align-items: center !important;",
      "    justify-content: center !important;",
      "    background: rgba(255, 255, 255, 0.68) !important;",
      "    backdrop-filter: blur(4px) !important;",
      "    -webkit-backdrop-filter: blur(4px) !important;",
      "    opacity: 0;",
      "    pointer-events: none;",
      "    transition: opacity 0.18s ease;",
      "  }",
      "  .ss-loader-backdrop.show {",
      "    opacity: 1 !important;",
      "    pointer-events: auto !important;",
      "  }",
      "  .ss-loader-card {",
      "    background: #ffffff !important;",
      "    border: 1px solid #e6ecf5 !important;",
      "    border-radius: 22px !important;",
      "    padding: 20px 26px !important;",
      "    display: flex !important;",
      "    flex-direction: column !important;",
      "    align-items: center !important;",
      "    gap: 12px !important;",
      "    box-shadow: 0 20px 44px -10px rgba(11, 36, 71, 0.22), 0 6px 16px -4px rgba(11, 36, 71, 0.10) !important;",
      "    transform: scale(0.94);",
      "    transition: transform 0.18s ease;",
      "  }",
      "  .ss-loader-backdrop.show .ss-loader-card { transform: scale(1) !important; }",
      "  .ss-spin-wrap { position: relative; width: 48px; height: 48px; display: grid; place-items: center; }",
      "  .ss-ring-outer {",
      "    position: absolute; inset: 0; border-radius: 50%;",
      "    border: 4px solid #e6ecf5; border-top-color: #1d4ed8; border-right-color: #0b2447;",
      "    animation: ssSpinCW 0.85s linear infinite;",
      "  }",
      "  .ss-ring-inner {",
      "    position: absolute; inset: 8px; border-radius: 50%;",
      "    border: 3px solid transparent; border-bottom-color: #d97706; border-left-color: #f59e0b;",
      "    animation: ssSpinCCW 1.15s linear infinite;",
      "  }",
      "  .ss-ring-dot { width: 8px; height: 8px; border-radius: 50%; background: #0b2447; }",
      "  @keyframes ssSpinCW { to { transform: rotate(360deg); } }",
      "  @keyframes ssSpinCCW { to { transform: rotate(-360deg); } }",
      "  .ss-loader-text { font-size: 13px; font-weight: 800; color: #0b2447; font-family: inherit; }",
      "}",
      "@media print { .ss-loader-backdrop { display: none !important; } }"
    ].join("\n");
    (document.head || document.documentElement).appendChild(lStyle);
  }

  function ensureLoaderEl() {
    var existing = document.getElementById("ssGlobalLoader");
    if (existing) return existing;
    if (!document.body) return null;
    var wrap = document.createElement("div");
    wrap.id = "ssGlobalLoader";
    wrap.className = "ss-loader-backdrop";
    wrap.setAttribute("role", "status");
    wrap.setAttribute("aria-live", "polite");
    wrap.innerHTML =
      '<div class="ss-loader-card">' +
      '  <div class="ss-spin-wrap">' +
      '    <span class="ss-ring-outer"></span>' +
      '    <span class="ss-ring-inner"></span>' +
      '    <span class="ss-ring-dot"></span>' +
      '  </div>' +
      '  <div class="ss-loader-text">डेटा लोड हो रहा है...</div>' +
      '</div>';
    document.body.appendChild(wrap);
    return wrap;
  }

  var activeApiCalls = 0;
  var showDelayTimer = null;
  var safetyHideTimer = null;

  function showGlobalLoader() {
    var el = ensureLoaderEl();
    if (el) el.classList.add("show");
    clearTimeout(safetyHideTimer);
    safetyHideTimer = setTimeout(function () {
      activeApiCalls = 0;
      hideGlobalLoader();
    }, 25000);
  }

  function hideGlobalLoader() {
    clearTimeout(showDelayTimer);
    clearTimeout(safetyHideTimer);
    var el = document.getElementById("ssGlobalLoader");
    if (el) el.classList.remove("show");
  }

  if (typeof window.fetch === "function" && !window.__ssFetchLoaderHooked) {
    window.__ssFetchLoaderHooked = true;
    var origFetch = window.fetch;
    window.fetch = function (input, init) {
      var url = typeof input === "string" ? input : (input && input.url ? input.url : "");
      var isApiCall = url.indexOf("workers.dev") !== -1 || url.indexOf("script.google.com") !== -1;
      if (!isApiCall) return origFetch.apply(this, arguments);

      activeApiCalls++;
      if (activeApiCalls === 1) {
        clearTimeout(showDelayTimer);
        showDelayTimer = setTimeout(showGlobalLoader, 180);
      }

      function onDone() {
        activeApiCalls = Math.max(0, activeApiCalls - 1);
        if (activeApiCalls === 0) hideGlobalLoader();
      }

      try {
        var p = origFetch.apply(this, arguments);
        return p.then(
          function (res) { onDone(); return res; },
          function (err) { onDone(); throw err; }
        );
      } catch (err) {
        onDone();
        throw err;
      }
    };
  }

  /* =========================================================
     2. 3D फ़्लोटिंग बॉटम पट्टी (index.html पर डुप्लिकेट नहीं बनाएगा)
     ========================================================= */
  function mountDockIfNeeded() {
    ensureLoaderEl();
    if (document.getElementById("ss3dBottomDock")) return;
    if (document.querySelector("nav.bottom-nav, nav.ss-dock-3d")) return;

    var style = document.createElement("style");
    style.id = "ss3dBottomDockStyle";
    style.textContent = [
      "@media screen {",
      "  body { padding-bottom: 102px !important; }",
      "  .ss-dock-3d {",
      "    position: fixed !important;",
      "    left: 12px !important;",
      "    right: 12px !important;",
      "    bottom: max(12px, env(safe-area-inset-bottom)) !important;",
      "    max-width: 440px !important;",
      "    width: auto !important;",
      "    min-width: 0 !important;",
      "    transform: none !important;",
      "    margin: 0 auto !important;",
      "    z-index: 99999 !important;",
      "    display: grid !important;",
      "    grid-template-columns: repeat(4, 1fr) !important;",
      "    gap: 5px !important;",
      "    padding: 8px 8px !important;",
      "    border-radius: 28px !important;",
      "    background: linear-gradient(180deg, rgba(255,255,255,0.97) 0%, rgba(238,243,251,0.94) 100%) !important;",
      "    backdrop-filter: blur(20px) !important;",
      "    -webkit-backdrop-filter: blur(20px) !important;",
      "    border: 1px solid rgba(255,255,255,0.98) !important;",
      "    box-shadow:",
      "      0 22px 40px -10px rgba(15, 37, 71, 0.28),",
      "      0 8px 18px -6px rgba(15, 37, 71, 0.16),",
      "      0 0 0 1px rgba(15, 37, 71, 0.06),",
      "      inset 0 2.5px 0 rgba(255, 255, 255, 1),",
      "      inset 0 -4px 8px rgba(15, 37, 71, 0.09) !important;",
      "  }",
      "  .ss-dock-btn {",
      "    position: relative !important;",
      "    display: flex !important;",
      "    flex-direction: column !important;",
      "    align-items: center !important;",
      "    justify-content: center !important;",
      "    gap: 3px !important;",
      "    padding: 7px 4px 6px !important;",
      "    border: 0 !important;",
      "    border-radius: 20px !important;",
      "    background: transparent !important;",
      "    color: #5b6b82 !important;",
      "    font-family: inherit !important;",
      "    font-size: 11px !important;",
      "    font-weight: 700 !important;",
      "    text-decoration: none !important;",
      "    cursor: pointer !important;",
      "    transition: transform 0.18s cubic-bezier(.22,1,.36,1), box-shadow 0.22s ease, background 0.22s ease, color 0.2s ease !important;",
      "    -webkit-tap-highlight-color: transparent !important;",
      "  }",
      "  .ss-dock-btn:active { transform: translateY(2px) scale(0.92) !important; }",
      "  .ss-dock-ico {",
      "    width: 34px !important;",
      "    height: 28px !important;",
      "    display: flex !important;",
      "    align-items: center !important;",
      "    justify-content: center !important;",
      "    border-radius: 12px !important;",
      "    transition: transform 0.22s cubic-bezier(.22,1,.36,1), background 0.22s ease, box-shadow 0.22s ease, color 0.2s ease !important;",
      "  }",
      "  .ss-dock-btn.active {",
      "    color: #0f2547 !important;",
      "    background: linear-gradient(180deg, #ffffff 0%, #e8f0fc 100%) !important;",
      "    box-shadow:",
      "      0 8px 16px -4px rgba(29, 78, 216, 0.28),",
      "      0 0 0 1px rgba(255,255,255,0.9),",
      "      inset 0 2px 0 #ffffff,",
      "      inset 0 -3px 5px rgba(15, 37, 71, 0.09) !important;",
      "    transform: translateY(-4px) !important;",
      "  }",
      "  .ss-dock-btn.active .ss-dock-ico {",
      "    background: linear-gradient(145deg, #0f2547 0%, #1d4ed8 100%) !important;",
      "    color: #ffffff !important;",
      "    box-shadow:",
      "      0 8px 16px -4px rgba(29, 78, 216, 0.5),",
      "      inset 0 1.5px 0 rgba(255,255,255,0.42),",
      "      inset 0 -2px 3px rgba(0,0,0,0.22) !important;",
      "    transform: scale(1.06) !important;",
      "  }",
      "  .ss-dock-dot {",
      "    position: absolute !important;",
      "    top: 4px !important;",
      "    right: calc(50% - 19px) !important;",
      "    width: 9px !important;",
      "    height: 9px !important;",
      "    border-radius: 50% !important;",
      "    background: #ef4444 !important;",
      "    border: 1.5px solid #ffffff !important;",
      "    box-shadow: 0 2px 6px rgba(239, 68, 68, 0.55) !important;",
      "    display: none !important;",
      "  }",
      "  .ss-dock-dot.show { display: block !important; }",
      "}",
      "@media print {",
      "  .ss-dock-3d { display: none !important; }",
      "  body { padding-bottom: 0 !important; }",
      "}"
    ].join("\n");
    (document.head || document.documentElement).appendChild(style);

    var hasNotices = false;
    try {
      var saved = JSON.parse(localStorage.getItem("ss_last_school_stats") || "{}");
      hasNotices = Number(saved.notices || 0) > 0;
    } catch (e) {}

    var nav = document.createElement("nav");
    nav.id = "ss3dBottomDock";
    nav.className = "ss-dock-3d";
    nav.setAttribute("aria-label", "मुख्य नेविगेशन");

    nav.innerHTML = [
      '<a class="ss-dock-btn active" href="./index.html?tab=home">',
      '  <span class="ss-dock-ico"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m3 10 9-7 9 7v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/><path d="M9 22V12h6v10"/></svg></span>',
      '  <span>होम</span>',
      '</a>',
      '<a class="ss-dock-btn" href="./index.html?tab=search">',
      '  <span class="ss-dock-ico"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg></span>',
      '  <span>खोजें</span>',
      '</a>',
      '<a class="ss-dock-btn" href="./index.html?tab=notice">',
      '  <span class="ss-dock-dot' + (hasNotices ? ' show' : '') + '"></span>',
      '  <span class="ss-dock-ico"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/></svg></span>',
      '  <span>सूचनाएँ</span>',
      '</a>',
      '<a class="ss-dock-btn" href="./index.html?tab=profile">',
      '  <span class="ss-dock-ico"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg></span>',
      '  <span>प्रोफ़ाइल</span>',
      '</a>'
    ].join("");

    if (document.body) document.body.appendChild(nav);
  }

  if (document.body) mountDockIfNeeded();
  else document.addEventListener("DOMContentLoaded", mountDockIfNeeded);
})();