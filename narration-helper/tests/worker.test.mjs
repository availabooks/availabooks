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

test("hello names the protocol version and the three voice services", async () => {
  assert.deepEqual(await ask({ type: "hello" }), {
    version: 1,
    providers: [
      { id: "voicewave", name: "VoiceWave", signedIn: true },
      { id: "revoicer", name: "Revoicer", signedIn: true },
      { id: "hypervoice", name: "HyperVoice", signedIn: true },
    ],
  });
});

test("a call's failure comes back with its code", async () => {
  assert.deepEqual(await ask({ type: "call", call: "listVoices", args: { provider: "nosuch" } }), {
    ok: false,
    error: 'The Narration Helper has no provider "nosuch".',
    code: "no_helper",
  });
  const unknown = await ask({ type: "call", call: "dance", args: {} });
  assert.equal(unknown.ok, false);
  assert.match(unknown.error, /doesn't know "dance"/);
  const empty = await ask({ type: "call", call: "synthesize", args: { voice: "a" } });
  assert.equal(empty.ok, false);
  assert.equal(await ask({ type: "something else" }), undefined);
});

test("status asks nothing of a service while no tab of it is open", async () => {
  globalThis.chrome.runtime.getManifest = () => ({ version: "9.9.9" });
  const answer = await ask({ type: "status" });
  assert.equal(answer.result.extension, "9.9.9");
  assert.deepEqual(answer.result.providers.slice(1).map(({ id, code }) => [id, code]), [["revoicer", "no_tab"], ["hypervoice", "no_tab"]]);
  assert.match(answer.result.providers[1].error, /No Revoicer tab is open/);
  assert.deepEqual({ ...answer, result: { ...answer.result, providers: answer.result.providers.slice(0, 1) } }, {
    ok: true,
    result: {
      version: 1,
      extension: "9.9.9",
      providers: [
        {
          id: "voicewave",
          name: "VoiceWave",
          tab: false,
          signedIn: null,
          voices: null,
          error: "No tab is open at https://space.voicewave.ai. Open VoiceWave and log in; clips are made through it.",
          code: "no_tab",
          origin: "https://space.voicewave.ai",
        },
      ],
    },
  });
});

test("a VoiceWave tab is found by its address, and one off the app's origin is named, not used", async () => {
  const tabs = [
    { id: 1, url: "https://author.availabooks.org/#/book/a/b/narration" },
    { id: 2, url: "https://voicewave.ai/pricing" },
  ];
  globalThis.chrome.tabs.query = async () => tabs;
  const passedOver = (await ask({ type: "status" })).result.providers[0];
  assert.equal(passedOver.code, "no_tab");
  assert.match(passedOver.error, /open at https:\/\/voicewave\.ai\/pricing, but clips are made from https:\/\/space\.voicewave\.ai/);

  const { isVoicewaveUrl, isOnOrigin } = await import("../background/voicewave.js");
  assert.equal(isVoicewaveUrl("https://space.voicewave.ai/tts"), true);
  assert.equal(isVoicewaveUrl("https://voicewave.ai/"), true);
  assert.equal(isVoicewaveUrl("https://notvoicewave.ai/"), false);
  assert.equal(isVoicewaveUrl("chrome://newtab"), false);
  assert.equal(isOnOrigin("https://space.voicewave.ai/voices?x=1", "https://space.voicewave.ai"), true);
  assert.equal(isOnOrigin("https://voicewave.ai/", "https://space.voicewave.ai"), false);
});

test("a tab Chrome unloaded or paused is named as such, not waited on", async () => {
  const { asleep } = await import("../background/voicewave.js");
  assert.match(asleep({ discarded: true }), /unloaded/);
  assert.match(asleep({ frozen: true }), /paused/);
  assert.equal(asleep({}), null);
  globalThis.chrome.tabs.query = async () => [{ id: 7, url: "https://space.voicewave.ai/tts", discarded: true }];
  globalThis.chrome.tabs.update = async () => {};
  const voicewave = (await ask({ type: "status" })).result.providers[0];
  assert.equal(voicewave.code, "asleep");
  assert.match(voicewave.error, /Open VoiceWave/);
});

test("a tab that runs nothing gives up after 5 s and says to reload it", { timeout: 15000 }, async () => {
  globalThis.chrome.tabs.query = async () => [{ id: 8, url: "https://space.voicewave.ai/tts" }];
  globalThis.chrome.scripting = { executeScript: () => new Promise(() => {}) };
  const started = Date.now();
  const voicewave = (await ask({ type: "status" })).result.providers[0];
  assert.equal(voicewave.code, "no_answer");
  assert.match(voicewave.error, /didn't run the helper .* within 5 s.*Reload/);
  assert.ok(Date.now() - started < 10000);
});

test("a voice list that never comes back gives up after 15 s and names the request", { timeout: 25000 }, async () => {
  globalThis.chrome.tabs.query = async () => [{ id: 8, url: "https://space.voicewave.ai/tts" }];
  const injected = [];
  globalThis.chrome.scripting = {
    executeScript: (details) => {
      injected.push(details);
      // The quick look answers; the voice list request hangs.
      return injected.length === 1 ? Promise.resolve([{ result: { readyState: "complete" } }]) : new Promise(() => {});
    },
  };
  const started = Date.now();
  const voicewave = (await ask({ type: "status" })).result.providers[0];
  assert.equal(voicewave.code, "no_answer");
  assert.match(voicewave.error, /voice list \(https:\/\/space\.voicewave\.ai\/voices\) didn't come back within 15 s/);
  assert.ok(injected.every((details) => details.injectImmediately === true));
  assert.ok(Date.now() - started < 20000);
});

test("Site access switched off for VoiceWave is named, with what to switch on, before anything waits", async () => {
  globalThis.chrome.tabs.query = async () => [{ id: 8, url: "https://space.voicewave.ai/" }];
  globalThis.chrome.scripting = { executeScript: () => assert.fail("nothing is sent into a tab Chrome won't let the helper into") };
  globalThis.chrome.permissions = { contains: async ({ origins }) => (assert.deepEqual(origins, ["https://space.voicewave.ai/*"]), false) };
  try {
    const voicewave = (await ask({ type: "status" })).result.providers[0];
    assert.equal(voicewave.code, "no_access");
    assert.match(voicewave.error, /Site access switch on \*\.voicewave\.ai/);
    const made = await ask({ type: "call", call: "synthesize", args: { provider: "voicewave", voice: "luna_smith", text: "Hello." } });
    assert.equal(made.ok, false);
    assert.equal(made.code, "no_access");
  } finally {
    delete globalThis.chrome.permissions;
  }
});
