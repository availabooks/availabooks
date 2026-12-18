// The Edit and Preview tab's draft preview card (js/draft-preview.js): share the draft being previewed on a
// website in the author's own cloud, so co-authors can read it before it's added to the manuscript; see
// whether the shared copy is behind the draft; update it; stop sharing.
//
// The live preview beside it stays the author's own (preview.availabooks.org): nothing goes to the cloud until
// the author presses Share.

import { MANUSCRIPT_BRANCH } from "../github.js";
import { savedAgo } from "../book-home.js";
import { draftPreviewState, shareDraftPreview, stopDraftPreview } from "../draft-preview.js";
import { stepList } from "../steps.js";

const BLOCKED = {
  update: "Your cloud needs an update before it can put a draft preview online. Update it from its dashboard, then come back.",
  hosting: "Your cloud can't put websites online yet. Turn on app hosting in its dashboard (Developers tab), then come back.",
  unsupported: "Your cloud is one useMyCloud runs for you, and those can't put websites online yet, so a draft preview can't go there.",
};

/**
 * @param {object} app
 * @param {() => any} app.gh
 * @param {() => ReturnType<import("../vault.js").createVault>} app.vault
 * @param {(text: string, kind?: string) => void} app.log
 * @param {() => string | null} app.repo
 * @param {() => string | null} app.branch
 * @param {(branch: string) => string} app.named - The branch in the site's words ("your draft", "bob's draft").
 * @param {() => Promise<void>} app.allowWebsites - Connects the cloud again with the "websites" scope (from a click).
 * @param {() => string} app.hubUrl
 * @param {() => boolean} app.isBusy
 * @param {(on: boolean) => void} app.busy
 * @param {typeof shareDraftPreview} [app.shareDraftPreview] - for tests
 */
export function createDraftPreviewCard(app) {
  const $ = (id) => document.getElementById(id);
  let shownFor = null; // "repo|branch" the card was last worked out for
  let record = null; // the branch's draft preview, or null
  let standing = { state: "none" };
  let support = null; // { state } from vault.websiteSupport(), per connection
  let supportFor = null;
  let opened = null; // "repo|branch" the author asked to share: show the card there even with nothing shared yet
  let sharing = false;
  let generation = 0;

  const key = () => `${app.repo()}|${app.branch()}`;
  const offered = () => {
    const branch = app.branch();
    return Boolean(app.repo() && branch && branch !== MANUSCRIPT_BRANCH && app.vault().connected);
  };

  async function websiteSupport() {
    const vault = app.vault();
    const hub = vault.hubName;
    if (support && supportFor === hub) return support;
    support = await vault.websiteSupport().catch(() => ({ state: "unknown" }));
    supportFor = hub;
    return support;
  }

  /** Works out where the branch's draft preview stands. Call it when the branch or what's saved on it changes. */
  async function refresh() {
    const mine = ++generation;
    if (!offered()) {
      shownFor = key();
      record = null;
      draw();
      return;
    }
    const repo = app.repo();
    const branch = app.branch();
    if (shownFor !== key()) {
      record = null;
      standing = { state: "none" };
      $("share-note").textContent = "";
      $("share-steps").hidden = true;
      draw();
    }
    shownFor = key();
    const vault = app.vault();
    const [saved] = await Promise.all([
      vault.loadDraftPreview(repo, branch).catch((err) => {
        app.log(`Couldn't read ${repo}'s draft preview from your cloud: ${err.message}`, "err");
        return null;
      }),
      websiteSupport(),
    ]);
    let next = { state: "none" };
    if (saved) {
      const gh = app.gh();
      const [head, manuscript] = await Promise.all([gh.headSha(repo, branch).catch(() => null), gh.headSha(repo, MANUSCRIPT_BRANCH).catch(() => null)]);
      // The draft and the manuscript being the same commit means the draft was added (addToManuscript moves the
      // manuscript to the draft's head).
      next = draftPreviewState(saved, { head, inManuscript: Boolean(head && manuscript && head === manuscript) });
    }
    if (mine !== generation || shownFor !== key()) return;
    record = saved;
    standing = next;
    draw();
  }

  function draw() {
    const show = offered();
    const button = $("preview-share");
    button.hidden = !show;
    button.disabled = sharing;
    button.textContent = record ? (standing.state === "behind" ? "Update the draft preview" : "Draft preview shared") : "Share a draft preview";
    const card = $("share-card");
    card.hidden = !show || (!record && opened !== key() && !sharing);
    if (card.hidden) return;

    const label = app.named(app.branch());
    const go = $("share-go");
    const blocked = support && BLOCKED[support.state];
    $("share-dashboard").hidden = !(blocked && support.state !== "unsupported" && app.hubUrl());
    if (blocked) $("share-dashboard").href = app.hubUrl();
    $("share-link").hidden = !record;
    $("share-copy").hidden = !record;
    $("share-stop").hidden = !record || sharing;
    if (record) {
      $("share-url").href = record.url;
      $("share-url").textContent = record.url.replace(/^https:\/\//, "").replace(/\/$/, "");
    }

    let text;
    let action = null;
    if (support?.state === "allow") {
      text = "A draft preview goes on a website in your own cloud. First let Author Tools put websites there (you do this once).";
      action = "Let Author Tools publish to your cloud";
    } else if (blocked) {
      text = blocked;
    } else if (!record) {
      text =
        `Put ${label} online at its own address in your cloud, so your co-authors can read it before it goes into the manuscript. ` +
        "Only people you send the link to will know where it is. It has the writing and pictures, without narration. Your live preview here stays yours alone.";
      action = "Share a draft preview";
    } else if (standing.state === "added") {
      text =
        `${capital(label)} is in the manuscript now, so this draft preview shows writing that's no longer only in the draft. ` +
        "Stop sharing it when your co-authors are done with it.";
    } else if (standing.state === "behind") {
      text = `${capital(label)} has new saves since you shared it ${savedAgo(record.sharedAt)}. The link still shows the earlier version until you update it.`;
      action = "Update the draft preview";
    } else {
      text =
        `Anyone with this link can read ${label} as it was saved ${savedAgo(record.savedAt || record.sharedAt) || "when you shared it"}. ` +
        "Send it to your co-authors so they can read it before it goes into the manuscript. It's on your own cloud.";
    }
    $("share-text").textContent = text;
    go.hidden = !action || sharing;
    if (action) go.textContent = action;
    go.disabled = sharing || app.isBusy();
  }

  const capital = (text) => text.charAt(0).toUpperCase() + text.slice(1);

  /** From a click: lets Author Tools publish to the cloud, or shares the branch. */
  function press() {
    if (!offered() || sharing) return;
    if (support?.state === "allow") return allow();
    if (record && standing.state !== "behind") {
      // Already shared and current: the header button just brings the card into view.
      $("share-card").scrollIntoView({ block: "nearest", behavior: "smooth" });
      return;
    }
    return share();
  }

  async function allow() {
    $("share-note").textContent = "";
    try {
      await app.allowWebsites(); // the hub's window opens from this click
      support = null;
      app.log("Your cloud now lets Author Tools put websites there.", "ok");
    } catch (err) {
      app.log(`Your cloud didn't let Author Tools publish: ${err.message}`, "err");
      $("share-note").textContent = err.message;
    }
    opened = key();
    await refresh();
  }

  async function share() {
    const repo = app.repo();
    const branch = app.branch();
    const label = app.named(branch);
    opened = key();
    if (support && BLOCKED[support.state]) return draw();
    sharing = true;
    $("share-note").textContent = "";
    $("share-steps").hidden = false;
    const steps = stepList($("share-steps"));
    draw();
    app.busy(true);
    try {
      const result = await (app.shareDraftPreview || shareDraftPreview)({ gh: app.gh(), vault: app.vault(), repo, branch, progress: steps.progress });
      steps.done();
      $("share-steps").hidden = true;
      app.log(`Shared a draft preview of ${label}: ${result.url}`, "ok");
      if (result.missing.length) {
        $("share-note").textContent = `${result.missing.length} picture(s) weren't found, so the draft preview is without them: ${result.missing.slice(0, 3).join(", ")}${result.missing.length > 3 ? "…" : ""}`;
      }
    } catch (err) {
      steps.fail(err.message);
      app.log(`Couldn't share a draft preview of ${label}: ${err.message}`, "err");
      if (err.cloud === "scope_required") support = { state: "allow" };
    } finally {
      sharing = false;
      app.busy(false);
    }
    if (app.repo() === repo && app.branch() === branch) await refresh();
  }

  async function stop() {
    const repo = app.repo();
    const branch = app.branch();
    if (!record || !confirm(`Stop sharing ${app.named(branch)}? The link will stop working for everyone you sent it to.`)) return;
    app.busy(true);
    try {
      await stopDraftPreview({ vault: app.vault(), repo, branch });
      app.log(`Stopped sharing the draft preview of ${app.named(branch)}.`, "ok");
      $("share-note").textContent = "The link doesn't work any more.";
    } catch (err) {
      app.log(`Couldn't stop sharing the draft preview: ${err.message}`, "err");
      $("share-note").textContent = err.message;
    } finally {
      app.busy(false);
    }
    await refresh();
  }

  async function copyLink() {
    if (!record) return;
    try {
      await navigator.clipboard.writeText(record.url);
      $("share-note").textContent = "Copied the link.";
    } catch (err) {
      app.log(`Couldn't copy to the clipboard: ${err.message}`, "err");
      $("share-note").textContent = "Your browser didn't let this page copy. Select the link above and copy it.";
    }
  }

  $("preview-share").addEventListener("click", () => press());
  $("share-go").addEventListener("click", () => press());
  $("share-stop").addEventListener("click", () => stop());
  $("share-copy").addEventListener("click", () => copyLink());

  return {
    /** Shows the card for the branch being previewed, ready to share (the overview's Share a draft preview). */
    open() {
      opened = key();
      draw();
      $("share-card").scrollIntoView({ block: "nearest" });
      $("share-go").focus({ preventScroll: true });
    },
    refresh: () => refresh().catch((err) => app.log(`Couldn't check the draft preview: ${err.message}`, "err")),
    /** The branch's draft preview as last read, for linking it elsewhere (a review's pull request). */
    get record() {
      return record;
    },
  };
}
