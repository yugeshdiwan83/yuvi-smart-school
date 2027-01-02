const CACHE_NAME = "smart-school-v17-fast";
const CORE_ASSETS = [
  "./",
  "./index.html",
  "./admin.html",
  "./manifest.json",
  "./firebase-config.js",
  "./firebase-bridge.js"
];

// 1. तुरंत इंस्टॉल और सुरक्षित प्री-कैश (एक फ़ाइल फ़ेल हो तो भी बाक़ी कैश हों)
self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) =>
      Promise.allSettled(CORE_ASSETS.map((asset) => cache.add(asset)))
    )
  );
  self.skipWaiting();
});

// 2. पुराना कैश हटाकर तुरंत नियंत्रण लें
self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))
      )
    ).then(() => self.clients.claim())
  );
});

// 3. फ़ेच रणनीति: HTML में तुरंत कैश + बैकग्राउंड अपडेट, बाकी फ़ाइलों में Cache-First
self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;

  const url = new URL(event.request.url);
  // बाहरी API / Firebase कॉल्स को सीधे जाने दें
  if (url.origin !== self.location.origin) return;

  const isHtmlPage =
    event.request.mode === "navigate" ||
    url.pathname === "/" ||
    url.pathname.endsWith(".html");

  if (isHtmlPage) {
    event.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => {
        const cached = await cache.match(event.request, { ignoreSearch: true });
        const networkPromise = fetch(event.request)
          .then((res) => {
            if (res && res.status === 200 && res.type === "basic") {
              cache.put(event.request, res.clone());
            }
            return res;
          })
          .catch(() => null);

        if (cached) {
          event.waitUntil(networkPromise);
          return cached;
        }
        return (await networkPromise) || (await cache.match("./index.html")) || (await cache.match("./")) || fetch(event.request);
      })
    );
    return;
  }

  // बाकी फ़ाइलों (आइकन, JS, CSS आदि) के लिए Cache-First + बैकग्राउंड अपडेट
  event.respondWith(
    caches.open(CACHE_NAME).then(async (cache) => {
      const cached = await cache.match(event.request);
      const networkPromise = fetch(event.request)
        .then((res) => {
          if (res && res.status === 200 && res.type === "basic") {
            cache.put(event.request, res.clone());
          }
          return res;
        })
        .catch(() => null);

      if (cached) {
        event.waitUntil(networkPromise);
        return cached;
      }
      return (await networkPromise) || Response.error();
    })
  );
});
