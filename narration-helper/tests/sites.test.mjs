// Revoicer and HyperVoice: the requests they're sent from the author's tab, and what's made of the answers.
// The functions that run in the tab are run here against a stand-in page (window.tts, the token meta tag, fetch).

import test from "node:test";
import assert from "node:assert/strict";

const MP3 = new Uint8Array([0x49, 0x44, 0x33, 4, 0, 0, 0, 0, 0, 0]); // an ID3 tag's start
let tabs = [];
let sent = []; // { url, init } of every fetch, from the page or the helper
let answer = () => new Response("{}");

globalThis.chrome = {
  tabs: {
    query: async () => tabs,
    get: async (id) => tabs.find((tab) => tab.id === id),
    update: async () => {},
    create: async () => assert.fail("no tab is opened when one is open"),
  },
  windows: { update: async () => {} },
  permissions: { contains: async () => true },
  // Runs the function as Chrome would in the tab: here, against the stand-in page.
  scripting: { executeScript: async ({ func, args }) => [{ result: await func(...args) }] },
  storage: { sync: { get: async () => ({}) } },
};
globalThis.fetch = async (url, init = {}) => {
  sent.push({ url: String(url), init });
  return answer(String(url), init);
};
globalThis.document = { querySelector: (selector) => (/csrf-token/.test(selector) ? { content: "csrf-123" } : null) };
globalThis.window = globalThis;

const { revoicer, voiceEntries: revoicerEntries } = await import("../background/revoicer.js");
const { hypervoice, voiceEntries: hypervoiceEntries } = await import("../background/hypervoice.js");

const bytesOf = (base64) => Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
const json = (value, init) => new Response(JSON.stringify(value), { headers: { "content-type": "text/html; charset=UTF-8" }, ...init });

globalThis.tts = {
  languages: {
    multi: { LanguageName: "Multilingual", Voices: { Alnilam: { Id: "Alnilam", Name: "Caspian", Gender: "Male", LanguageCode: "en-US", LanguageName: "English - US", Type: "1", Visible: "1", VoiceFile: "Caspian" } } },
    "en-US": {
      LanguageName: "English - US",
      Voices: {
        Alnilam: { Id: "Alnilam", Name: "Caspian", Gender: "Male", LanguageCode: "en-US", LanguageName: "English - US", Type: "1", Visible: "1", VoiceFile: "Caspian" },
        Hidden: { Id: "Hidden", Name: "Gone", Visible: "0" },
      },
    },
    "de-DE": { LanguageName: "German", Voices: { Lennart: { Id: "Lennart", Name: "Lennart", Gender: "Male", LanguageCode: "de-DE", Type: "0", Visible: "1", VoiceFile: "Lennart" } } },
    cloned: { LanguageName: "Cloned Voices", Voices: { 51225: { Id: "51225", Name: "Gove ALLEN", Gender: "", LanguageCode: "cloned", Type: "0", Visible: "1", VoiceFile: "https://revoicer.s3.amazonaws.com/clones/preview.mp3" } } },
  },
  campaigns: { 0: { id: "809", name: "Default", selected: "1" } },
};

test("Revoicer's voices: one entry each, English first, with Revoicer's own pictures and samples", () => {
  const entries = revoicerEntries([
    { id: "Lennart", name: "Lennart", gender: "Male", language: "German", pro: false, file: "Lennart" },
    { id: "Alnilam", name: "Caspian", gender: "Male", language: "English - US", pro: true, file: "Caspian" },
    { id: "Alnilam", name: "Caspian", gender: "Male", language: "English - US", pro: true, file: "Caspian" },
    { id: "51225", name: "Gove ALLEN", gender: "", language: "Cloned Voices", pro: false, file: "https://revoicer.s3.amazonaws.com/clones/preview.mp3" },
  ]);
  assert.deepEqual(entries.map((e) => e.id), ["Alnilam", "51225", "Lennart"]);
  assert.deepEqual(entries[0], {
    id: "Alnilam",
    name: "Caspian · English - US · PRO",
    gender: "male",
    avatar: "https://revoicer.app/asset/images/voices/caspian.jpg",
    sample: "https://revoicer.app/asset/sound/Caspian.mp3",
    language: "English - US",
  });
  assert.equal(entries[1].gender, null);
  assert.equal(entries[1].sample, "https://revoicer.s3.amazonaws.com/clones/preview.mp3");
});

test("Revoicer makes a clip as its Speak page does, and the MP3 comes from its link", async () => {
  tabs = [{ id: 3, url: "https://revoicer.app/speak", status: "complete" }];
  sent = [];
  answer = (url) =>
    url === "/speak/generate_voice"
      ? json({ success: true, data: { voice: { download_link: "https://revoicer.s3.amazonaws.com/voices/1.mp3" } } })
      : new Response(MP3, { headers: { "content-type": "audio/mpeg" } });
  const mp3 = await revoicer.synthesize({ voice: "Alnilam", text: "Fish & chips <cost> less.", speed: 1.5 });
  assert.deepEqual(bytesOf(mp3), MP3);
  const [generate, download] = sent;
  assert.equal(generate.init.method, "POST");
  assert.equal(generate.init.headers["x-csrf-token"], "csrf-123");
  const data = JSON.parse(new URLSearchParams(generate.init.body).get("data"));
  assert.equal(data.languageSelected, "en-US"); // its own language's group, though "multi" lists it first
  assert.equal(data.voiceSelected, "Alnilam");
  assert.equal(data.text, "<p>Fish &amp; chips &lt;cost&gt; less.</p>**********0||||||||||");
  assert.equal(data.simpletext, "Fish & chips <cost> less.\n");
  assert.equal(data.charCount, 26);
  assert.equal(data.wordsCount, 5);
  assert.equal(data.campaignId, "809");
  assert.equal(download.url, "https://revoicer.s3.amazonaws.com/voices/1.mp3");
  assert.equal(await revoicer.status().then((s) => s.voices), 3); // Caspian, Lennart, Gove ALLEN (the hidden one isn't)
});

test("Revoicer out of credits stops the run (quota); logged out says so; an unknown voice is named", async () => {
  tabs = [{ id: 3, url: "https://revoicer.app/speak", status: "complete" }];
  answer = () => json({ success: false, message: "You don't have enough credits left this month." });
  await assert.rejects(revoicer.synthesize({ voice: "Alnilam", text: "Hello." }), (err) => err.code === "quota" && /enough credits/.test(err.message));
  answer = () => new Response("<!DOCTYPE html><html>Log in</html>", { headers: { "content-type": "text/html" } });
  await assert.rejects(revoicer.synthesize({ voice: "Alnilam", text: "Hello." }), (err) => err.code === "logged_out");
  await assert.rejects(revoicer.synthesize({ voice: "Nobody", text: "Hello." }), /no voice "Nobody"/);
  tabs = [{ id: 3, url: "https://revoicer.app/login", status: "complete" }];
  const status = await revoicer.status();
  assert.equal(status.code, "no_tab");
  assert.match(status.error, /open at https:\/\/revoicer\.app\/login, but clips are made from https:\/\/revoicer\.app\/speak/);
});

const HYPERVOICE_VOICES = {
  success: true,
  voices: {
    library: [
      { id: 29, name: "Blake", display_name: "Blake", language: "en", gender: "Male", sample: "https://taskagi.net/s/Blake.mp3", avatar: "https://avatar/boy", type: "library" },
      { id: 75, name: "Chloe", display_name: "Chloe", language: "en", gender: "Female", sample: "https://taskagi.net/s/Chloe.mp3", type: "library" },
      { id: 90, name: "Alain", display_name: "Alain", language: "fr", gender: "Male", type: "library" },
    ],
    clones: [{ id: 501, name: "My narrator", language: "en", gender: "", type: "clone" }],
  },
};

test("HyperVoice's voices: a library voice by its name in lower case, the author's own by id, English first", () => {
  const entries = hypervoiceEntries(HYPERVOICE_VOICES);
  assert.deepEqual(entries.map((e) => e.id), ["blake", "chloe", "501", "alain"]);
  assert.deepEqual(entries[0], { id: "blake", name: "Blake · English", gender: "male", avatar: "https://avatar/boy", sample: "https://taskagi.net/s/Blake.mp3", language: "English" });
  assert.equal(entries[2].name, "My narrator · English · yours");
});

test("HyperVoice makes a clip as its Studio does, at the book's speed, and the MP3 comes from audio_url", async () => {
  tabs = [{ id: 4, url: "https://taskagi.net/service/hypervoice/studio", status: "complete" }];
  sent = [];
  answer = (url) =>
    url === "/service/hypervoice/generate"
      ? json({ success: true, id: 1, audio_url: "https://taskagi.net/public/storage/resources/audio/hypervoice_1.mp3" })
      : url === "/service/hypervoice/studio/voices"
        ? json(HYPERVOICE_VOICES)
        : new Response(MP3, { headers: { "content-type": "audio/mpeg" } });
  const mp3 = await hypervoice.synthesize({ voice: "jonah", text: "The Language of the Economy.", speed: 1.25 });
  assert.deepEqual(bytesOf(mp3), MP3);
  const form = sent[0].init.body;
  assert.deepEqual(Object.fromEntries(form.entries()), { text: "The Language of the Economy.", voice: "jonah", speed: "1.25", format: "mp3", _token: "csrf-123" });
  assert.equal(sent[1].url, "https://taskagi.net/public/storage/resources/audio/hypervoice_1.mp3");
  assert.equal((await hypervoice.status()).voices, 4);
});

test("HyperVoice: an expired page (419) is logged out, a used-up allowance is quota, a non-MP3 is provider_changed", async () => {
  tabs = [{ id: 4, url: "https://taskagi.net/service/hypervoice/studio", status: "complete" }];
  answer = () => json({ message: "CSRF token mismatch." }, { status: 419 });
  await assert.rejects(hypervoice.synthesize({ voice: "jonah", text: "Hi." }), (err) => err.code === "logged_out");
  answer = () => json({ success: false, message: "Insufficient credits." });
  await assert.rejects(hypervoice.synthesize({ voice: "jonah", text: "Hi." }), (err) => err.code === "quota");
  answer = (url) => (url.startsWith("/") ? json({ success: true, audio_url: "https://taskagi.net/a.wav" }) : new Response(new Uint8Array([0x52, 0x49, 0x46, 0x46])));
  await assert.rejects(hypervoice.synthesize({ voice: "jonah", text: "Hi." }), (err) => err.code === "provider_changed");
});

test("Site access switched off is named with the site to switch on, before anything is sent", async () => {
  tabs = [{ id: 4, url: "https://taskagi.net/service/hypervoice/studio", status: "complete" }];
  globalThis.chrome.permissions.contains = async ({ origins }) => origins[0] !== "https://taskagi.net/*";
  sent = [];
  try {
    const status = await hypervoice.status();
    assert.equal(status.code, "no_access");
    assert.match(status.error, /switch on taskagi\.net/);
    await assert.rejects(hypervoice.synthesize({ voice: "jonah", text: "Hi." }), (err) => err.code === "no_access");
    assert.equal(sent.length, 0);
  } finally {
    globalThis.chrome.permissions.contains = async () => true;
  }
});
