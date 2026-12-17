// The service worker's answers to the Narration tab: hello, and errors that carry the tab's codes.

import test from "node:test";
import assert from "node:assert/strict";

let listener = null;
globalThis.chrome = {
  runtime: { onMessage: { addListener: (fn) => (listener = fn) }, getPlatformInfo: () => {} },
  storage: { sync: { get: async () => ({}) } },
  tabs: { query: async () => [] },
};
await import("../background/worker.js");

function ask(message) {
  return new Promise((resolve) => {
    const later = listener(message, {}, resolve);
    if (!later) setTimeout(() => resolve(undefined), 10);
  });
}

test("hello names the protocol version and VoiceWave", async () => {
  assert.deepEqual(await ask({ type: "hello" }), {
    version: 1,
    providers: [{ id: "voicewave", name: "VoiceWave", signedIn: true }],
  });
});

test("a call's failure comes back with its code", async () => {
  assert.deepEqual(await ask({ type: "call", call: "listVoices", args: { provider: "revoicer" } }), {
    ok: false,
    error: 'The Narration Helper has no provider "revoicer".',
    code: "no_helper",
  });
  const unknown = await ask({ type: "call", call: "dance", args: {} });
  assert.equal(unknown.ok, false);
  assert.match(unknown.error, /doesn't know "dance"/);
  const empty = await ask({ type: "call", call: "synthesize", args: { voice: "a" } });
  assert.equal(empty.ok, false);
  assert.equal(await ask({ type: "something else" }), undefined);
});

test("status asks nothing of VoiceWave while no tab of it is open", async () => {
  globalThis.chrome.runtime.getManifest = () => ({ version: "9.9.9" });
  assert.deepEqual(await ask({ type: "status" }), {
    ok: true,
    result: {
      version: 1,
      extension: "9.9.9",
      providers: [{ id: "voicewave", name: "VoiceWave", tab: false, signedIn: null, voices: null, error: null, code: "no_tab" }],
    },
  });
});
