// Narration providers: services that turn a clip's words into an MP3 in a chosen voice (VoiceWave, Revoicer,
// HyperVoice).
// None is built in. A narration helper extension registers the ones it can reach (js/audio/helper.js), and the
// Narration tab offers making clips only while at least one is registered. Nothing else in the tab depends on
// this: recording is the author's to do however she likes.
//
// A voice is named with its provider: "voicewave:<id>" or "revoicer:<id>". A voice saved before providers had
// names (no prefix) is VoiceWave's. The heading and body voices may come from different providers.

const registry = new Map(); // id -> provider
const listeners = new Set();

export const DEFAULT_PROVIDER = "voicewave";

/** Errors a run stops on, since the next clip would hit them too. */
export const FATAL_CODES = new Set(["logged_out", "no_tab", "no_access", "provider_changed", "quota", "not_set_up", "no_helper"]);

/**
 * @typedef {object} Provider
 * @property {string} id - "voicewave", "revoicer".
 * @property {string} name - What the author sees: "VoiceWave".
 * @property {boolean} [signedIn] - Whether the author is signed in to it, as far as the helper knows.
 * @property {() => Promise<object[]>} listVoices - The provider's voices: { id, name, gender?, avatar?, sample? }.
 * @property {(request: { voice: string, text: string, speed?: number | null }) => Promise<Uint8Array>} synthesize
 *   The words in that voice (the id without its provider prefix), as MP3 bytes. Rejects with an Error carrying
 *   `code` (one of FATAL_CODES, or none for a failure of this clip only).
 */

/** Adds or replaces a provider. */
export function registerProvider(provider) {
  registry.set(provider.id, provider);
  changed();
}

/** Removes a provider (its helper went away). */
export function unregisterProvider(id) {
  if (registry.delete(id)) changed();
}

/** Every registered provider. */
export function listProviders() {
  return [...registry.values()];
}

export function getProvider(id) {
  return registry.get(id) || null;
}

/** Calls `listener` whenever providers come or go; returns a function that stops it. */
export function onProvidersChange(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function changed() {
  for (const listener of listeners) listener(listProviders());
}

/**
 * A saved voice's provider and its own id.
 * @param {string} voice - "revoicer:ab12", or a bare id (VoiceWave's).
 */
export function splitVoice(voice) {
  const text = String(voice || "");
  const match = /^([a-z][a-z0-9-]*):(.+)$/.exec(text);
  return match ? { provider: match[1], id: match[2] } : { provider: DEFAULT_PROVIDER, id: text };
}

/** A voice as it is saved: "<provider>:<id>". */
export function joinVoice(provider, id) {
  return `${provider}:${id}`;
}

/** An Error with a code, as providers reject with. */
export function providerError(message, code = null) {
  const err = new Error(message);
  if (code) err.code = code;
  return err;
}

/**
 * Makes one clip with whichever provider the voice belongs to.
 * @param {{ voice: string, text: string, speed?: number | null }} request - voice as saved ("revoicer:ab12").
 * @returns {Promise<Uint8Array>}
 */
export async function synthesize({ voice, text, speed = null }) {
  const { provider: id, id: voiceId } = splitVoice(voice);
  const provider = registry.get(id);
  if (!provider) {
    const known = { voicewave: "VoiceWave", revoicer: "Revoicer", hypervoice: "HyperVoice" }[id] || id;
    throw providerError(`This voice is ${known}'s, and the narration helper can't reach ${known} here. Install or update the helper, or choose another voice.`, "no_helper");
  }
  return provider.synthesize({ voice: voiceId, text, speed });
}
