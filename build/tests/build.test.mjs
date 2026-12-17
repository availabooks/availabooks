// The build library against the old builder's output.
//
// tests/fixtures/expected/ is what book-tools' staticSite.js (native pandoc +
// pandoc-crossref) built from tests/fixtures/book/ with
// tests/fixtures/template.html, so these tests hold the new build to the
// pages books were published with. Needs vendor/pandoc/pandoc.wasm
// (npm run fetch-pandoc -w build).

import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { BookFiles, buildBook, checkBook, clipIdsInHtml, readConfig } from "../index.js";
import { convertMarkdownToHtml } from "../pandoc.js";
import { sha1Hex } from "../sha1.js";
import { readBookFolder, loadLocalPandoc } from "../scripts/build-local.mjs";
import { compareSites } from "../scripts/compare-sites.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const fixtures = join(here, "fixtures");
const wasm = join(here, "..", "vendor", "pandoc", "pandoc.wasm");
const skip = existsSync(wasm) || process.env.BUILD_CONVERTER === "remark" ? false : "vendor/pandoc/pandoc.wasm is missing: run npm run fetch-pandoc";

// BUILD_CONVERTER=remark runs every test with the remark converter (build/remark/)
// in pandoc's place, as docs/remark-plan.md's Phase 2 asks.
const CONVERTER = process.env.BUILD_CONVERTER || "pandoc";
let pandocPromise = null;
const pandoc = () => (pandocPromise ??= CONVERTER === "remark" ? import("../remark/index.js").then((m) => m.createRemarkPandoc()) : loadLocalPandoc());

function writeSite(site, book) {
  const dir = mkdtempSync(join(tmpdir(), "availabooks-build-"));
  const write = (path, data) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), data);
  };
  for (const [path, data] of site.files) write(path, data);
  for (const [path, source] of site.copies) write(path, book.bytes(source));
  return dir;
}

test("sha1 matches Node's", async () => {
  const { createHash } = await import("node:crypto");
  for (const text of ["", "abc", "a".repeat(55), "a".repeat(56), "a".repeat(64), "héllo — wörld ".repeat(40)]) {
    assert.equal(sha1Hex(text), createHash("sha1").update(text).digest("hex"));
  }
});

test("the figure filter matches pandoc-crossref", { skip }, async () => {
  const markdown = readFileSync(join(fixtures, "figures.md"), "utf8");
  const expected = readFileSync(join(fixtures, "figures.crossref.html"), "utf8");
  assert.equal(convertMarkdownToHtml(await pandoc(), markdown, 3), expected);
});

test("clip-order.json lists every clip once, chapter by chapter, in reading order with its words", { skip }, async () => {
  const book = readBookFolder(join(fixtures, "book"));
  const config = readConfig(book);
  const site = await buildBook({
    book, config, pandoc: await pandoc(), slug: "fixture", target: "availabooks", source: { commit: "abc1234" },
    template: readFileSync(join(fixtures, "template.html"), "utf8"),
  });
  const order = JSON.parse(site.files.get("clip-order.json"));
  assert.equal(order.commit, "abc1234");
  // Every version's chapters (this book has two), in order.
  assert.deepEqual(
    order.chapters.map((chapter) => chapter.page),
    Object.entries(config.versions).flatMap(([name, version]) => version.chapters.map((c) => `${name}/${c.filename}`)),
  );

  const listed = order.chapters.flatMap((chapter) => chapter.clips.map((clip) => clip.id));
  assert.equal(new Set(listed).size, listed.length, "a clip is listed twice");
  const named = new Set();
  for (const [path, data] of site.files) if (path.endsWith(".html")) clipIdsInHtml(String(data), named);
  assert.deepEqual([...listed].sort(), [...named].sort());

  for (const chapter of order.chapters) {
    assert.match(chapter.title, /\S/);
    for (const clip of chapter.clips) assert.ok(clip.text && clip.text.length <= 140, `${clip.id} has no words or too many`);
    // The narration manifest is in reading order; the list keeps it (less any
    // clip an earlier version already listed).
    const html = String(site.files.get(chapter.page));
    const manifest = /id="audio-manifest">([^]*?)<\/script>/.exec(html);
    const ids = chapter.clips.map((clip) => clip.id);
    const narrated = manifest ? JSON.parse(manifest[1]).map((clip) => clip.id).filter((id) => ids.includes(id)) : [];
    assert.deepEqual(ids.filter((id) => narrated.includes(id)), narrated);
  }
  // The chapter heading is read first.
  assert.match(order.chapters[0].clips[0].text, new RegExp(order.chapters[0].title.split(":").pop().trim()));
});

test("builds the fixture book exactly as the old builder did", { skip }, async () => {
  const book = readBookFolder(join(fixtures, "book"));
  const config = readConfig(book);
  const site = await buildBook({
    book, config, pandoc: await pandoc(), slug: "fixture", target: "availabooks",
    template: readFileSync(join(fixtures, "template.html"), "utf8"),
  });
  const dir = writeSite(site, book);
  try {
    assert.deepEqual(await compareSites(join(fixtures, "expected"), dir), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  const info = JSON.parse(site.files.get("build.json"));
  assert.equal(info.slug, "fixture");
  assert.deepEqual(info.catalog, {
    title: "Fixture Book", authors: ["Ada Author", "Ben Writer"], subject: "Testing",
    description: "A small book that exercises the build.", chapters: 3,
  });
  assert.equal(site.clips.size, 0, "an availabooks.org build serves no clips itself");
});

test("a Pages build serves the recorded clips itself", { skip }, async () => {
  const book = readBookFolder(join(fixtures, "book"));
  const config = readConfig(book);
  const template = readFileSync(join(fixtures, "template.html"), "utf8");
  const first = await buildBook({ book, config, pandoc: await pandoc(), slug: "fixture", target: "availabooks", template });
  const recorded = first.missingClips.slice(0, 3);
  const clips = Object.fromEntries(recorded.map((id) => [id, { bytes: 4800, ms: 900 }]));
  const site = await buildBook({ book, config, pandoc: await pandoc(), slug: "fixture", target: "pages", template, clips });
  assert.deepEqual([...site.clips.values()].sort(), [...recorded].sort());
  for (const path of site.clips.keys()) assert.match(path, /^audio\/[0-9a-z-]+\.mp3$/);
  assert.equal(site.missingClips.length, first.missingClips.length - recorded.length);
  // Two versions: pages are one folder down from audio/.
  assert.match(site.files.get("full/1.html"), /<meta name="availabooks-clip-base" content="\.\.\/audio\/">/);
});

test("check reports broken references with their lines", { skip }, async () => {
  const files = readBookFolder(join(fixtures, "book")).files;
  const broken = new Map(files);
  broken.set(
    "chapters/02-figures.md",
    "## A\n\nSee [@fig:nope].\n\n![Gone](images/missing.png)\n\nTo [nowhere](no-such-chapter){.book-link}.\n\n# Not allowed\n",
  );
  const report = checkBook(new BookFiles(broken), { pandoc: await pandoc() });
  const rules = report.problems.filter((p) => p.file === "chapters/02-figures.md").map((p) => `${p.rule}@${p.line}`);
  assert.ok(rules.includes("figure-ref@3"), rules.join(", "));
  assert.ok(rules.includes("image-missing@5"), rules.join(", "));
  assert.ok(rules.includes("book-link@7"), rules.join(", "));
  assert.ok(rules.includes("no-h1@9"), rules.join(", "));
  assert.ok(report.errors >= 4);
});

test("check warns when config.json has no availabooksVersion, which Author Tools lists books by", { skip }, async () => {
  const files = readBookFolder(join(fixtures, "book")).files;
  const config = JSON.parse(new TextDecoder().decode(files.get("config.json")));
  const warned = (book) =>
    checkBook(new BookFiles(book), { pandoc: null }).problems.some((p) => p.rule === "config" && /availabooksVersion/.test(p.message));
  const without = new Map(files);
  delete config.availabooksVersion;
  without.set("config.json", JSON.stringify(config));
  assert.equal(warned(without), true);
  const marked = new Map(files);
  marked.set("config.json", JSON.stringify({ ...config, availabooksVersion: 1 }));
  assert.equal(warned(marked), false);
});

test("check warns about a malformed narration in config.json", { skip }, async () => {
  const files = readBookFolder(join(fixtures, "book")).files;
  const config = JSON.parse(new TextDecoder().decode(files.get("config.json")));
  const warnings = (narration) => {
    const book = new Map(files);
    book.set("config.json", JSON.stringify({ ...config, narration }));
    return checkBook(new BookFiles(book), { pandoc: null }).problems.filter((p) => p.rule === "config" && /narration/.test(p.message));
  };
  assert.deepEqual(warnings({ voices: { heading: "bold_host", body: "calm_reader" }, speed: 1 }), []);
  const bad = warnings({ voices: { body: "" }, speed: 4 });
  assert.equal(bad.length, 2);
  assert.ok(bad.every((p) => p.severity === "warning"));
});

test("the fixture book checks clean apart from warnings", { skip }, async () => {
  const report = checkBook(readBookFolder(join(fixtures, "book")), { pandoc: await pandoc() });
  assert.deepEqual(report.problems.filter((p) => p.severity === "error"), []);
});
