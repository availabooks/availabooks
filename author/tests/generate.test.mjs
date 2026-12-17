// Tests js/audio/generate.js (making clips with a provider), js/audio/providers.js and mp3.js's frame helpers.
//   node --test tests/

import test from "node:test";
import assert from "node:assert/strict";
import { createGenerator } from "../js/audio/generate.js";
import { mp3DurationMs, padMp3, looksLikeMp3 } from "../js/audio/mp3.js";
import {
  joinVoice,
  listProviders,
  onProvidersChange,
  providerError,
  registerProvider,
  splitVoice,
  synthesize,
  unregisterProvider,
} from "../js/audio/providers.js";

// MPEG-1 Layer III, 128 kbps, 44.1 kHz, mono: 417-byte frames of 1152 samples (about 26 ms each).
const FRAME = (() => {
  const frame = new Uint8Array(417);
  frame.set([0xff, 0xfb, 0x90, 0xc4]);
  return frame;
})();
const FRAME_MS = (1152 / 44100) * 1000;

/** An MP3 of about `ms` milliseconds. */
function mp3(ms) {
  const count = Math.max(1, Math.round(ms / FRAME_MS));
  const out = new Uint8Array(count * FRAME.length);
  for (let i = 0; i < count; i++) out.set(FRAME, i * FRAME.length);
  return out;
}

/** Waits until the generator has stopped running. */
async function idle(generator) {
  for (let i = 0; i < 200; i++) {
    await new Promise((resolve) => setImmediate(resolve));
    if (!generator.state().running) return;
  }
  throw new Error("still running");
}

function setup({ synth, voices = { heading: "voicewave:h1", body: "voicewave:b1", speed: null }, pronunciations = [] } = {}) {
  const asked = [];
  const saved = [];
  let clock = 1000;
  const generator = createGenerator({
    synthesize: async (request) => {
      asked.push(request);
      return synth ? synth(request, asked.length) : mp3(3000);
    },
    save: async (clip) => saved.push(clip),
    voices: () => voices,
    pronunciations: () => pronunciations,
    sleep: async () => {},
    now: () => clock++,
  });
  return { generator, asked, saved };
}

const chapter = [
  { id: "aaaa11", say: "Welcome", voice: "heading" },
  { id: "bbbb22", say: "First words of the chapter.", voice: "body" },
  { id: "cccc33", say: "More words.", voice: "body", mid: true },
];

test("mp3 frames: duration, padding with silence, and the MP3 check", () => {
  const clip = mp3(1000);
  assert.equal(looksLikeMp3(clip.buffer), true);
  assert.ok(Math.abs(mp3DurationMs(clip) - 1000) < 30);
  const padded = padMp3(clip, 500);
  assert.ok(padded.length > clip.length);
  assert.ok(Math.abs(mp3DurationMs(padded) - 1500) < 60);
  assert.equal(mp3DurationMs(new Uint8Array([1, 2, 3])), 0);
  assert.deepEqual([...padMp3(new Uint8Array([1, 2, 3]))], [1, 2, 3]);
});

test("voices carry their provider; a bare id is VoiceWave's", () => {
  assert.deepEqual(splitVoice("revoicer:ab12"), { provider: "revoicer", id: "ab12" });
  assert.deepEqual(splitVoice("12345"), { provider: "voicewave", id: "12345" });
  assert.equal(joinVoice("voicewave", "9"), "voicewave:9");
});

test("the registry sends each clip to its voice's provider, and says when none can make it", async () => {
  const seen = [];
  const stop = onProvidersChange((list) => seen.push(list.map((provider) => provider.id).join()));
  registerProvider({ id: "revoicer", name: "Revoicer", listVoices: async () => [], synthesize: async (request) => ({ via: "revoicer", ...request }) });
  assert.deepEqual(await synthesize({ voice: "revoicer:ab", text: "Hi.", speed: 1 }), { via: "revoicer", voice: "ab", text: "Hi.", speed: 1 });
  await assert.rejects(synthesize({ voice: "77", text: "Hi." }), (err) => err.code === "no_helper" && /VoiceWave/.test(err.message));
  unregisterProvider("revoicer");
  stop();
  assert.deepEqual(seen, ["revoicer", ""]);
  assert.deepEqual(listProviders(), []);
});

test("clips are made in reading order, each in its part's voice, said as speech.js says them", async () => {
  const { generator, asked, saved } = setup({ pronunciations: [{ written: "Welcome", spoken: "Well come" }] });
  generator.ask(chapter);
  await idle(generator);
  assert.deepEqual(saved.map((clip) => clip.id), ["aaaa11", "bbbb22", "cccc33"]);
  assert.deepEqual(asked.map((request) => request.voice), ["voicewave:h1", "voicewave:b1", "voicewave:b1"]);
  assert.equal(asked[0].text, "Well come.");
  assert.deepEqual(saved.map((clip) => clip.role), ["heading", "body", "body"]);
  // Silence at the end: half a second, a quarter after a part of a paragraph with more to come.
  assert.ok(saved[1].ms > 3400 && saved[1].ms < 3600, `${saved[1].ms}`);
  assert.ok(saved[2].ms > 3150 && saved[2].ms < 3350, `${saved[2].ms}`);
  assert.equal(generator.state().counts.done, 3);
});

test("the newest request is made first, then the rest in reading order", async () => {
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  const { generator, saved } = setup({ synth: async (_request, n) => (n === 1 ? gate.then(() => mp3(3000)) : mp3(3000)) });
  generator.ask(chapter); // aaaa11 is being made
  generator.ask([{ id: "zzzz99", say: "Asked for later.", voice: "body" }]);
  release();
  await idle(generator);
  assert.deepEqual(saved.map((clip) => clip.id), ["aaaa11", "zzzz99", "bbbb22", "cccc33"]);
});

test("a run stops on an error every clip would hit, keeping the queue; Resume carries on", async () => {
  let loggedOut = true;
  const { generator, saved } = setup({
    synth: async () => {
      if (loggedOut) throw providerError("Log in to VoiceWave.", "logged_out");
      return mp3(3000);
    },
  });
  generator.ask(chapter);
  await idle(generator);
  const state = generator.state();
  assert.equal(state.stopped, "Log in to VoiceWave.");
  assert.equal(state.counts.queued, 3);
  assert.equal(saved.length, 0);
  loggedOut = false;
  generator.resume();
  await idle(generator);
  assert.equal(saved.length, 3);
  assert.equal(generator.state().stopped, null);
});

test("a book with no voice for a part stops before making anything", async () => {
  const { generator, asked } = setup({ voices: { heading: "voicewave:h1" } });
  generator.ask(chapter.slice(1));
  await idle(generator);
  assert.match(generator.state().stopped, /no body voice/);
  assert.equal(asked.length, 0);
});

test("a clip that fails on its own is marked failed and the run goes on; Retry failed asks again", async () => {
  let failing = true;
  const { generator, saved } = setup({
    synth: async (request) => {
      if (failing && request.text.startsWith("First")) throw new Error("Server error 500.");
      return mp3(3000);
    },
  });
  generator.ask(chapter);
  await idle(generator);
  assert.deepEqual(saved.map((clip) => clip.id), ["aaaa11", "cccc33"]);
  assert.deepEqual(generator.statusOf("bbbb22"), { status: "failed", error: "Server error 500." });
  failing = false;
  generator.retryFailed();
  await idle(generator);
  assert.deepEqual(saved.map((clip) => clip.id), ["aaaa11", "cccc33", "bbbb22"]);
});

test("a clip far too short for its words is made once more, then failed", async () => {
  const long = { id: "llll77", say: "one two three four five six seven eight nine ten eleven twelve", voice: "body" };
  // Twelve words in half a second: cut off. The second try is long enough.
  const once = setup({ synth: async (_request, n) => (n === 1 ? mp3(500) : mp3(4000)) });
  once.generator.ask([long]);
  await idle(once.generator);
  assert.equal(once.asked.length, 2);
  assert.equal(once.saved.length, 1);
  const twice = setup({ synth: async () => mp3(500) });
  twice.generator.ask([long]);
  await idle(twice.generator);
  assert.equal(twice.saved.length, 0);
  assert.match(twice.generator.statusOf("llll77").error, /cut off/);
  // Not MP3 at all.
  const wav = setup({ synth: async () => new TextEncoder().encode("RIFF....WAVE") });
  wav.generator.ask([chapter[0]]);
  await idle(wav.generator);
  assert.match(wav.generator.statusOf("aaaa11").error, /MP3/);
});

test("Pause stops after the clip being made; Clear forgets the queue; a reset book's clip isn't saved", async () => {
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  const { generator, saved } = setup({ synth: async (_request, n) => (n === 1 ? gate.then(() => mp3(3000)) : mp3(3000)) });
  generator.ask(chapter);
  generator.pause();
  release();
  await idle(generator);
  assert.deepEqual(saved.map((clip) => clip.id), ["aaaa11"]);
  assert.equal(generator.state().counts.queued, 2);
  generator.clear();
  assert.equal(generator.state().counts.queued, 0);

  let release2;
  const gate2 = new Promise((resolve) => (release2 = resolve));
  const other = setup({ synth: async () => gate2.then(() => mp3(3000)) });
  other.generator.ask([chapter[0]]);
  other.generator.reset(); // another book opened while aaaa11 was being made
  release2();
  await idle(other.generator);
  assert.equal(other.saved.length, 0);
});
