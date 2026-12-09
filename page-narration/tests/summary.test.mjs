// The page's counting (content/summary.js) and the run's queue
// (background/queue.js): pure functions of the job, so tested without Chrome.

import test from "node:test";
import assert from "node:assert/strict";
import { askForClips, clearQueue, nextItem } from "../background/queue.js";

await import("../content/summary.js");
const { itemState, chapterCounts, bookCounts, missingIds, roleIds, countsText } = globalThis.availaNarrationSummary;

const item = (id, extra = {}) => ({ id, text: `Words of ${id}`, role: "body", hasExistingAudio: false, selected: false, status: "pending", error: null, ...extra });

function sampleJob(running = false) {
  return {
    running,
    chapters: [
      { href: "1.html", label: "Chapter 1", items: [item("a", { hasExistingAudio: true }), item("b"), item("key-terms", { hasExistingAudio: true })] },
      {
        href: "2.html",
        label: "Chapter 2",
        items: [
          item("c", { status: "generating", selected: true }),
          item("d", { status: "failed", error: "No voice" }),
          item("e", { selected: true, priority: 1 }),
          item("f", { status: "done", hasExistingAudio: true }),
          item("key-terms", { hasExistingAudio: true }),
          item("g", { text: "" }),
        ],
      },
    ],
  };
}

const ids = (job, test) => job.chapters.flatMap((chapter) => chapter.items).filter(test).map((i) => i.id);

test("each clip shows as has, missing, working, queued or failed", () => {
  const job = sampleJob(true);
  const [one, two] = job.chapters;
  assert.equal(itemState(one.items[0], job), "has");
  assert.equal(itemState(one.items[1], job), "missing");
  assert.equal(itemState(two.items[0], job), "working");
  assert.equal(itemState(two.items[1], job), "failed");
  assert.equal(itemState(two.items[2], job), "queued");
  assert.equal(itemState(two.items[3], job), "has");
  // Paused, the queue is still the queue.
  assert.equal(itemState(two.items[2], sampleJob(false)), "queued");
});

test("chapter and book counts count each clip once", () => {
  const job = sampleJob(true);
  assert.deepEqual(chapterCounts(job.chapters[0], job), { total: 3, has: 2, missing: 1, working: 0, queued: 0, failed: 0 });
  assert.deepEqual(chapterCounts(job.chapters[1], job), { total: 6, has: 2, missing: 1, working: 1, queued: 1, failed: 1 });
  // key-terms is in both chapters but is one clip.
  assert.deepEqual(bookCounts(job), { total: 8, has: 3, missing: 2, working: 1, queued: 1, failed: 1 });
  assert.equal(countsText(bookCounts(job)), "3 of 8 have audio · 2 missing · 1 being made · 1 queued · 1 failed");
  assert.equal(countsText({ total: 1, has: 1, missing: 0, working: 0, queued: 0, failed: 0 }), "1 of 1 has audio");
});

test("Generate missing asks for missing and failed clips with words, once each, in book order", () => {
  const job = sampleJob(false);
  const all = job.chapters.flatMap((chapter) => chapter.items);
  assert.deepEqual(missingIds(all, job), ["b", "d"]);
  assert.deepEqual(missingIds([...all, item("b")], job), ["b", "d"]);
});

test("the run makes what the page asked for last first, then the rest in book order", () => {
  const job = sampleJob(true);
  assert.equal(nextItem(job).item.id, "e");
  const asked = askForClips(job, ["b"], 100);
  assert.equal(nextItem(asked).item.id, "b");
  const again = askForClips(asked, ["a"], 200);
  assert.equal(nextItem(again).item.id, "a", "the latest request goes first");
  const doneA = { ...again, chapters: again.chapters.map((c) => ({ ...c, items: c.items.map((i) => (i.id === "a" ? { ...i, status: "done", selected: false, priority: null } : i)) })) };
  assert.equal(nextItem(doneA).item.id, "b");
  // Without priorities, book order.
  const plain = { chapters: [{ items: [item("x", { selected: true }), item("y", { selected: true })] }] };
  assert.equal(nextItem(plain).item.id, "x");
});

test("asking from the page queues what was asked, again if made, and keeps the queue", () => {
  const asked = askForClips(sampleJob(false), ["a", "d"], 5);
  assert.deepEqual(ids(asked, (i) => i.selected && i.status === "pending").sort(), ["a", "d", "e"], "e stays queued");
  const a = asked.chapters[0].items[0];
  assert.deepEqual([a.status, a.priority], ["pending", 5], "Regenerate remakes a clip that exists");
  const d = asked.chapters[1].items[1];
  assert.deepEqual([d.status, d.error], ["pending", null], "a failed clip's error is cleared");
  // The clip being made is left alone.
  assert.equal(askForClips(sampleJob(true), ["c"], 9).chapters[1].items[0].status, "generating");
  // The same text in two chapters is one clip, queued in both places.
  assert.deepEqual(ids(askForClips(sampleJob(false), ["key-terms"], 3), (i) => i.id === "key-terms" && i.selected).length, 2);
});

test("Clear queue forgets what wasn't made, and leaves the clip being made", () => {
  const cleared = clearQueue(askForClips(sampleJob(true), ["b"], 5));
  assert.deepEqual(ids(cleared, (i) => i.selected), ["c"]);
  assert.equal(nextItem(cleared), null);
});

test("roleIds: every clip read in the chosen roles, made or not, once, skipping what's being made", () => {
  const job = sampleJob();
  job.chapters[0].items[0].role = "heading";
  const items = job.chapters.flatMap((chapter) => chapter.items);
  assert.deepEqual(roleIds(items, job, ["heading"]), ["a"]);
  assert.deepEqual(roleIds(items, job, ["body"]), ["b", "key-terms", "d", "e", "f"]);
  assert.deepEqual(roleIds(items, job, ["heading", "body"]), ["a", "b", "key-terms", "d", "e", "f"]);
  assert.deepEqual(roleIds(items, job, []), []);
});
