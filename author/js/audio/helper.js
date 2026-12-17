// The page's side of the Narration Helper extension (narration-helper/). The helper's content script on this
// page says hello with the providers it can reach (VoiceWave, Revoicer) and whether the author is signed in to
// each; each is registered as a narration provider (providers.js), whose calls the helper relays to that
// provider's own tab. Without the helper nothing is registered and the Narration tab is for uploading
// recordings only.
//
// Messages are window.postMessage on this page, channel "availabooks-narration-helper":
//   helper -> page  { from: "helper", type: "hello", version, providers: [{ id, name, signedIn }] }
//   page -> helper  { from: "page", type: "ping" }                                 (asks for a hello)
//   page -> helper  { from: "page", type: "call", id, call, args }                 (listVoices, synthesize)
//   helper -> page  { from: "helper", type: "reply", id, ok, result, error, code }

import { bytesFromBase64 } from "../github.js";
import { listProviders, providerError, registerProvider, unregisterProvider } from "./providers.js";

export const HELPER_CHANNEL = "availabooks-narration-helper";
// The oldest helper this page speaks with.
const MIN_VERSION = 1;
// Long clips can take a provider a minute or two.
const CALL_TIMEOUT_MS = 240000;

/**
 * Listens for the helper and registers its providers.
 * @param {{ log?: (text: string, kind?: string) => void, target?: Window }} [options]
 * @returns {{ version: () => number | null }}
 */
export function connectHelper({ log = () => {}, target = window } = {}) {
  const waiting = new Map();
  let nextId = 1;
  let version = null;

  function post(message) {
    target.postMessage({ channel: HELPER_CHANNEL, from: "page", ...message }, target.location.origin);
  }

  function call(name, args) {
    return new Promise((resolve, reject) => {
      const id = `narration-${Date.now()}-${nextId++}`;
      const timer = setTimeout(() => {
        waiting.delete(id);
        reject(providerError("The narration helper didn't answer. Reload this page and try again.", "no_helper"));
      }, CALL_TIMEOUT_MS);
      waiting.set(id, (reply) => {
        clearTimeout(timer);
        if (reply.ok) resolve(reply.result);
        else reject(providerError(reply.error || "The narration helper couldn't do that.", reply.code || null));
      });
      post({ type: "call", id, call: name, args });
    });
  }

  function hello(message) {
    if (!(Number(message.version) >= MIN_VERSION)) {
      log(`The narration helper installed is too old for this page (version ${message.version}). Update it.`, "err");
      return;
    }
    const first = version === null;
    version = Number(message.version);
    const offered = new Set();
    for (const provider of Array.isArray(message.providers) ? message.providers : []) {
      if (!provider || typeof provider.id !== "string" || !/^[a-z][a-z0-9-]*$/.test(provider.id)) continue;
      offered.add(provider.id);
      const id = provider.id;
      registerProvider({
        id,
        name: String(provider.name || id),
        signedIn: provider.signedIn !== false,
        listVoices: () => call("listVoices", { provider: id }),
        async synthesize({ voice, text, speed }) {
          const result = await call("synthesize", { provider: id, voice, text, speed: speed ?? null });
          if (!result || typeof result.mp3Base64 !== "string") throw providerError("The narration helper sent no audio.");
          return bytesFromBase64(result.mp3Base64);
        },
      });
    }
    for (const provider of listProviders()) if (!offered.has(provider.id)) unregisterProvider(provider.id);
    if (first) log(`Narration helper ${version} connected: ${[...offered].join(", ") || "no voice services"}.`);
  }

  target.addEventListener("message", (event) => {
    if (event.source !== target || event.origin !== target.location.origin) return;
    const message = event.data;
    if (!message || message.channel !== HELPER_CHANNEL || message.from !== "helper") return;
    if (message.type === "hello") hello(message);
    else if (message.type === "reply") {
      const done = waiting.get(message.id);
      if (done) {
        waiting.delete(message.id);
        done(message);
      }
    }
  });
  // A helper whose script was already on the page said hello before this listened.
  post({ type: "ping" });
  return { version: () => version };
}
