// VoiceWave, as a narration provider for Author Tools. VoiceWave has no public API, so clips are made by sending
// the same requests its own page sends, from inside the author's logged-in VoiceWave tab
// (chrome.scripting.executeScript, MAIN world): the session cookies go along, and no password or token is ever
// stored. What the requests look like comes from settings.js (filled in from a DevTools capture), editable on the
// Options page.
//
// Only the request is done here. Author Tools prepares the words (pronunciations, years as words, closing
// punctuation), checks and pads the MP3, and commits it.

import { getSettings, DEFAULT_SETTINGS } from "./settings.js";
import { fetchVoiceLibrary } from "./voiceLibrary.js";

/** An error the page shows, with a code it acts on (providers.js's FATAL_CODES stop a run). */
export class ProviderError extends Error {
  constructor(message, code = null) {
    super(message);
    if (code) this.code = code;
  }
}

/** An error the next clip would hit too: logged out, or no way into the tab. */
class FatalError extends ProviderError {
  constructor(message, code = "logged_out") {
    super(message, code);
  }
}

const RETRY_DELAYS_MS = [5000, 15000, 45000];

/**
 * Runs inside the VoiceWave tab — must be self-contained. Fills in the
 * request's placeholders (including ones read from the page itself, such as
 * a token in localStorage) and sends it. Never rejects.
 * @param {{ method: string, url: string, headers: string, body: string | null, expect: "json" | "audio" }} spec
 * @param {Record<string, string>} vars - text, voice, speed, jobId.
 */
function pageRequest(spec, vars) {
  return (async () => {
    function lookup(name) {
      const dot = name.indexOf(".");
      const source = dot < 0 ? name : name.slice(0, dot);
      const key = dot < 0 ? "" : name.slice(dot + 1);
      switch (source) {
        case "localStorage":
          return localStorage.getItem(key) ?? "";
        case "sessionStorage":
          return sessionStorage.getItem(key) ?? "";
        case "cookie": {
          const match = document.cookie.split("; ").find((part) => part.startsWith(`${key}=`));
          return match ? decodeURIComponent(match.slice(key.length + 1)) : "";
        }
        case "meta":
          return document.querySelector(`meta[name="${key}"]`)?.getAttribute("content") ?? "";
        default:
          return vars[name] ?? "";
      }
    }
    function fill(template, escape) {
      return template.replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (_match, name) => escape(String(lookup(name))));
    }
    const jsonEscape = (value) => JSON.stringify(value).slice(1, -1);

    try {
      const url = fill(spec.url, encodeURIComponent);
      const headers = spec.headers ? JSON.parse(fill(spec.headers, jsonEscape)) : {};
      const contentType = Object.entries(headers).find(([name]) => name.toLowerCase() === "content-type")?.[1] || "";
      let body;
      if (spec.body != null && spec.method !== "GET") {
        body = fill(spec.body, /x-www-form-urlencoded/i.test(contentType) ? encodeURIComponent : jsonEscape);
      }

      const response = await fetch(url, { method: spec.method, headers, body, credentials: "include" });
      // An "audio" request can still answer with JSON (an error, or a job
      // when the server decides to work asynchronously), so trust the
      // content type over what we expected.
      const isJson = /json/i.test(response.headers.get("content-type") || "");
      if (spec.expect === "audio" && response.ok && !isJson) {
        const bytes = new Uint8Array(await response.arrayBuffer());
        let binary = "";
        for (let i = 0; i < bytes.length; i += 0x8000) {
          binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
        }
        return { status: response.status, audioBase64: btoa(binary), contentType: response.headers.get("content-type") };
      }
      const text = await response.text();
      let json = null;
      try {
        json = JSON.parse(text);
      } catch {
        // not JSON
      }
      return { status: response.status, json, text: text.slice(0, 300) };
    } catch (err) {
      return { networkError: err && err.message ? err.message : String(err) };
    }
  })();
}

/**
 * A value inside parsed JSON by a dotted path ("data.items.0.url"); the
 * whole value when the path is empty.
 */
function getPath(value, path) {
  if (!path) return value;
  return path.split(".").reduce((current, key) => (current == null ? undefined : current[key]), value);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

let knownTabId = null;

function sleepMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Whether an address is on VoiceWave's site: voicewave.ai or any of its subdomains. */
export function isVoicewaveUrl(href) {
  try {
    const { protocol, hostname } = new URL(href);
    return protocol === "https:" && (hostname === "voicewave.ai" || hostname.endsWith(".voicewave.ai"));
  } catch {
    return false;
  }
}

/** Whether an address is on VoiceWave's app, the origin its requests are sent from (Options: VoiceWave origin). */
export function isOnOrigin(href, origin) {
  try {
    return new URL(href).origin === new URL(origin).origin;
  } catch {
    return false;
  }
}

/** Every open tab on VoiceWave's site, read from the tabs' addresses rather than a match pattern. */
async function voicewaveTabs() {
  const tabs = await chrome.tabs.query({});
  return tabs.filter((tab) => isVoicewaveUrl(tab.url || tab.pendingUrl || ""));
}

/**
 * The open tab on VoiceWave's app (the one used last when it still is one), or null; never opens one. Requests are
 * sent from it with its cookies, so a VoiceWave tab elsewhere on the site (its home page) won't do.
 */
async function openVoicewaveTab() {
  const { origin } = await getSettings();
  const tabs = (await voicewaveTabs()).filter((tab) => isOnOrigin(tab.url || tab.pendingUrl || "", origin));
  const tab = tabs.find((each) => each.id === knownTabId) || tabs[0] || null;
  if (tab) knownTabId = tab.id;
  return tab;
}

/**
 * Why Chrome won't let the helper into VoiceWave, or null when it will. With Site access switched off for a site
 * (chrome://extensions → Details), Chrome doesn't refuse the helper's scripts and requests there: it holds them, so
 * everything would wait with no error. Asked first, so the author hears the reason instead of a timeout.
 */
export async function noAccess(origin) {
  let allowed = true;
  try {
    allowed = await chrome.permissions.contains({ origins: [`${origin}/*`] });
  } catch {
    // Chrome can't say: try, and let the timeouts speak
  }
  if (allowed) return null;
  return (
    `Chrome isn't letting the Narration Helper into ${origin}. Open chrome://extensions, click Details on AvailaBooks ` +
    `Narration Helper, and under Site access switch on ${new URL(origin).hostname.replace(/^[^.]+\./, "*.")} ` +
    "(or choose On all sites). Then Check again."
  );
}

/** How long the card waits for VoiceWave's voice list before saying the tab isn't answering. */
const STATUS_TIMEOUT_MS = 15000;

/** How long the card waits for Chrome to run a quick look in the tab, before asking VoiceWave anything. */
const PROBE_TIMEOUT_MS = 5000;

/**
 * Whether Chrome runs the helper's scripts in the tab now: a quick look at the page, injected at once rather than
 * when Chrome thinks the page is idle. Tells "the tab runs nothing" apart from "VoiceWave is slow".
 */
async function probe(tabId) {
  const [injection] = await chrome.scripting.executeScript({
    target: { tabId },
    world: "MAIN",
    injectImmediately: true,
    func: () => ({ readyState: document.readyState, href: location.href }),
  });
  return injection?.result || null;
}

/**
 * Makes a tab Chrome unloaded to save memory usable again (reloads it and waits), and asks Chrome not to unload it
 * while clips are being made. A paused ("frozen") tab can't be woken from here; see asleep().
 */
async function wake(tab) {
  chrome.tabs.update(tab.id, { autoDiscardable: false }).catch(() => {});
  if (!tab.discarded) return;
  await chrome.tabs.reload(tab.id);
  for (let waited = 0; waited < 20000; waited += 500) {
    const current = await chrome.tabs.get(tab.id).catch(() => null);
    if (!current || current.status === "complete") return;
    await sleepMs(500);
  }
}

/** Why a tab can't answer now, or null: Chrome unloaded or paused it in the background. */
export function asleep(tab) {
  if (tab.discarded) return "Chrome unloaded the VoiceWave tab to save memory.";
  if (tab.frozen) return "Chrome paused the VoiceWave tab in the background.";
  return null;
}

/** The promise, or a ProviderError with the code once ms have passed. */
function withTimeout(promise, ms, message, code) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new ProviderError(message, code)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

/**
 * An open VoiceWave tab: the one used last when it still is one, else any, else a new one opened in the
 * background (the author logs in there the first time).
 */
async function voicewaveTab({ active = false } = {}) {
  const { origin } = await getSettings();
  const blocked = await noAccess(origin);
  if (blocked) throw new FatalError(blocked, "no_access");
  const found = await openVoicewaveTab();
  if (found) {
    await wake(found);
    if (active) {
      await chrome.tabs.update(found.id, { active: true });
      await chrome.windows.update(found.windowId, { focused: true }).catch(() => {});
    }
    return found.id;
  }
  const opened = await chrome.tabs.create({ url: origin, active });
  knownTabId = opened.id;
  for (let waited = 0; waited < 20000; waited += 500) {
    const current = await chrome.tabs.get(opened.id).catch(() => null);
    if (!current) throw new FatalError(`The VoiceWave tab was closed. Open ${origin}, log in, and try again.`, "no_tab");
    if (current.status === "complete") break;
    await sleepMs(500);
  }
  return opened.id;
}

/**
 * Sends one request through the VoiceWave tab, retrying rate limits and
 * server errors. Returns the page's { status, json | audioBase64 } result.
 */
async function send(tabId, spec, vars, { retry = true } = {}) {
  const retryDelays = retry ? RETRY_DELAYS_MS : [];
  for (let attempt = 0; ; attempt++) {
    let result;
    const run = async () => {
      const [injection] = await chrome.scripting.executeScript({
        target: { tabId },
        world: "MAIN",
        injectImmediately: true,
        func: pageRequest,
        args: [spec, vars],
      });
      return injection?.result;
    };
    try {
      result = await run();
    } catch (err) {
      // Most often the tab was loading or redirecting just then: once more when it has loaded.
      if (await waitForTab(tabId)) {
        try {
          result = await run();
        } catch (again) {
          throw new FatalError(await whyNoAccess(tabId, again), "no_tab");
        }
      } else {
        throw new FatalError(await whyNoAccess(tabId, err), "no_tab");
      }
    }
    if (!result) {
      throw new Error("The VoiceWave tab returned no result. Was it reloaded mid-request?");
    }

    const retryable = result.networkError || result.status === 429 || result.status >= 500;
    if (retryable && attempt < retryDelays.length) {
      await sleep(retryDelays[attempt]);
      continue;
    }
    if (result.networkError) {
      throw new Error(`Request to VoiceWave failed: ${result.networkError}`);
    }
    if (result.status === 401 || result.status === 403) {
      throw new FatalError("VoiceWave says this tab isn't logged in (HTTP " + result.status + "). Log in there, then try again.");
    }
    if (result.status < 200 || result.status >= 300) {
      const detail = result.json?.message || result.json?.error || result.text || "";
      throw new Error(`VoiceWave returned HTTP ${result.status}${detail ? `: ${detail}` : ""}`);
    }
    if (spec.expect === "json" && result.json == null && /^\s*<(!doctype|html)/i.test(result.text || "")) {
      throw new FatalError("VoiceWave answered with a web page, not data: most likely its login page. Log in there, then try again.");
    }
    return result;
  }
}

/** Waits (up to 15 s) for the tab to finish loading; false when it's gone. */
async function waitForTab(tabId) {
  for (let waited = 0; waited < 15000; waited += 500) {
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (!tab) return false;
    if (tab.status === "complete") return true;
    await sleep(500);
  }
  return true;
}

/** Why the extension couldn't run in the VoiceWave tab, and what to do. */
async function whyNoAccess(tabId, err) {
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  let host = "";
  try {
    host = new URL(tab?.url || "").origin;
  } catch {
    // no URL (the tab is gone, or Chrome won't say)
  }
  if (!tab) return "The VoiceWave tab was closed. Open VoiceWave, log in, and try again.";
  if (!/^https?:/.test(host)) {
    return `The VoiceWave tab isn't showing VoiceWave (${tab.url || "a blank page"}). Reload it, log in, and try again.`;
  }
  const allowed = await chrome.permissions.contains({ origins: [`${host}/*`] }).catch(() => true);
  if (!allowed) {
    return (
      `Chrome isn't letting this extension into ${host}. In chrome://extensions, open the extension's Details and set ` +
      `Site access to "On all sites" (or add ${host}), or grant it on the Options page; then try again.`
    );
  }
  return `Couldn't run in the VoiceWave tab at ${host} (${err.message}). Reload that tab and try again.`;
}

/** The clip's bytes as base64, from VoiceWave's page first (cookies), else from here (no CORS). */
async function downloadAudio(tabId, audioUrl) {
  try {
    const result = await send(
      tabId,
      { method: "GET", url: audioUrl, headers: "", body: null, expect: "audio" },
      {},
      { retry: false },
    );
    if (result.audioBase64) return mp3Base64(result.audioBase64, result.contentType);
  } catch {
    // e.g. the clip is on a CDN without CORS, or a 403 from a signed CDN
    // URL (not a VoiceWave logout) — try from the extension below.
  }
  const response = await fetch(audioUrl);
  if (!response.ok) {
    throw new Error(`Couldn't download the clip from ${audioUrl} (HTTP ${response.status}). Grant access to its host on the Options page.`);
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  return mp3Base64(base64FromBytes(bytes), response.headers.get("content-type"));
}

async function requestClip(tabId, text, voice, settings) {
  const { generate, poll } = settings;
  if (!generate.url) {
    throw new FatalError("VoiceWave's generate request isn't set up yet. Fill it in on the Options page.", "not_set_up");
  }
  const vars = { text, voice, speed: String(settings.speed) };
  const deadline = Date.now() + settings.timeoutMs;

  const expect = generate.responseMode === "audio" ? "audio" : "json";
  const first = await send(tabId, { ...generate, expect }, vars);
  if (generate.responseMode === "audio") {
    // Long text: VoiceWave answers {"async":true,"job_uuid":"…"} and finishes
    // the clip in the background; it then shows up in /tts/history.
    if (!first.audioBase64 && first.json?.async && first.json.job_uuid) {
      return waitForHistoryClip(tabId, settings, String(first.json.job_uuid), text, voice, deadline);
    }
    if (!first.audioBase64) {
      throw new Error(`VoiceWave sent back data instead of audio: ${first.text || "(empty)"}`);
    }
    return mp3Base64(first.audioBase64, first.contentType);
  }

  if (generate.responseMode === "url") {
    const audioUrl = getPath(first.json, generate.audioUrlPath);
    if (!audioUrl) {
      throw new Error(`No clip URL at "${generate.audioUrlPath}" in VoiceWave's response.`);
    }
    return downloadAudio(tabId, String(audioUrl));
  }

  const jobId = getPath(first.json, generate.jobIdPath);
  if (jobId == null || jobId === "") {
    throw new Error(`No job id at "${generate.jobIdPath}" in VoiceWave's response.`);
  }
  for (;;) {
    if (Date.now() > deadline) {
      throw new Error(`VoiceWave didn't finish within ${Math.round(settings.timeoutMs / 1000)} s.`);
    }
    await sleep(poll.intervalMs);
    const status = await send(tabId, { method: "GET", url: poll.url, headers: poll.headers, body: null, expect: "json" }, {
      ...vars,
      jobId: String(jobId),
    });
    if (poll.failedPath && getPath(status.json, poll.failedPath)) {
      throw new Error(`VoiceWave reported the clip failed: ${JSON.stringify(getPath(status.json, poll.failedPath))}`);
    }
    const audioUrl = getPath(status.json, poll.audioUrlPath);
    if (audioUrl) {
      return downloadAudio(tabId, String(audioUrl));
    }
  }
}

/**
 * Polls VoiceWave's history (poll.url, as its own page does) until the job's
 * clip is listed with a public_url, then downloads it. Entries are matched by
 * uuid; failing that, by the same text and voice (the newest such entry).
 */
async function waitForHistoryClip(tabId, settings, jobUuid, text, voice, deadline) {
  // Settings saved on the Options page before polling had a default keep a
  // blank URL, so fall back to the default.
  const poll = { ...settings.poll, url: settings.poll.url || DEFAULT_SETTINGS.poll.url };
  for (;;) {
    if (Date.now() > deadline) {
      throw new Error(`VoiceWave didn't finish this clip within ${Math.round(settings.timeoutMs / 1000)} s (job ${jobUuid}).`);
    }
    await sleep(Math.max(1000, Number(poll.intervalMs) || 3000));
    const result = await send(tabId, { method: "GET", url: poll.url, headers: poll.headers, body: null, expect: "json" }, { jobId: jobUuid });
    const entries = largestObjectArray(result.json) || [];
    const entry =
      entries.find((item) => item.uuid === jobUuid || item.job_uuid === jobUuid) ||
      entries.find((item) => item.text?.trim() === text.trim() && item.voice === voice && item.public_url);
    if (poll.failedPath && entry && getPath(entry, poll.failedPath)) {
      throw new Error(`VoiceWave reported the clip failed: ${JSON.stringify(getPath(entry, poll.failedPath))}`);
    }
    const audioUrl = entry && getPath(entry, poll.audioUrlPath || "public_url");
    if (audioUrl) return downloadAudio(tabId, String(audioUrl));
  }
}

/**
 * The longest array of objects anywhere in a JSON value (depth-first). A
 * voice list may be the whole response or sit under a key, or be grouped
 * (e.g. by language), in which case the groups' arrays are joined.
 */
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
  // Several same-shaped arrays (groups) → all of them; otherwise the largest.
  const sameShape = groups.filter((group) => best && Object.keys(group[0]).join() === Object.keys(best[0]).join());
  return sameShape.length > 1 ? sameShape.flat() : best;
}


/** The clip's bytes as base64, unchanged when they are MP3 (VoiceWave names its files ".wav", but they are MP3). */
function mp3Base64(audioBase64, contentType) {
  if (/html/i.test(contentType || "")) {
    throw new FatalError("VoiceWave sent a web page instead of audio: most likely its login page. Log in there, then try again.");
  }
  const head = atob(audioBase64.slice(0, 8));
  if (head.startsWith("ID3") || (head.charCodeAt(0) === 0xff && (head.charCodeAt(1) & 0xe0) === 0xe0)) return audioBase64;
  const kind = head.startsWith("RIFF") ? "WAV" : contentType || "unknown";
  throw new ProviderError(`VoiceWave sent ${kind} audio, not MP3: it may have changed how it works.`, "provider_changed");
}

function base64FromBytes(bytes) {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}


/** VoiceWave as a provider: the calls Author Tools makes through the helper. */
export const voicewave = {
  id: "voicewave",
  name: "VoiceWave",

  /** VoiceWave's voices: { id, name, avatar, sample, gender }. */
  async listVoices() {
    const settings = await getSettings();
    try {
      return await fetchVoiceLibrary(await voicewaveTab(), settings);
    } catch (err) {
      if (err instanceof ProviderError) throw err;
      throw new ProviderError(err.message, /log(ged)? in/i.test(err.message) ? "logged_out" : null);
    }
  },

  /**
   * Whether VoiceWave can be used now, for the helper's card on the Narration tab. Only asks VoiceWave when its
   * tab is already open, so looking never opens a tab: { tab, signedIn, voices, error, code }.
   */
  async status() {
    const { origin } = await getSettings();
    const blocked = await noAccess(origin);
    if (blocked) return { tab: null, signedIn: null, voices: null, error: blocked, code: "no_access", origin };
    const tab = await openVoicewaveTab();
    if (!tab) {
      // Say where it looked, and which VoiceWave tabs it passed over, so a wrong origin is easy to spot.
      const elsewhere = (await voicewaveTabs()).map((tab) => tab.url || tab.pendingUrl);
      const error = elsewhere.length
        ? `VoiceWave is open at ${elsewhere.join(", ")}, but clips are made from ${origin}. Open VoiceWave goes there; ` +
          "if VoiceWave has moved, change VoiceWave origin in Settings."
        : `No tab is open at ${origin}. Open VoiceWave and log in; clips are made through it.`;
      return { tab: false, signedIn: null, voices: null, error, code: "no_tab", origin };
    }
    const sleeping = asleep(tab);
    if (sleeping) {
      return {
        tab: true,
        signedIn: null,
        voices: null,
        error: `${sleeping} Press Open VoiceWave to bring it back, then Check again. (Making clips reloads it by itself.)`,
        code: "asleep",
      };
    }
    try {
      await withTimeout(
        probe(tab.id),
        PROBE_TIMEOUT_MS,
        `Chrome didn't run the helper in the VoiceWave tab (${tab.url}) within ${PROBE_TIMEOUT_MS / 1000} s. ` +
          "Reload that tab (F5), wait until it has loaded, then Check again.",
        "no_answer",
      );
    } catch (err) {
      if (err instanceof ProviderError) return { tab: true, signedIn: null, voices: null, error: err.message, code: err.code };
      return { tab: true, signedIn: null, voices: null, error: await whyNoAccess(tab.id, err), code: "no_tab" };
    }
    const settings = await getSettings();
    try {
      const voices = await withTimeout(
        fetchVoiceLibrary(tab.id, settings),
        STATUS_TIMEOUT_MS,
        `The helper reached the VoiceWave tab, but VoiceWave's voice list (${settings.voices?.url}) didn't come back ` +
          `within ${STATUS_TIMEOUT_MS / 1000} s. Check again; if it keeps happening, check Voice list in Settings.`,
        "no_answer",
      );
      return { tab: true, signedIn: true, voices: voices.length, error: null, code: null };
    } catch (err) {
      const code = err.code || (/log(ged)? in/i.test(err.message) ? "logged_out" : null);
      return { tab: true, signedIn: code === "logged_out" ? false : null, voices: null, error: err.message, code };
    }
  },

  /** Brings VoiceWave's tab to the front, opening it when there is none (to log in). */
  async show() {
    await voicewaveTab({ active: true });
  },

  /**
   * One clip: the words, said in `voice` at `speed` (the Options page's when null), as base64 MP3.
   * @param {{ voice: string, text: string, speed?: number | null }} request
   */
  async synthesize({ voice, text, speed = null }) {
    const settings = { ...(await getSettings()) };
    if (typeof speed === "number") settings.speed = speed;
    return requestClip(await voicewaveTab(), text, voice, settings);
  },
};
