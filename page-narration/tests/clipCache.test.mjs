// background/clipCache.js: which copies of recently made clips are kept.

import test from "node:test";
import assert from "node:assert/strict";
import { clipKey, pruneClipIndex, KEEP_CLIPS, KEEP_MS } from "../background/clipCache.js";

test("clipKey names a clip by repository and id", () => {
  assert.equal(clipKey("o/r", "k3f9"), "pageNarrationClip:o/r:k3f9");
});

test("pruneClipIndex keeps the newest clips and drops old ones", () => {
  const now = 10 * KEEP_MS;
  const index = {};
  for (let i = 0; i < KEEP_CLIPS + 5; i++) index[`k${i}`] = now - i;
  index.stale = now - KEEP_MS - 1;
  const { index: kept, drop } = pruneClipIndex(index, now);
  assert.equal(Object.keys(kept).length, KEEP_CLIPS);
  assert.ok(kept.k0 && kept[`k${KEEP_CLIPS - 1}`]);
  assert.deepEqual(drop.sort(), ["k300", "k301", "k302", "k303", "k304", "stale"].sort());
  assert.deepEqual(pruneClipIndex(undefined, now), { index: {}, drop: [] });
});
