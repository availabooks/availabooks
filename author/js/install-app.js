// Author Tools as an app on the author's computer or phone: the service worker (../app-sw.js) and the manifest
// (../manifest.webmanifest) make the page installable, and this is the banner that says so, with the same offer
// in the account menu for after the banner is put away.
//
// Browsers differ in how an app is installed. Chrome, Edge and Android hand the page an install prompt
// (`beforeinstallprompt`), so the banner's button opens it. Safari has none: on an iPhone or iPad the author taps
// Share, then Add to Home Screen; on a Mac, File, then Add to Dock. The banner says those steps instead. Firefox on
// a computer can't install a page, so it gets no banner. Running as the installed app, nothing is offered.

/** When the author put the banner away (ms), in this browser. */
export const DISMISSED_KEY = "author-tools.installApp.dismissedAt";
/** The banner comes back this long after "Not now". */
export const DISMISS_FOR_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * How this browser installs the app, if it can and the app isn't what's running.
 * @param {{ standalone: boolean, hasPrompt: boolean, userAgent: string, touchPoints?: number }} env
 *   standalone: the page is running as the installed app; hasPrompt: the browser gave the page an install prompt
 * @returns {"prompt" | "ios" | "mac-safari" | null}
 */
export function installMode({ standalone, hasPrompt, userAgent, touchPoints = 0 }) {
  if (standalone) return null;
  if (hasPrompt) return "prompt";
  const ua = userAgent || "";
  // iPadOS says it's a Mac; only its touch screen gives it away.
  const ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && touchPoints > 1);
  if (ios) return "ios";
  // Safari on a Mac (Chrome, Edge and Firefox there name themselves; Safari 17 added Add to Dock).
  const safari = /Safari\//.test(ua) && !/Chrome|Chromium|CriOS|Edg|OPR|Firefox|FxiOS/.test(ua);
  const version = Number(/Version\/(\d+)/.exec(ua)?.[1] || 0);
  if (/Macintosh/.test(ua) && safari && version >= 17) return "mac-safari";
  return null;
}

/** Whether the banner was put away recently enough to stay away. */
export function dismissedRecently(dismissedAt, now = Date.now()) {
  const at = Number(dismissedAt);
  return Number.isFinite(at) && at > 0 && now - at < DISMISS_FOR_MS;
}

/** The banner's how-to line for a browser without an install prompt. */
export function howTo(mode) {
  if (mode === "ios") return "Tap the Share button, then Add to Home Screen.";
  if (mode === "mac-safari") return "In Safari's menu bar, choose File, then Add to Dock.";
  return "";
}

/** Where the installed app opens from, in the banner's first line. */
export function where(mode) {
  if (mode === "ios") return "your home screen";
  if (mode === "mac-safari") return "your Dock";
  return "your dock, Start menu or home screen";
}

/**
 * The banner and the account menu's "Install the app".
 * @param {object} deps
 * @param {(id: string) => HTMLElement} deps.$
 * @param {(text: string, kind?: string) => void} deps.log
 * @param {() => boolean} [deps.allowed] - whether the banner may show on its own on this screen (Author Tools: signed
 *   in and in a book, not the sign-in screen or the shelf); the account menu's "Install the app" shows it anywhere
 * @param {Window} [deps.win]
 */
export function createInstallApp({ $, log, allowed = () => true, win = window }) {
  const storage = win.localStorage;
  let prompt = null; // the browser's install prompt, once it gives one
  let forced = false; // the author asked for the banner from the menu: it stays until Not now
  const banner = $("install-app");

  const standalone = () =>
    win.matchMedia?.("(display-mode: standalone)").matches || win.matchMedia?.("(display-mode: window-controls-overlay)").matches || win.navigator.standalone === true;
  const mode = () =>
    installMode({ standalone: standalone(), hasPrompt: !!prompt, userAgent: win.navigator.userAgent, touchPoints: win.navigator.maxTouchPoints });

  function render({ force = false } = {}) {
    const how = mode();
    $("install-app-menu").hidden = !how;
    // Not beside the offer to add the Availabooks app to the author's cloud: two "apps" at once would confuse.
    const offerShowing = $("app-offer") && !$("app-offer").hidden;
    if (force) forced = true;
    if ($("user-box")?.hidden) forced = false; // signed out: back to the sign-in screen, where it never shows
    const show = !!how && !offerShowing && (forced || (allowed() && !dismissedRecently(storage.getItem(DISMISSED_KEY))));
    banner.hidden = !show;
    if (!show) return;
    $("install-app-go").hidden = how !== "prompt";
    $("install-app-how").textContent = howTo(how);
    $("install-app-where").textContent = where(how);
    $("install-app-how").hidden = how === "prompt";
  }

  async function install() {
    if (!prompt) return;
    const asked = prompt;
    prompt = null; // a prompt can be shown only once
    await asked.prompt();
    const { outcome } = await asked.userChoice;
    if (outcome !== "accepted") log("Not installed: the app is still here whenever you want it, in the menu under your picture.");
    render();
  }

  win.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault(); // our banner asks, not the browser's own bar
    prompt = event;
    render();
  });
  win.addEventListener("appinstalled", () => {
    prompt = null;
    log("Author Tools is installed: open it from your dock, Start menu or home screen.", "ok");
    render();
  });

  $("install-app-go").addEventListener("click", () => install().catch((err) => log(`Couldn't install the app: ${err.message}`, "err")));
  $("install-app-dismiss").addEventListener("click", () => {
    forced = false;
    storage.setItem(DISMISSED_KEY, String(Date.now()));
    render();
  });
  $("install-app-menu").addEventListener("click", () => {
    $("user-box").open = false;
    if (prompt) install().catch((err) => log(`Couldn't install the app: ${err.message}`, "err"));
    else {
      render({ force: true });
      banner.scrollIntoView?.({ block: "nearest" });
    }
  });

  // The cloud's app offer comes and goes as the author signs in; the banner waits for it.
  if ($("app-offer") && win.MutationObserver) new win.MutationObserver(() => render()).observe($("app-offer"), { attributes: true, attributeFilter: ["hidden"] });

  if ("serviceWorker" in win.navigator && win.isSecureContext) {
    win.navigator.serviceWorker.register("app-sw.js").catch((err) => console.warn("Couldn't start the app's service worker:", err));
  }
  render();
  return { render };
}
