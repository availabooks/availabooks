// Revoicer (revoicer.app), as a narration provider. Revoicer has no public API: clips are made with the request its
// own Speak page sends, from inside the author's logged-in tab on that page (site.js). Captured 17 Dec 2026:
//
//   voices:   the page's own `tts.languages`: { <group>: { LanguageName, Voices: { <Id>: { Id, Name, Gender,
//             LanguageName, Type ("1" = PRO), Visible, VoiceFile } } } }, groups such as "en-US", "multi", "cloned"
//   generate: POST /speak/generate_voice, form field data = JSON { languageSelected: <group>, voiceSelected: <Id>,
//             text: "<p>…</p>**********0||||||||||", simpletext: "…\n", charCount, wordsCount, campaignId, … },
//             header x-csrf-token from <meta name="csrf-token">. It answers (as text/html) JSON
//             { success, data: { voice: { download_link } } }, the MP3 on revoicer.s3.amazonaws.com, at once.
//
// One credit is one character of simpletext (a 5-letter test used 6, with its line break). Revoicer's request has
// no speed: each voice speaks at its own.

import { ProviderError } from "./voicewave.js";
import { QUOTA_WORDS, createSite } from "./site.js";

export const SITE = { name: "Revoicer", origin: "https://revoicer.app", home: "https://revoicer.app/speak", access: "revoicer.app" };
const site = createSite(SITE);

const CHECK_MS = 10000;
const CLIP_MS = 180000;

/** Runs in the Revoicer tab: its voices, read from the page's own data. */
function pageVoices() {
  const tts = window.tts;
  if (!tts || typeof tts !== "object" || !tts.languages) return { signedIn: false };
  const voices = [];
  for (const [group, language] of Object.entries(tts.languages)) {
    for (const voice of Object.values(language?.Voices || {})) {
      if (!voice || voice.Visible === "0") continue;
      voices.push({
        id: String(voice.Id),
        name: String(voice.Name || voice.Id),
        gender: voice.Gender || "",
        language: voice.LanguageName || language.LanguageName || group,
        group,
        pro: voice.Type === "1",
        file: voice.VoiceFile || "",
      });
    }
  }
  return { signedIn: true, voices };
}

/** Runs in the Revoicer tab: one clip, sent as its Speak page sends it. Never rejects. */
function pageGenerate(voiceId, text) {
  return (async () => {
    const tts = window.tts;
    if (!tts || !tts.languages) return { status: 401, json: null, text: "" };
    const groups = [];
    let voice = null;
    for (const [group, language] of Object.entries(tts.languages)) {
      const found = Object.values(language?.Voices || {}).find((each) => String(each?.Id) === voiceId);
      if (found) {
        groups.push(group);
        voice ??= found;
      }
    }
    if (!voice) return { noVoice: true };
    // The voice's own language group when it's listed there too (as the page sends it), else the first.
    const group = groups.includes(voice.LanguageCode) ? voice.LanguageCode : groups[0];
    const campaigns = Object.values(tts.campaigns || {});
    const campaign = campaigns.find((each) => each.selected === "1") || campaigns[0];
    const escape = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    const simple = `${text}\n`;
    const data = {
      languageSelected: group,
      voiceSelected: String(voice.Id),
      toneSelected: "0",
      languageSelectedClone: "English",
      languageSelectedDesigned: "auto",
      speakingRateClone: "default",
      text: `<p>${escape(text)}</p>**********0||||||||||`,
      simpletext: simple,
      charCount: simple.length,
      wordsCount: text.split(/\s+/).filter(Boolean).length,
      campaignId: String(campaign?.id ?? ""),
    };
    try {
      const response = await fetch("/speak/generate_voice", {
        method: "POST",
        credentials: "include",
        headers: {
          Accept: "application/json, text/javascript, */*; q=0.01",
          "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
          "X-Requested-With": "XMLHttpRequest",
          "x-csrf-token": document.querySelector('meta[name="csrf-token"]')?.content || "",
        },
        body: `data=${encodeURIComponent(JSON.stringify(data))}`,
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

/**
 * The chooser's voices from what the page listed, sorted by language (English first), then name.
 * @param {{ id: string, name: string, gender: string, language: string, pro: boolean, file: string }[]} listed
 */
export function voiceEntries(listed) {
  const seen = new Set();
  const voices = [];
  for (const voice of listed || []) {
    if (!voice?.id || seen.has(voice.id)) continue;
    seen.add(voice.id);
    const gender = String(voice.gender || "").toLowerCase();
    voices.push({
      id: voice.id,
      name: `${voice.name} · ${voice.language}${voice.pro ? " · PRO" : ""}`,
      gender: gender === "male" || gender === "female" ? gender : null,
      avatar: `${SITE.origin}/asset/images/voices/${encodeURIComponent(voice.name.toLowerCase())}.jpg`,
      sample: /^https?:\/\//.test(voice.file) ? voice.file : voice.file ? `${SITE.origin}/asset/sound/${encodeURIComponent(voice.file)}.mp3` : null,
      language: voice.language,
    });
  }
  const english = (v) => (/^english/i.test(v.language) ? 0 : 1);
  return voices.sort((a, b) => english(a) - english(b) || a.language.localeCompare(b.language) || a.name.localeCompare(b.name));
}

export const revoicer = {
  id: "revoicer",
  name: "Revoicer",

  async listVoices() {
    const tabId = await site.tab();
    const result = await site.run(tabId, pageVoices, [], CHECK_MS);
    if (!result?.signedIn) throw new ProviderError("Revoicer's Speak page isn't showing (not logged in?). Log in there, then try again.", "logged_out");
    return voiceEntries(result.voices);
  },

  status() {
    return site.status(async (tabId) => {
      const result = await site.run(tabId, pageVoices, [], CHECK_MS);
      return result?.signedIn ? { signedIn: true, voices: voiceEntries(result.voices).length } : { signedIn: false };
    });
  },

  async show() {
    await site.tab({ active: true });
  },

  /** One clip as base64 MP3. Revoicer has no speed setting, so `speed` is not used. */
  async synthesize({ voice, text }) {
    const tabId = await site.tab();
    const result = await site.send(tabId, pageGenerate, [String(voice), String(text)], CLIP_MS);
    if (result.noVoice) throw new ProviderError(`Revoicer has no voice "${voice}" for this account any more. Choose another voice.`);
    const json = result.json;
    if (json?.success && json.data?.voice?.download_link) return site.download(json.data.voice.download_link);
    const said = String(json?.message || json?.data?.message || json?.error || result.text || `HTTP ${result.status}`);
    if (QUOTA_WORDS.test(said)) throw new ProviderError(`Revoicer: ${said}`, "quota");
    throw new ProviderError(`Revoicer couldn't make this clip: ${said}`);
  },
};
