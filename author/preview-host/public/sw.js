// Serves book previews from Cache Storage at /p/<id>/..., as the published site would, so chapter
// links, images and book.json work. index.html (host.js) stores each book's pages there. Images and
// narration clips are fetched only when a page asks for them: this asks the preview pages (index.html,
// each in an Author Tools frame), which pass the question to Author Tools, which holds the GitHub token.

const CACHE = "book-previews";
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

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (url.origin !== location.origin || !url.pathname.startsWith("/p/") || event.request.method !== "GET") return;
  event.respondWith(serve(url, event.request));
});

async function serve(url, request) {
  let path = decodeURIComponent(url.pathname);
  if (path.endsWith("/")) path += "index.html";
  const key = new URL(path, location.origin).href;
  const cache = await caches.open(CACHE);
  const hit = await cache.match(key);
  if (hit) return withRange(hit, request);

  // /p/<id>/<file>: ask Author Tools for it.
  const [, , previewId, ...rest] = path.split("/");
  if (previewId && rest.length) {
    const reply = await askAuthorTools({ previewId, path: rest.join("/") });
    if (reply?.bytes) {
      const response = new Response(reply.bytes, { headers: { "Content-Type": typeFor(path) } });
      await cache.put(key, response.clone());
      return withRange(response, request);
    }
  }
  return new Response(
    "This preview isn't here any more. Build it again in Author Tools.",
    { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8" } },
  );
}

/**
 * Safari plays audio only from responses that honour Range requests (206), so narration clips answer
 * the byte range asked for.
 */
async function withRange(response, request) {
  const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get("Range") || "");
  if (!range) return response;
  const bytes = await response.arrayBuffer();
  const size = bytes.byteLength;
  let start = range[1] === "" ? Math.max(0, size - Number(range[2])) : Number(range[1]);
  let end = range[1] !== "" && range[2] !== "" ? Math.min(Number(range[2]), size - 1) : size - 1;
  if (start >= size || start > end) {
    return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${size}` } });
  }
  return new Response(bytes.slice(start, end + 1), {
    status: 206,
    headers: {
      "Content-Type": response.headers.get("Content-Type") || "application/octet-stream",
      "Content-Range": `bytes ${start}-${end}/${size}`,
      "Content-Length": String(end - start + 1),
      "Accept-Ranges": "bytes",
    },
  });
}

/** Asks each preview page (each in an Author Tools frame) for a file; the first answer wins. */
async function askAuthorTools(request) {
  const pages = (await self.clients.matchAll({ type: "window", includeUncontrolled: true })).filter(
    (client) => !new URL(client.url).pathname.startsWith("/p/"),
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
