/* Sumo service worker: web pushes + app-shell caching (2026-12-15 perf).
 * Push/notificationclick handlers below are unchanged. Caching is narrow:
 * cache-first ONLY for same-origin app.js/styles.css/lang-<code>.js
 * carrying the ?v=
 * version stamp (immutable per APP_V), network-first for navigations with
 * a cached-index fallback. Cross-origin and Supabase/API requests are
 * never intercepted. Bump SHELL_V together with APP_V in index.html on
 * every frontend deploy; old shell caches are deleted on activate.
 * Served from the site root (deployed as repo-root sw.js); registration
 * resolves it against the served page, so both the custom domain and the
 * /sumo-inventory/ path work. */
const SHELL_V = "20261223b";
const SHELL_CACHE = "sumo-shell-" + SHELL_V;

self.addEventListener("install", (event) => {
  // Precache this version's shell best-effort, then take over promptly so
  // the new cache rules apply on the next launch (push subscription is
  // tied to the registration, not the worker version, so it survives).
  event.waitUntil((async () => {
    try {
      const cache = await caches.open(SHELL_CACHE);
      await Promise.allSettled([
        cache.add("./app.js?v=" + SHELL_V),
        cache.add("./styles.css?v=" + SHELL_V),
        cache.add("./"),
      ]);
    } catch (e) { /* caching is an optimization, never a blocker */ }
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    try {
      const keys = await caches.keys();
      await Promise.all(keys
        .filter((k) => k.startsWith("sumo-shell-") && k !== SHELL_CACHE)
        .map((k) => caches.delete(k)));
    } catch (e) { /* noop */ }
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  let url;
  try { url = new URL(req.url); } catch (e) { return; }
  if (url.origin !== self.location.origin) return; // never cache API/cross-origin
  const isVersionedAsset =
    (url.pathname.endsWith("/app.js") || url.pathname.endsWith("/styles.css") ||
     /\/lang-(es|ko|id)\.js$/.test(url.pathname)) &&
    url.searchParams.has("v");
  if (isVersionedAsset) {
    // Immutable per version stamp: cache-first, fill on miss.
    event.respondWith((async () => {
      const cache = await caches.open(SHELL_CACHE);
      const hit = await cache.match(req);
      if (hit) return hit;
      const res = await fetch(req);
      if (res && res.ok) cache.put(req, res.clone());
      return res;
    })());
    return;
  }
  if (req.mode === "navigate") {
    // Network-first so a new APP_V is picked up immediately; cached index
    // (which references its matching cached app.js) only when offline.
    event.respondWith((async () => {
      try {
        const res = await fetch(req);
        if (res && res.ok) {
          const cache = await caches.open(SHELL_CACHE);
          cache.put("./", res.clone());
        }
        return res;
      } catch (e) {
        const cache = await caches.open(SHELL_CACHE);
        const hit = await cache.match("./");
        if (hit) return hit;
        throw e;
      }
    })());
  }
});

self.addEventListener("push", (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch (e) { data = {}; }
  const title = data.title || "Sumo";
  const body = data.body || "";
  const url = data.url || "#/";
  event.waitUntil(self.registration.showNotification(title, { body, data: { url } }));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const raw = (event.notification.data && event.notification.data.url) || "#/";
  let target;
  try { target = new URL(raw, self.registration.scope).href; } catch (e) { target = self.registration.scope; }
  event.waitUntil((async () => {
    const all = await clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const client of all) {
      try {
        // Best-effort deep link: navigate the open tab when the platform
        // allows it (iOS may refuse navigate and just focus — the app
        // then opens to wherever it was, not the pushed route).
        if ("navigate" in client) await client.navigate(target);
        await client.focus();
        return;
      } catch (e) { /* try the next client */ }
    }
    try { await clients.openWindow(target); } catch (e) { /* iOS may refuse: app opens to home */ }
  })());
});
