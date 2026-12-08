// VoiceWave's voices for the page's voice chooser: each voice's id, a
// readable name, its avatar and its audio sample (library/audio/<id>_en.mp3). VoiceWave's list is asked
// for from the logged-in VoiceWave tab (as voicewave.js asks for clips), with
// the request on the Options page ("Voice list"). The shared listVoices
// returns only ids and names, so this reads the whole list itself.
//
// The pure functions (voiceEntries, voiceGender, prettyName) are tested in Node.

// Where VoiceWave keeps its library (avatars, samples); relative paths in its
// list are taken to be under it.
export const LIBRARY_BASE = "https://eu-central-1.linodeobjects.com/voicewave-ai/";

/** A voice's audio sample: VoiceWave names them after the voice id. */
export function sampleUrl(id) {
  return `${LIBRARY_BASE}library/audio/${encodeURIComponent(id)}_en.mp3`;
}

/** An avatar for a voice whose list entry has none: VoiceWave names them after the voice. */
export function defaultAvatar(id) {
  return `${LIBRARY_BASE}library/avatars/${encodeURIComponent(id)}-80px.png`;
}

/**
 * A voice's name for people: "academic_lecturer_experienced" → "Academic
 * Lecturer Experienced". A name with capitals already keeps them.
 * @param {string} text
 */
export function prettyName(text) {
  const spaced = String(text || "").replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim();
  return spaced === spaced.toLowerCase() ? spaced.replace(/\b\p{L}/gu, (letter) => letter.toUpperCase()) : spaced;
}

const IMAGE = /\.(png|jpe?g|webp|gif|svg)(\?.*)?$/i;

/** Every string in a voice entry with its key path ("preview.audio"), a few levels down. */
function strings(value, path = "", out = [], depth = 0) {
  if (typeof value === "string") out.push({ path, value });
  else if (value && typeof value === "object" && depth < 3) {
    for (const [key, inner] of Object.entries(value)) strings(inner, path ? `${path}.${key}` : key, out, depth + 1);
  }
  return out;
}

function absolute(url, origin) {
  if (/^https?:\/\//i.test(url)) return url;
  if (url.startsWith("//")) return `https:${url}`;
  if (url.startsWith("/")) return `${origin}${url}`;
  return `${LIBRARY_BASE}${url}`;
}

/** The URL in an entry that looks like `kind`, preferring keys that say so. */
function findUrl(entry, pattern, preferredKeys, origin) {
  const found = strings(entry).filter(({ value }) => pattern.test(value));
  const rank = ({ path }) => {
    const index = preferredKeys.findIndex((key) => path.toLowerCase().includes(key));
    return index < 0 ? preferredKeys.length : index;
  };
  found.sort((a, b) => rank(a) - rank(b));
  return found.length ? absolute(found[0].value, origin) : null;
}

/** The longest array of objects anywhere in a JSON value (the voice list), joining same-shaped groups. */
function largestObjectArray(value) {
  let best = null;
  const groups = [];
  (function walk(node) {
    if (Array.isArray(node)) {
      if (node.length && node.every((entry) => entry && typeof entry === "object" && !Array.isArray(entry))) {
        groups.push(node);
        if (!best || node.length > best.length) best = node;
      }
      node.forEach(walk);
    } else if (node && typeof node === "object") {
      Object.values(node).forEach(walk);
    }
  })(value);
  const sameShape = groups.filter((group) => best && Object.keys(group[0]).join() === Object.keys(best[0]).join());
  return sameShape.length > 1 ? sameShape.flat() : best;
}

function getPath(value, path) {
  if (!path) return value;
  return path.split(".").reduce((current, key) => (current == null ? undefined : current[key]), value);
}

const GENDERS = {
  male: "male", man: "male", masculine: "male", m: "male",
  female: "female", woman: "female", feminine: "female", f: "female",
};

/** "Female", " MALE " → "female", "male"; anything else → null. */
function genderWord(value, allowLetters) {
  const word = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (!allowLetters && word.length === 1) return null;
  return GENDERS[word] || null;
}

/**
 * A voice's gender from its entry in VoiceWave's list: the Options page's
 * field when set, else a field named gender or sex (a few levels down), else
 * a tag or label saying "male" or "female".
 * @param {object} entry - One voice in the list.
 * @param {string} [genderField] - A dotted path, from the Options page; blank = worked out.
 * @returns {"male" | "female" | null}
 */
export function voiceGender(entry, genderField = "") {
  if (genderField) return genderWord(getPath(entry, genderField), true);
  const found = strings(entry);
  const named = found.find(({ path }) => /(^|\.)(gender|sex)$/i.test(path));
  if (named) return genderWord(named.value, true);
  const tagged = found.find(({ path, value }) => /(^|\.)(tags?|labels?|categor(y|ies)|traits?)(\.\d+)?$/i.test(path) && genderWord(value, false));
  return tagged ? genderWord(tagged.value, false) : null;
}

/** The field holding VoiceWave's snake_case voice ids. */
function guessIdField(list) {
  const looksLikeId = (value) => typeof value === "string" && /^[a-z0-9]+(?:[_-][a-z0-9]+)+$/.test(value);
  const sample = list.slice(0, 50);
  const order = ["voice", "voice_id", "slug", "key", "code", "id"];
  const keys = Object.keys(list[0])
    .map((key) => ({ key, score: sample.filter((voice) => looksLikeId(voice[key])).length }))
    .filter(({ score }) => score >= sample.length * 0.8)
    .sort((a, b) => b.score - a.score || (order.indexOf(a.key) + 99) % 99 - (order.indexOf(b.key) + 99) % 99);
  return keys[0]?.key || (Object.keys(list[0]).includes("id") ? "id" : null);
}

/**
 * The chooser's voices from VoiceWave's voice-list response, sorted by name.
 * @param {any} json - The response.
 * @param {{ listPath?: string, idField?: string, nameField?: string, genderField?: string }} fields - Options page settings; blank = worked out.
 * @param {string} origin - VoiceWave's origin, for paths starting with "/".
 * @returns {{ id: string, name: string, avatar: string, sample: string | null, gender: "male" | "female" | null }[]}
 */
export function voiceEntries(json, fields = {}, origin = "https://space.voicewave.ai") {
  const list = fields.listPath ? getPath(json, fields.listPath) : largestObjectArray(json);
  if (!Array.isArray(list) || list.length === 0) return [];
  const idField = fields.idField || guessIdField(list);
  if (!idField) return [];
  const nameField = fields.nameField || ["name", "display_name", "title", "label"].find((key) => typeof list[0][key] === "string");
  const seen = new Set();
  const voices = [];
  for (const entry of list) {
    const id = String(getPath(entry, idField) ?? "");
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const name = nameField ? String(getPath(entry, nameField) ?? "") : "";
    voices.push({
      id,
      name: prettyName(name || id),
      avatar: findUrl(entry, IMAGE, ["avatar", "image", "photo", "picture", "thumb"], origin) || defaultAvatar(id),
      sample: sampleUrl(id),
      gender: voiceGender(entry, fields.genderField),
    });
  }
  return voices.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Runs inside the VoiceWave tab (must be self-contained): sends the voice
 * list request with the page's cookies, filling {{cookie.NAME}},
 * {{localStorage.KEY}} and {{meta.NAME}} in its headers.
 */
function pageFetchJson(url, headersTemplate) {
  return (async () => {
    const lookup = (name) => {
      const [source, ...rest] = name.split(".");
      const key = rest.join(".");
      if (source === "cookie") {
        const match = document.cookie.split("; ").find((part) => part.startsWith(`${key}=`));
        return match ? decodeURIComponent(match.slice(key.length + 1)) : "";
      }
      if (source === "localStorage") return localStorage.getItem(key) ?? "";
      if (source === "sessionStorage") return sessionStorage.getItem(key) ?? "";
      if (source === "meta") return document.querySelector(`meta[name="${key}"]`)?.getAttribute("content") ?? "";
      return "";
    };
    try {
      const filled = (headersTemplate || "").replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (_m, name) => JSON.stringify(String(lookup(name))).slice(1, -1));
      const response = await fetch(url, { headers: filled ? JSON.parse(filled) : {}, credentials: "include" });
      const text = await response.text();
      let json = null;
      try {
        json = JSON.parse(text);
      } catch {
        // not JSON (a login page, say)
      }
      return { status: response.status, json, text: text.slice(0, 200) };
    } catch (err) {
      return { error: err?.message || String(err) };
    }
  })();
}

/**
 * VoiceWave's voices, through its tab.
 * @param {number} tabId
 * @param {{ origin: string, voices: { url: string, headers: string, listPath: string, idField: string, nameField: string } }} settings
 */
export async function fetchVoiceLibrary(tabId, settings) {
  if (!settings.voices?.url) throw new Error("No voice-list request is set up on the Options page.");
  const [injection] = await chrome.scripting.executeScript({
    target: { tabId },
    world: "MAIN",
    func: pageFetchJson,
    args: [settings.voices.url, settings.voices.headers],
  });
  const result = injection?.result;
  if (!result) throw new Error("The VoiceWave tab didn't answer. Reload it and try again.");
  if (result.error) throw new Error(`Couldn't ask VoiceWave for its voices: ${result.error}`);
  if (result.status === 401 || result.status === 403 || (result.status < 400 && !result.json)) {
    throw new Error("VoiceWave isn't logged in. Log in in the VoiceWave tab, then try again.");
  }
  if (result.status >= 400) throw new Error(`VoiceWave answered HTTP ${result.status} for its voices.`);
  const voices = voiceEntries(result.json, settings.voices, settings.origin);
  if (voices.length === 0) {
    throw new Error(`Couldn't find the voices in VoiceWave's answer. Set the Voice list fields on the Options page. It starts: ${result.text}`);
  }
  return voices;
}
