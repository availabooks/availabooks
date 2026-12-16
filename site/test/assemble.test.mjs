import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { bookCommits, branchHeads, checkBuildInfo, editionFolders, fetchBook, siteBooks, useLocalSystemFiles, useSharedNarration, withListings } from "../scripts/assemble.mjs";

const book = { slug: "demo", repository: "availabooks/demo" };
const goodInfo = { slug: "demo", target: "pages", catalog: { title: "Demo", chapters: 1 } };

function git(cwd, ...args) {
  const result = spawnSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", ...args], { cwd, encoding: "utf8" });
  if (result.status !== 0) throw new Error(result.stderr);
  return result.stdout.trim();
}

/**
 * A local repository standing in for a book repo, with a manuscript branch and optionally a
 * published branch holding a staged build (its own audio/ folder and clip-base meta included).
 */
function bookRepo({ published = true, info = goodInfo } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "site-book-"));
  git(dir, "init", "--quiet", "--initial-branch", "manuscript");
  fs.writeFileSync(path.join(dir, "config.json"), "{}");
  git(dir, "add", "-A");
  git(dir, "commit", "--quiet", "-m", "manuscript");
  if (published) {
    git(dir, "checkout", "--quiet", "--orphan", "published");
    git(dir, "rm", "--quiet", "-r", "--cached", ".");
    fs.rmSync(path.join(dir, "config.json"));
    fs.writeFileSync(path.join(dir, "build.json"), JSON.stringify(info));
    fs.writeFileSync(path.join(dir, "book.json"), "{}");
    const page = (title, text) =>
      `<!DOCTYPE html><html lang="en"><head><title>${title}</title><meta name="availabooks-clip-base" content="audio/">\n</head>` +
      `<body data-pagefind-body><h1>${title}</h1><p>${text}</p></body></html>`;
    fs.writeFileSync(path.join(dir, "index.html"), page("Contents", "The table of contents."));
    fs.writeFileSync(path.join(dir, "1.html"), page("Chapter one", "Interpretation of living history."));
    fs.mkdirSync(path.join(dir, "audio"));
    fs.writeFileSync(path.join(dir, "audio", "abcd.mp3"), "clip");
    git(dir, "add", "-A");
    git(dir, "commit", "--quiet", "-m", "staged build");
  }
  return dir;
}

function folders() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "site-assemble-"));
  return { workDir: path.join(root, "work"), cacheDir: path.join(root, "cache") };
}

const publishedCommit = (repo) => git(repo, "rev-parse", "published");

test("fetchBook copies the approved build, adds a search index and returns the catalog details", () => {
  const repo = bookRepo();
  const { dir, details } = fetchBook(book, { ...folders(), url: repo, commit: publishedCommit(repo) });
  assert.deepEqual(details, goodInfo.catalog);
  const site = path.join(dir, "site");
  assert.ok(fs.existsSync(path.join(site, "1.html")));
  assert.ok(fs.existsSync(path.join(site, "pagefind", "pagefind.js")), "search index");
  assert.ok(!fs.existsSync(path.join(site, ".git")));
  assert.ok(!fs.existsSync(path.join(site, "audio")), "narration comes from R2 instead");
  assert.doesNotMatch(fs.readFileSync(path.join(site, "1.html"), "utf8"), /availabooks-clip-base/);
});

test("fetchBook reuses the cached copy while the approved build is the same, and copies again when it changes", () => {
  const repo = bookRepo();
  const options = { ...folders(), url: repo };
  const firstCommit = publishedCommit(repo);
  const first = fetchBook(book, { ...options, commit: firstCommit });
  fs.writeFileSync(path.join(first.dir, "site", "marker"), "cached");
  assert.ok(fs.existsSync(path.join(fetchBook(book, { ...options, commit: firstCommit }).dir, "site", "marker")), "reused");

  fs.writeFileSync(path.join(repo, "2.html"), "<html><body>two</body></html>");
  git(repo, "add", "-A");
  git(repo, "commit", "--quiet", "-m", "republish");
  const third = fetchBook(book, { ...options, commit: publishedCommit(repo) });
  assert.notEqual(third.dir, first.dir);
  assert.ok(fs.existsSync(path.join(third.dir, "site", "2.html")));
  assert.ok(!fs.existsSync(first.dir), "the old copy is dropped");
});

test("fetchBook copies the approved commit, not whatever the published branch points at now", () => {
  const repo = bookRepo();
  const approved = publishedCommit(repo);
  fs.writeFileSync(path.join(repo, "unapproved.html"), "<html><body>not approved</body></html>");
  git(repo, "add", "-A");
  git(repo, "commit", "--quiet", "-m", "moved without approval");
  const { dir } = fetchBook(book, { ...folders(), url: repo, commit: approved });
  assert.ok(!fs.existsSync(path.join(dir, "site", "unapproved.html")));
  assert.ok(path.basename(dir).startsWith(approved));
});

test("fetchBook leaves out a listed book with no approved build", () => {
  assert.equal(fetchBook(book, { ...folders(), url: bookRepo({ published: false }), commit: null }), null);
});

test("fetchBook refuses a build for another slug", () => {
  const repo = bookRepo({ info: { ...goodInfo, slug: "other" } });
  assert.throws(() => fetchBook(book, { ...folders(), url: repo, commit: publishedCommit(repo) }), /built as 'other'/);
});

test("bookCommits takes each book's approved build, else the one the live site serves, else none", () => {
  const books = [book, { slug: "older", repository: "someone/Older" }, { slug: "new", repository: "someone/new" }];
  const approved = { books: { "availabooks/demo": { commit: "a1" } } };
  const live = { books: { demo: { published: "old-demo" }, older: { published: "o1" } } };
  assert.deepEqual(bookCommits(books, approved, live), { demo: "a1", older: "o1", new: null });
  assert.deepEqual(bookCommits(books, { books: { "someone/older": { commit: "o2" } } }, live).older, "o2", "approvals match repositories in any case");
});

test("bookCommits assembles nothing when the approvals, or a needed live deploy.json, can't be read", () => {
  assert.throws(() => bookCommits([book], null, { books: {} }), /approved builds/);
  assert.throws(() => bookCommits([book], { books: {} }, null), /published before approvals/);
  assert.deepEqual(bookCommits([book], { books: { "availabooks/demo": { commit: "a1" } } }, null), { demo: "a1" });
});

test("withListings adds the books admins authorized, after catalog.json's and without clashes", () => {
  const notes = [];
  const listed = [
    { slug: "mine", repository: "alice/mine" },
    { slug: "demo-again", repository: "AvailaBooks/Demo" },
    { slug: "demo", repository: "bob/other" },
    { slug: "dev", repository: "carol/dev" },
    { slug: "Bad Slug", repository: "dan/x" },
  ];
  assert.deepEqual(withListings([book], listed, (text) => notes.push(text)), [book, { slug: "mine", repository: "alice/mine" }]);
  assert.equal(notes.length, 4);
  assert.deepEqual(withListings([book]), [book]);
});

test("siteBooks reads the approvals and lists, and refuses to go on without them", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "catalog-"));
  const file = path.join(dir, "catalog.json");
  fs.writeFileSync(file, JSON.stringify({ books: [book] }));
  const answers = {
    "https://publish.availabooks.org/approved": { books: { "alice/mine": { commit: "m1" } }, listed: [{ slug: "mine", repository: "alice/mine" }] },
    "https://availabooks.org/deploy.json": { books: {} },
  };
  const fetchImpl = async (url) => new Response(JSON.stringify(answers[url]), { status: answers[url] ? 200 : 404 });
  const site = await siteBooks(file, fetchImpl);
  assert.deepEqual(site.books.map((b) => b.slug), ["demo", "mine"]);
  assert.deepEqual(bookCommits(site.books, site.approved, site.live), { demo: null, mine: "m1" });
  delete answers["https://publish.availabooks.org/approved"];
  await assert.rejects(siteBooks(file, fetchImpl), /approved builds/);
});

test("checkBuildInfo takes a staged or older availabooks.org build under the listed slug, with a title", () => {
  assert.deepEqual(checkBuildInfo(goodInfo, book), goodInfo.catalog);
  assert.deepEqual(checkBuildInfo({ ...goodInfo, target: "availabooks" }, book), goodInfo.catalog);
  assert.throws(() => checkBuildInfo({ ...goodInfo, target: "elsewhere" }, book), /target 'elsewhere'/);
  assert.throws(() => checkBuildInfo(null, book), /no build\.json/);
  assert.throws(() => checkBuildInfo({ ...goodInfo, slug: "other" }, book), /built as 'other'.*lists it as 'demo'/);
  assert.throws(() => checkBuildInfo({ ...goodInfo, catalog: {} }, book), /no catalog title/);
});

test("useSharedNarration drops a staged build's audio folder and clip-base meta", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "site-narration-"));
  fs.mkdirSync(path.join(dir, "audio"));
  fs.mkdirSync(path.join(dir, "full"));
  fs.writeFileSync(path.join(dir, "full", "1.html"), '<head><meta name="availabooks-clip-base" content="../audio/">\n</head>');
  useSharedNarration(dir);
  assert.ok(!fs.existsSync(path.join(dir, "audio")));
  assert.equal(fs.readFileSync(path.join(dir, "full", "1.html"), "utf8"), "<head></head>");
});

test("useLocalSystemFiles points pages at the site's own /dev/ and /stable/", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "site-system-"));
  fs.mkdirSync(path.join(dir, "full"));
  const page = (base) =>
    `<link href="${base}/dev/css.css"><script src="${base}/stable/system.js"></script><a href="https://availabooks.org/sql/">sql</a>`;
  fs.writeFileSync(path.join(dir, "full", "1.html"), page("https://availabooks.org"));
  fs.writeFileSync(path.join(dir, "book.json"), '{"x":"https://availabooks.org/dev/"}');
  useLocalSystemFiles(dir);
  assert.equal(fs.readFileSync(path.join(dir, "full", "1.html"), "utf8"), page(""));
  assert.equal(fs.readFileSync(path.join(dir, "book.json"), "utf8"), '{"x":"https://availabooks.org/dev/"}');
});

test("editionFolders finds each folder with a book.json, outside pagefind", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "site-editions-"));
  for (const folder of ["full", "short", "pagefind"]) {
    fs.mkdirSync(path.join(dir, folder));
    fs.writeFileSync(path.join(dir, folder, "book.json"), "{}");
  }
  assert.deepEqual(editionFolders(dir).map((folder) => path.basename(folder)).sort(), ["full", "short"]);
});

test("branchHeads reads the published and audio commits, null for a branch the repo lacks", () => {
  const repo = bookRepo();
  const heads = branchHeads(repo);
  assert.equal(heads.published, git(repo, "rev-parse", "published"));
  assert.equal(heads.audio, null);
  assert.deepEqual(branchHeads(bookRepo({ published: false })), { published: null, audio: null });
});

test("sameFingerprint ignores key order and sees any changed commit", async () => {
  const { sameFingerprint } = await import("../scripts/changed.mjs");
  const a = { deployer: { site: "1", runtime: "2", pagefind: "1.5.2" }, books: { demo: { repository: "a/b", published: "3", audio: null } } };
  const reordered = { books: { demo: { audio: null, published: "3", repository: "a/b" } }, deployer: { pagefind: "1.5.2", runtime: "2", site: "1" } };
  assert.ok(sameFingerprint(a, reordered));
  assert.ok(!sameFingerprint(a, { ...a, books: { demo: { ...a.books.demo, audio: "4" } } }));
  assert.ok(!sameFingerprint(a, null));
});
