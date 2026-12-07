// js/live-watch.js: asking availabooks.org to deploy a published book, and noticing it go live.

import test from "node:test";
import assert from "node:assert/strict";
import { isLive, PUBLISHER, requestDeploy, watchLive } from "../js/live-watch.js";

test("requestDeploy posts the repository and returns the publisher's status", async () => {
  let sent;
  const status = await requestDeploy("availabooks/fithian", async (url, init) => {
    sent = { url, init };
    return { json: async () => ({ status: "deploying", slug: "fithian" }) };
  });
  assert.equal(status, "deploying");
  assert.equal(sent.url, PUBLISHER);
  assert.equal(sent.init.method, "POST");
  assert.deepEqual(JSON.parse(sent.init.body), { repository: "availabooks/fithian" });
});

test("requestDeploy says unreachable when the publisher can't be reached or answers nonsense", async () => {
  assert.equal(await requestDeploy("a/b", async () => { throw new Error("offline"); }), "unreachable");
  assert.equal(await requestDeploy("a/b", async () => ({ json: async () => { throw new Error("not json"); } })), "unreachable");
  assert.equal(await requestDeploy("a/b", async () => ({ json: async () => ({ error: "x" }) })), "unreachable");
});

test("isLive compares the book's site commit in deploy.json", () => {
  const deploy = { books: { demo: { published: "abc" } } };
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
      fetchImpl: respond([{ books: { demo: { published: "old" } } }, new Error("offline"), { books: { demo: { published: "new" } } }]),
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
