// Tests js/channel-hubs.js: signing in asks for the "channel" scope unless the cloud is too old to have it.
//   node --test tests/

import test from "node:test";
import assert from "node:assert/strict";
import { createChannelHubs, hubOrigin } from "../js/channel-hubs.js";

const ALICE = "https://cloud-hub.alice.workers.dev";

test("hubOrigin reads a cloud name or address, and gives '' for anything else", () => {
  assert.equal(hubOrigin("alice"), ALICE);
  assert.equal(hubOrigin(`${ALICE}/`), ALICE);
  assert.equal(hubOrigin(""), "");
  assert.equal(hubOrigin("http://example.com"), "");
});

test("signing in asks for channels by default, before the cloud has answered and when it can't be reached", async () => {
  const hubs = createChannelHubs({ hasChannels: async () => null });
  assert.equal(hubs.wants("alice"), true, "not asked yet");
  assert.equal(await hubs.check("alice"), null);
  assert.equal(hubs.wants("alice"), true, "couldn't be asked");
  assert.equal(hubs.wants(""), false, "no cloud named");
});

test("a cloud whose /version says it has no channels isn't asked for them, until it says it has", async () => {
  let answer = false;
  let calls = 0;
  const hubs = createChannelHubs({ hasChannels: async () => (calls++, answer) });
  assert.equal(await hubs.check("alice"), false);
  assert.equal(hubs.wants("alice"), false);
  assert.equal(hubs.wants(ALICE), false, "the same cloud by its address");
  assert.equal(await hubs.check("alice"), false);
  assert.equal(calls, 1, "an answer is kept");
  answer = true; // the owner updated it
  assert.equal(await hubs.check("alice", { again: true }), true);
  assert.equal(hubs.wants("alice"), true);
});

test("remember notes a cloud that granted channels", async () => {
  const hubs = createChannelHubs({ hasChannels: async () => false });
  await hubs.check("alice");
  hubs.remember(ALICE);
  assert.equal(hubs.wants("alice"), true);
});

test("asking twice at once fetches once; a failed ask is tried again", async () => {
  let calls = 0;
  let fail = true;
  const hubs = createChannelHubs({
    hasChannels: async () => {
      calls++;
      if (fail) throw new Error("offline");
      return true;
    },
  });
  await Promise.all([hubs.check("alice"), hubs.check(ALICE)]);
  assert.equal(calls, 1);
  fail = false;
  assert.equal(await hubs.check("alice"), true);
  assert.equal(calls, 2);
  assert.equal(await hubs.check("not a cloud!"), null);
  assert.equal(calls, 2, "an address that isn't one isn't fetched");
});
