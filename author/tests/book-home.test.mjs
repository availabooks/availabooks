// Tests js/book-home.js: a book's chapters, newest draft and next step.
//   node --test tests/

import test from "node:test";
import assert from "node:assert/strict";
import { changedChapters, chapterList, nameList, newestDraft, nextStep, savedAgo } from "../js/book-home.js";

const config = {
  versions: {
    default: {
      chapters: [
        { id: "introduction", title: "Introducing SQL" },
        { id: "joins", title: "Joins" },
      ],
    },
  },
};

test("chapters come in file-name order with their titles from config.json", () => {
  const paths = ["chapters/10-grouping-data.md", "chapters/02-joins.md", "chapters/01-introduction.md", "README.md", "chapters/img/x.png"];
  assert.deepEqual(chapterList(config, paths), [
    { path: "chapters/01-introduction.md", title: "Introducing SQL" },
    { path: "chapters/02-joins.md", title: "Joins" },
    { path: "chapters/10-grouping-data.md", title: "Grouping data" },
  ]);
});

test("without versions.default, the first version names the chapters", () => {
  const alpha = { versions: { alpha: { chapters: [{ id: "joins", title: "All about joins" }] } } };
  assert.equal(chapterList(alpha, ["chapters/03-joins.md"])[0].title, "All about joins");
  assert.equal(chapterList(null, ["chapters/03-joins.md"])[0].title, "Joins");
});

test("the newest draft is the latest one with writing manuscript doesn't have", () => {
  const drafts = [
    { name: "old", aheadBy: 2, savedAt: "2026-12-01T10:00:00Z" },
    { name: "merged", aheadBy: 0, savedAt: "2026-12-10T10:00:00Z" },
    { name: "new", aheadBy: 1, savedAt: "2026-12-09T10:00:00Z" },
  ];
  assert.equal(newestDraft(drafts).name, "new");
  assert.equal(newestDraft([{ name: "merged", aheadBy: 0, savedAt: null }]), null);
});

test("the next step follows the book from new writing to staged to online", () => {
  const draft = { name: "claude/x", aheadBy: 1 };
  const staged = { commit: "m1", sha: "s1" };
  assert.equal(nextStep({ manuscript: null }).kind, "no-manuscript");
  assert.equal(nextStep({ manuscript: "m1", draft, staged, published: null, listed: true }).kind, "new-writing");
  assert.equal(nextStep({ manuscript: "m1", draft: null, staged: null, published: null, listed: false }).kind, "start");
  assert.equal(nextStep({ manuscript: "m2", draft: null, staged, published: null, listed: false }).kind, "changed");
  // An authorized book: availabooks.org has the staged version, or not.
  assert.equal(nextStep({ manuscript: "m1", draft: null, staged, published: { sha: "s0" }, listed: true }).kind, "staged");
  assert.equal(nextStep({ manuscript: "m1", draft: null, staged, published: { sha: "s1" }, listed: true }).kind, "up-to-date");
  assert.equal(nextStep({ manuscript: "m1", draft: null, staged, published: { sha: "s1" }, listed: true, cloud: null }).kind, "up-to-date", "its cloud doesn't count");
  // Any other book: the author's cloud has the staged version, or not (undefined: not known).
  assert.equal(nextStep({ manuscript: "m1", draft: null, staged, published: null, listed: false, cloud: null }).kind, "staged");
  assert.equal(nextStep({ manuscript: "m1", draft: null, staged, published: null, listed: false, cloud: { url: "u", siteCommit: "s0" } }).kind, "staged");
  assert.equal(nextStep({ manuscript: "m1", draft: null, staged, published: null, listed: false, cloud: { url: "u", siteCommit: "s1" } }).kind, "up-to-date");
  assert.equal(nextStep({ manuscript: "m1", draft: null, staged, published: null, listed: false }).kind, "up-to-date");
  // Published before staging came back, with no site branch: stage it.
  assert.equal(nextStep({ manuscript: "m1", draft: null, staged: null, published: { sha: "p1" }, listed: true }).kind, "changed");
});

test("changed chapters are named in book order", () => {
  const chapters = chapterList(config, ["chapters/01-introduction.md", "chapters/02-joins.md"]);
  assert.deepEqual(
    changedChapters(chapters, ["chapters/02-joins.md", "config.json"]).map((c) => c.title),
    ["Joins"],
  );
  assert.equal(nameList(["Joins"]), "Joins");
  assert.equal(nameList(["Joins", "Grouping"]), "Joins and Grouping");
  assert.equal(nameList(["A", "B", "C", "D", "E"]), "A, B and 3 more");
});

test("saved ago reads naturally", () => {
  const now = new Date("2026-12-11T12:00:00Z");
  assert.equal(savedAgo("2026-12-11T11:59:40Z", now), "just now");
  assert.equal(savedAgo("2026-12-11T11:48:00Z", now), "12 minutes ago");
  assert.equal(savedAgo("2026-12-11T09:00:00Z", now), "3 hours ago");
  assert.equal(savedAgo("2026-12-10T10:00:00Z", now), "yesterday");
  assert.equal(savedAgo(null, now), "");
});

test("whoseWriting: your draft, co-authors' drafts and older branches with new writing", async () => {
  const { whoseWriting, othersEditing } = await import("../js/book-home.js");
  const drafts = [
    { name: "draft-alice", aheadBy: 2, files: ["chapters/01-a.md"], savedAt: "2026-12-16T10:00:00Z" },
    { name: "draft-bob", aheadBy: 1, files: ["chapters/01-a.md", "chapters/02-b.md"], savedAt: "2026-12-16T12:00:00Z" },
    { name: "draft-carol", aheadBy: 0, files: [], savedAt: null },
    { name: "claude/ch-3", aheadBy: 3, files: ["chapters/03-c.md"], savedAt: "2026-12-15T09:00:00Z" },
  ];
  const seen = whoseWriting(drafts, "Alice");
  assert.equal(seen.mine, "draft-alice");
  assert.equal(seen.own.name, "draft-alice");
  assert.deepEqual(seen.coauthors.map((d) => d.name), ["draft-bob"]);
  assert.equal(seen.older.name, "claude/ch-3");
  assert.equal(whoseWriting(drafts.slice(1), "alice").own, null, "nothing new in your draft");
  assert.deepEqual(whoseWriting([], null), { mine: null, own: null, coauthors: [], older: null, others: [] });

  const topic = { name: "draft-mail", aheadBy: 2, files: ["chapters/01-a.md"], savedAt: "2026-12-17T10:00:00Z", authors: ["alice"] };
  const withTopic = whoseWriting([...drafts, topic], "Alice");
  assert.deepEqual(withTopic.coauthors.map((d) => d.name), ["draft-bob"], "a draft you wrote isn't a co-author's");
  assert.deepEqual(withTopic.others.map((d) => d.name), ["draft-mail"]);
  const noOwn = whoseWriting([topic], "alice");
  assert.equal(noOwn.older.name, "draft-mail");
  assert.deepEqual(noOwn.others, [], "the one offered isn't listed twice");
  assert.deepEqual(othersEditing("chapters/01-a.md", [topic], "alice"), []);

  assert.deepEqual(othersEditing("chapters/01-a.md", drafts, "alice"), ["draft-bob"]);
  assert.deepEqual(othersEditing("chapters/02-b.md", drafts, "bob"), [], "your own draft isn't someone else's");
  assert.deepEqual(othersEditing("chapters/03-c.md", drafts, "alice"), [], "older branches aren't co-authors");
});
