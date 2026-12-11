// Lays out the author app as it is served, from a checkout that has run `npm run fetch-pandoc` and
// `npm run bundle -w author`:
//   /                the app (index.html, start.html, css/, js/, gen/, and preview-host/public/origins.js)
//   /build/          the build library's plain modules (the page's import map points there) and pandoc/
//   /vendor/pandoc/  pandoc.wasm
//
//   node scripts/layout.mjs <out> [--split-wasm]
//
// GitHub Pages (.github/workflows/deploy-author.yml) serves it as it is. Cloudflare serves no file
// over 25 MiB, so PR previews (.github/workflows/preview-author.yml) pass --split-wasm: pandoc.wasm
// (about 60 MB) becomes pandoc.wasm.0, .1, ... and pandoc.wasm.parts.json, and the preview's Worker
// (../cloudflare/worker.js) joins them again when the app asks for /vendor/pandoc/pandoc.wasm.

import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const buildDir = join(root, "..", "build");
const APP_FILES = ["index.html", "start.html", "CNAME", ".nojekyll", "css", "js", "gen"];
// The one file the app shares with the preview site (preview-host/, deployed on its own).
const SHARED_FILES = ["preview-host/public/origins.js"];
export const PART_BYTES = 20 * 1024 * 1024;

/** Splits file into parts of at most partBytes next to it, with a manifest; removes the original. */
export function splitFile(file, partBytes = PART_BYTES) {
  const bytes = readFileSync(file);
  const parts = [];
  for (let start = 0, i = 0; start < bytes.length; start += partBytes, i++) {
    const name = `${file.split(/[\\/]/).pop()}.${i}`;
    const part = bytes.subarray(start, start + partBytes);
    writeFileSync(join(dirname(file), name), part);
    parts.push({ name, size: part.length });
  }
  writeFileSync(`${file}.parts.json`, JSON.stringify({ size: bytes.length, parts }, null, 2));
  rmSync(file);
  return parts;
}

function main(argv) {
  const out = argv.find((arg) => !arg.startsWith("--"));
  if (!out) throw new Error("Usage: node scripts/layout.mjs <out> [--split-wasm]");
  const site = resolve(out);
  if (!existsSync(join(root, "gen"))) throw new Error("gen/ is missing: run `npm run bundle -w author` first.");
  const wasm = join(buildDir, "vendor", "pandoc", "pandoc.wasm");
  if (!existsSync(wasm)) throw new Error("pandoc.wasm is missing: run `npm run fetch-pandoc` first.");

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
  cpSync(join(buildDir, "pandoc"), join(site, "build", "pandoc"), { recursive: true });
  cpSync(join(buildDir, "vendor", "pandoc"), join(site, "vendor", "pandoc"), { recursive: true });
  if (argv.includes("--split-wasm")) splitFile(join(site, "vendor", "pandoc", "pandoc.wasm"));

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
