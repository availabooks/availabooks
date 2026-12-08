// Page Narration shares its VoiceWave and Author Tools code with the
// VoiceWave Narration extension (../extension). Chrome loads an unpacked
// extension from one folder only, so the files are copied here, unchanged.
// Change them in ../extension, then run:
//
//   node page-narration/scripts/sync-shared.mjs
//
// tests/shared.test.mjs fails while a copy differs from its original.

import { copyFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
export const PAGE_NARRATION = join(here, "..");
export const EXTENSION = join(here, "..", "..", "extension");

/** Copied from ../extension, same path in both. */
export const SHARED = [
  "background/audio.js",
  "background/manager.js",
  "background/pronunciations.js",
  "background/settings.js",
  "background/voicewave.js",
  "content/extractBook.js",
];

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  for (const path of SHARED) copyFileSync(join(EXTENSION, path), join(PAGE_NARRATION, path));
  console.log(`Copied ${SHARED.length} files from extension/.`);
}
