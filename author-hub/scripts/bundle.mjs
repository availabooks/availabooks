// A CODE package bundle and its fingerprint, as the hub makes and checks them. This is the same algorithm as
// useMyCloud's packages/hub-worker/src/hosting/code-hash.js (the hub, its tests and its build-package.js script
// share it): line endings and key order don't change the fingerprint. tests/bundle.test.mjs holds a recorded
// fingerprint, so a change here is noticed.
//
//   node scripts/bundle.mjs verify <bundle file> <sha256>     (exit 1 when the file isn't that fingerprint)

import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

export const BUNDLE_FORMAT = "code-bundle/1";

const lf = (text) => text.replace(/\r\n?/g, "\n");

export function makeBundle({ id, version, files, format = BUNDLE_FORMAT }) {
  const sorted = {};
  for (const path of Object.keys(files).sort()) sorted[path] = lf(files[path]);
  return { format, id, version, files: sorted };
}

/** JSON with object keys sorted at every level, so the same bundle always gives the same bytes. */
export function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value)
      .sort()
      .filter((k) => value[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

export async function sha256Hex(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** The bundle's fingerprint. */
export const hashBundle = (bundle) => sha256Hex(canonicalJson(makeBundle(bundle)));

if (process.argv[1] === fileURLToPath(import.meta.url) && process.argv[2] === "verify") {
  const [, , , file, expected] = process.argv;
  const got = await hashBundle(JSON.parse(await readFile(file, "utf8")));
  if (got !== expected) {
    console.error(`${file} has fingerprint ${got}, not ${expected}.`);
    process.exit(1);
  }
  console.log(`${file} matches ${expected}.`);
}
