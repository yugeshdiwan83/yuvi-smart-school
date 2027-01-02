const CACHE_NAME = "smart-school-v18-fix";
const CORE_ASSETS = [
  "./manifest.json",
  "./firebase-config.js",
  "./firebase-bridge.js",
  "./bottom-nav.js"
];

// 1. इंस्टॉल और सुरक्षित प्री-कैश (HTML को प्री-कैश से बाहर रखा है ताकि रीडायरेक्ट एरर न आए)
self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) =>
      Promise.allSettled(CORE_ASSETS.map((asset) => cache.add(asset)))
    )
  );
  self.skipWaiting();
});

// 2. पुराने सभी कैश हटाकर तुरंत नया वर्ज़न लागू करें
self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) =>
        Promise.all(
          keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

// 3. HTML पेजों को सीधे ब्राउज़र से खुलने दें (ERR_FAILED हमेशा के लिए खत्म)
//    और JS/CSS/आइकन को तेज़ Cache-First से चलाएँ
self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;

  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;

  const isHtmlPage =
    event.request.mode === "navigate" ||
    url.pathname === "/" ||
    url.pathname.endsWith(".html");

  // HTML नेविगेशन को सीधे Cloudflare/ब्राउज़र पर जाने दें — कोई ERR_FAILED नहीं आएगा
  if (isHtmlPage) return;

  // बाकी स्टैटिक फ़ाइलों (JS, CSS, आइकन) के लिए तेज़ Cache-First + बैकग्राउंड अपडेट
  event.respondWith(
    caches.open(CACHE_NAME).then(async (cache) => {
      const cached = await cache.match(event.request);
      const networkPromise = fetch(event.request)
        .then((res) => {
          if (res && res.status === 200 && res.type === "basic" && !res.redirected) {
            cache.put(event.request, res.clone());
          }
          return res;
        })
        .catch(() => null);

      if (cached) {
        event.waitUntil(networkPromise);
        return cached;
      }
      return (await networkPromise) || fetch(event.request);
    })
  );
});
