#!/usr/bin/env node
// Assembles availabooks.org into dist/: every book in catalog.json (built from its repo's
// manuscript branch with `availabooks ci-build`), the system files, and the generated pages.
// Runs the same on Windows, macOS and Linux (GitHub Actions).
//
//   node scripts/assemble.mjs [--tools ../tools] [--out dist] [--only <slug>]
//
// BOOKS_TOKEN (optional): a GitHub token that can read the book repositories. Without it, git uses
// whatever credentials this machine already has.

import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { renderHome, renderNotFound, publicCatalog } from "./pages.mjs";

const SITE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// Cloudflare's Free plan allows 20,000 files per Worker version and 25 MiB per file.
const MAX_FILES = 19000;
const MAX_FILE_BYTES = 25 * 1024 * 1024;
const SYSTEM_VERSIONS = ["dev", "stable"];
// Top-level names the site itself uses; no book may take them.
const RESERVED_SLUGS = new Set([...SYSTEM_VERSIONS, "me", "catalog.json", "index.html", "404.html", "assets"]);
const SLUG_PATTERN = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;
const REPOSITORY_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
// Files the system-files folders hold that the site must not publish.
const SKIP_NAMES = new Set([".wrangler", "node_modules", ".git", ".DS_Store"]);

function parseArgs(argv) {
  const args = { tools: path.resolve(SITE_ROOT, "..", "tools"), out: path.join(SITE_ROOT, "dist"), only: null };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    const value = argv[i + 1];
    if (flag === "--tools") args.tools = path.resolve(value);
    else if (flag === "--out") args.out = path.resolve(value);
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

function repositoryUrl(repository) {
  const token = process.env.BOOKS_TOKEN;
  return token ? `https://x-access-token:${token}@github.com/${repository}.git` : `https://github.com/${repository}.git`;
}

export function readCatalog(file) {
  const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
  const books = Array.isArray(parsed.books) ? parsed.books : null;
  if (!books) throw new Error("catalog.json must be { \"books\": [ ... ] }");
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

/** The commit the book's manuscript branch points at, so unchanged books reuse their last build. */
function manuscriptCommit(repository) {
  const line = run("git", ["ls-remote", repositoryUrl(repository), "refs/heads/manuscript"]);
  const sha = line.split(/\s+/)[0];
  if (!/^[0-9a-f]{40}$/.test(sha || "")) throw new Error(`${repository} has no manuscript branch`);
  return sha;
}

/**
 * ci-build reads the page template and system files from <work>/local/<version>, the same layout
 * as the monorepo checkout (see tools/author/core/book.js outputRootFor).
 */
function linkSystemFiles(workDir, toolsDir) {
  const localDir = path.join(workDir, "local");
  fs.mkdirSync(localDir, { recursive: true });
  for (const version of SYSTEM_VERSIONS) {
    const link = path.join(localDir, version);
    if (fs.existsSync(path.join(link, "system.js"))) continue;
    fs.rmSync(link, { recursive: true, force: true });
    fs.symlinkSync(path.join(toolsDir, "system-files", version), link, "junction");
  }
}

/**
 * What a book's build depends on in book-tools, as a short hash: the author tools and the page
 * templates. Other system files are copied to /dev and /stable as they are, so changing them
 * doesn't rebuild every book. Committed content only: a local, uncommitted change to the tools
 * needs the cache cleared (delete .cache).
 */
function toolsKey(toolsDir) {
  const ids = run("git", [
    "-C",
    toolsDir,
    "rev-parse",
    "HEAD:author",
    "HEAD:system-files/dev/template.html",
    "HEAD:system-files/stable/template.html",
  ]);
  return crypto.createHash("sha1").update(ids).digest("hex").slice(0, 12);
}

/**
 * Builds one book into the cache, or reuses the cached build of the same manuscript commit made
 * with the same tools. Returns its folder.
 */
function buildBook(book, { toolsDir, workDir, cacheDir, tools }) {
  const sha = manuscriptCommit(book.repository);
  const bookCache = path.join(cacheDir, book.slug);
  const built = path.join(bookCache, `${sha}-${tools}`);
  if (fs.existsSync(path.join(built, "done"))) {
    log(`${book.slug}: unchanged (${sha.slice(0, 7)}, tools ${tools}), using the cached build`);
    return built;
  }

  log(`${book.slug}: building ${book.repository}@${sha.slice(0, 7)}`);
  // ci-build requires the book folder to be named after its slug, inside a "books" folder.
  const bookDir = path.join(workDir, "books", book.slug);
  fs.rmSync(bookDir, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(bookDir), { recursive: true });
  run("git", ["clone", "--quiet", "--depth", "1", "--branch", "manuscript", repositoryUrl(book.repository), bookDir]);
  const cloned = run("git", ["-C", bookDir, "rev-parse", "HEAD"]);
  if (cloned !== sha) log(`${book.slug}: manuscript moved to ${cloned.slice(0, 7)} while building; using that`);

  fs.rmSync(bookCache, { recursive: true, force: true });
  const out = path.join(bookCache, `${cloned}-${tools}`);
  const siteDir = path.join(out, "site");
  const cli = path.join(toolsDir, "author", "cli", "bin", "availabooks.js");
  const result = spawnSync(
    process.execPath,
    [cli, "ci-build", "--book", bookDir, "--out", siteDir, "--catalog", path.join(out, "catalog.json")],
    { stdio: ["ignore", "inherit", "inherit"] },
  );
  if (result.status !== 0) throw new Error(`${book.slug}: ci-build failed (exit ${result.status})`);
  // The router-era _redirects rules don't apply: the site serves /dev, /stable and audio itself.
  fs.rmSync(path.join(siteDir, "_redirects"), { force: true });
  fs.writeFileSync(path.join(out, "done"), new Date().toISOString());
  return out;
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

function main() {
  const args = parseArgs(process.argv.slice(2));
  const toolsDir = args.tools;
  if (!fs.existsSync(path.join(toolsDir, "author", "cli", "bin", "availabooks.js"))) {
    throw new Error(`No book-tools checkout at ${toolsDir} (use --tools <path>)`);
  }
  const workDir = path.join(SITE_ROOT, ".work");
  const cacheDir = path.join(SITE_ROOT, ".cache", "books");
  linkSystemFiles(workDir, toolsDir);
  const tools = toolsKey(toolsDir);

  const books = readCatalog(path.join(SITE_ROOT, "catalog.json")).filter((b) => !args.only || b.slug === args.only);
  fs.rmSync(args.out, { recursive: true, force: true });
  fs.mkdirSync(args.out, { recursive: true });

  const listed = [];
  for (const book of books) {
    const built = buildBook(book, { toolsDir, workDir, cacheDir, tools });
    copyTree(path.join(built, "site"), path.join(args.out, book.slug));
    const details = JSON.parse(fs.readFileSync(path.join(built, "catalog.json"), "utf8"));
    listed.push({ ...details, slug: book.slug });
  }

  for (const version of SYSTEM_VERSIONS) {
    copyTree(path.join(toolsDir, "system-files", version), path.join(args.out, version));
  }
  // The chapter-writing rules, linked from every book's AGENTS.md and `availabooks guide`.
  fs.copyFileSync(path.join(toolsDir, "system-files", "authoring-chapters.md"), path.join(args.out, "authoring-chapters.md"));
  fs.writeFileSync(path.join(args.out, "index.html"), renderHome(listed));
  fs.writeFileSync(path.join(args.out, "404.html"), renderNotFound());
  fs.writeFileSync(path.join(args.out, "catalog.json"), JSON.stringify(publicCatalog(listed), null, 2));

  const count = checkLimits(args.out);
  log(`Assembled ${listed.length} book(s), ${count} files, into ${args.out}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    log(`error: ${redact(error.message)}`);
    process.exit(1);
  }
}
