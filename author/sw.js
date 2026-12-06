// Serves book previews. The app builds a book in the browser and puts the
// built pages into Cache Storage under <app>/preview/<id>/...; this worker
// answers the preview iframe's requests from there, so chapter links, images
// and book.json behave as they do on the published site. Files the app
// didn't put there up front (images and narration clips, downloaded only when
// a page asks for them) are requested from the app page, which holds the
// GitHub token.

const CACHE = "author-tools-preview";
const MISS_TIMEOUT_MS = 60000;

const TYPES = {
  html: "text/html; charset=utf-8",
  json: "application/json; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  css: "text/css; charset=utf-8",
  txt: "text/plain; charset=utf-8",
  md: "text/plain; charset=utf-8",
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  mp3: "audio/mpeg",
  mp4: "video/mp4",
  pdf: "application/pdf",
};

function typeFor(path) {
  const ext = /\.([a-z0-9]+)$/i.exec(path)?.[1]?.toLowerCase();
  return TYPES[ext] || "application/octet-stream";
}

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

const previewRoot = () => new URL("preview/", self.registration.scope).pathname;

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (url.origin !== location.origin || !url.pathname.startsWith(previewRoot()) || event.request.method !== "GET") return;
  event.respondWith(serve(url));
});

async function serve(url) {
  let path = decodeURIComponent(url.pathname);
  if (path.endsWith("/")) path += "index.html";
  const key = new URL(path, location.origin).href;
  const cache = await caches.open(CACHE);
  const hit = await cache.match(key);
  if (hit) return hit;

  // previews/<id>/<file>: ask the app for it.
  const rest = path.slice(previewRoot().length);
  const slash = rest.indexOf("/");
  if (slash > 0) {
    const reply = await askApp({ previewId: rest.slice(0, slash), path: rest.slice(slash + 1) });
    if (reply?.bytes) {
      const response = new Response(reply.bytes, { headers: { "Content-Type": typeFor(path) } });
      await cache.put(key, response.clone());
      return response;
    }
  }
  return new Response(`Not in this preview: ${rest}`, { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8" } });
}

/** Asks each open app page (not a preview frame) for a file; the first answer wins. */
async function askApp(request) {
  // includeUncontrolled: on a first visit the app page loaded before this worker did.
  const pages = (await self.clients.matchAll({ type: "window", includeUncontrolled: true })).filter(
    (client) => !new URL(client.url).pathname.startsWith(previewRoot()),
  );
  if (!pages.length) return null;
  return new Promise((resolve) => {
    let pending = pages.length;
    const timer = setTimeout(() => resolve(null), MISS_TIMEOUT_MS);
    for (const page of pages) {
      const channel = new MessageChannel();
      channel.port1.onmessage = (event) => {
        if (event.data?.bytes) {
          clearTimeout(timer);
          resolve(event.data);
        } else if (--pending === 0) {
          clearTimeout(timer);
          resolve(null);
        }
      };
      page.postMessage({ type: "preview-miss", ...request }, [channel.port2]);
    }
  });
}
