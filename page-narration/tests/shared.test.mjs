// The files Page Narration shares with the VoiceWave Narration extension are
// copies (scripts/sync-shared.mjs); this fails when one has drifted.

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { EXTENSION, PAGE_NARRATION, SHARED } from "../scripts/sync-shared.mjs";

test("the shared files match ../extension's (run npm run sync-shared -w page-narration after changing them there)", () => {
  for (const path of SHARED) {
    assert.ok(readFileSync(join(PAGE_NARRATION, path)).equals(readFileSync(join(EXTENSION, path))), `${path} differs from extension/${path}`);
  }
});

test("every module the worker imports is in this folder", () => {
  const worker = readFileSync(join(PAGE_NARRATION, "background", "worker.js"), "utf8");
  for (const [, path] of worker.matchAll(/from "\.\/([^"]+)"/g)) {
    assert.doesNotThrow(() => readFileSync(join(PAGE_NARRATION, "background", path)), `background/${path} is missing`);
  }
});
