// Which clouds this browser asks for the "channel" scope when the author signs in.
//
// Signing in replaces the page's connection to the cloud, and a connection without the channel scope makes the hub
// close the page's channels: the author's AI then can't see the page (current_view) or build previews in it, in any
// browser, until the author presses Allow again. So sign-in asks for the scope whenever the cloud is known to have
// channels: because this browser was allowed them before, or because the cloud's /version says it has them.
//
// connect() opens a pop-up, so it has to run straight from the click, without waiting for /version. The cloud is
// asked ahead: when the sign-in screen shows the remembered cloud, and as the author types a cloud's name. Hubs from
// before channels (0.27.0) refuse a scope they don't know, which is why the scope isn't asked for blindly.

import { normalizeHubUrl } from "./vendor/usemycloud.js";

/** The one hub an older Author Tools remembered being allowed channels on (read, and kept, for those browsers). */
export const LEGACY_KEY = "author-tools.channelHub";
/** JSON: the hub origins known to have channels. */
export const KEY = "author-tools.channelHubs";

/** A hub's origin from a cloud name or address, or "" when it isn't one. */
export function hubOrigin(input) {
  try {
    return normalizeHubUrl(input);
  } catch {
    return "";
  }
}

/**
 * @param {object} options
 * @param {{ getItem: Function, setItem: Function }} options.storage - localStorage
 * @param {(origin: string) => Promise<boolean | null>} options.hasChannels - asks the hub whether it has channels
 */
export function createChannelHubs({ storage, hasChannels }) {
  const known = new Set();
  try {
    const list = JSON.parse(storage.getItem(KEY) || "[]");
    if (Array.isArray(list)) for (const hub of list) if (typeof hub === "string" && hubOrigin(hub)) known.add(hubOrigin(hub));
  } catch (err) {
    console.warn(`Couldn't read which clouds have channels: ${err.message}`);
  }
  const legacy = hubOrigin(storage.getItem(LEGACY_KEY) || "");
  if (legacy) known.add(legacy);
  const asking = new Map(); // origin -> Promise<boolean>

  const hubs = {
    /** Notes that this hub has channels, so signing in to it asks for them. */
    remember(input) {
      const origin = hubOrigin(input);
      if (!origin || known.has(origin)) return;
      known.add(origin);
      try {
        storage.setItem(KEY, JSON.stringify([...known]));
      } catch (err) {
        console.warn(`Couldn't remember that ${origin} has channels: ${err.message}`);
      }
    },

    /** Whether connecting to this hub should ask for the channel scope. Answers at once, from what's known now. */
    wants(input) {
      const origin = hubOrigin(input);
      return Boolean(origin) && known.has(origin);
    },

    /**
     * Asks the hub, ahead of a sign-in, whether it has channels, and remembers it when it does. Never rejects: a hub
     * that can't be reached is asked again next time.
     * @returns {Promise<boolean>}
     */
    check(input) {
      const origin = hubOrigin(input);
      if (!origin) return Promise.resolve(false);
      if (known.has(origin)) return Promise.resolve(true);
      if (!asking.has(origin)) {
        const answer = Promise.resolve()
          .then(() => hasChannels(origin))
          .then(
            (yes) => {
              if (yes === true) hubs.remember(origin);
              else asking.delete(origin);
              return yes === true;
            },
            (err) => {
              console.warn(`Couldn't ask ${origin} whether it has channels: ${err?.message || err}`);
              asking.delete(origin);
              return false;
            },
          );
        asking.set(origin, answer);
      }
      return asking.get(origin);
    },
  };
  return hubs;
}
