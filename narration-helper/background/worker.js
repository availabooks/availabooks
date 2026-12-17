// The Narration Helper's service worker. It keeps no state: Author Tools' Narration tab decides what to make,
// prepares the words, checks and pads each MP3 and commits it. This only answers the tab's two calls, through
// content/bridge.js:
//
//   hello                          → { version, providers: [{ id, name, signedIn }] }
//   call listVoices { provider }   → [{ id, name, gender, avatar, sample }]
//   call synthesize { provider, voice, text, speed } → { mp3Base64 }
//
// Each provider (VoiceWave, Revoicer, HyperVoice) makes its requests from the author's logged-in tab on its site.
// Errors carry a code the tab acts on: logged_out, no_tab, no_access, provider_changed, quota, not_set_up.

import { hypervoice } from "./hypervoice.js";
import { revoicer } from "./revoicer.js";
import { voicewave } from "./voicewave.js";

/** The protocol version author/js/audio/helper.js checks (its MIN_VERSION). */
const VERSION = 1;

const PROVIDERS = new Map([voicewave, revoicer, hypervoice].map((provider) => [provider.id, provider]));

function hello() {
  return {
    version: VERSION,
    // Whether each is signed in is only found out by asking it, so every provider is offered; a call made while
    // logged out fails with logged_out and the tab says so.
    providers: [...PROVIDERS.values()].map(({ id, name }) => ({ id, name, signedIn: true })),
  };
}

async function call(name, args = {}) {
  const provider = PROVIDERS.get(args.provider || "voicewave");
  if (!provider) throw Object.assign(new Error(`The Narration Helper has no provider "${args.provider}".`), { code: "no_helper" });
  switch (name) {
    case "listVoices":
      return provider.listVoices();
    case "synthesize": {
      if (!args.voice || !args.text) throw new Error("A clip needs a voice and some words.");
      return { mp3Base64: await provider.synthesize({ voice: args.voice, text: args.text, speed: args.speed ?? null }) };
    }
    default:
      throw new Error(`The Narration Helper doesn't know "${name}". Is it older than Author Tools?`);
  }
}

// A clip can take minutes (VoiceWave makes long ones in the background), longer than Chrome keeps an idle
// service worker; an extension API call every 20 s keeps it alive while calls are running.
let running = 0;
let keepAlive = null;

async function whileAlive(work) {
  running++;
  keepAlive ??= setInterval(() => chrome.runtime.getPlatformInfo(), 20000);
  try {
    return await work();
  } finally {
    if (--running === 0) {
      clearInterval(keepAlive);
      keepAlive = null;
    }
  }
}

/** The helper card's view of each provider: hello's fields plus { tab, signedIn, voices, error, code }. */
async function status() {
  const providers = await Promise.all(
    [...PROVIDERS.values()].map(async (provider) => ({ id: provider.id, name: provider.name, ...(await provider.status()) })),
  );
  return { version: VERSION, extension: chrome.runtime.getManifest().version, providers };
}

/** What the helper card's buttons ask for. */
async function control(message) {
  switch (message.type) {
    case "status":
      return status();
    case "showProvider": {
      const provider = PROVIDERS.get(message.provider);
      if (!provider) throw new Error(`No provider "${message.provider}".`);
      await provider.show();
      return { ok: true };
    }
    case "openOptions":
      await chrome.runtime.openOptionsPage();
      return { ok: true };
    default:
      return undefined;
  }
}

chrome.runtime.onMessage.addListener((message, _sender, reply) => {
  if (message?.type === "hello") {
    reply(hello());
    return false;
  }
  if (["status", "showProvider", "openOptions"].includes(message?.type)) {
    control(message).then(
      (result) => reply({ ok: true, result }),
      (err) => reply({ ok: false, error: err?.message || String(err) }),
    );
    return true;
  }
  if (message?.type !== "call") return false;
  whileAlive(() => call(message.call, message.args)).then(
    (result) => reply({ ok: true, result }),
    (err) => reply({ ok: false, error: err?.message || String(err), code: err?.code || null }),
  );
  return true; // the reply comes later
});
