const CACHE_NAME = "smart-school-v15";
const CORE_ASSETS = [
  "./",
  "./index.html",
  "./manifest.json",
  "./firebase-config.js",
  "./firebase-bridge.js"
];

// 1. तुरंत इंस्टॉल और एक्टिवेट
self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(CORE_ASSETS))
      .catch(() => {})
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))
      )
    ).then(() => self.clients.claim())
  );
});

// 2. HTML पेजों के लिए तेज़ Network-First (1.5 सेकंड में नेटवर्क न आए तो तुरंत कैश से खुलेगा)
self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;

  const url = new URL(event.request.url);
  // बाहरी API कॉल्स (Cloudflare / Apps Script) को सीधे जाने दें
  if (url.origin !== self.location.origin) return;

  const isHtmlPage =
    event.request.mode === "navigate" ||
    url.pathname === "/" ||
    url.pathname.endsWith(".html");

  if (isHtmlPage) {
    event.respondWith(
      caches.open(CACHE_NAME).then((cache) =>
        cache.match(event.request, { ignoreSearch: true }).then((cached) => {
          const networkPromise = fetch(event.request).then((res) => {
            if (res && res.status === 200 && res.type === "basic") {
              cache.put(event.request, res.clone());
            }
            return res;
          });

          if (!cached) {
            return networkPromise.catch(() => cache.match("./index.html"));
          }

          return new Promise((resolve) => {
            let done = false;
            const timer = setTimeout(() => {
              if (!done) {
                done = true;
                resolve(cached);
              }
            }, 1500);

            networkPromise
              .then((res) => {
                clearTimeout(timer);
                if (!done) {
                  done = true;
                  resolve(res);
                }
              })
              .catch(() => {
                clearTimeout(timer);
                if (!done) {
                  done = true;
                  resolve(cached);
                }
              });
          });
        })
      )
    );
    return;
  }

  // बाकी फ़ाइलों (आइकन, JS आदि) के लिए सामान्य तेज़ नेटवर्क-फर्स्ट
  event.respondWith(
    fetch(event.request)
      .then((res) => {
        if (res && res.status === 200 && res.type === "basic") {
          const clone = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone));
        }
        return res;
      })
      .catch(() => caches.match(event.request))
  );
});
