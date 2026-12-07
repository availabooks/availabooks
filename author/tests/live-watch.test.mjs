// js/live-watch.js: when availabooks.org next checks, and noticing a published book go live.

import test from "node:test";
import assert from "node:assert/strict";
import { isLive, nextCheckAt, watchLive } from "../js/live-watch.js";

const at = (h, m, s = 0) => new Date(2026, 11, 7, h, m, s);

test("nextCheckAt is the next minute 3, 13, 23, ... strictly after now", () => {
  assert.deepEqual(nextCheckAt(at(12, 0)), at(12, 3));
  assert.deepEqual(nextCheckAt(at(12, 3, 0)), at(12, 13));
  assert.deepEqual(nextCheckAt(at(12, 2, 59)), at(12, 3));
  assert.deepEqual(nextCheckAt(at(12, 55)), at(13, 3));
  assert.deepEqual(nextCheckAt(at(23, 58)), new Date(2026, 11, 8, 0, 3));
});

test("isLive compares the book's site commit in deploy.json", () => {
  const deploy = { books: { demo: { site: "abc" } } };
  assert.ok(isLive(deploy, "demo", "abc"));
  assert.ok(!isLive(deploy, "demo", "def"));
  assert.ok(!isLive(deploy, "other", "abc"));
  assert.ok(!isLive(null, "demo", "abc"));
});

function respond(sequence) {
  let i = 0;
  return async () => {
    const next = sequence[Math.min(i++, sequence.length - 1)];
    if (next instanceof Error) throw next;
    return { ok: true, json: async () => next };
  };
}

test("watchLive keeps checking through failures until the commit is live", async () => {
  const live = await new Promise((resolve, reject) => {
    watchLive({
      slug: "demo",
      siteCommit: "new",
      fetchImpl: respond([{ books: { demo: { site: "old" } } }, new Error("offline"), { books: { demo: { site: "new" } } }]),
      intervalMs: 1,
      onLive: () => resolve(true),
      onGiveUp: () => reject(new Error("gave up")),
    });
  });
  assert.ok(live);
});

test("watchLive gives up after the timeout, and stop() ends it quietly", async () => {
  let clock = 0;
  const gaveUp = await new Promise((resolve) => {
    watchLive({
      slug: "demo",
      siteCommit: "new",
      fetchImpl: respond([{ books: {} }]),
      intervalMs: 1,
      timeoutMs: 5,
      now: () => (clock += 2),
      onLive: () => resolve(false),
      onGiveUp: () => resolve(true),
    });
  });
  assert.ok(gaveUp);

  let called = false;
  const stop = watchLive({ slug: "demo", siteCommit: "new", fetchImpl: respond([{ books: {} }]), intervalMs: 1, onLive: () => (called = true), onGiveUp: () => (called = true) });
  stop();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(called, false);
});
