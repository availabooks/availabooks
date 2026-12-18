#!/usr/bin/env node
// Copies each listed book's narration clips from its repo's `audio` branch into the R2 bucket that
// audio.availabooks.org serves, as audio/<slug>/<id>.mp3 (the paths chapter pages already name).
// Only new or re-recorded clips are uploaded and clips the branch no longer has are deleted, going
// by a list of what was copied kept beside them (audio/<slug>/_synced.json: each clip's id and git
// blob sha), so no bucket listing is needed.
// A book with no audio branch is left alone.
//
// Cloudflare's cache in front of audio.availabooks.org keeps a clip it has served, so a re-recorded clip is
// also cleared from it (purge by URL), or readers keep hearing the old recording from the cache. Clearing
// needs the token to have Zone > Cache Purge on availabooks.org; without it the run says which clips to clear
// by hand, and doesn't fail.
//
//   node scripts/audio.mjs [--only <slug>]
//   node scripts/audio.mjs --purge <slug>/<id> | <slug> ...   (clear clips, or all of a book's, from the cache)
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
const CLIP_ORIGIN = "https://audio.availabooks.org";
const ZONE = "availabooks.org";
// Cloudflare takes up to 30 URLs in one purge request on every plan.
const PURGE_BATCH = 30;
// A clip id hashes the paragraph's text, not the recording, so re-recording a paragraph replaces
// the file under the same name. An hour's cache keeps the player's preload useful and lets a new
// recording reach readers within the hour.
const CLIP_HEADERS = { "content-type": "audio/mpeg", "cache-control": "public, max-age=3600" };

function log(text) {
  process.stderr.write(`${text}\n`);
}

/**
 * What to change in the bucket for one book. A clip is uploaded when the bucket lacks it or holds
 * a different recording (another blob sha, or none recorded).
 * @param {Map<string, string|null>} copied - Clip id to blob sha, for what the bucket has.
 * @param {Map<string, string>} wanted - Clip id to blob sha, for what the audio branch has.
 * @returns {{ upload: string[], remove: string[] }}
 */
export function planSync(copied, wanted) {
  return {
    upload: [...wanted].filter(([id, sha]) => copied.get(id) !== sha).map(([id]) => id).sort(),
    remove: [...copied.keys()].filter((id) => !wanted.has(id)).sort(),
  };
}

/**
 * Reads _synced.json. Lists from before blob shas were kept (`clips` an array of ids) give each
 * clip a null sha, so every clip is uploaded once more.
 * @returns {Map<string, string|null>}
 */
export function syncedClips(list) {
  const clips = list?.clips;
  if (Array.isArray(clips)) return new Map(clips.map((id) => [id, null]));
  return new Map(Object.entries(clips || {}));
}

/**
 * Clip id to blob sha, from `git ls-tree HEAD` output.
 * @param {string} text
 * @returns {Map<string, string>}
 */
export function clipsInTree(text) {
  const clips = new Map();
  for (const line of text.split("\n")) {
    const match = /^\d+ blob ([0-9a-f]+)\t(.+)$/.exec(line);
    const name = match && CLIP_NAME.exec(match[2]);
    if (name) clips.set(name[1], match[1]);
  }
  return clips;
}

/**
 * The clips an upload replaces: ones the bucket already had (so Cloudflare's cache may hold the old
 * recording), as opposed to new ones.
 * @param {Map<string, string|null>} copied - What the bucket had before the upload.
 * @param {string[]} upload
 */
export function replacedClips(copied, upload) {
  return upload.filter((id) => copied.has(id));
}

/** The addresses readers load clips from. */
export function clipUrls(slug, ids) {
  return ids.map((id) => `${CLIP_ORIGIN}/audio/${slug}/${id}.mp3`);
}

/** Splits a list into runs of at most size. */
export function batches(items, size) {
  const out = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** Clip ids and blob shas in a checked-out audio branch. */
function clipsIn(dir) {
  const tree = git(["-C", dir, "ls-tree", "HEAD"]);
  if (tree.status !== 0) throw new Error(`Couldn't list ${dir} (git exit ${tree.status})`);
  return clipsInTree(tree.stdout);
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

/** Clears URLs from Cloudflare's cache for the availabooks.org zone. */
function cacheClient({ token }) {
  let zoneId = null;
  const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };

  async function zone() {
    if (zoneId) return zoneId;
    const response = await fetch(`${API}/zones?name=${ZONE}`, { headers });
    const body = await response.json().catch(() => ({}));
    if (!response.ok || !body.result?.[0]?.id) {
      throw new Error(`Couldn't find the ${ZONE} zone (HTTP ${response.status}${body.errors?.[0] ? `: ${body.errors[0].message}` : ""})`);
    }
    zoneId = body.result[0].id;
    return zoneId;
  }

  return {
    async purge(urls) {
      for (const files of batches(urls, PURGE_BATCH)) {
        for (let attempt = 1; ; attempt++) {
          const response = await fetch(`${API}/zones/${await zone()}/purge_cache`, { method: "POST", headers, body: JSON.stringify({ files }) });
          if (response.ok) break;
          const retry = response.status === 429 || response.status >= 500;
          if (!retry || attempt >= 4) {
            const text = (await response.text()).slice(0, 500);
            throw new Error(`Purging the cache: HTTP ${response.status} ${text}`);
          }
          await new Promise((resolve) => setTimeout(resolve, 1000 * 2 ** attempt));
        }
      }
    },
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
async function syncBook(book, bucket, cache, workDir) {
  const dir = path.join(workDir, book.slug);
  if (!checkOutAudio(book.repository, dir)) {
    log(`${book.slug}: no audio branch, nothing to copy`);
    return;
  }
  const prefix = `audio/${book.slug}`;
  const listKey = `${prefix}/_synced.json`;
  const copied = syncedClips(await bucket.getJson(listKey));
  const wanted = clipsIn(dir);
  const { upload, remove } = planSync(copied, wanted);
  const replaced = replacedClips(copied, upload);
  log(`${book.slug}: ${copied.size} clip(s) in R2, ${upload.length} to upload (${replaced.length} re-recorded), ${remove.length} to delete`);

  // The list is saved even when an upload fails, so the next run picks up where this one stopped.
  const save = () => {
    const clips = Object.fromEntries([...copied].sort(([a], [b]) => (a < b ? -1 : 1)));
    return bucket.putJson(listKey, { clips, updatedAt: new Date().toISOString() });
  };
  try {
    let done = 0;
    await eachLimited(upload, CONCURRENCY, async (id) => {
      await bucket.putFile(`${prefix}/${id}.mp3`, path.join(dir, `${id}.mp3`));
      copied.set(id, wanted.get(id));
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
  // Readers would keep hearing the old recording from Cloudflare's cache until it expires.
  if (replaced.length) await clearFromCache(cache, book.slug, replaced);
}

/** Clears re-recorded clips from the cache; a failure is a warning naming what to clear by hand. */
async function clearFromCache(cache, slug, ids) {
  try {
    await cache.purge(clipUrls(slug, ids));
    log(`${slug}: cleared ${ids.length} re-recorded clip(s) from Cloudflare's cache`);
  } catch (error) {
    log(`::warning::${slug}: couldn't clear ${ids.length} re-recorded clip(s) from Cloudflare's cache (${error.message}). ` +
      `Readers may hear the old recordings until it expires. Clear them with: node scripts/audio.mjs --purge ${ids.map((id) => `${slug}/${id}`).join(" ")}`);
  }
}

/** --purge: clears the named clips (<slug>/<id>), or every clip of a book (<slug>), from the cache. */
async function purge(targets, bucket, cache) {
  const urls = [];
  for (const target of targets) {
    const [slug, id] = target.split("/");
    if (!/^[a-z0-9-]+$/i.test(slug || "")) throw new Error(`Not a book or clip: ${target}`);
    if (id) {
      if (!CLIP_NAME.test(`${id}.mp3`)) throw new Error(`Not a clip id: ${target}`);
      urls.push(...clipUrls(slug, [id]));
    } else {
      const copied = syncedClips(await bucket.getJson(`audio/${slug}/_synced.json`));
      urls.push(...clipUrls(slug, [...copied.keys()]));
    }
  }
  await cache.purge(urls);
  log(`Cleared ${urls.length} clip(s) from Cloudflare's cache.`);
}

async function main(argv) {
  const only = argv[0] === "--only" ? argv[1] : null;
  const token = process.env.CLOUDFLARE_API_TOKEN;
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
  if (!token || !accountId) throw new Error("Set CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID.");
  const bucket = bucketClient({ token, accountId, bucket: process.env.R2_AUDIO_BUCKET || "availabooks-audio" });
  const cache = cacheClient({ token });
  if (argv[0] === "--purge") return purge(argv.slice(1).filter(Boolean), bucket, cache);
  const workDir = path.join(SITE_ROOT, ".work", "audio");
  fs.mkdirSync(workDir, { recursive: true });
  let failed = 0;
  // Every listed book, admins' included (assemble.mjs's siteBooks).
  const { books } = await siteBooks(path.join(SITE_ROOT, "catalog.json"));
  for (const book of books) {
    if (only && book.slug !== only) continue;
    try {
      await syncBook(book, bucket, cache, workDir);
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
