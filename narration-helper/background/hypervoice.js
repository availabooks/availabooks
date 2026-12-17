// HyperVoice (taskagi.net's HyperVoice Studio), as a narration provider. It has no public API: clips are made with
// the requests its own Studio page sends, from inside the author's logged-in tab on that page (site.js). Captured
// 17 Dec 2026:
//
//   voices:   GET /service/hypervoice/studio/voices → { success, voices: { library: [{ id, name, display_name,
//             language, gender, age, description, tags, sample, avatar, type }], … } }
//   generate: POST /service/hypervoice/generate, multipart form: text, voice (the voice's name in lower case, such as
//             "jonah"), speed (1 = normal), format, _token (the page's <meta name="csrf-token">). It answers
//             { success, id, audio_url } with the MP3 on taskagi.net, at once.

import { ProviderError } from "./voicewave.js";
import { QUOTA_WORDS, createSite } from "./site.js";

export const SITE = {
  name: "HyperVoice",
  origin: "https://taskagi.net",
  home: "https://taskagi.net/service/hypervoice/studio",
  access: "taskagi.net",
};
const site = createSite(SITE);

const CHECK_MS = 15000;
const CLIP_MS = 180000;

/** Runs in the HyperVoice tab: its voice list, as the Studio page asks for it. Never rejects. */
function pageVoices() {
  return (async () => {
    try {
      const response = await fetch("/service/hypervoice/studio/voices", {
        credentials: "include",
        headers: { Accept: "application/json", "X-Requested-With": "XMLHttpRequest" },
      });
      const body = await response.text();
      let json = null;
      try {
        json = JSON.parse(body);
      } catch {
        // not JSON (a login page)
      }
      return { status: response.status, json, text: body.slice(0, 300) };
    } catch (err) {
      return { networkError: err?.message || String(err) };
    }
  })();
}

/** Runs in the HyperVoice tab: one clip, sent as the Studio page sends it. Never rejects. */
function pageGenerate(voice, text, speed) {
  return (async () => {
    const token = document.querySelector('meta[name="csrf-token"]')?.content || document.querySelector('input[name="_token"]')?.value;
    if (!token) return { status: 419, json: null, text: "" };
    const form = new FormData();
    form.append("text", text);
    form.append("voice", voice);
    form.append("speed", String(speed));
    form.append("format", "mp3");
    form.append("_token", token);
    try {
      const response = await fetch("/service/hypervoice/generate", {
        method: "POST",
        credentials: "include",
        headers: { Accept: "application/json", "X-Requested-With": "XMLHttpRequest" },
        body: form,
      });
      const body = await response.text();
      let json = null;
      try {
        json = JSON.parse(body);
      } catch {
        // not JSON
      }
      return { status: response.status, json, text: body.slice(0, 300) };
    } catch (err) {
      return { networkError: err?.message || String(err) };
    }
  })();
}

const LANGUAGES = { en: "English", fr: "French", es: "Spanish", de: "German", it: "Italian", pt: "Portuguese", ja: "Japanese", ar: "Arabic" };

/**
 * The chooser's voices from the Studio's voice list, English first, then by name. A library voice is asked for by
 * its name in lower case ("jonah"); any other kind (the author's own) by its id.
 * @param {any} json - What /studio/voices answered.
 */
export function voiceEntries(json) {
  const groups = json?.voices && typeof json.voices === "object" ? json.voices : {};
  const seen = new Set();
  const voices = [];
  for (const list of Object.values(groups)) {
    for (const voice of Array.isArray(list) ? list : []) {
      if (!voice?.name) continue;
      const id = !voice.type || voice.type === "library" ? String(voice.name).toLowerCase() : String(voice.id);
      if (seen.has(id)) continue;
      seen.add(id);
      const gender = String(voice.gender || "").toLowerCase();
      const language = LANGUAGES[voice.language] || String(voice.language || "");
      voices.push({
        id,
        name: `${voice.display_name || voice.name}${language ? ` · ${language}` : ""}${voice.type && voice.type !== "library" ? " · yours" : ""}`,
        gender: gender === "male" || gender === "female" ? gender : null,
        avatar: voice.avatar || null,
        sample: voice.sample || null,
        language,
      });
    }
  }
  const english = (v) => (v.language === "English" ? 0 : 1);
  return voices.sort((a, b) => english(a) - english(b) || a.name.localeCompare(b.name));
}

async function library(tabId) {
  const result = await site.send(tabId, pageVoices, [], CHECK_MS);
  if (result.status >= 400 || !result.json?.voices) {
    throw new ProviderError(`HyperVoice didn't send its voices (HTTP ${result.status}): ${result.text || "no answer"}`, result.status >= 400 ? null : "provider_changed");
  }
  return voiceEntries(result.json);
}

export const hypervoice = {
  id: "hypervoice",
  name: "HyperVoice",

  async listVoices() {
    return library(await site.tab());
  },

  status() {
    return site.status(async (tabId) => ({ signedIn: true, voices: (await library(tabId)).length }));
  },

  async show() {
    await site.tab({ active: true });
  },

  /** One clip as base64 MP3; speed 1 is HyperVoice's normal (Author Tools' 0.5 to 2). */
  async synthesize({ voice, text, speed = null }) {
    const tabId = await site.tab();
    const result = await site.send(tabId, pageGenerate, [String(voice), String(text), typeof speed === "number" ? speed : 1], CLIP_MS);
    const json = result.json;
    if (json?.success && json.audio_url) return site.download(json.audio_url);
    const said = String(json?.message || json?.error || result.text || `HTTP ${result.status}`);
    if (QUOTA_WORDS.test(said)) throw new ProviderError(`HyperVoice: ${said}`, "quota");
    throw new ProviderError(`HyperVoice couldn't make this clip: ${said}`);
  },
};
