import assert from "node:assert/strict";
import { test } from "node:test";
import { batches, clipsInTree, clipUrls, planSync, replacedClips, syncedClips } from "../scripts/audio.mjs";

const map = (entries) => new Map(Object.entries(entries));

test("planSync uploads what's new and deletes what the branch dropped", () => {
  assert.deepEqual(planSync(map({ aaaa: "1", bbbb: "2" }), map({ bbbb: "2", cccc: "3", dddd: "4" })), {
    upload: ["cccc", "dddd"],
    remove: ["aaaa"],
  });
  assert.deepEqual(planSync(new Map(), map({ d7doh2: "1" })), { upload: ["d7doh2"], remove: [] });
  assert.deepEqual(planSync(map({ d7doh2: "1" }), map({ d7doh2: "1" })), { upload: [], remove: [] });
});

test("planSync uploads a re-recorded clip, whose id stays the same", () => {
  assert.deepEqual(planSync(map({ d7doh2: "old" }), map({ d7doh2: "new" })), { upload: ["d7doh2"], remove: [] });
});

test("syncedClips reads both list formats; the old one uploads every clip again", () => {
  assert.deepEqual(syncedClips({ clips: ["aaaa"] }), new Map([["aaaa", null]]));
  assert.deepEqual(syncedClips({ clips: { aaaa: "1" } }), map({ aaaa: "1" }));
  assert.deepEqual(syncedClips(null), new Map());
  assert.deepEqual(planSync(syncedClips({ clips: ["aaaa"] }), map({ aaaa: "1" })).upload, ["aaaa"]);
});

test("clipsInTree finds clip files and ignores everything else", () => {
  const tree = [
    "100644 blob aaa111\td7doh2.mp3",
    "100644 blob bbb222\t8oiidb-2.mp3",
    "100644 blob ccc333\tclips.json",
    "100644 blob ddd444\tBad.mp3",
    "100644 blob eee555\tx.mp3",
    "040000 tree fff666\tsub.mp3",
    "",
  ].join("\n");
  assert.deepEqual(clipsInTree(tree), map({ d7doh2: "aaa111", "8oiidb-2": "bbb222" }));
});

test("replacedClips: re-recordings the cache may hold, not new clips", () => {
  const copied = new Map([["aaaa", "1"], ["bbbb", null]]);
  assert.deepEqual(replacedClips(copied, ["aaaa", "bbbb", "cccc"]), ["aaaa", "bbbb"]);
  assert.deepEqual(replacedClips(new Map(), ["cccc"]), []);
});

test("clipUrls are the addresses readers load, and batches keep purges to 30 URLs", () => {
  assert.deepEqual(clipUrls("interpretation", ["pdq5g4"]), ["https://audio.availabooks.org/audio/interpretation/pdq5g4.mp3"]);
  const runs = batches(Array.from({ length: 65 }, (_, i) => i), 30);
  assert.deepEqual(runs.map((run) => run.length), [30, 30, 5]);
});
