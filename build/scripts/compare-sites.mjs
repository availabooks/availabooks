// Compares two built sites of the same book, file by file, ignoring what is
// expected to differ between builds: Pagefind's index (made by the publish
// workflow, not the build), build.json and clip-order.json (which only this
// build makes, for Author Tools), the encryption of assessments (random each
// time, so they're compared decrypted), and the clip-fallback meta tag the old
// builder added for R2-served books.
//
//   node build/scripts/compare-sites.mjs <site A> <site B>
// Exits 1 when they differ.

import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { decryptJwe } from "../assessmentCrypto.js";

const IGNORED = [/^pagefind\//, /(^|\/)build\.json$/, /^clip-order\.json$/, /^_redirects$/];

function list(dir, prefix = "") {
  const out = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...list(full, `${prefix}${name}/`));
    else out.push(`${prefix}${name}`);
  }
  return out.filter((path) => !IGNORED.some((re) => re.test(path)));
}

function normalizeHtml(text) {
  return text.replace(/\r\n/g, "\n").replace(/<meta name="availabooks-clip-fallback"[^>]*>\n?/g, "");
}

async function same(a, b, path) {
  const x = readFileSync(join(a, path));
  const y = readFileSync(join(b, path));
  if (/^(.*\/)?assessments\/[^/]+\.json$/.test(path)) {
    const id = path.split("/").pop().replace(/\.json$/, "");
    const [dx, dy] = await Promise.all([x, y].map((buf) => decryptJwe(JSON.parse(buf.toString("utf8")).data, id)));
    return JSON.stringify(dx) === JSON.stringify(dy) || "decrypted assessments differ";
  }
  if (path.endsWith(".html") || path.endsWith(".json")) {
    const tx = normalizeHtml(x.toString("utf8"));
    const ty = normalizeHtml(y.toString("utf8"));
    if (tx === ty) return true;
    const lx = tx.split("\n");
    const ly = ty.split("\n");
    const i = lx.findIndex((line, n) => line !== ly[n]);
    const at = i === -1 ? lx.length : i;
    const clip = (s) => (s === undefined ? "(end)" : s.length > 300 ? `${s.slice(0, 300)}…` : s);
    return `line ${at + 1}:\n    A: ${clip(lx[at])}\n    B: ${clip(ly[at])}`;
  }
  return Buffer.compare(x, y) === 0 || "bytes differ";
}

/**
 * The differences between two built sites, one line each; empty when they match.
 * @param {string} a - A site folder.
 * @param {string} b - Another.
 */
export async function compareSites(a, b) {
  const filesA = new Set(list(a));
  const filesB = new Set(list(b));
  const differences = [];
  for (const path of [...filesA].sort()) {
    if (!filesB.has(path)) {
      differences.push(`only in A: ${path}`);
      continue;
    }
    const result = await same(a, b, path);
    if (result !== true) differences.push(`differs: ${path} — ${result}`);
  }
  for (const path of [...filesB].sort()) {
    if (!filesA.has(path)) differences.push(`only in B: ${path}`);
  }
  return differences;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [a, b] = process.argv.slice(2);
  if (!a || !b) {
    console.error("Usage: node build/scripts/compare-sites.mjs <site A> <site B>");
    process.exit(2);
  }
  const differences = await compareSites(a, b);
  for (const line of differences) console.log(line);
  console.log(differences.length ? `${differences.length} difference(s).` : "Identical.");
  process.exit(differences.length ? 1 : 0);
}
