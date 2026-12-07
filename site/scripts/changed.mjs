#!/usr/bin/env node
// Says whether availabooks.org needs a deploy: compares what a deploy would publish now (see
// fingerprint in assemble.mjs) with the live site's /deploy.json. The scheduled deploy runs this
// first, so it only assembles and deploys when a book was published, its narration changed, or this
// repository's site/ or runtime/ did.
//
//   node scripts/changed.mjs     prints "changed" or "unchanged"; in GitHub Actions also sets the
//                                step output changed=true|false
//
// A listed book with no site branch yet isn't an error here: it prints a warning and says
// "unchanged", so the schedule doesn't fail every few minutes until its author publishes it. A deploy
// started by hand or by a push still fails on it, with the message saying what to do.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { fingerprint, readCatalog } from "./assemble.mjs";

const SITE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const LIVE = process.env.AVAILABOOKS_DEPLOY_JSON || "https://availabooks.org/deploy.json";

/** The live site's deploy.json, or null when there isn't one (or it can't be read). */
async function liveFingerprint() {
  try {
    const response = await fetch(LIVE, { cache: "no-store" });
    return response.ok ? await response.json() : null;
  } catch {
    return null;
  }
}

/** Same content, whatever the key order. */
export function sameFingerprint(a, b) {
  const canonical = (value) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]))
      : value;
  return JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
}

async function main() {
  const books = readCatalog(path.join(SITE_ROOT, "catalog.json"));
  const now = fingerprint(books);
  const unpublished = Object.entries(now.books).filter(([, heads]) => !heads.site).map(([slug]) => slug);
  let changed;
  if (unpublished.length) {
    console.log(`::warning::Not deploying: ${unpublished.join(", ")} ${unpublished.length === 1 ? "has" : "have"} no site branch yet. Publish from Author Tools (https://author.availabooks.org).`);
    changed = false;
  } else {
    changed = !sameFingerprint(now, await liveFingerprint());
  }
  console.log(changed ? "changed" : "unchanged");
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `changed=${changed}\n`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
