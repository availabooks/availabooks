// Tests js/install-app.js (when and how the page offers itself as an app) and that the app's manifest, service
// worker and icons are in place and laid out.
//   node --test tests/

import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";
import { DISMISSED_KEY, DISMISS_FOR_MS, createInstallApp, dismissedRecently, howTo, installMode } from "../js/install-app.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

const UA = {
  chrome: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  iphone: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1",
  ipad: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15",
  macSafari: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15",
  oldMacSafari: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Safari/605.1.15",
  macChrome: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  firefox: "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0",
};

test("a browser's install prompt wins; Safari gets its own steps; Firefox on a computer gets nothing", () => {
  assert.equal(installMode({ standalone: false, hasPrompt: true, userAgent: UA.chrome }), "prompt");
  assert.equal(installMode({ standalone: false, hasPrompt: false, userAgent: UA.chrome }), null); // no prompt (yet)
  assert.equal(installMode({ standalone: false, hasPrompt: false, userAgent: UA.iphone }), "ios");
  assert.equal(installMode({ standalone: false, hasPrompt: false, userAgent: UA.ipad, touchPoints: 5 }), "ios");
  assert.equal(installMode({ standalone: false, hasPrompt: false, userAgent: UA.macSafari, touchPoints: 0 }), "mac-safari");
  assert.equal(installMode({ standalone: false, hasPrompt: false, userAgent: UA.oldMacSafari }), null);
  assert.equal(installMode({ standalone: false, hasPrompt: false, userAgent: UA.macChrome }), null);
  assert.equal(installMode({ standalone: false, hasPrompt: false, userAgent: UA.firefox }), null);
});

test("nothing is offered inside the installed app", () => {
  assert.equal(installMode({ standalone: true, hasPrompt: true, userAgent: UA.chrome }), null);
  assert.equal(installMode({ standalone: true, hasPrompt: false, userAgent: UA.iphone }), null);
});

test("Not now lasts thirty days", () => {
  const now = 1_800_000_000_000;
  assert.equal(dismissedRecently(null, now), false);
  assert.equal(dismissedRecently(String(now - 1000), now), true);
  assert.equal(dismissedRecently(String(now - DISMISS_FOR_MS - 1), now), false);
  assert.equal(dismissedRecently("nonsense", now), false);
});

test("the steps are in plain words", () => {
  assert.match(howTo("ios"), /Share.*Add to Home Screen/);
  assert.match(howTo("mac-safari"), /File.*Add to Dock/);
  assert.equal(howTo("prompt"), "");
});

function page(userAgent, { allowed } = {}) {
  const html = readFileSync(join(root, "index.html"), "utf8").replace(/<script[\s\S]*?<\/script>/g, "");
  const dom = new JSDOM(html, { url: "https://author.availabooks.org/" });
  const win = dom.window;
  Object.defineProperty(win.navigator, "userAgent", { value: userAgent });
  win.matchMedia = () => ({ matches: false });
  const $ = (id) => win.document.getElementById(id);
  const logged = [];
  return { win, $, logged, app: createInstallApp({ $, log: (text) => logged.push(text), win, ...(allowed ? { allowed } : {}) }) };
}

test("on Chrome the banner waits for the install prompt, and its button opens it", async () => {
  const { win, $ } = page(UA.chrome);
  assert.equal($("install-app").hidden, true);
  let prompted = 0;
  const event = new win.Event("beforeinstallprompt", { cancelable: true });
  event.prompt = async () => prompted++;
  event.userChoice = Promise.resolve({ outcome: "accepted" });
  win.dispatchEvent(event);
  assert.equal(event.defaultPrevented, true);
  assert.equal($("install-app").hidden, false);
  assert.equal($("install-app-go").hidden, false);
  assert.equal($("install-app-how").hidden, true);
  assert.equal($("install-app-menu").hidden, false);
  $("install-app-go").click();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(prompted, 1);
  // A prompt can be used once: with it gone, Chrome offers nothing until it gives another.
  assert.equal($("install-app").hidden, true);
});

test("on an iPhone the banner says how, Not now puts it away, and the menu brings it back", () => {
  const { win, $ } = page(UA.iphone);
  assert.equal($("install-app").hidden, false);
  assert.equal($("install-app-go").hidden, true);
  assert.match($("install-app-how").textContent, /Add to Home Screen/);
  $("install-app-dismiss").click();
  assert.equal($("install-app").hidden, true);
  assert.ok(win.localStorage.getItem(DISMISSED_KEY));
  $("user-box").hidden = false; // the menu is there once signed in
  $("install-app-menu").click();
  assert.equal($("install-app").hidden, false);
});

test("the banner stays away while the cloud's app offer shows", async () => {
  const { win, $ } = page(UA.iphone);
  $("app-offer").hidden = false;
  await new Promise((resolve) => setTimeout(resolve, 0)); // MutationObserver
  assert.equal($("install-app").hidden, true);
  $("app-offer").hidden = true;
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal($("install-app").hidden, false);
  win.close();
});

test("the banner waits for the screen to allow it, but the account menu shows it anyway", () => {
  let inBook = false;
  const { $ } = page(UA.iphone, { allowed: () => inBook });
  $("user-box").hidden = false; // signed in
  assert.equal($("install-app").hidden, true); // sign-in screen or shelf
  inBook = true;
  const again = page(UA.iphone, { allowed: () => inBook });
  assert.equal(again.$("install-app").hidden, false); // in a book
  inBook = false;
  again.$("user-box").hidden = false;
  again.app.render();
  assert.equal(again.$("install-app").hidden, true); // back on the shelf
  again.$("install-app-menu").click();
  assert.equal(again.$("install-app").hidden, false); // asked for from the menu
  again.$("user-box").hidden = true; // signed out
  again.app.render();
  assert.equal(again.$("install-app").hidden, true);
});

test("the manifest names the app, its start page and icons that exist", () => {
  const manifest = JSON.parse(readFileSync(join(root, "manifest.webmanifest"), "utf8"));
  assert.equal(manifest.display, "standalone");
  assert.ok(manifest.name && manifest.short_name && manifest.start_url);
  const sizes = manifest.icons.map((icon) => `${icon.sizes} ${icon.purpose}`);
  assert.ok(sizes.includes("192x192 any") && sizes.includes("512x512 any") && sizes.includes("512x512 maskable"));
  for (const icon of manifest.icons) assert.ok(existsSync(join(root, icon.src)), icon.src);
  const html = readFileSync(join(root, "index.html"), "utf8");
  for (const [, href] of html.matchAll(/<link rel="(?:manifest|icon|apple-touch-icon)"[^>]*href="([^"]+)"/g)) assert.ok(existsSync(join(root, href)), href);
});

test("the service worker isn't sw.js, which forgetOldPreviews unregisters, and is laid out with the manifest", () => {
  assert.ok(existsSync(join(root, "app-sw.js")));
  assert.doesNotMatch("/app-sw.js", /\/sw\.js$/); // js/preview/host.js's test for the old preview worker
  const layout = readFileSync(join(root, "scripts", "layout.mjs"), "utf8");
  for (const name of ["manifest.webmanifest", "app-sw.js", "icons"]) assert.match(layout, new RegExp(`"${name.replace(".", "\\.")}"`));
});
