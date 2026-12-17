// Tests js/history.js: what the Version history page says.
//   node --test tests/

import test from "node:test";
import assert from "node:assert/strict";
import { byDay, describeVersion, editions, formatDay } from "../js/history.js";

test("versions are described in plain words, naming chapters", () => {
  const titles = { "chapters/02-offer.md": "Offer and Acceptance" };
  assert.equal(describeVersion({ message: "Update chapters/02-offer.md" }, titles), "Changed Offer and Acceptance");
  assert.equal(describeVersion({ message: "Add chapters/03-x.md" }), "Added chapters/03-x.md");
  assert.equal(describeVersion({ message: "Delete images/old.png" }), "Deleted images/old.png");
  assert.equal(describeVersion({ message: "Bring the manuscript into your draft (Author Tools)", merge: true }), "Brought in the manuscript's newest writing");
  assert.equal(describeVersion({ message: "Restore your draft to the version of 2026-12-14 (abc1234)" }), "Went back to the version of 14 Dec 2026");
  assert.equal(describeVersion({ message: "Merge pull request #3 from alice/draft-alice\n\nmore", merge: true }), "Combined writing from a draft");
  assert.equal(describeVersion({ message: 'Add the chapter "Remedies" (Author Tools)' }), 'Add the chapter "Remedies"');
  assert.equal(describeVersion({ message: "Tighten the opening\n\nLonger body" }), "Tighten the opening");
  assert.equal(describeVersion({ message: "" }), "Saved");
});

test("versions are grouped by day: today, yesterday, then dates", () => {
  // Local times: days are the author's, not UTC's.
  const at = (d, h) => new Date(2026, 11, d, h).toISOString();
  const now = new Date(2026, 11, 16, 15);
  const groups = byDay(
    [
      { sha: "a", date: at(16, 14) },
      { sha: "b", date: at(16, 0) },
      { sha: "c", date: at(15, 23) },
      { sha: "d", date: at(1, 10) },
      { sha: "e", date: null },
    ],
    now,
  );
  assert.deepEqual(groups.map((g) => [g.day, g.versions.map((v) => v.sha).join("")]), [
    ["Today", "ab"],
    ["Yesterday", "c"],
    ["1 Dec 2026", "d"],
    ["Undated", "e"],
  ]);
  assert.equal(formatDay("not a day"), "not a day");
});

test("editions are listed newest first, by the day they name", () => {
  const list = editions([
    { name: "edition-2026-12-14", sha: "s1" },
    { name: "edition-2026-12-16", sha: "s2" },
    { name: "edition-2026-12-16-2", sha: "s3" },
    { name: "edition-other", sha: "s4" },
  ]);
  assert.deepEqual(list.map((e) => [e.sha, e.label]), [
    ["s3", "Published 16 Dec 2026 (2nd that day)"],
    ["s2", "Published 16 Dec 2026"],
    ["s1", "Published 14 Dec 2026"],
  ]);
});
