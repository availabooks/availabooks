// js/live-watch.js: asking availabooks.org to approve and deploy a book's build, and noticing it go live.

import test from "node:test";
import assert from "node:assert/strict";
import { isLive, PUBLISHER, requestApproval, watchLive } from "../js/live-watch.js";

test("requestApproval posts the repository, commit and code, and returns the publisher's answer", async () => {
  let sent;
  const answer = await requestApproval("availabooks/fithian", "abc123", " 7K2M-QX9D-0RT4-HV8N ", async (url, init) => {
    sent = { url, init };
    return { json: async () => ({ status: "deploying", slug: "fithian", expires: "2027-01-01T00:00:00.000Z" }) };
  });
  assert.deepEqual(answer, { status: "deploying", slug: "fithian", expires: "2027-01-01T00:00:00.000Z" });
  assert.equal(sent.url, PUBLISHER);
  assert.equal(sent.init.method, "POST");
  assert.deepEqual(JSON.parse(sent.init.body), { repository: "availabooks/fithian", commit: "abc123", code: "7K2M-QX9D-0RT4-HV8N" });
});

test("requestApproval passes a refusal on, and says unreachable when the publisher can't be reached or answers nonsense", async () => {
  assert.equal((await requestApproval("a/b", "c", "x", async () => ({ json: async () => ({ status: "code-wrong" }) }))).status, "code-wrong");
  assert.equal((await requestApproval("a/b", "c", "x", async () => { throw new Error("offline"); })).status, "unreachable");
  assert.equal((await requestApproval("a/b", "c", "x", async () => ({ json: async () => { throw new Error("not json"); } }))).status, "unreachable");
  assert.equal((await requestApproval("a/b", "c", "x", async () => ({ json: async () => ({ error: "x" }) }))).status, "unreachable");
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
