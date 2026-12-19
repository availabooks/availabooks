// The service worker that makes Author Tools an installable app (manifest.webmanifest, js/install-app.js).
//
// It is not called sw.js: js/preview/host.js forgetOldPreviews() unregisters any /sw.js, the name an earlier
// version's preview worker had.
//
// Every request still goes to the network first, so a deploy shows at once, exactly as without this worker. A
// copy of each of the app's own files is kept as it passes, and used only when the network can't be reached, so
// the installed app still opens (and says what it couldn't reach) rather than showing the browser's offline page.
// GitHub, the author's cloud and every other origin are left alone: nothing of theirs is cached.

const CACHE = "author-tools-app-v1";
// Nothing big is kept: the app's own files are all far smaller.
const MAX_KEPT_BYTES = 5 * 1024 * 1024;

self.addEventListener("install", () => self.skipWaiting());

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      for (const name of await caches.keys()) if (name.startsWith("author-tools-app-") && name !== CACHE) await caches.delete(name);
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  // Source maps are for developers, and big; ranges are partial bodies Cache Storage can't keep.
  if (url.pathname.endsWith(".map") || request.headers.has("range")) return;
  event.respondWith(networkFirst(request, event));
});

async function networkFirst(request, event) {
  const cache = await caches.open(CACHE);
  // One copy per file: the query string (a deep link's ?repo=…) doesn't make another page.
  const url = new URL(request.url);
  const key = url.origin + url.pathname;
  try {
    const response = await fetch(request);
    const size = Number(response.headers.get("content-length") || 0);
    if (response.ok && response.type === "basic" && size <= MAX_KEPT_BYTES) event.waitUntil(cache.put(key, response.clone()));
    return response;
  } catch (error) {
    const kept = await cache.match(key);
    if (kept) return kept;
    throw error;
  }
}
