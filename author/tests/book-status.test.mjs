// Tests js/book-status.js: what the Your books shelf says about each book.
//   node --test tests/

import test from "node:test";
import assert from "node:assert/strict";
import { bookTitle, coverColor, draftBranches, editedAgo, shelfStatus, whereLine } from "../js/book-status.js";

test("drafts are every branch but manuscript and the build branches", () => {
  const names = ["manuscript", "site", "published", "audio", "gh-pages", "claude/joins", "fix-typo"].map((name) => ({ name, sha: "x" }));
  assert.deepEqual(
    draftBranches(names).map((b) => b.name),
    ["claude/joins", "fix-typo"],
  );
});

test("new writing comes first, then a review copy, then up to date", () => {
  assert.equal(shelfStatus({ listed: true, newWriting: true, staged: true, published: true }).kind, "new");
  assert.equal(shelfStatus({ listed: true, newWriting: false, staged: true, published: false }).kind, "review");
  assert.equal(shelfStatus({ listed: true, newWriting: false, staged: true, published: true }).kind, "ok");
  assert.equal(shelfStatus({ listed: false, newWriting: false, staged: true, published: false }).kind, "ok");
  assert.equal(shelfStatus({ listed: false, newWriting: false, staged: false, published: false }).kind, "draft");
});

test("the where line names availabooks.org only for listed books", () => {
  assert.equal(whereLine({ listed: true, staged: true, published: true }), "Online at availabooks.org");
  assert.equal(whereLine({ listed: true, staged: true, published: false }), "Not yet on availabooks.org");
  assert.equal(whereLine({ listed: false, staged: true }), "Online at its own web address");
  assert.equal(whereLine({ listed: false, staged: false }), "Not online yet");
});

test("edited ago counts calendar days", () => {
  const now = new Date(2026, 11, 11, 9, 0);
  assert.equal(editedAgo(new Date(2026, 11, 11, 1, 0).toISOString(), now), "edited today");
  assert.equal(editedAgo(new Date(2026, 11, 10, 23, 0).toISOString(), now), "edited yesterday");
  assert.equal(editedAgo(new Date(2026, 11, 8).toISOString(), now), "edited 3 days ago");
  assert.equal(editedAgo(new Date(2026, 11, 2).toISOString(), now), "edited last week");
  assert.match(editedAgo(new Date(2026, 9, 1).toISOString(), now), /^edited /);
  assert.equal(editedAgo(null, now), "");
});

test("a book keeps its cover colour", () => {
  assert.equal(coverColor("availabooks/sql"), coverColor("availabooks/sql"));
  assert.match(coverColor("someone/book"), /^#[0-9a-f]{6}$/);
});

test("the title is the description, else the repository name", () => {
  assert.equal(bookTitle({ fullName: "a/sql", description: "SQL for Everyone" }), "SQL for Everyone");
  assert.equal(bookTitle({ fullName: "a/sql", description: "  " }), "sql");
  assert.equal(bookTitle({ fullName: "a/sql" }), "sql");
});
