// Lays out the author app as it is served, from a checkout that has run `npm run bundle -w author`:
//   /                the app (index.html, start.html, the manifest, app-sw.js, icons/, css/, js/, gen/, and preview-host/public/origins.js)
//   /build/          the build library's plain modules (the page's import map points there)
//
//   node scripts/layout.mjs <out>
//
// GitHub Pages (.github/workflows/deploy-author.yml) and PR previews on Cloudflare
// (.github/workflows/preview-author.yml) serve it as it is. The build itself, with the markdown converter,
// is in gen/worker.js.

import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const buildDir = join(root, "..", "build");
const APP_FILES = ["index.html", "start.html", "CNAME", ".nojekyll", "manifest.webmanifest", "app-sw.js", "icons", "css", "js", "gen"];
// The one file the app shares with the preview site (preview-host/, deployed on its own).
const SHARED_FILES = ["preview-host/public/origins.js"];

function main(argv) {
  const out = argv.find((arg) => !arg.startsWith("--"));
  if (!out) throw new Error("Usage: node scripts/layout.mjs <out>");
  const site = resolve(out);
  if (!existsSync(join(root, "gen"))) throw new Error("gen/ is missing: run `npm run bundle -w author` first.");

  rmSync(site, { recursive: true, force: true });
  mkdirSync(join(site, "build"), { recursive: true });
  for (const name of APP_FILES) cpSync(join(root, name), join(site, name), { recursive: true });
  for (const name of SHARED_FILES) {
    mkdirSync(dirname(join(site, name)), { recursive: true });
    cpSync(join(root, name), join(site, name));
  }
  for (const name of readdirSync(buildDir)) {
    if (name.endsWith(".js")) cpSync(join(buildDir, name), join(site, "build", name));
  }

  let files = 0;
  let size = 0;
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      const info = statSync(full);
      if (info.isDirectory()) walk(full);
      else (files++, (size += info.size));
    }
  };
  walk(site);
  console.log(`Laid out ${files} files (${(size / 1024 / 1024).toFixed(1)} MB) in ${site}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(`error: ${error.message}`);
    process.exit(1);
  }
}
