#!/usr/bin/env node
// Says whether availabooks.org needs a deploy: compares what a deploy would publish now (see
// fingerprint in assemble.mjs) with the live site's /deploy.json. The scheduled deploy runs this
// first, so it only assembles and deploys when a book's approved build changed (an author published it
// with a code), its narration changed, or this repository's site/ or runtime/ did.
//
//   node scripts/changed.mjs     prints "changed" or "unchanged"; in GitHub Actions also sets the
//                                step output changed=true|false
//
// A listed book with no published branch yet is left off the site until its author publishes it
// (assemble.mjs), so it needs no special case here.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { APPROVED_URL, bookCommits, fingerprint, LIVE_DEPLOY_JSON, readCatalog, readJson } from "./assemble.mjs";

const SITE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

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
  const [approved, live] = await Promise.all([readJson(APPROVED_URL), readJson(LIVE_DEPLOY_JSON)]);
  const changed = !sameFingerprint(fingerprint(books, { commits: bookCommits(books, approved, live) }), live);
  console.log(changed ? "changed" : "unchanged");
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `changed=${changed}\n`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
