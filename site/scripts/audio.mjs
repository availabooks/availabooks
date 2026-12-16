#!/usr/bin/env node
// Copies each listed book's narration clips from its repo's `audio` branch into the R2 bucket that
// audio.availabooks.org serves, as audio/<slug>/<id>.mp3 (the paths chapter pages already name).
// Only new clips are uploaded and clips the branch no longer has are deleted, going by a list of
// what was copied kept beside them (audio/<slug>/_synced.json), so no bucket listing is needed.
// A book with no audio branch is left alone.
//
//   node scripts/audio.mjs [--only <slug>]
//
// CLOUDFLARE_API_TOKEN  a token with Workers R2 Storage: Edit on the account
// CLOUDFLARE_ACCOUNT_ID the account that owns the bucket
// R2_AUDIO_BUCKET       the bucket (default availabooks-audio)
// BOOKS_TOKEN           optional, for private book repos (see assemble.mjs)

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { siteBooks } from "./assemble.mjs";

const SITE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const API = "https://api.cloudflare.com/client/v4";
const CLIP_NAME = /^([0-9a-z]{4,12}(?:-[0-9]+)?)\.mp3$/;
const CONCURRENCY = 8;
// Clip ids are content hashes, so a clip's bytes never change: cache it for a year.
const CLIP_HEADERS = { "content-type": "audio/mpeg", "cache-control": "public, max-age=31536000, immutable" };

function log(text) {
  process.stderr.write(`${text}\n`);
}

/**
 * What to change in the bucket for one book.
 * @param {Iterable<string>} copied - Clip ids the bucket has (from _synced.json).
 * @param {Iterable<string>} wanted - Clip ids the audio branch has.
 * @returns {{ upload: string[], remove: string[] }}
 */
export function planSync(copied, wanted) {
  const have = new Set(copied);
  const want = new Set(wanted);
  return {
    upload: [...want].filter((id) => !have.has(id)).sort(),
    remove: [...have].filter((id) => !want.has(id)).sort(),
  };
}

/** Clip ids in a checked-out audio branch. */
export function clipIdsIn(dir) {
  return fs
    .readdirSync(dir)
    .map((name) => CLIP_NAME.exec(name))
    .filter(Boolean)
    .map((match) => match[1]);
}

function repositoryUrl(repository) {
  const token = process.env.BOOKS_TOKEN;
  return token ? `https://x-access-token:${token}@github.com/${repository}.git` : `https://github.com/${repository}.git`;
}

function git(args) {
  const result = spawnSync("git", args, { stdio: ["ignore", "pipe", "pipe"], encoding: "utf8" });
  if (result.error) throw result.error;
  return result;
}

/** Checks out the book's audio branch into dir; false when the repo has none. */
function checkOutAudio(repository, dir) {
  const url = repositoryUrl(repository);
  const heads = git(["ls-remote", "--heads", url, "audio"]);
  if (heads.status !== 0) throw new Error(`Couldn't read ${repository} (git exit ${heads.status})`);
  if (!heads.stdout.trim()) return false;
  fs.rmSync(dir, { recursive: true, force: true });
  const clone = git(["clone", "--quiet", "--depth", "1", "--branch", "audio", url, dir]);
  if (clone.status !== 0) throw new Error(`Couldn't check out ${repository}'s audio branch (git exit ${clone.status})`);
  return true;
}

/** The R2 object API, as wrangler uses it. */
function bucketClient({ token, accountId, bucket }) {
  const objectUrl = (key) => `${API}/accounts/${accountId}/r2/buckets/${bucket}/objects/${key.split("/").map(encodeURIComponent).join("/")}`;

  async function call(method, key, { body, headers } = {}) {
    for (let attempt = 1; ; attempt++) {
      const response = await fetch(objectUrl(key), {
        method,
        body,
        headers: { authorization: `Bearer ${token}`, ...headers },
      });
      if (response.ok || (method === "GET" && response.status === 404)) return response;
      const retry = response.status === 429 || response.status >= 500;
      if (!retry || attempt >= 4) {
        const text = (await response.text()).slice(0, 500);
        throw new Error(`R2 ${method} ${key}: HTTP ${response.status} ${text}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 1000 * 2 ** attempt));
    }
  }

  return {
    async getJson(key) {
      const response = await call("GET", key);
      if (response.status === 404) return null;
      return JSON.parse(await response.text());
    },
    putJson: (key, value) =>
      call("PUT", key, { body: JSON.stringify(value), headers: { "content-type": "application/json", "cache-control": "no-store" } }),
    putFile: (key, file) => call("PUT", key, { body: fs.readFileSync(file), headers: CLIP_HEADERS }),
    remove: (key) => call("DELETE", key),
  };
}

async function eachLimited(items, limit, fn) {
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const item = items[next++];
      await fn(item);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

/** Brings one book's clips in the bucket in line with its audio branch. */
async function syncBook(book, bucket, workDir) {
  const dir = path.join(workDir, book.slug);
  if (!checkOutAudio(book.repository, dir)) {
    log(`${book.slug}: no audio branch, nothing to copy`);
    return;
  }
  const prefix = `audio/${book.slug}`;
  const listKey = `${prefix}/_synced.json`;
  const list = (await bucket.getJson(listKey)) || { clips: [] };
  const copied = new Set(list.clips);
  const { upload, remove } = planSync(copied, clipIdsIn(dir));
  log(`${book.slug}: ${copied.size} clip(s) in R2, ${upload.length} to upload, ${remove.length} to delete`);

  // The list is saved even when an upload fails, so the next run picks up where this one stopped.
  const save = () => bucket.putJson(listKey, { clips: [...copied].sort(), updatedAt: new Date().toISOString() });
  try {
    let done = 0;
    await eachLimited(upload, CONCURRENCY, async (id) => {
      await bucket.putFile(`${prefix}/${id}.mp3`, path.join(dir, `${id}.mp3`));
      copied.add(id);
      done += 1;
      if (done % 100 === 0) log(`${book.slug}: uploaded ${done} of ${upload.length}`);
    });
    await eachLimited(remove, CONCURRENCY, async (id) => {
      await bucket.remove(`${prefix}/${id}.mp3`);
      copied.delete(id);
    });
  } finally {
    if (upload.length || remove.length) await save();
  }
  log(`${book.slug}: ${copied.size} clip(s) in R2`);
}

async function main(argv) {
  const only = argv[0] === "--only" ? argv[1] : null;
  const token = process.env.CLOUDFLARE_API_TOKEN;
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
  if (!token || !accountId) throw new Error("Set CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID.");
  const bucket = bucketClient({ token, accountId, bucket: process.env.R2_AUDIO_BUCKET || "availabooks-audio" });
  const workDir = path.join(SITE_ROOT, ".work", "audio");
  fs.mkdirSync(workDir, { recursive: true });
  let failed = 0;
  // Every listed book, admins' included (assemble.mjs's siteBooks).
  const { books } = await siteBooks(path.join(SITE_ROOT, "catalog.json"));
  for (const book of books) {
    if (only && book.slug !== only) continue;
    try {
      await syncBook(book, bucket, workDir);
    } catch (error) {
      failed += 1;
      log(`${book.slug}: ${error.message}`);
    }
  }
  if (failed) throw new Error(`${failed} book(s) not copied`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((error) => {
    log(error.message);
    process.exitCode = 1;
  });
}
