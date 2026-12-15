// Encore service worker (optimization batch, 2026-12-15).
// Rules, in order:
//  - /api/* : network-only. Shows/prices/personal data are NEVER
//    cached here, so stale listings can never pose as fresh.
//  - navigations: network-first, cached shell only as offline
//    fallback (the shell then shows its own honest empty states).
//  - /assets/* (hashed, immutable): cache-first.
//  - images: stale-while-revalidate, trimmed to a small cap.
//  - everything else same-origin GET: network-first w/ cache fallback.
// Update flow: new SW skipWaiting + clients.claim; hashed assets
// mean an old shell can never load a mismatched bundle, and the
// next navigation fetches fresh HTML, so users are never stranded.
const VERSION = "encore-sw-v1";
const SHELL = `${VERSION}-shell`;
const ASSETS = `${VERSION}-assets`;
const IMAGES = `${VERSION}-images`;
const IMAGE_CAP = 120;

self.addEventListener("install", (e) => {
  e.waitUntil((async () => {
    const cache = await caches.open(SHELL);
    await cache.addAll(["/", "/manifest.webmanifest",
      "/icon-192.png", "/icon-512.png"]).catch(() => {});
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (e) => {
  e.waitUntil((async () => {
    for (const key of await caches.keys())
      if (!key.startsWith(VERSION)) await caches.delete(key);
    await self.clients.claim();
  })());
});

async function trim(cacheName, cap) {
  const cache = await caches.open(cacheName);
  const keys = await cache.keys();
  for (let i = 0; i < keys.length - cap; i++)
    await cache.delete(keys[i]);
}

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.pathname.startsWith("/api/")) return; // network-only
  if (req.mode === "navigate") {
    e.respondWith((async () => {
      try {
        const res = await fetch(req);
        // Only a successful HTML shell may become the offline
        // fallback — an error/JSON response must never pose as it.
        if (res.ok &&
            (res.headers.get("content-type") ?? "").includes("text/html")) {
          const cache = await caches.open(SHELL);
          cache.put("/", res.clone()).catch(() => {});
        }
        return res;
      } catch {
        const cache = await caches.open(SHELL);
        return (await cache.match("/")) ??
          new Response("Encore is offline. Reconnect and reload.",
            { status: 503, headers: { "Content-Type": "text/plain" } });
      }
    })());
    return;
  }
  if (url.origin === self.location.origin &&
      url.pathname.startsWith("/assets/")) {
    e.respondWith((async () => {
      const cache = await caches.open(ASSETS);
      const hit = await cache.match(req);
      if (hit) return hit;
      const res = await fetch(req);
      if (res.ok) cache.put(req, res.clone()).catch(() => {});
      return res;
    })());
    return;
  }
  if (req.destination === "image") {
    e.respondWith((async () => {
      const cache = await caches.open(IMAGES);
      const hit = await cache.match(req);
      const refresh = fetch(req).then((res) => {
        if (res.ok || res.type === "opaque") {
          cache.put(req, res.clone()).catch(() => {});
          trim(IMAGES, IMAGE_CAP).catch(() => {});
        }
        return res;
      }).catch(() => hit);
      return hit ?? refresh;
    })());
  }
});
