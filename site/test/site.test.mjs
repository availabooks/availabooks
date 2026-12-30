import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { readCatalog } from "../scripts/assemble.mjs";
import { escapeHtml, publicCatalog, renderAbout, renderAuthors, renderHome, renderNotFound } from "../scripts/pages.mjs";

function catalogFile(value) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "site-test-"));
  const file = path.join(dir, "catalog.json");
  fs.writeFileSync(file, JSON.stringify(value));
  return file;
}

test("readCatalog accepts the repo's own catalog.json", () => {
  const books = readCatalog(new URL("../catalog.json", import.meta.url));
  assert.ok(books.length > 0);
  assert.ok(books.every((b) => b.slug && b.repository));
});

test("the site and the books' template name the Author Tools icon, and the files exist", () => {
  const repo = new URL("../../", import.meta.url);
  const read = (file) => fs.readFileSync(new URL(file, repo));
  const template = read("runtime/system/template.html").toString();
  for (const file of ["icon-192.png", "apple-touch-icon.png"]) {
    assert.ok(read(`runtime/system/icons/${file}`).equals(read(`author/icons/${file}`)), `${file} differs from Author Tools'`);
    assert.ok(template.includes(`{{SYSTEM_FILES_BASE}}/{{SYSTEM_VERSION}}/icons/${file}`));
    for (const html of [renderHome([]), renderAuthors(), renderAbout(), renderNotFound()]) assert.ok(html.includes(`"/dev/icons/${file}"`));
  }
  assert.ok(fs.existsSync(new URL("runtime/system/icons/favicon.ico", repo)));
});

test("readCatalog refuses bad, reserved and duplicate slugs and missing repositories", () => {
  const cases = [
    [{ books: [{ slug: "Bad Slug", repository: "a/b" }] }, /Bad slug/],
    [{ books: [{ slug: "dev", repository: "a/b" }] }, /reserved/],
    [{ books: [{ slug: "stable", repository: "a/b" }] }, /reserved/],
    [{ books: [{ slug: "js", repository: "a/b" }, { slug: "js", repository: "a/c" }] }, /twice/],
    [{ books: [{ slug: "js" }] }, /repository/],
    [{ books: [{ slug: "js", repository: "not a repo" }] }, /repository/],
    [[{ slug: "js", repository: "a/b" }], /must be/],
  ];
  for (const [value, message] of cases) {
    assert.throws(() => readCatalog(catalogFile(value)), message);
  }
});

test("the home page lists books by title and escapes their text", () => {
  const html = renderHome([
    { slug: "zeta", title: "Zeta <b>bold</b>", authors: ["Ann"], chapters: 3 },
    { slug: "alpha", title: "Alpha", description: 'Says "hi" & more' },
  ]);
  assert.ok(html.indexOf("/alpha/") < html.indexOf("/zeta/"));
  assert.match(html, /Zeta &lt;b&gt;bold&lt;\/b&gt;/);
  assert.match(html, /Says &quot;hi&quot; &amp; more/);
  assert.match(html, /<p class="book-authors">Ann<\/p>/);
  assert.match(html, /3 chapters/);
});

test("the home page groups books into shelves by subject, unlabelled ones last", () => {
  const html = renderHome([
    { slug: "a", title: "A" },
    { slug: "b", title: "B", subject: "Primary sources" },
    { slug: "c", title: "C", subject: "Cooking" },
  ]);
  const order = ["Cooking", "Primary sources", "More books"].map((name) => html.indexOf(`>${name}</h3>`));
  assert.ok(order[0] > 0 && order[0] < order[1] && order[1] < order[2]);
  assert.match(html, /shelf-sources\.jpg/);
  assert.match(html, /3 free books/);
});

test("the home page says so when there are no books", () => {
  assert.match(renderHome([]), /No books are published yet/);
});

test("the authors page leads to Author Tools and the home page links to it", () => {
  const authors = renderAuthors();
  assert.match(authors, /href="https:\/\/author\.availabooks\.org"/);
  assert.match(renderHome([]), /href="\/authors\/"/);
});

test("the about page leads to writing a book, and every page links to it and to the .org support address", () => {
  const about = renderAbout();
  assert.match(about, /href="\/authors\/"/);
  assert.match(about, /href="https:\/\/author\.availabooks\.org"/);
  for (const html of [about, renderHome([]), renderAuthors()]) {
    assert.match(html, /href="\/about\/"/);
    assert.match(html, /mailto:support@availabooks\.org/);
    assert.doesNotMatch(html, /availabooks\.com/i);
  }
});

test("the 404 page links home", () => {
  assert.match(renderNotFound(), /href="\/"/);
});

test("publicCatalog gives each book its URL and leaves out empty fields", () => {
  const catalog = publicCatalog([{ slug: "js", title: "JS", authors: [], chapters: 0 }]);
  assert.deepEqual(catalog, { books: [{ slug: "js", title: "JS", url: "https://availabooks.org/js/" }] });
});

test("escapeHtml handles null and quotes", () => {
  assert.equal(escapeHtml(null), "");
  assert.equal(escapeHtml(`'"`), "&#39;&quot;");
});
