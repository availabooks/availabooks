import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { clipIdsIn, planSync } from "../scripts/audio.mjs";

test("planSync uploads what's new and deletes what the branch dropped", () => {
  assert.deepEqual(planSync(["aaaa", "bbbb"], ["bbbb", "cccc", "dddd"]), { upload: ["cccc", "dddd"], remove: ["aaaa"] });
  assert.deepEqual(planSync([], ["d7doh2"]), { upload: ["d7doh2"], remove: [] });
  assert.deepEqual(planSync(["d7doh2"], ["d7doh2"]), { upload: [], remove: [] });
});

test("clipIdsIn finds clip files and ignores everything else", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "site-audio-"));
  for (const name of ["d7doh2.mp3", "8oiidb-2.mp3", "clips.json", "README.md", "Bad.mp3", "x.mp3"]) {
    fs.writeFileSync(path.join(dir, name), "");
  }
  assert.deepEqual(clipIdsIn(dir).sort(), ["8oiidb-2", "d7doh2"]);
});
