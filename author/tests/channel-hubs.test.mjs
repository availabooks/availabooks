// Tests js/channel-hubs.js: which clouds signing in asks for the "channel" scope on.
//   node --test tests/

import test from "node:test";
import assert from "node:assert/strict";
import { KEY, LEGACY_KEY, createChannelHubs, hubOrigin } from "../js/channel-hubs.js";

const ALICE = "https://cloud-hub.alice.workers.dev";

function memoryStorage(items = {}) {
  const map = new Map(Object.entries(items));
  return { getItem: (k) => (map.has(k) ? map.get(k) : null), setItem: (k, v) => map.set(k, String(v)), map };
}

test("hubOrigin reads a cloud name or address, and gives '' for anything else", () => {
  assert.equal(hubOrigin("alice"), ALICE);
  assert.equal(hubOrigin(`${ALICE}/`), ALICE);
  assert.equal(hubOrigin(""), "");
  assert.equal(hubOrigin("http://example.com"), "");
});

test("a fresh browser doesn't ask for channels until the cloud says it has them", async () => {
  const storage = memoryStorage();
  const asked = [];
  const hubs = createChannelHubs({ storage, hasChannels: async (origin) => (asked.push(origin), true) });
  assert.equal(hubs.wants("alice"), false);
  assert.equal(await hubs.check("alice"), true);
  assert.deepEqual(asked, [ALICE]);
  assert.equal(hubs.wants("alice"), true, "the name as typed");
  assert.equal(hubs.wants(ALICE), true, "the address");
  assert.deepEqual(JSON.parse(storage.map.get(KEY)), [ALICE]);
  assert.equal(createChannelHubs({ storage, hasChannels: async () => false }).wants("alice"), true, "kept for next time");
  await hubs.check("alice");
  assert.equal(asked.length, 1, "a cloud known to have channels isn't asked again");
});

test("a cloud without channels, or one that can't be asked, isn't asked for them, and is asked again later", async () => {
  let answer = false;
  let calls = 0;
  const hubs = createChannelHubs({
    storage: memoryStorage(),
    hasChannels: async () => {
      calls += 1;
      if (answer instanceof Error) throw answer;
      return answer;
    },
  });
  assert.equal(await hubs.check("alice"), false);
  answer = null;
  assert.equal(await hubs.check("alice"), false);
  answer = new Error("offline");
  assert.equal(await hubs.check("alice"), false);
  assert.equal(hubs.wants("alice"), false);
  assert.equal(calls, 3);
  assert.equal(await hubs.check("not a cloud!"), false);
  assert.equal(calls, 3, "an address that isn't one isn't fetched");
});

test("asking twice at once fetches once", async () => {
  let calls = 0;
  const hubs = createChannelHubs({ storage: memoryStorage(), hasChannels: async () => (calls += 1, true) });
  await Promise.all([hubs.check("alice"), hubs.check(ALICE)]);
  assert.equal(calls, 1);
});

test("remember keeps a cloud this browser was allowed channels on; an older Author Tools' choice still counts", () => {
  const storage = memoryStorage({ [LEGACY_KEY]: ALICE });
  const hubs = createChannelHubs({ storage, hasChannels: async () => false });
  assert.equal(hubs.wants("alice"), true, "from the old key");
  hubs.remember("bob");
  assert.equal(hubs.wants("https://cloud-hub.bob.workers.dev"), true);
  hubs.remember("");
  assert.equal(createChannelHubs({ storage: memoryStorage({ [KEY]: "not json" }), hasChannels: async () => false }).wants("alice"), false);
});
