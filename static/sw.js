/* VIKAS service worker: app shell only. Audio and API calls always use the network. */
const CACHE_NAME = "vikas-shell-v4";
// Keep these query strings in sync with templates/index.html so the offline
// shell pre-caches the exact versioned URLs the page requests.
const ASSET_VERSION = "2";
const SHELL = [
  "/",
  `/static/css/app.css?v=${ASSET_VERSION}`,
  `/static/js/app.js?v=${ASSET_VERSION}`,
  `/manifest.json?v=${ASSET_VERSION}`,
  "/static/logo.jpg",
  "/static/startup.mp3",
  "/static/icons/icon-192.png",
  "/static/icons/icon-512.png",
  "/static/icons/apple-touch-icon.png"
];

const BYPASS_PREFIXES = [
  "/api/",
  "/search",
  "/related",
  "/track-art",
  "/health",
  "/sw.js"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      // "reload" bypasses the HTTP cache so conditional requests can't turn
      // into 304 responses, which Cache.add() rejects.
      .then((cache) => Promise.allSettled(
        SHELL.map((url) => cache.add(new Request(url, { cache: "reload" })))
      ))
      .catch(() => undefined)
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("message", (event) => {
  if (event.data === "SKIP_WAITING") self.skipWaiting();
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (BYPASS_PREFIXES.some((prefix) => url.pathname.startsWith(prefix))) return;

  // HTML navigations: network first so a fresh deploy is picked up, cache when offline.
  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.status === 200) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put("/", copy)).catch(() => {});
          }
          return response;
        })
        .catch(async () => {
          const cached = await caches.match(request);
          return cached || caches.match("/") || new Response("VIKAS is offline.", {
            status: 503,
            headers: { "Content-Type": "text/plain; charset=utf-8" }
          });
        })
    );
    return;
  }

  // App shell assets: network first, fall back to the cached copy when offline.
  // "reload" avoids 304 responses so the Cache Storage copy stays fresh.
  if (url.pathname.startsWith("/static/")) {
    event.respondWith(
      fetch(request, { cache: "reload" })
        .then((response) => {
          if (response.status === 200) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, copy)).catch(() => {});
          }
          return response;
        })
        .catch(async () => {
          const cached = await caches.match(request);
          return cached || new Response("", { status: 504 });
        })
    );
  }
});
