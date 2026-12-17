// Offers the Availabooks author app (author-hub/, the CODE package that gives the author's AI its tools) when the
// author signs in: to add it when their cloud doesn't have it, and to update it when a newer version is out.
//
// Author Tools can't install anything in a cloud. "Add it" and "Update" open the cloud's own install screen
// (SDK cloud.installUrl, hub install links), where the owner reviews the app and approves it with their Cloud Key;
// for an app that's installed, the same screen is the update. The cloud says what it has (channel.status, hub 0.54.0; clouds from
// before it came in say only whether it's installed, so they get no update offers), and the author's "Not now" and "Later" are kept in their
// cloud, so every browser respects them.

/** The package's install code in CODE, as its catalog page shows it. */
export const INSTALL_CODE = "code@thegove/availabooks-author";

/**
 * What to offer, if anything.
 * @param {{ status: { installed: boolean, paired: boolean, version: string | null, update: { version: string } | null } | null,
 *           prefs: { notNow?: boolean, later?: string } | null, canInstall: boolean }} input
 *   status: what the cloud said (null when it couldn't be asked); prefs: the author's earlier answers;
 *   canInstall: whether this page can send the author to an install screen (not on a pull request's preview, whose
 *   copy of the package is installed from the link its comment gives)
 * @returns {{ kind: "install" } | { kind: "update", version: string, have: string } | null}
 */
export function offerFor({ status, prefs, canInstall }) {
  if (!status || !canInstall) return null;
  if (!status.installed) return prefs?.notNow ? null : { kind: "install" };
  // An app the owner built (version null) is updated by its owner, not from CODE.
  if (!status.paired || !status.version || !status.update?.version) return null;
  if (prefs?.later === status.update.version) return null;
  return { kind: "update", version: status.update.version, have: status.version };
}

/**
 * The first of `names` the cloud has, with what it said, or the last answer when it has none of them.
 * @param {(name: string) => { status: Function }} channelFor
 * @param {string[]} names - channelNamesFor(location)
 */
export async function appStatus(channelFor, names, { check = false } = {}) {
  let last = null;
  for (const name of names) {
    last = await channelFor(name).status({ check });
    if (last.installed) return { name, status: last };
  }
  return { name: names[0], status: last };
}

/**
 * The card that offers the app, and the checks behind it.
 * @param {object} deps
 * @param {(id: string) => HTMLElement} deps.$
 * @param {object} deps.vault - js/vault.js
 * @param {() => string[]} deps.names - the names to ask the cloud for (channelNamesFor(location))
 * @param {() => boolean} deps.canInstall
 * @param {(text: string, kind?: string) => void} deps.log
 * @param {() => void} deps.onInstalled - the app is in the cloud now: start listening for it
 */
export function createAppOffer({ $, vault, names, canInstall, log, onInstalled }) {
  let offer = null;
  let prefs = null;
  /** "install" or "update" while the cloud's screen is open in another tab, else null. */
  let waiting = null;

  function render() {
    const card = $("app-offer");
    card.hidden = !offer;
    if (!offer) return;
    $("app-offer-install").hidden = offer.kind !== "install";
    $("app-offer-update").hidden = offer.kind !== "update";
    if (offer.kind === "update") $("app-offer-versions").textContent = `${offer.version}; you have ${offer.have}`;
  }

  async function savePrefs(change) {
    prefs = { ...(prefs || {}), ...change };
    try {
      await vault.saveAppOffer(prefs);
    } catch (err) {
      log(`Couldn't save your choice in your cloud: ${err.message}`, "err");
    }
  }

  /** Asks the cloud what it has. Quietly does nothing when it can't be asked. */
  async function check({ fresh = true } = {}) {
    if (!vault.connected || !vault.canUseChannels) {
      offer = null;
      return render();
    }
    try {
      const [{ status }, saved] = await Promise.all([appStatus(vault.channel, names(), { check: fresh }), prefs ? prefs : vault.loadAppOffer()]);
      prefs = saved || {};
      offer = offerFor({ status, prefs, canInstall: canInstall() });
      if (waiting === "install" && status?.installed && status.paired) {
        waiting = null;
        log("The Availabooks author app is in your cloud now.", "ok");
        onInstalled();
      } else if (waiting === "update" && status?.paired && !status.update) {
        waiting = null;
        log(`Updated the Availabooks author app in your cloud${status.version ? ` to ${status.version}` : ""}.`, "ok");
      }
    } catch (err) {
      console.info(`Didn't ask your cloud about the Availabooks author app: ${err.message}`);
      offer = null;
    }
    render();
  }

  /** Opens the cloud's install (or update) screen in a new tab. */
  function openInstall() {
    let url;
    try {
      url = vault.installUrl(INSTALL_CODE);
    } catch (err) {
      log(`Couldn't open your cloud's install screen: ${err.message}`, "err");
      return;
    }
    waiting = offer?.kind === "update" ? "update" : "install";
    window.open(url, "_blank", "noopener");
  }

  $("app-offer-add").addEventListener("click", openInstall);
  $("app-offer-go").addEventListener("click", openInstall);
  $("app-offer-not-now").addEventListener("click", () => {
    offer = null;
    render();
    savePrefs({ notNow: true });
  });
  $("app-offer-later").addEventListener("click", () => {
    const version = offer?.version;
    offer = null;
    render();
    if (version) savePrefs({ later: version });
  });
  // Coming back from the cloud's tab: look again (what the cloud has now; no need to ask the registry again).
  const back = () => {
    if (waiting && document.visibilityState === "visible") check({ fresh: false });
  };
  window.addEventListener("focus", back);
  document.addEventListener("visibilitychange", back);

  return {
    check,
    openInstall,
    get offer() {
      return offer;
    },
  };
}
