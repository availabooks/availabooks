// The build library against the old builder's output.
//
// tests/fixtures/expected/ is what book-tools' staticSite.js (native pandoc +
// pandoc-crossref) built from tests/fixtures/book/ with
// tests/fixtures/template.html, so these tests hold the new build to the
// pages books were published with. Since 2.0.0 the build converts with remark
// (remark/index.js), which still builds them exactly.

import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { BookFiles, buildBook, checkBook, clipIdsInHtml, readConfig } from "../index.js";
import { aboutAuthorsHtml } from "../toc.js";
import { aboutAuthors } from "../build.js";
import { markdownToHtml } from "../remark/index.js";
import { injectChapterAudio, narrationClips } from "../html.js";
import { sha1Hex } from "../sha1.js";
import { readBookFolder } from "../scripts/build-local.mjs";
import { compareSites } from "../scripts/compare-sites.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const fixtures = join(here, "fixtures");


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

test("the figure filter matches pandoc-crossref", async () => {
  const markdown = readFileSync(join(fixtures, "figures.md"), "utf8");
  const expected = readFileSync(join(fixtures, "figures.crossref.html"), "utf8");
  assert.equal(markdownToHtml(markdown, { chapterNumber: 3 }), expected);
});

test("clip-order.json lists every clip once, chapter by chapter, in reading order with its words", async () => {
  const book = readBookFolder(join(fixtures, "book"));
  const config = readConfig(book);
  const site = await buildBook({
    book, config, slug: "fixture", target: "availabooks", source: { commit: "abc1234" },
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
    for (const clip of chapter.clips) {
      assert.ok(clip.text && clip.text.length <= 140, `${clip.id} has no words or too many`);
      // What is narrated, whole, and by which voice.
      assert.match(clip.say, /\S/, `${clip.id} says nothing`);
      assert.ok(["heading", "body"].includes(clip.voice), `${clip.id} has voice ${clip.voice}`);
    }
    // The narration manifest is in reading order; the list keeps it (less any
    // clip an earlier version already listed).
    const html = String(site.files.get(chapter.page));
    const manifest = /id="audio-manifest">([^]*?)<\/script>/.exec(html);
    const ids = chapter.clips.map((clip) => clip.id);
    const narrated = manifest ? JSON.parse(manifest[1]).map((clip) => clip.id).filter((id) => ids.includes(id)) : [];
    assert.deepEqual(ids.filter((id) => narrated.includes(id)), narrated);
  }
  // The chapter heading is read first, in the heading voice.
  assert.match(order.chapters[0].clips[0].text, new RegExp(order.chapters[0].title.split(":").pop().trim()));
  assert.equal(order.chapters[0].clips[0].voice, "heading");
});

test("narrationClips reads each clip as the narration extensions did, labels included", () => {
  // Expected values come from the extensions' DOM version (the retired page-narration/content/extractBook.js) run on
  // this same HTML, except that labels are always read (the tip and the objectives).
  const long = Array.from({ length: 14 }, (_, i) => `Sentence number ${i + 1} has a handful of words in it for the test.`).join(" ");
  const raw = [
    `<h2 id="x"><span class="header-section-number">2.1</span> A &amp; B heading</h2>`,
    `<p>Text with a note<a href="#fn1" class="footnote-ref" id="fnref1" role="doc-noteref"><sup>1</sup></a> marker.</p>`,
    `<div class="note"><blockquote><p>First <em>note</em> line.</p><p>Second line.</p></blockquote></div>`,
    `<div class="learning"><p>Learn this.</p><ul><li>One</li><li>Two</li></ul></div>`,
    `<div class="tip"><p>Tip without blockquote.</p></div>`,
    `<div class="objectives"><ul><li>Read a chapter</li><li>Follow a link</li></ul></div>`,
    `<figure><img src="a.png"><figcaption>Figure 1: Caption &lt;here&gt;</figcaption></figure>`,
    `<ul><li>Bullet one</li><li>Bullet <strong>two</strong></li></ul>`,
    `<p>${long}</p>`,
  ].join("\n");
  const { html } = injectChapterAudio(raw, "b", new Set(), { chunkWords: 40 });
  const clips = [...narrationClips(html).values()];
  assert.deepEqual(clips.slice(0, 9), [
    { say: "2.1\n\nA & B heading", voice: "heading", mid: false },
    { say: "Text with a note marker.", voice: "body", mid: false },
    { say: "Note: First note line.\n\nSecond line.", voice: "heading", mid: false },
    { say: "Learn this.\n\nOne\n\nTwo", voice: "heading", mid: false },
    { say: "Tip: Tip without blockquote.", voice: "heading", mid: false },
    {
      say: "After completing this lesson, the successful student will be able to:\n\nRead a chapter\n\nFollow a link",
      voice: "body",
      mid: false,
    },
    { say: "Figure 1: Caption <here>", voice: "body", mid: false },
    { say: "Bullet one", voice: "body", mid: false },
    { say: "Bullet two", voice: "body", mid: false },
  ]);
  // A long paragraph in parts: every part but the last has more after it.
  const parts = clips.slice(9);
  assert.equal(parts.length, 4);
  assert.deepEqual(parts.map((part) => part.mid), [true, true, true, false]);
  assert.equal(parts.map((part) => part.say).join(" "), long);
});

test("builds the fixture book exactly as the old builder did", async () => {
  const book = readBookFolder(join(fixtures, "book"));
  const config = readConfig(book);
  const site = await buildBook({
    book, config, slug: "fixture", target: "availabooks",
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

test("every page asks for the book.json it was built with, so a cached older one is never its menu", async () => {
  const files = readBookFolder(join(fixtures, "book")).files;
  const build = async (bookFiles) => {
    const book = new BookFiles(bookFiles);
    const site = await buildBook({
      book, config: readConfig(book), slug: "fixture", target: "pages",
      template: readFileSync(join(fixtures, "template.html"), "utf8"),
    });
    const version = (page) => /fetch\('book\.json\?v=([0-9a-f]{12})'\)/.exec(site.files.get(page))?.[1];
    for (const folder of ["full", "short"]) {
      const expected = sha1Hex(site.files.get(`${folder}/book.json`)).slice(0, 12);
      for (const page of ["index.html", "1.html", "2.html"]) assert.equal(version(`${folder}/${page}`), expected);
    }
    return version("full/1.html");
  };
  const before = await build(files);
  assert.equal(await build(files), before, "an unchanged book keeps its address");
  const chapter = [...files.keys()].find((path) => /^chapters\/01.*\.md$/.test(path));
  const changed = new Map(files);
  changed.set(chapter, `${files.get(chapter)}\n\n## A new section\n\nText.\n`);
  assert.notEqual(await build(changed), before, "a new section changes it");
});

test("a Pages build serves the recorded clips itself", async () => {
  const book = readBookFolder(join(fixtures, "book"));
  const config = readConfig(book);
  const template = readFileSync(join(fixtures, "template.html"), "utf8");
  const first = await buildBook({ book, config, slug: "fixture", target: "availabooks", template });
  const recorded = first.missingClips.slice(0, 3);
  const clips = Object.fromEntries(recorded.map((id) => [id, { bytes: 4800, ms: 900 }]));
  const site = await buildBook({ book, config, slug: "fixture", target: "pages", template, clips });
  assert.deepEqual([...site.clips.values()].sort(), [...recorded].sort());
  for (const path of site.clips.keys()) assert.match(path, /^audio\/[0-9a-z-]+\.mp3$/);
  assert.equal(site.missingClips.length, first.missingClips.length - recorded.length);
  // Two versions: pages are one folder down from audio/.
  assert.match(site.files.get("full/1.html"), /<meta name="availabooks-clip-base" content="\.\.\/audio\/">/);
});

test("check reports broken references with their lines", async () => {
  const files = readBookFolder(join(fixtures, "book")).files;
  const broken = new Map(files);
  broken.set(
    "chapters/02-figures.md",
    "## A\n\nSee [@fig:nope].\n\n![Gone](images/missing.png)\n\nTo [nowhere](no-such-chapter){.book-link}.\n\n# Not allowed\n",
  );
  const report = checkBook(new BookFiles(broken));
  const rules = report.problems.filter((p) => p.file === "chapters/02-figures.md").map((p) => `${p.rule}@${p.line}`);
  assert.ok(rules.includes("figure-ref@3"), rules.join(", "));
  assert.ok(rules.includes("image-missing@5"), rules.join(", "));
  assert.ok(rules.includes("book-link@7"), rules.join(", "));
  assert.ok(rules.includes("no-h1@9"), rules.join(", "));
  assert.ok(report.errors >= 4);
});

test("check warns when config.json has no availabooksVersion, which Author Tools lists books by", async () => {
  const files = readBookFolder(join(fixtures, "book")).files;
  const config = JSON.parse(new TextDecoder().decode(files.get("config.json")));
  const warned = (book) =>
    checkBook(new BookFiles(book), { render: false }).problems.some((p) => p.rule === "config" && /availabooksVersion/.test(p.message));
  const without = new Map(files);
  delete config.availabooksVersion;
  without.set("config.json", JSON.stringify(config));
  assert.equal(warned(without), true);
  const marked = new Map(files);
  marked.set("config.json", JSON.stringify({ ...config, availabooksVersion: 1 }));
  assert.equal(warned(marked), false);
});

test("check warns about a malformed narration in config.json", async () => {
  const files = readBookFolder(join(fixtures, "book")).files;
  const config = JSON.parse(new TextDecoder().decode(files.get("config.json")));
  const warnings = (narration) => {
    const book = new Map(files);
    book.set("config.json", JSON.stringify({ ...config, narration }));
    return checkBook(new BookFiles(book), { render: false }).problems.filter((p) => p.rule === "config" && /narration/.test(p.message));
  };
  assert.deepEqual(warnings({ voices: { heading: "bold_host", body: "calm_reader" }, speed: 1 }), []);
  const bad = warnings({ voices: { body: "" }, speed: 4 });
  assert.equal(bad.length, 2);
  assert.ok(bad.every((p) => p.severity === "warning"));
});

test("the fixture book checks clean apart from warnings", async () => {
  const report = checkBook(readBookFolder(join(fixtures, "book")));
  assert.deepEqual(report.problems.filter((p) => p.severity === "error"), []);
});

test("About the Author(s): every listed author, with a photo and bio when config.json has them", () => {
  const one = aboutAuthorsHtml(["Ada <A> & Co"], {});
  assert.match(one, /<h2 id="book-about-title">About the Author<\/h2>/);
  assert.match(one, /<h3 class="book-about-name">Ada &lt;A&gt; &amp; Co<\/h3>/);
  assert.match(one, /book-about-placeholder/);
  assert.doesNotMatch(one, /book-about-bio/);

  const two = aboutAuthorsHtml(["Ada", "Ben"], { bios: { Ben: "<p>Hi</p>" }, photos: { Ada: "ada me.jpg" } });
  assert.match(two, /About the Authors/);
  assert.match(two, /<img class="book-about-photo" src="images\/ada%20me\.jpg" alt="Ada"/);
  assert.match(two, /<div class="book-about-bio"><p>Hi<\/p><\/div>/);
  assert.equal(aboutAuthorsHtml([], {}), "");
});

test("aboutAuthors renders bios as markdown and warns about a photo that isn't in images/", () => {
  const book = new BookFiles(new Map([["images/ada.png", new Uint8Array()]]));
  const warnings = [];
  const about = aboutAuthors(
    book,
    {
      authors: ["Ada", "Ben"],
      authorBios: { Ada: { photo: "ada.png", bio: "Teaches *SQL*." }, Ben: { photo: "gone.png" }, Cy: { bio: "Not listed." } },
    },
    (text) => warnings.push(text),
  );
  assert.deepEqual(about.photos, { Ada: "ada.png" });
  assert.deepEqual(Object.keys(about.bios), ["Ada"]);
  assert.match(about.bios.Ada, /<em>SQL<\/em>/);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /gone\.png/);
});

test("check warns about authorBios for someone not in authors, or a missing photo", () => {
  const files = readBookFolder(join(fixtures, "book")).files;
  const config = JSON.parse(new TextDecoder().decode(files.get("config.json")));
  const book = new Map(files);
  book.set("config.json", JSON.stringify({ ...config, authorBios: { "Ada Author": { photo: "nope.png" }, Zed: { bio: "x" } } }));
  const messages = checkBook(new BookFiles(book), { render: false }).problems.filter((p) => p.rule === "config" && /authorBios|photo/.test(p.message));
  assert.equal(messages.length, 2);
  assert.ok(messages.every((p) => p.severity === "warning"));
});
