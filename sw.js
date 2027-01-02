const CACHE_NAME = "smart-school-live";

// 1. तुरंत इंस्टॉल हों
self.addEventListener("install", () => {
  self.skipWaiting();
});

// 2. शिक्षकों के फ़ोन से पुराने सभी कैश अपने आप साफ़ करें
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

// 3. HTML हमेशा सीधे ताज़ा खुले + JS/CSS तेज़ स्पीड के साथ खुद अपडेट हों
self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;

  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;

  const isHtmlPage =
    event.request.mode === "navigate" ||
    url.pathname === "/" ||
    url.pathname.endsWith(".html");

  // HTML को सीधे सर्वर से आने दें (हमेशा नया अपडेट, कोई ERR_FAILED नहीं)
  if (isHtmlPage) return;

  // JS, CSS और आइकन: तुरंत कैश से दिखाएँ और पीछे से ताज़ा कॉपी सेव कर लें
  event.respondWith(
    caches.open(CACHE_NAME).then(async (cache) => {
      const cached = await cache.match(event.request);
      const networkPromise = fetch(event.request, { cache: "no-store" })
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
