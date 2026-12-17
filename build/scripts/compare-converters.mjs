// Builds books with pandoc and with remark (build/remark/) and compares them: the plan's gate
// (docs/remark-plan.md) is that no paragraph's narration id (data-audio-id) or note anchor
// (data-block-id) changes, because both are hashes of the paragraph's rendered text.
//
//   node build/scripts/compare-converters.mjs <books folder> <out folder> [--only a,b] [--engines pandoc,remark]
//
// <books folder> holds one checkout per book (its manuscript branch). For each book and engine it
// writes <out>/<engine>/<book>/ (the built site), and it writes <out>/report.json and prints a summary:
// time spent converting, changed ids, and chapter pages whose HTML differs (normalized as
// compare-sites.mjs does). Every engine builds with runtime/system/template.html, so only the
// converter differs.

import { mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildBook, checkBook, readConfig } from "../index.js";
import * as cheerio from "cheerio";
import { loadLocalPandoc, readBookFolder } from "./build-local.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const TEMPLATE = readFileSync(join(root, "..", "runtime", "system", "template.html"), "utf8");
/** Left out of the gate by the owner's decision (16 Dec 2026): its \[ … \] formulas may render differently. */
const OUTSIDE_GATE = new Set(["andylabs"]);

async function engine(name) {
  if (name === "pandoc") return loadLocalPandoc();
  if (name === "remark") return (await import("../remark/index.js")).createRemarkPandoc();
  throw new Error(`No engine ${name}`);
}

/** The engine, with the time each conversion takes added up. */
function timed(converter) {
  const t = { ms: 0, calls: 0 };
  return {
    t,
    convert(options, stdin, files) {
      const start = performance.now();
      try {
        return converter.convert(options, stdin, files);
      } finally {
        t.ms += performance.now() - start;
        t.calls += 1;
      }
    },
  };
}

/** Every built page's ids, in order: { "full/3.html": { audio: [...], block: [...] } }. */
function idsOf(files) {
  const out = {};
  for (const [path, data] of files) {
    if (!path.endsWith(".html")) continue;
    const html = typeof data === "string" ? data : new TextDecoder().decode(data);
    out[path] = {
      audio: [...html.matchAll(/data-audio-id="([^"]+)"/g)].map((m) => m[1]),
      block: [...html.matchAll(/data-block-id="([^"]+)"/g)].map((m) => m[1]),
    };
  }
  return out;
}

function text(data) {
  return typeof data === "string" ? data : new TextDecoder().decode(data);
}

/** HTML with attributes sorted and whitespace between tags dropped, so only real differences show. */
function canonical(html) {
  const $ = cheerio.load(html, {}, false);
  $("*").each((_, el) => {
    const attrs = Object.entries(el.attribs).sort(([a], [b]) => a.localeCompare(b));
    el.attribs = Object.fromEntries(attrs);
  });
  return $.html().replace(/>\s+</g, "><").replace(/\s+/g, " ").trim();
}

/** The first place two strings differ, with some context. */
function firstDiff(a, b) {
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  const from = Math.max(0, i - 80);
  return { at: i, a: a.slice(from, i + 160), b: b.slice(from, i + 160) };
}

async function main() {
  const args = process.argv.slice(2);
  const flag = (name) => {
    const i = args.indexOf(name);
    return i === -1 ? null : args.splice(i, 2)[1];
  };
  const only = flag("--only")?.split(",");
  const engines = (flag("--engines") || "pandoc,remark").split(",");
  const [booksDir, outDir] = args.map((arg) => resolve(arg));
  if (!booksDir || !outDir) {
    console.error("Usage: node build/scripts/compare-converters.mjs <books folder> <out folder> [--only a,b] [--engines pandoc,remark]");
    process.exit(2);
  }
  const books = readdirSync(booksDir)
    .filter((name) => statSync(join(booksDir, name, "chapters"), { throwIfNoEntry: false })?.isDirectory())
    .filter((name) => !only || only.includes(name))
    .sort();
  const converters = Object.fromEntries(await Promise.all(engines.map(async (name) => [name, await engine(name)])));

  const report = {};
  for (const name of books) {
    const book = readBookFolder(join(booksDir, name));
    let config;
    try {
      config = readConfig(book);
    } catch (err) {
      report[name] = { skipped: err.message };
      continue;
    }
    const built = {};
    for (const [engineName, converter] of Object.entries(converters)) {
      const clock = timed(converter);
      const started = performance.now();
      try {
        const site = await buildBook({ book, config, pandoc: clock, template: TEMPLATE, target: "pages", slug: config.appSlug || name, log: () => {} });
        const report = checkBook(book, { pandoc: converter });
        const checks = report.problems.map((p) => `${p.severity} ${p.rule} ${p.file}:${p.line ?? ""} ${p.message}`);
        built[engineName] = { site, checks, totalMs: performance.now() - started, convertMs: clock.t.ms, calls: clock.t.calls };
        const dir = join(outDir, engineName, name);
        rmSync(dir, { recursive: true, force: true });
        for (const [path, data] of site.files) {
          mkdirSync(dirname(join(dir, path)), { recursive: true });
          writeFileSync(join(dir, path), data);
        }
      } catch (err) {
        built[engineName] = { error: err.stack || err.message };
      }
    }
    const entry = { chapters: built[engines[0]]?.site?.chapterCount };
    for (const [engineName, b] of Object.entries(built)) {
      entry[engineName] = b.error ? { error: b.error } : { totalMs: Math.round(b.totalMs), convertMs: Math.round(b.convertMs), calls: b.calls };
    }
    if (engines.length === 2 && built[engines[0]]?.site && built[engines[1]]?.site) {
      const [a, b] = engines.map((e) => built[e].site.files);
      const idsA = idsOf(a);
      const idsB = idsOf(b);
      const changedIds = [];
      for (const [path, ids] of Object.entries(idsA)) {
        const other = idsB[path] || { audio: [], block: [] };
        for (const kind of ["audio", "block"]) {
          const gone = ids[kind].filter((id) => !other[kind].includes(id));
          const added = other[kind].filter((id) => !ids[kind].includes(id));
          if (gone.length || added.length) changedIds.push({ path, kind, gone: gone.length, added: added.length, examples: gone.slice(0, 3) });
        }
      }
      const htmlDiffs = [];
      for (const [path, data] of a) {
        if (!path.endsWith(".html")) continue;
        const x = canonical(text(data));
        const y = b.has(path) ? canonical(text(b.get(path))) : "";
        if (x !== y) htmlDiffs.push({ path, ...firstDiff(x, y) });
      }
      const missing = [...a.keys()].filter((path) => !b.has(path));
      // The check's report, both ways.
      const [checksA, checksB] = engines.map((e) => built[e].checks);
      entry.checkDiffs = [...checksA.filter((c) => !checksB.includes(c)).map((c) => `- ${c}`), ...checksB.filter((c) => !checksA.includes(c)).map((c) => `+ ${c}`)];
      entry.gate = OUTSIDE_GATE.has(name) ? "outside" : changedIds.length ? "FAIL" : "pass";
      Object.assign(entry, { changedIds, htmlDiffs, missing });
    }
    report[name] = entry;
    const timing = engines.map((e) => (entry[e]?.error ? `${e}: ERROR` : `${e} ${entry[e]?.convertMs} ms`)).join(", ");
    const diffs = entry.htmlDiffs
      ? `, ${entry.changedIds.length} id change(s), ${entry.htmlDiffs.length} page(s) differ${entry.checkDiffs.length ? `, ${entry.checkDiffs.length} check difference(s)` : ""}`
      : "";
    console.log(`${name.padEnd(36)} ${String(entry.chapters ?? "-").padStart(3)} ch  ${timing}${diffs}${entry.gate ? `  [${entry.gate}]` : ""}`);
  }
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, "report.json"), JSON.stringify(report, null, 2));
}

main().catch((err) => {
  console.error(err.stack || err.message);
  process.exit(1);
});
