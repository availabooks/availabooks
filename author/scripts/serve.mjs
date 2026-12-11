// Serves the app from this folder for local work, laid out as on GitHub Pages:
// build/ is the repository's build library, and vendor/pandoc/ is build/vendor/pandoc/.
// The preview site (preview-host/public/, preview.availabooks.org) is served on the next port, its own
// origin as in production (preview-host/public/origins.js pairs the two).
//   npm run serve          (bundles first; then open http://localhost:8080/; previews on :8081)
//   node scripts/serve.mjs [port]
// Service workers need a secure origin; localhost counts as one.

import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { dirname, extname, join, normalize, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const buildDir = join(root, "..", "build");
// URL prefix -> folder on disk; the first match wins, and the app folder is the fallback.
const MOUNTS = [
  ["/build/vendor/", null], // not served here: the app loads pandoc from /vendor/pandoc/
  ["/vendor/pandoc/", join(buildDir, "vendor", "pandoc")],
  ["/build/", buildDir],
  ["/", root],
];
const port = Number(process.argv[2] || process.env.PORT || 8080);
const previewDir = join(root, "preview-host", "public");

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".wasm": "application/wasm",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

function serve(mounts) {
  return async (request, response) => {
    const url = new URL(request.url, "http://localhost");
    const pathname = decodeURIComponent(url.pathname);
    const [prefix, base] = mounts.find(([prefix]) => pathname.startsWith(prefix));
    if (!base || pathname.includes("/node_modules/")) {
      response.writeHead(404, { "Content-Type": "text/plain" }).end("Not found");
      return;
    }
    let path = normalize(join(base, pathname.slice(prefix.length)));
    if (!path.startsWith(base + sep) && path !== base) {
      response.writeHead(403).end();
      return;
    }
    try {
      if ((await stat(path)).isDirectory()) path = join(path, "index.html");
      const body = await readFile(path);
      response.writeHead(200, {
        "Content-Type": TYPES[extname(path)] || "application/octet-stream",
        "Cache-Control": "no-store",
      });
      response.end(body);
    } catch {
      response.writeHead(404, { "Content-Type": "text/plain" }).end("Not found");
    }
  };
}

createServer(serve(MOUNTS)).listen(port, () => console.log(`Author Tools at http://localhost:${port}/`));
createServer(serve([["/", previewDir]])).listen(port + 1, () =>
  console.log(`Book previews at http://localhost:${port + 1}/`),
);
