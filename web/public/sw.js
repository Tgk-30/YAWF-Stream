// YAWF Stream service worker - app-shell offline support.
//
// Strategy:
//  - Hashed, immutable build assets (/assets/*): cache-first (instant,
//    offline-safe; the hash in the filename guarantees freshness).
//  - Stable resources such as icons: network-first so a release can replace
//    bytes without changing a public URL.
//  - Navigations and everything else same-origin: network-first, falling back to
//    the last stored copy when the server can't be reached. That includes
//    /server-mode.js: without it a server's app would start like a new, empty one
//    instead of saying that the server is away.
//  - NEVER touch the API, the stream proxy, or videos.
const CACHE_NAME = "yawf-stream-shell-v4";
const SHELL_ASSETS = [
  "/",
  "/server-mode.js",
  "/manifest.webmanifest",
  "/icons/icon-128.png",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
  "/icons/icon-180.png",
  "/icons/icon-maskable-512.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(SHELL_ASSETS))
      .catch(() => undefined),
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))),
      ),
  );
  self.clients.claim();
});

function cachePut(request, response) {
  if (!response || response.status !== 200 || response.type !== "basic") return;
  const clone = response.clone();
  caches.open(CACHE_NAME).then((cache) => {
    cache.put(request, clone).catch(() => undefined);
  });
}

// A page that is closing or reloading can't finish its own requests, so it asks
// the worker to tell the server to stop converting the film it was playing.
const STOP_CONVERTING = /\/api\/stream\/[A-Za-z0-9_-]{1,120}\/transcode\/release$/;
self.addEventListener("message", (event) => {
  const message = event.data;
  if (message == null || message.type !== "yawf:stop-converting") return;
  const url = new URL(String(message.url), self.location.origin);
  if (url.origin !== self.location.origin || !STOP_CONVERTING.test(url.pathname) || url.search !== "") return;
  event.waitUntil(
    fetch(url.href, {
      method: "POST",
      credentials: "include",
      cache: "no-store",
      redirect: "error",
      headers: { "content-type": "application/json", "x-csrf-token": String(message.csrf) },
      body: JSON.stringify({ generation: String(message.generation), closed: true }),
    }).catch(() => undefined),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  const url = new URL(request.url);

  if (request.method !== "GET") return;
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/api/")) return;
  if (url.pathname.startsWith("/stream/")) return;
  // Safari plays a video only in parts, and a request sent from here would lose
  // the header that asks for one.
  if (request.destination === "video" || request.headers.has("range")) return;
  // The native Android TV app owns its startup retry and offline screen. Let
  // its first document load straight from the network; browsers keep the
  // offline shell and the TV still reuses the cached hashed assets.
  if (request.mode === "navigate" && url.pathname === "/tv" && url.search === "?native_tv=1") return;

  // Hashed immutable assets are safe to retain cache-first.
  if (url.pathname.startsWith("/assets/")) {
    event.respondWith(
      caches.match(request).then(
        (cached) =>
          cached ??
          fetch(request).then((response) => {
            cachePut(request, response);
            return response;
          }),
      ),
    );
    return;
  }

  // The server is just as unreachable when a proxy in front of it says so.
  // A missing picture must not be answered with the start page.
  const stored = () => caches.match(request).then((cached) =>
    cached ?? (request.destination === "image" ? undefined : caches.match("/")));
  event.respondWith(
    fetch(request, { cache: "no-cache" }).then((response) => {
      if (response.status >= 500) return stored().then((cached) => cached ?? response);
      cachePut(request, response);
      return response;
    }, stored),
  );
});
