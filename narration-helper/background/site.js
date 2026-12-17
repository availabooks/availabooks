// What every provider that works through the author's own logged-in tab needs (Revoicer, HyperVoice): finding or
// opening its tab, checking that Chrome lets the helper in, running a short script there with a time limit, and
// downloading the finished MP3. VoiceWave's adapter (voicewave.js) predates this and keeps its own copies.
//
// Nothing here stores a password or token: requests are sent from inside the provider's tab, so its cookies go along,
// and tokens are read from that page as it sends them.

import { ProviderError } from "./voicewave.js";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** The promise, or a ProviderError with the code once ms have passed. */
export function withTimeout(promise, ms, message, code) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new ProviderError(message, code)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

/** MP3 bytes start with an ID3 tag or a frame sync (0xFFE…). */
export function isMp3(bytes) {
  if (bytes.length < 3) return false;
  if (bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) return true;
  return bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0;
}

export function base64FromBytes(bytes) {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

/** A service's own word for having run out: credits, characters, a plan's limit. */
export const QUOTA_WORDS = /credit|quota|limit|exceed|upgrade|insufficient|out of|run out|balance/i;

/**
 * One provider's site.
 * @param {object} site
 * @param {string} site.name - "Revoicer".
 * @param {string} site.origin - "https://revoicer.app".
 * @param {string} site.home - The page clips are made from: "https://revoicer.app/speak".
 * @param {string} site.access - How chrome://extensions lists it under Site access: "revoicer.app".
 */
export function createSite({ name, origin, home, access }) {
  let knownTabId = null;
  const onHome = (url) => typeof url === "string" && url.startsWith(home);
  const onSite = (url) => {
    try {
      return new URL(url).origin === origin;
    } catch {
      return false;
    }
  };

  /** Why Chrome won't let the helper in (Site access switched off: it then holds scripts rather than refusing). */
  async function noAccess() {
    let allowed = true;
    try {
      allowed = await chrome.permissions.contains({ origins: [`${origin}/*`] });
    } catch {
      // Chrome can't say: try, and let the time limits speak
    }
    if (allowed) return null;
    return (
      `Chrome isn't letting the Narration Helper into ${access}. Open chrome://extensions, click Details on AvailaBooks ` +
      `Narration Helper, and under Site access switch on ${access} (or choose On all sites). Then Check again.`
    );
  }

  /** The open tab on the page clips are made from (the one used last when it still is), or null; never opens one. */
  async function findTab() {
    const tabs = (await chrome.tabs.query({})).filter((tab) => onHome(tab.url || tab.pendingUrl));
    const tab = tabs.find((each) => each.id === knownTabId) || tabs[0] || null;
    if (tab) knownTabId = tab.id;
    return tab;
  }

  async function waitForLoad(tabId) {
    for (let waited = 0; waited < 30000; waited += 500) {
      const tab = await chrome.tabs.get(tabId).catch(() => null);
      if (!tab) throw new ProviderError(`The ${name} tab was closed. Open ${home}, log in, and try again.`, "no_tab");
      if (tab.status === "complete") return tab;
      await sleep(500);
    }
    return chrome.tabs.get(tabId);
  }

  /** The tab to make clips in: the open one (reloaded if Chrome unloaded it), else a new one in the background. */
  async function tab({ active = false } = {}) {
    const blocked = await noAccess();
    if (blocked) throw new ProviderError(blocked, "no_access");
    let found = await findTab();
    if (found) {
      chrome.tabs.update(found.id, { autoDiscardable: false }).catch(() => {});
      if (found.discarded) {
        await chrome.tabs.reload(found.id);
        found = await waitForLoad(found.id);
      }
    } else {
      found = await chrome.tabs.create({ url: home, active });
      knownTabId = found.id;
      found = await waitForLoad(found.id);
    }
    if (active) {
      await chrome.tabs.update(found.id, { active: true });
      await chrome.windows.update(found.windowId, { focused: true }).catch(() => {});
    }
    if (!onHome(found.url)) {
      throw new ProviderError(`The ${name} tab is at ${found.url}, not ${home}: most likely its login page. Log in there, then try again.`, "logged_out");
    }
    return found.id;
  }

  /**
   * Runs a self-contained function in the tab (MAIN world, at once) and returns what it returns.
   * @param {number} tabId
   * @param {Function} func
   * @param {any[]} args
   * @param {number} timeoutMs
   */
  async function run(tabId, func, args, timeoutMs) {
    const injected = chrome.scripting
      .executeScript({ target: { tabId }, world: "MAIN", injectImmediately: true, func, args })
      .then(([injection]) => injection?.result, (err) => {
        throw new ProviderError(`Couldn't run in the ${name} tab (${err.message}). Reload it and try again.`, "no_tab");
      });
    return withTimeout(
      injected,
      timeoutMs,
      `The ${name} tab didn't answer within ${Math.round(timeoutMs / 1000)} s. Reload it (F5), wait until it has loaded, then try again.`,
      "no_answer",
    );
  }

  /** The finished clip as base64 MP3, fetched from here (the helper may reach the provider's audio storage). */
  async function download(url) {
    let response;
    try {
      response = await fetch(url);
    } catch (err) {
      throw new ProviderError(`Couldn't download the clip from ${url} (${err.message}).`);
    }
    if (!response.ok) throw new ProviderError(`Couldn't download the clip from ${url} (HTTP ${response.status}).`);
    if (/html/i.test(response.headers.get("content-type") || "")) {
      throw new ProviderError(`${name} sent a web page instead of the clip: most likely its login page. Log in there, then try again.`, "logged_out");
    }
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (!isMp3(bytes)) {
      throw new ProviderError(`${name}'s clip isn't an MP3 (it starts ${[...bytes.slice(0, 4)].map((b) => b.toString(16)).join(" ")}): ${name} may have changed.`, "provider_changed");
    }
    return base64FromBytes(bytes);
  }

  /**
   * The helper card's view: { tab, signedIn, voices, error, code }. Looks only at a tab already open; never opens one.
   * @param {(tabId: number) => Promise<{ signedIn: boolean, voices?: number, error?: string }>} check
   */
  async function status(check) {
    const blocked = await noAccess();
    if (blocked) return { tab: null, signedIn: null, voices: null, error: blocked, code: "no_access" };
    const found = await findTab();
    if (!found) {
      const elsewhere = (await chrome.tabs.query({})).map((each) => each.url || each.pendingUrl).filter(onSite);
      const error = elsewhere.length
        ? `${name} is open at ${elsewhere.join(", ")}, but clips are made from ${home}. Press Open ${name} (log in if it asks).`
        : `No ${name} tab is open. Press Open ${name} and log in; clips are made through it.`;
      return { tab: false, signedIn: null, voices: null, error, code: "no_tab" };
    }
    if (found.discarded || found.frozen) {
      return { tab: true, signedIn: null, voices: null, error: `Chrome put the ${name} tab to sleep. Press Open ${name}, then Check again.`, code: "asleep" };
    }
    try {
      const result = await check(found.id);
      if (result.signedIn) return { tab: true, signedIn: true, voices: result.voices ?? null, error: null, code: null };
      return { tab: true, signedIn: false, voices: null, error: result.error || `Not logged in to ${name}. Log in there, then Check again.`, code: "logged_out" };
    } catch (err) {
      return { tab: true, signedIn: err.code === "logged_out" ? false : null, voices: null, error: err.message, code: err.code || null };
    }
  }

  /**
   * Sends a request (a function run in the tab that returns { status, json, text } or { networkError }) and retries
   * rate limits and server errors a couple of times.
   */
  async function send(tabId, func, args, timeoutMs) {
    const delays = [5000, 15000];
    for (let attempt = 0; ; attempt++) {
      const result = await run(tabId, func, args, timeoutMs);
      if (!result) throw new ProviderError(`The ${name} tab returned nothing. Was it reloaded mid-request?`);
      const retry = result.networkError || result.status === 429 || result.status >= 500;
      if (retry && attempt < delays.length) {
        await sleep(delays[attempt]);
        continue;
      }
      if (result.networkError) throw new ProviderError(`The request to ${name} failed: ${result.networkError}`);
      if (result.status === 401 || result.status === 403 || result.status === 419) {
        throw new ProviderError(`${name} says this tab isn't logged in (HTTP ${result.status}). Reload it, log in, then try again.`, "logged_out");
      }
      if (result.json == null && /^\s*<(!doctype|html)/i.test(result.text || "")) {
        throw new ProviderError(`${name} answered with a web page, not data: most likely its login page. Log in there, then try again.`, "logged_out");
      }
      return result;
    }
  }

  return { name, origin, home, noAccess, findTab, tab, run, send, download, status };
}
