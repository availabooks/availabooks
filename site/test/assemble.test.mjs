import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { checkBuildInfo, editionFolders, fetchBook } from "../scripts/assemble.mjs";

const book = { slug: "demo", repository: "availabooks/demo" };
const goodInfo = { slug: "demo", target: "availabooks", catalog: { title: "Demo", chapters: 1 } };

function git(cwd, ...args) {
  const result = spawnSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", ...args], { cwd, encoding: "utf8" });
  if (result.status !== 0) throw new Error(result.stderr);
  return result.stdout.trim();
}

/** A local repository standing in for a book repo, with a manuscript branch and optionally a site branch. */
function bookRepo({ site = true, info = goodInfo } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "site-book-"));
  git(dir, "init", "--quiet", "--initial-branch", "manuscript");
  fs.writeFileSync(path.join(dir, "config.json"), "{}");
  git(dir, "add", "-A");
  git(dir, "commit", "--quiet", "-m", "manuscript");
  if (site) {
    git(dir, "checkout", "--quiet", "--orphan", "site");
    git(dir, "rm", "--quiet", "-r", "--cached", ".");
    fs.rmSync(path.join(dir, "config.json"));
    fs.writeFileSync(path.join(dir, "build.json"), JSON.stringify(info));
    fs.writeFileSync(path.join(dir, "book.json"), "{}");
    const page = (title, text) => `<!DOCTYPE html><html lang="en"><head><title>${title}</title></head><body data-pagefind-body><h1>${title}</h1><p>${text}</p></body></html>`;
    fs.writeFileSync(path.join(dir, "index.html"), page("Contents", "The table of contents."));
    fs.writeFileSync(path.join(dir, "1.html"), page("Chapter one", "Interpretation of living history."));
    git(dir, "add", "-A");
    git(dir, "commit", "--quiet", "-m", "site");
  }
  return dir;
}

function folders() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "site-assemble-"));
  return { workDir: path.join(root, "work"), cacheDir: path.join(root, "cache") };
}

test("fetchBook copies the site branch, adds a search index and returns the catalog details", () => {
  const repo = bookRepo();
  const { dir, details } = fetchBook(book, { ...folders(), url: repo });
  assert.deepEqual(details, goodInfo.catalog);
  const site = path.join(dir, "site");
  assert.ok(fs.existsSync(path.join(site, "1.html")));
  assert.ok(fs.existsSync(path.join(site, "pagefind", "pagefind.js")), "search index");
  assert.ok(!fs.existsSync(path.join(site, ".git")));
});

test("fetchBook reuses the cached copy while the site branch hasn't moved, and copies again when it has", () => {
  const repo = bookRepo();
  const options = { ...folders(), url: repo };
  const first = fetchBook(book, options);
  fs.writeFileSync(path.join(first.dir, "site", "marker"), "cached");
  assert.ok(fs.existsSync(path.join(fetchBook(book, options).dir, "site", "marker")), "reused");

  fs.writeFileSync(path.join(repo, "2.html"), "<html><body>two</body></html>");
  git(repo, "add", "-A");
  git(repo, "commit", "--quiet", "-m", "republish");
  const third = fetchBook(book, options);
  assert.notEqual(third.dir, first.dir);
  assert.ok(fs.existsSync(path.join(third.dir, "site", "2.html")));
  assert.ok(!fs.existsSync(first.dir), "the old copy is dropped");
});

test("fetchBook says how to fix a listed book with no site branch", () => {
  assert.throws(() => fetchBook(book, { ...folders(), url: bookRepo({ site: false }) }), /no site branch yet\. Publish it once from Author Tools/);
});

test("fetchBook refuses a site branch built for GitHub Pages", () => {
  const repo = bookRepo({ info: { ...goodInfo, target: "pages" } });
  assert.throws(() => fetchBook(book, { ...folders(), url: repo }), /built for GitHub Pages/);
});

test("checkBuildInfo wants an availabooks.org build under the listed slug, with a title", () => {
  assert.deepEqual(checkBuildInfo(goodInfo, book), goodInfo.catalog);
  assert.throws(() => checkBuildInfo(null, book), /no build\.json/);
  assert.throws(() => checkBuildInfo({ ...goodInfo, slug: "other" }, book), /availabooks\.org\/other\/.*lists it as 'demo'/);
  assert.throws(() => checkBuildInfo({ ...goodInfo, catalog: {} }, book), /no catalog title/);
});

test("editionFolders finds each folder with a book.json, outside pagefind", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "site-editions-"));
  for (const folder of ["full", "short", "pagefind"]) {
    fs.mkdirSync(path.join(dir, folder));
    fs.writeFileSync(path.join(dir, folder, "book.json"), "{}");
  }
  assert.deepEqual(editionFolders(dir).map((folder) => path.basename(folder)).sort(), ["full", "short"]);
});

test("branchHeads reads the site and audio commits, null for a branch the repo lacks", async () => {
  const { branchHeads } = await import("../scripts/assemble.mjs");
  const withSite = bookRepo();
  const heads = branchHeads(withSite);
  assert.equal(heads.site, git(withSite, "rev-parse", "site"));
  assert.equal(heads.audio, null);
  assert.deepEqual(branchHeads(bookRepo({ site: false })), { site: null, audio: null });
});

test("sameFingerprint ignores key order and sees any changed commit", async () => {
  const { sameFingerprint } = await import("../scripts/changed.mjs");
  const a = { deployer: { site: "1", runtime: "2", pagefind: "1.5.2" }, books: { demo: { repository: "a/b", site: "3", audio: null } } };
  const reordered = { books: { demo: { audio: null, site: "3", repository: "a/b" } }, deployer: { pagefind: "1.5.2", runtime: "2", site: "1" } };
  assert.ok(sameFingerprint(a, reordered));
  assert.ok(!sameFingerprint(a, { ...a, books: { demo: { ...a.books.demo, audio: "4" } } }));
  assert.ok(!sameFingerprint(a, null));
});
