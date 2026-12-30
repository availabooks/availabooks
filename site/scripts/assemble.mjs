#!/usr/bin/env node
// Assembles availabooks.org into dist/: every listed book, in catalog.json or authorized by an admin at
// admin.availabooks.org (a copy of the build publish.availabooks.org approved for it, plus a search
// index), the system files from runtime/, and the generated pages. Runs the same on Windows, macOS and Linux (GitHub Actions).
//
//   node scripts/assemble.mjs [--out dist] [--only <slug>] [--local-system-files]
//
// --local-system-files (PR previews, .github/workflows/preview-site.yml): books' pages load the
// system files from this site's own /dev/ and /stable/ instead of https://availabooks.org, so a
// preview shows the pull request's runtime/ with the published books.
//
// BOOKS_TOKEN (optional): a GitHub token that can read the book repositories. Without it, git uses
// whatever credentials this machine already has (public book repos need none).
//
// Which books, and which build of each: GET /approved (publisher/src/index.js) lists the books admins
// authorized and the commit approved when each book's author last published it to availabooks.org. A
// book with no approval yet keeps the build the live site already serves (its deploy.json), so books
// published before approvals stay up. Moving a book's `published` branch alone changes nothing here. If
// the approvals can't be read, nothing is assembled: falling back to the branches would let anyone who
// can push to a book put it on availabooks.org.

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { renderAbout, renderAuthors, renderHome, renderNotFound, publicCatalog } from "./pages.mjs";

const SITE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const RUNTIME = path.resolve(SITE_ROOT, "..", "runtime");
// What /dev/ and /stable/ serve. dev is the runtime this repo works on; stable is a frozen copy of
// book-tools' last stable files, kept so pages built for it still load.
const SYSTEM_DIRS = { dev: path.join(RUNTIME, "system"), stable: path.join(RUNTIME, "stable") };
// Cloudflare's Free plan allows 20,000 files per Worker version and 25 MiB per file.
const MAX_FILES = 19000;
const MAX_FILE_BYTES = 25 * 1024 * 1024;
// Top-level names the site itself uses; no book may take them.
// publisher/src/index.js refuses the same ones when an admin authorizes a book: keep the two in step.
const RESERVED_SLUGS = new Set([...Object.keys(SYSTEM_DIRS), "me", "catalog.json", "index.html", "404.html", "assets", "authoring-chapters.md", "deploy.json", "admin", "authors"]);
const SLUG_PATTERN = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;
const REPOSITORY_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
// Files that must not be published.
const SKIP_NAMES = new Set([".wrangler", "node_modules", ".git", ".DS_Store"]);
// Author Tools builds a book into its `site` branch; publishing to availabooks.org points `published`
// at that commit and asks publish.availabooks.org to approve it.
export const PUBLISHED_BRANCH = "published";
export const APPROVED_URL = process.env.AVAILABOOKS_APPROVED || "https://publish.availabooks.org/approved";
export const LIVE_DEPLOY_JSON = process.env.AVAILABOOKS_DEPLOY_JSON || "https://availabooks.org/deploy.json";
// A staged build serves narration from its own audio/ folder and says so in each page; here
// narration comes from audio.availabooks.org (R2), so both are dropped.
const CLIP_BASE_META = /<meta name="availabooks-clip-base" content="[^"]*">\r?\n?/;
const PUBLIC_HEADERS = ["/catalog.json", "/deploy.json"].map((file) => `${file}\n  Access-Control-Allow-Origin: *\n`).join("");
// availabooks.org/admin goes to the admin page, which has an address of its own so no book's scripts reach it.
const REDIRECTS = "/admin https://admin.availabooks.org/ 302\n/admin/ https://admin.availabooks.org/ 302\n";
// Pagefind's package root (its exports name only lib/index.js) and the CLI the npm bin runs.
const PAGEFIND_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.resolve("pagefind"))), "..");
export const PAGEFIND_VERSION = JSON.parse(fs.readFileSync(path.join(PAGEFIND_ROOT, "package.json"), "utf8")).version;
const PAGEFIND_BIN = path.join(PAGEFIND_ROOT, "lib", "runner", "bin.cjs");

function parseArgs(argv) {
  const args = { out: path.join(SITE_ROOT, "dist"), only: null, localSystemFiles: false };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    if (flag === "--local-system-files") {
      args.localSystemFiles = true;
      continue;
    }
    const value = argv[i + 1];
    if (flag === "--out") args.out = path.resolve(value);
    else if (flag === "--only") args.only = value;
    else throw new Error(`Unknown option ${flag}`);
    i++;
  }
  return args;
}

function log(text) {
  process.stderr.write(`${text}\n`);
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { stdio: ["ignore", "pipe", "pipe"], encoding: "utf8", ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    const output = `${result.stdout || ""}${result.stderr || ""}`.trim();
    throw new Error(`${command} ${args[0]} failed (exit ${result.status}):\n${redact(output)}`);
  }
  return result.stdout.trim();
}

function redact(text) {
  const token = process.env.BOOKS_TOKEN;
  return token ? text.split(token).join("***") : text;
}

export function repositoryUrl(repository) {
  const token = process.env.BOOKS_TOKEN;
  return token ? `https://x-access-token:${token}@github.com/${repository}.git` : `https://github.com/${repository}.git`;
}

export function readCatalog(file) {
  const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
  const books = Array.isArray(parsed.books) ? parsed.books : null;
  if (!books) throw new Error("catalog.json must be { \"books\": [ ... ] }");
  return checkBooks(books);
}

/** The books, after checking each has a usable slug and repository and no slug is used twice. */
function checkBooks(books) {
  const seen = new Set();
  for (const book of books) {
    if (!SLUG_PATTERN.test(book.slug || "")) throw new Error(`Bad slug '${book.slug}' in catalog.json`);
    if (RESERVED_SLUGS.has(book.slug)) throw new Error(`'${book.slug}' is reserved for the site itself`);
    if (seen.has(book.slug)) throw new Error(`'${book.slug}' is listed twice in catalog.json`);
    if (!REPOSITORY_PATTERN.test(book.repository || "")) {
      throw new Error(`'${book.slug}' needs "repository": "owner/name" in catalog.json`);
    }
    seen.add(book.slug);
  }
  return books;
}

/**
 * Every book availabooks.org lists: catalog.json's, then those admins authorized at admin.availabooks.org
 * (GET /approved's "listed"). An admin's book that clashes with one already listed, by repository or slug,
 * or has a slug the site can't use, is left out with a note (the publisher refuses those anyway).
 */
export function withListings(books, listed = [], note = log) {
  const all = [...books];
  const repositories = new Set(books.map((book) => book.repository.toLowerCase()));
  const slugs = new Set(books.map((book) => book.slug));
  for (const book of listed) {
    const usable = SLUG_PATTERN.test(book?.slug || "") && !RESERVED_SLUGS.has(book.slug) && REPOSITORY_PATTERN.test(book?.repository || "");
    if (!usable || repositories.has(book.repository.toLowerCase()) || slugs.has(book.slug)) {
      note(`Leaving out ${book?.repository} (${book?.slug}): its address or repository is already listed, or can't be used.`);
      continue;
    }
    repositories.add(book.repository.toLowerCase());
    slugs.add(book.slug);
    all.push({ slug: book.slug, repository: book.repository });
  }
  return all;
}

/**
 * What to deploy: every listed book (catalog.json and the admins') and the approvals and live deploy.json
 * to pick each one's commit from. Throws when the approvals can't be read: copying branches instead would
 * let anyone who can push to a book put it on availabooks.org.
 */
export async function siteBooks(file, fetchImpl = fetch) {
  const [approved, live] = await Promise.all([readJson(APPROVED_URL, fetchImpl), readJson(LIVE_DEPLOY_JSON, fetchImpl)]);
  if (!approved?.books) {
    throw new Error(`Couldn't read the approved builds from ${APPROVED_URL}, so nothing is assembled (the branches alone aren't enough).`);
  }
  const books = withListings(readCatalog(file), approved.listed || []);
  return { books, approved, live };
}

/** JSON from a URL, or null when it can't be read. */
export async function readJson(url, fetchImpl = fetch) {
  try {
    const response = await fetchImpl(url, { cache: "no-store" });
    return response.ok ? await response.json() : null;
  } catch {
    return null;
  }
}

/**
 * Which commit of each book availabooks.org serves: the approved one, else the one the live site
 * serves now (books published before approvals), else none (listed, not published yet).
 * @param {{ slug: string, repository: string }[]} books
 * @param {{ books: Record<string, { commit: string }> } | null} approved - GET /approved
 * @param {{ books?: Record<string, { published?: string | null }> } | null} live - the live deploy.json
 * @returns {Record<string, string | null>} slug -> commit
 */
export function bookCommits(books, approved, live) {
  if (!approved?.books) {
    throw new Error(`Couldn't read the approved builds from ${APPROVED_URL}, so nothing is assembled (the branches alone aren't enough).`);
  }
  const commits = {};
  for (const book of books) {
    const approval = approved.books[book.repository.toLowerCase()];
    if (approval?.commit) commits[book.slug] = approval.commit;
    else if (live === null) {
      throw new Error(`Couldn't read ${LIVE_DEPLOY_JSON}, which records the build of ${book.slug} (published before approvals), so nothing is assembled.`);
    } else commits[book.slug] = live.books?.[book.slug]?.published || null;
  }
  return commits;
}


/** The commits a book repo's published and audio branches point at (null for a branch it doesn't have). */
export function branchHeads(url) {
  const heads = { published: null, audio: null };
  for (const line of run("git", ["ls-remote", url, `refs/heads/${PUBLISHED_BRANCH}`, "refs/heads/audio"]).split("\n")) {
    const [sha, ref] = line.trim().split(/\s+/);
    if (ref === `refs/heads/${PUBLISHED_BRANCH}`) heads.published = sha;
    if (ref === "refs/heads/audio") heads.audio = sha;
  }
  return heads;
}

/**
 * What a deploy of these books would publish, in a form two deploys can be compared by: the
 * deployer's own inputs (this checkout's site/ and runtime/ trees, the Pagefind version), each
 * book's approved commit (as "published") and its audio commit. Published as /deploy.json, so a
 * scheduled check can tell whether anything changed since the live deploy without building it
 * (scripts/changed.mjs).
 * @param {{ slug: string, repository: string }[]} books
 * @param {{ commits: Record<string, string | null>, urlFor?: (book: object) => string }} options - commits: bookCommits
 */
export function fingerprint(books, { commits, urlFor = (book) => repositoryUrl(book.repository) }) {
  const repoRoot = path.resolve(SITE_ROOT, "..");
  const [site, runtime] = run("git", ["-C", repoRoot, "rev-parse", "HEAD:site", "HEAD:runtime"]).split(/\s+/);
  const heads = {};
  for (const book of [...books].sort((a, b) => a.slug.localeCompare(b.slug))) {
    heads[book.slug] = { repository: book.repository, published: commits[book.slug] || null, audio: branchHeads(urlFor(book)).audio };
  }
  return { deployer: { site, runtime, pagefind: PAGEFIND_VERSION }, books: heads };
}

/**
 * Checks the build.json Author Tools writes at the top of a build: it must be a staged build
 * (target "pages") or an older one made for availabooks.org (target "availabooks"), under the slug
 * the catalog lists. Returns the book's catalog details.
 */
export function checkBuildInfo(info, book) {
  const again = "Stage and publish it again from Author Tools (https://author.availabooks.org).";
  const branch = PUBLISHED_BRANCH;
  if (!info) throw new Error(`${book.slug}: the ${branch} branch has no build.json, so it wasn't built by Author Tools. ${again}`);
  if (info.target !== "pages" && info.target !== "availabooks") {
    throw new Error(`${book.slug}: the ${branch} branch was built for target '${info.target}', which availabooks.org doesn't know. ${again}`);
  }
  if (info.slug !== book.slug) {
    throw new Error(`${book.slug}: the ${branch} branch was built as '${info.slug}', but catalog.json lists it as '${book.slug}'. ${again}`);
  }
  if (!info.catalog?.title) throw new Error(`${book.slug}: build.json has no catalog title. ${again}`);
  return info.catalog;
}

/** Every folder holding a book.json: the site's root, or one per version for a book with several. */
export function editionFolders(dir) {
  const folders = [];
  const walk = (folder) => {
    const entries = fs.readdirSync(folder, { withFileTypes: true });
    if (entries.some((entry) => entry.isFile() && entry.name === "book.json")) folders.push(folder);
    for (const entry of entries) {
      if (entry.isDirectory() && entry.name !== "pagefind" && !SKIP_NAMES.has(entry.name)) walk(path.join(folder, entry.name));
    }
  };
  walk(dir);
  return folders;
}

/** Adds a Pagefind search index to each edition, as the books' GitHub Pages workflow does. */
function indexForSearch(siteDir) {
  for (const folder of editionFolders(siteDir)) {
    const result = spawnSync(process.execPath, [PAGEFIND_BIN, "--site", folder], { stdio: ["ignore", "pipe", "inherit"] });
    if (result.status !== 0) throw new Error(`Pagefind failed on ${path.relative(siteDir, folder) || "the site"} (exit ${result.status})`);
  }
}

/** Removes a staged build's own narration: the audio/ folder and each page's clip-base meta. */
export function useSharedNarration(siteDir) {
  fs.rmSync(path.join(siteDir, "audio"), { recursive: true, force: true });
  for (const file of listFiles(siteDir)) {
    if (!file.endsWith(".html")) continue;
    const html = fs.readFileSync(file, "utf8");
    const without = html.replace(CLIP_BASE_META, "");
    if (without !== html) fs.writeFileSync(file, without);
  }
}

/**
 * Copies one book's approved build (a commit of its repository) into the cache and indexes it, or
 * reuses the cached copy of the same commit. Returns { dir, details }: dir/site is the book, details
 * its catalog entry; or null when it has no approved build (listed, but not published yet).
 * @param {{ slug: string, repository: string }} book
 * @param {{ workDir: string, cacheDir: string, commit: string | null, url?: string }} options - url
 *   overrides the repository's clone address (tests use a local repository).
 */
export function fetchBook(book, { workDir, cacheDir, commit: sha, url = repositoryUrl(book.repository) }) {
  if (!sha) {
    log(`${book.slug}: not published yet (no approved build), so it isn't on the site`);
    return null;
  }
  const bookCache = path.join(cacheDir, book.slug);
  const key = (commit) => path.join(bookCache, `${commit}-pagefind-${PAGEFIND_VERSION}`);
  const cached = key(sha);
  if (fs.existsSync(path.join(cached, "done"))) {
    log(`${book.slug}: unchanged (${sha.slice(0, 7)}), using the cached copy`);
    return { dir: cached, details: JSON.parse(fs.readFileSync(path.join(cached, "catalog.json"), "utf8")) };
  }

  log(`${book.slug}: copying ${book.repository}@${sha.slice(0, 7)}`);
  const clone = path.join(workDir, book.slug);
  fs.rmSync(clone, { recursive: true, force: true });
  fs.mkdirSync(clone, { recursive: true });
  // Exactly the approved commit, whatever the branches point at now.
  run("git", ["-C", clone, "init", "--quiet"]);
  run("git", ["-C", clone, "fetch", "--quiet", "--depth", "1", url, sha]);
  run("git", ["-C", clone, "checkout", "--quiet", "--detach", "FETCH_HEAD"]);
  const cloned = run("git", ["-C", clone, "rev-parse", "HEAD"]);

  const infoFile = path.join(clone, "build.json");
  const details = checkBuildInfo(fs.existsSync(infoFile) ? JSON.parse(fs.readFileSync(infoFile, "utf8")) : null, book);

  fs.rmSync(bookCache, { recursive: true, force: true });
  const out = key(cloned);
  copyTree(clone, path.join(out, "site"));
  fs.rmSync(clone, { recursive: true, force: true });
  useSharedNarration(path.join(out, "site"));
  indexForSearch(path.join(out, "site"));
  fs.writeFileSync(path.join(out, "catalog.json"), JSON.stringify(details, null, 2));
  fs.writeFileSync(path.join(out, "done"), new Date().toISOString());
  return { dir: out, details };
}

/**
 * Points a book's pages at this site's own system files: https://availabooks.org/dev/... becomes
 * /dev/..., and the same for /stable/. For PR previews, whose origin isn't availabooks.org.
 */
export function useLocalSystemFiles(bookDir) {
  const absolute = new RegExp(`https://availabooks\\.org/(${Object.keys(SYSTEM_DIRS).join("|")})/`, "g");
  for (const file of listFiles(bookDir)) {
    if (!file.endsWith(".html")) continue;
    const html = fs.readFileSync(file, "utf8");
    const local = html.replace(absolute, "/$1/");
    if (local !== html) fs.writeFileSync(file, local);
  }
}

function copyTree(from, to) {
  fs.cpSync(from, to, {
    recursive: true,
    dereference: true,
    filter: (source) => !SKIP_NAMES.has(path.basename(source)),
  });
}

function listFiles(dir) {
  const files = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...listFiles(full));
    else files.push(full);
  }
  return files;
}

function checkLimits(outDir) {
  const files = listFiles(outDir);
  const tooBig = files.filter((file) => fs.statSync(file).size > MAX_FILE_BYTES);
  if (tooBig.length) {
    throw new Error(`Files over 25 MiB can't be served:\n${tooBig.map((f) => path.relative(outDir, f)).join("\n")}`);
  }
  if (files.length > MAX_FILES) {
    throw new Error(`${files.length} files is over the ${MAX_FILES} limit (Cloudflare Free allows 20,000 per Worker).`);
  }
  return files.length;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const workDir = path.join(SITE_ROOT, ".work");
  const cacheDir = path.join(SITE_ROOT, ".cache", "books");

  const site = await siteBooks(path.join(SITE_ROOT, "catalog.json"));
  const books = site.books.filter((b) => !args.only || b.slug === args.only);
  fs.rmSync(args.out, { recursive: true, force: true });
  fs.mkdirSync(args.out, { recursive: true });

  const commits = bookCommits(books, site.approved, site.live);
  // Before copying, so audio that moves meanwhile makes the next check deploy again.
  const deployed = fingerprint(books, { commits });
  const listed = [];
  for (const book of books) {
    const fetched = fetchBook(book, { workDir, cacheDir, commit: commits[book.slug] });
    if (!fetched) continue;
    const { dir, details } = fetched;
    copyTree(path.join(dir, "site"), path.join(args.out, book.slug));
    if (args.localSystemFiles) useLocalSystemFiles(path.join(args.out, book.slug));
    listed.push({ ...details, slug: book.slug });
  }

  for (const [version, dir] of Object.entries(SYSTEM_DIRS)) copyTree(dir, path.join(args.out, version));
  // Browsers ask for /favicon.ico on pages that name no icon: books built before the template named one, or on /stable/.
  fs.copyFileSync(path.join(RUNTIME, "system", "icons", "favicon.ico"), path.join(args.out, "favicon.ico"));
  // The chapter-writing rules, linked from books' AGENTS.md.
  fs.copyFileSync(path.join(RUNTIME, "authoring-chapters.md"), path.join(args.out, "authoring-chapters.md"));
  // The home page's styles and images.
  copyTree(path.join(SITE_ROOT, "assets"), path.join(args.out, "assets"));
  fs.writeFileSync(path.join(args.out, "index.html"), renderHome(listed));
  fs.mkdirSync(path.join(args.out, "authors"), { recursive: true });
  fs.writeFileSync(path.join(args.out, "authors", "index.html"), renderAuthors());
  fs.mkdirSync(path.join(args.out, "about"), { recursive: true });
  fs.writeFileSync(path.join(args.out, "about", "index.html"), renderAbout());
  fs.writeFileSync(path.join(args.out, "404.html"), renderNotFound());
  fs.writeFileSync(path.join(args.out, "catalog.json"), JSON.stringify(publicCatalog(listed), null, 2));
  if (!args.only) fs.writeFileSync(path.join(args.out, "deploy.json"), JSON.stringify(deployed, null, 2));
  // Cloudflare's static assets read response headers from _headers (it isn't served). Other sites may
  // read the catalog and deploy.json: Author Tools does, to show an author when their book is live.
  fs.writeFileSync(path.join(args.out, "_headers"), PUBLIC_HEADERS);
  fs.writeFileSync(path.join(args.out, "_redirects"), REDIRECTS);

  const count = checkLimits(args.out);
  log(`Assembled ${listed.length} book(s), ${count} files, into ${args.out}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    log(`error: ${redact(error.message)}`);
    process.exit(1);
  });
}
