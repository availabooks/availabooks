// Whether signing in asks the cloud for the "channel" scope: the one that lets the author's AI see this page, build
// previews in it and use it (js/assistant-channel.js). Author Tools is built for writing with an AI, so sign-in asks
// for it by default, and the cloud's own sign-in window is where the author agrees to it.
//
// The one exception is a cloud from before channels (hub 0.27.0): it refuses a scope it doesn't know, and its sign-in
// window shows an error instead. So the page asks each cloud's /version ahead of the click (connect() opens a pop-up
// and can't wait), when the sign-in screen shows the remembered cloud and as the author types one, and leaves the
// scope out only for a cloud whose /version says it has no channels. A cloud that couldn't be asked is asked for it.
//
// Asking matters beyond the first sign-in: signing in replaces the page's connection, and one without the channel scope
// makes the hub close the page's channels, so the AI would lose sight of the page in every browser.

import { normalizeHubUrl } from "./vendor/usemycloud.js";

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
 * @param {(origin: string) => Promise<boolean | null>} options.hasChannels - asks the hub's /version whether it has
 *   channels: true, false, or null when it couldn't be asked
 */
export function createChannelHubs({ hasChannels }) {
  const answers = new Map(); // origin -> true | false, from /version
  const asking = new Map(); // origin -> Promise<boolean | null>

  return {
    /**
     * Whether connecting to this hub should ask for the channel scope: yes, unless its /version said it has no
     * channels. Answers at once, from what's known now.
     */
    wants(input) {
      const origin = hubOrigin(input);
      return Boolean(origin) && answers.get(origin) !== false;
    },

    /** Notes that this hub has channels (a connection was granted them). */
    remember(input) {
      const origin = hubOrigin(input);
      if (origin) answers.set(origin, true);
    },

    /**
     * Asks the hub whether it has channels, ahead of a sign-in. Resolves true, false, or null when it couldn't be
     * asked (asked again next time). Never rejects.
     * @param {string} input
     * @param {{ again?: boolean }} [options] - ask even if the hub has answered before (after a refused sign-in)
     * @returns {Promise<boolean | null>}
     */
    check(input, { again = false } = {}) {
      const origin = hubOrigin(input);
      if (!origin) return Promise.resolve(null);
      if (!again && answers.has(origin)) return Promise.resolve(answers.get(origin));
      if (again || !asking.has(origin)) {
        const answer = Promise.resolve()
          .then(() => hasChannels(origin))
          .then(
            (yes) => (yes === true || yes === false ? (answers.set(origin, yes), yes) : null),
            (err) => {
              console.warn(`Couldn't ask ${origin} whether it has channels: ${err?.message || err}`);
              return null;
            },
          )
          .finally(() => asking.delete(origin));
        asking.set(origin, answer);
      }
      return asking.get(origin);
    },
  };
}
