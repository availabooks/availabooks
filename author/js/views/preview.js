// The book's Preview tab: the newest writing, built and shown exactly as
// readers will see it, from the preview site (js/preview/). It picks the
// draft to show itself (the one saved most recently, else the book as it is
// on manuscript) unless the author chose another, builds it on arrival,
// and builds it again whenever that branch is saved, so an author who asks
// their AI for a change sees it here without doing anything. The check's
// problems are in plain words (js/check-words.js), each with a request to
// paste into the author's AI.

import { MANUSCRIPT_BRANCH } from "../github.js";
import { draftBranches } from "../book-status.js";
import { savedAgo, whoseWriting } from "../book-home.js";
import { draftBranchFor, draftOwner } from "../drafts.js";
import { fixRequest, plainReport, problemsHeading } from "../check-words.js";
import { loadBookSource } from "../book-source.js";
import { fetchTemplate, loadAudio, openPreviewTab, publishTarget, runBuild, showPreview } from "../preview/host.js";
import { stepList } from "../steps.js";
import { ghost, ghostLines } from "../skeleton.js";
import { aiLink, chosenAi } from "../ai.js";
import { loadDrafts } from "./book-home.js";
import { createPreviewEdit } from "./preview-edit.js";
import { createPreviewAi } from "./preview-ai.js";
import { createDraftPreviewCard } from "./draft-preview-card.js";
import { markBlocks } from "../edit-blocks.js";
import { previewOriginFor } from "../../preview-host/public/origins.js";

const PHONE_KEY = "author-tools.previewPhone";
// How often to look for new writing on the branch shown, while the Preview tab is in view.
const WATCH_MS = 10_000;

/**
 * @param {object} app
 * @param {() => any} app.gh
 * @param {(text: string, kind?: string) => void} app.log
 * @param {() => string | null} app.repo
 * @param {() => string | null} app.branch
 * @param {() => Promise<object[]>} [app.tools] - The tools an author can insert (the Tools tab's).
 * @param {() => boolean} app.branchChosen - The author chose the branch for this book (else Preview picks the newest draft).
 * @param {(branch: string, options?: { chosen?: boolean }) => boolean} app.useBranch
 * @param {() => boolean} app.isBusy
 * @param {(on: boolean) => void} app.busy
 * @param {(path: string, branch: string) => void} app.editChapter
 * @param {() => void} app.publish
 * @param {() => string | null} app.login - The signed-in GitHub account: whose draft is "yours".
 * @param {ReturnType<import("./drafts.js").createDraftFlow>} app.drafts - The author's draft, made and caught up to edit.
 * @param {() => ReturnType<import("../vault.js").createVault>} app.vault - The author's cloud, for draft previews.
 * @param {() => Promise<void>} app.allowWebsites - Connects the cloud again with the "websites" scope (from a click).
 * @param {() => string} app.hubUrl - The cloud's dashboard.
 */
export function createPreviewView(app) {
  const $ = (id) => document.getElementById(id);
  let built = null; // { repo, branch, sha, savedAt, texts } of the preview showing
  let newest = null; // { repo, name } of the newest draft, for the title
  let items = []; // the check's problems in plain words, for the preview showing
  let visible = false;
  let timer = null;
  let reopen = null; // the page the next build opens on (after an undo, the page the author was on)

  // ----- The header: what's showing, and choosing something else -----------

  function title(branch) {
    if (branch === MANUSCRIPT_BRANCH) return "Preview of the manuscript";
    if (draftOwner(branch)) return `Preview of ${app.drafts.named(branch)}`;
    if (newest?.repo === app.repo() && newest.name === branch) return "Preview of the new writing";
    return `Preview of ${branch}`;
  }

  // A draft preview: the branch on a website in the author's own cloud, for co-authors (js/draft-preview.js).
  const share = createDraftPreviewCard({
    gh: app.gh,
    vault: app.vault,
    log: app.log,
    repo: app.repo,
    branch: app.branch,
    named: (branch) => app.drafts.named(branch),
    allowWebsites: app.allowWebsites,
    hubUrl: app.hubUrl,
    isBusy: app.isBusy,
    busy: app.busy,
  });
  let shareKey = null;

  /** Works out the draft preview again when the branch, or what's built of it, changes. */
  function renderShare() {
    const now = `${app.repo()}|${app.branch()}|${built?.repo === app.repo() && built.branch === app.branch() ? built.sha : ""}`;
    if (now === shareKey) return;
    shareKey = now;
    share.refresh();
  }

  function renderHead() {
    renderShare();
    const branch = app.branch();
    $("preview-title").textContent = branch ? title(branch) : "Preview";
    const saved = built && built.repo === app.repo() && built.branch === branch && built.savedAt;
    $("preview-saved").textContent = saved ? `Exactly as readers will see it · saved ${savedAgo(built.savedAt)} · ` : "Exactly as readers will see it · ";
  }

  /** The branches to choose from: the book itself, then drafts, newest writing first. */
  async function renderPicker(repo, { fresh = false } = {}) {
    const select = $("preview-pick-select");
    let drafts;
    let branches;
    let merged;
    try {
      ({ drafts, branches, merged } = await loadDrafts(app.gh(), repo, { fresh }));
    } catch (err) {
      app.log(`Couldn't list ${repo}'s drafts: ${err.message}`, "err");
      return;
    }
    if (app.repo() !== repo) return;
    app.drafts.learn(repo, [...drafts, ...merged]);
    const ahead = new Map(drafts.filter((d) => d.aheadBy > 0).map((d) => [d.name, d]));
    const names = draftBranches(branches)
      .map((b) => b.name)
      .sort((a, b) => Date.parse(ahead.get(b)?.savedAt || 0) - Date.parse(ahead.get(a)?.savedAt || 0) || a.localeCompare(b));
    // Your draft first, then co-authors' drafts, then older branches.
    const mine = myDraft();
    const rank = (name) => (name === mine ? 0 : draftOwner(name) ? 1 : 2);
    names.sort((a, b) => rank(a) - rank(b));
    select.replaceChildren(new Option("The manuscript (the book as it is)", MANUSCRIPT_BRANCH));
    for (const name of names) {
      const draft = ahead.get(name);
      const label = draftOwner(name) ? app.drafts.label(name) : name;
      select.add(new Option(draft ? `${label}: new writing, saved ${savedAgo(draft.savedAt)}` : label, name));
    }
    select.value = app.branch() || MANUSCRIPT_BRANCH;
  }

  $("preview-other").addEventListener("click", () => {
    const open = $("preview-pick").hidden;
    $("preview-pick").hidden = !open;
    $("preview-other").setAttribute("aria-expanded", String(open));
    if (open) $("preview-pick-select").focus();
  });

  $("preview-pick-select").addEventListener("change", () => {
    const branch = $("preview-pick-select").value;
    if (!app.useBranch(branch)) {
      $("preview-pick-select").value = app.branch();
      return;
    }
    edit.set(false);
    renderMode();
    $("preview-pick").hidden = true;
    $("preview-other").setAttribute("aria-expanded", "false");
    refresh().catch((err) => app.log(`Couldn't preview ${branch}: ${err.message}`, "err"));
  });

  // ----- Phone view: the preview in a phone's frame, at a phone's width -----

  function setPhoneView(on) {
    $("preview-device").classList.toggle("phone", on);
    $("preview-phone").setAttribute("aria-pressed", String(on));
    localStorage.setItem(PHONE_KEY, on ? "1" : "");
    if (on) renderPhoneTime();
  }

  function renderPhoneTime() {
    $("phone-time").textContent = new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }).replace(/\s?[AP]M$/i, "");
  }

  $("preview-phone").addEventListener("click", () => setPhoneView($("preview-phone").getAttribute("aria-pressed") !== "true"));
  setPhoneView(localStorage.getItem(PHONE_KEY) === "1");

  // The preview opens in a tab of its own through the preview site, which gets its own copy of the build.
  $("preview-open").addEventListener("click", (event) => {
    event.preventDefault();
    if (!showingNow()) return;
    openPreviewTab().catch((err) => app.log(`Couldn't open the preview in a new tab: ${err.message}`, "err"));
  });

  $("preview-publish").addEventListener("click", () => app.publish());

  $("preview-build").addEventListener("click", () => {
    refresh({ force: true }).catch((err) => app.log(`Couldn't build the preview: ${err.message}`, "err"));
  });

  // ----- Read and Edit ------------------------------------------------------

  const edit = createPreviewEdit({
    gh: app.gh,
    log: app.log,
    frame: () => $("preview-frame"),
    previewOrigin: previewOriginFor(location),
    tools: app.tools,
    built: () => (showingNow() ? built : null),
    // A save of ours is what the preview shows (near enough): watching for new writing skips it.
    onCommit(sha, change) {
      if (!built) return;
      // What the preview knows of the chapter moves with the author's save, so that what the AI changes next is
      // told apart from what the author did. (If the AI saved in between, the chapter is left as built.)
      if (change && built.texts[change.path] === change.before) built.texts[change.path] = change.after;
      built.sha = sha;
    },
    /** Builds again in the background, from what's saved, and swaps the page in when it's ready (a tool just added). */
    rebuildInBackground,
    showNewWriting: () => refresh({ force: true }).catch((err) => app.log(`Couldn't show the new writing: ${err.message}`, "err")),
    /** Builds again from what's saved, and opens on the page the author was on. */
    rebuild(page) {
      reopen = page;
      return refresh({ force: true });
    },
  });

  // ----- Watching the AI work ------------------------------------------------

  const ai = createPreviewAi({
    aiPicture: (name) => app.aiPicture?.(name) || null,
    frame: () => $("preview-frame"),
    previewOrigin: previewOriginFor(location),
    built: () => (showingNow() ? built : null),
    refresh: () => refresh(),
    // The draft the AI is working on, when the author asks to see it.
    showBranch(branch) {
      if (!app.useBranch(branch)) return;
      renderHead();
      const repo = app.repo();
      if (repo) renderPicker(repo);
      refresh().catch((err) => app.log(`Couldn't preview ${branch}: ${err.message}`, "err"));
    },
    revert: (change) => edit.revert(change),
    log: app.log,
  });

  function renderMode() {
    const on = edit.on;
    $("preview-mode-read").setAttribute("aria-pressed", String(!on));
    $("preview-mode-edit").setAttribute("aria-pressed", String(on));
    $("preview-card").classList.toggle("editing", on);
    $("edit-card").hidden = !on && $("edit-start").hidden;
    const branch = app.branch();
    $("edit-where").textContent =
      on && branch ? `Changes save to ${app.drafts.named(branch)} as you type. Add it to the manuscript, then publish, for readers to see them.` : "";
  }

  /** The signed-in author's draft: draft-<login>; null when the login isn't known. */
  function myDraft() {
    try {
      return draftBranchFor(app.login());
    } catch {
      return null;
    }
  }

  async function setEditing(on) {
    if (on === edit.on) return;
    if (on && app.branch() !== myDraft()) {
      // The author writes only in their own draft: the manuscript changes when a draft is added to it.
      const branch = app.branch();
      $("edit-start").hidden = false;
      $("edit-start-text").textContent =
        branch === MANUSCRIPT_BRANCH
          ? "This is the manuscript, the book as readers have it. Your edits go to your draft, and you add your draft to the manuscript when it's ready."
          : `This is ${draftOwner(branch) ? app.drafts.named(branch) : branch}. Your edits go to your own draft, which shows here instead.`;
      $("edit-card").hidden = false;
      $("edit-start-go").focus();
      return;
    }
    edit.set(on);
    renderMode();
    if (on) {
      // The draft is caught up with the manuscript meanwhile (a few requests to GitHub, so Edit doesn't wait for
      // them), and what that brought in is shown by building the page again in the background. An edit saved
      // meanwhile is safe: the catching up is made on top of whatever the draft has by then.
      const repo = app.repo();
      app.drafts
        .prepare(repo)
        .then(({ caughtUp }) => {
          if (caughtUp && app.repo() === repo) return rebuildInBackground();
        })
        .catch((err) => app.log(`Couldn't get your draft of ${repo} ready: ${err.message}`, "err"));
    }
    if (!on && edit.edits) {
      // Back to Read: build what was saved, to show it exactly as readers will see it.
      await edit.settle();
      await refresh({ force: true });
    }
  }

  $("preview-mode-read").addEventListener("click", () => {
    $("edit-start").hidden = true;
    setEditing(false).catch((err) => app.log(`Couldn't go back to reading: ${err.message}`, "err"));
  });
  $("preview-mode-edit").addEventListener("click", () => {
    setEditing(true).catch((err) => app.log(`Couldn't start editing: ${err.message}`, "err"));
  });
  $("edit-start-cancel").addEventListener("click", () => {
    $("edit-start").hidden = true;
    renderMode();
  });

  $("edit-start-go").addEventListener("click", async () => {
    const repo = app.repo();
    const from = app.branch();
    const button = $("edit-start-go");
    button.disabled = true;
    button.textContent = "Starting…";
    try {
      const { branch: name, created } = await app.drafts.prepare(repo);
      if (app.repo() !== repo || !app.useBranch(name)) return;
      $("edit-start").hidden = true;
      // A draft just made from the manuscript has what the preview shows: it stays, with its sha. Otherwise the
      // draft has its own writing: build it first.
      if (built && created && from === MANUSCRIPT_BRANCH) built.branch = name;
      else await refresh({ force: true });
      edit.set(true);
      renderMode();
      renderHead();
      renderPicker(repo, { fresh: true });
    } catch (err) {
      app.log(`Couldn't start a draft to edit: ${err.message}`, "err");
      $("edit-start-text").textContent = `Couldn't start a draft: ${err.message}`;
    } finally {
      button.disabled = false;
      button.textContent = "Start editing";
    }
  });

  // ----- Your AI ------------------------------------------------------------

  function renderAi() {
    const where = aiLink(chosenAi(), app.repo() || "");
    $("preview-ai").href = where.href;
    $("preview-ai").textContent = where.text;
    $("edit-ai").href = where.href;
    $("edit-ai").textContent = where.text;
  }

  // ----- The check's problems ----------------------------------------------

  function showProblemsLoading() {
    const card = $("problems-card");
    card.setAttribute("aria-busy", "true");
    card.classList.remove("has-errors", "all-clear");
    $("problems-title").replaceChildren(ghost("ghost-heading"));
    $("problems-text").replaceChildren(ghostLines(2));
    $("problem-list").replaceChildren();
    $("problems-copy-all").hidden = true;
    $("problems-copied").textContent = "";
    $("check-box").hidden = true;
  }

  async function copy(text) {
    try {
      await navigator.clipboard.writeText(text);
      $("problems-copied").textContent = `Copied. Paste it into ${aiLink(chosenAi(), app.repo() || "").name}.`;
    } catch (err) {
      app.log(`Couldn't copy to the clipboard: ${err.message}`, "err");
      $("problems-copied").textContent = "Your browser didn't let this page copy. Select the words in Technical details and copy them yourself.";
    }
  }

  function linkButton(text, onClick) {
    const el = document.createElement("button");
    el.type = "button";
    el.className = "link-btn";
    el.textContent = text;
    el.addEventListener("click", onClick);
    return el;
  }

  function githubLine(source, item) {
    return `https://github.com/${source.repo}/blob/${source.commitSha}/${item.file}${item.line ? `#L${item.line}` : ""}`;
  }

  function renderProblems(source, report, config) {
    items = plainReport(report, config, Object.keys(source.files));
    const card = $("problems-card");
    card.removeAttribute("aria-busy");
    const heading = problemsHeading(items);
    $("problems-title").textContent = heading.title;
    $("problems-text").textContent = heading.text;
    card.classList.toggle("has-errors", items.some((i) => i.severity === "error"));
    card.classList.toggle("all-clear", !items.length);

    const where = { repo: source.repo, branch: source.branch };
    $("problem-list").replaceChildren(
      ...items.map((item) => {
        const li = document.createElement("li");
        li.className = `problem ${item.severity}`;
        const name = document.createElement("strong");
        name.textContent = item.title;
        const text = document.createElement("p");
        text.textContent = item.text;
        const actions = document.createElement("div");
        actions.className = "problem-actions";
        if (item.chapter) {
          actions.append(linkButton("Show me", () => app.editChapter(item.file, source.branch)));
        } else {
          const show = document.createElement("a");
          show.href = githubLine(source, item);
          show.target = "_blank";
          show.rel = "noopener";
          show.textContent = "Show me ↗";
          actions.append(show);
        }
        actions.append(linkButton("Copy a fix request for your AI", () => copy(fixRequest([item], where))));
        li.append(name, text, actions);
        return li;
      }),
    );
    $("problems-copy-all").hidden = items.length < 2;

    // The check's own words, each linked to its line, for whoever wants them.
    $("check-list").replaceChildren(
      ...items.map((item) => {
        const li = document.createElement("li");
        li.className = item.severity;
        const at = document.createElement("a");
        at.target = "_blank";
        at.rel = "noopener";
        at.href = githubLine(source, item);
        at.textContent = `${item.file}${item.line ? `:${item.line}` : ""}`;
        li.append(at, ` ${item.problem.message}`);
        return li;
      }),
    );
    $("check-box").hidden = !items.length;
  }

  $("problems-copy-all").addEventListener("click", () => {
    if (built) copy(fixRequest(items, { repo: built.repo, branch: built.branch }));
  });

  // ----- Building -----------------------------------------------------------

  /** Whether the preview showing is of the book and branch chosen now. */
  function showingNow() {
    return Boolean(built && built.repo === app.repo() && built.branch === app.branch());
  }

  /** Building: a page's shape where the preview will be. Done: the preview, or nothing when there isn't one. */
  function setBuilding(on) {
    const card = $("preview-card");
    card.classList.toggle("building", on);
    card.setAttribute("aria-busy", String(on));
    card.hidden = !on && !showingNow();
    $("preview-publish").disabled = on || !showingNow();
  }

  /**
   * Builds and shows the branch. Returns what the check found (for the AI assistant, which asks for builds through
   * js/assistant-channel.js); with rethrow, a failure is thrown after it's shown, instead of only shown.
   *
   * With `quiet`, and a preview of this branch already showing, that preview stays as it is while the new one is built,
   * and is replaced when it's ready: the build is the AI's doing (it saved new writing, or asked for the preview), not
   * something the author asked for, so nothing is wiped. The AI card says "Building the preview…" meanwhile.
   * @returns {Promise<{ repo, branch, commit, report, buildError, chapterCount?, missingClips? } | undefined>}
   */
  async function build({ rethrow = false, quiet = false, own = false, settle = false, local = null } = {}) {
    const repo = app.repo();
    const branch = app.branch();
    if (!repo || !branch || app.isBusy()) return;
    const quietly = quiet && showingNow();
    // Quietly, the steps aren't shown unless the build goes wrong.
    const steps = quietly
      ? {
          progress() {},
          done() {},
          fail(text) {
            const shown = stepList($("preview-steps"));
            shown.progress("Updating the preview with your AI's changes");
            shown.fail(text);
          },
        }
      : stepList($("preview-steps"));
    const { progress } = steps;
    if (!quietly) {
      $("preview-status").textContent = "";
      renderHead();
      setBuilding(true);
      showProblemsLoading();
    } else if (!own) ai.building(true);
    app.busy(true);
    const started = performance.now();
    try {
      // From what's already here, when the author's own change is being saved at the same time: the chapters the
      // preview was built from, with that change in, so the build doesn't wait for the save.
      const have = local && built && built.source && built.repo === repo && built.branch === branch ? built : null;
      const source = have
        ? { ...have.source, texts: { ...have.source.texts, [local.path]: local.text }, commitSha: have.sha }
        : await loadBookSource(app.gh(), repo, branch, { progress });
      const config = JSON.parse(source.texts["config.json"]);
      const where = await publishTarget(repo, config);
      progress("Loading the page template and narration…");
      const [template, narration] = await Promise.all([fetchTemplate(config), loadAudio(app.gh(), repo)]);
      progress("Building and checking the book…");
      // Chapters are built with each block marked, for editing in the preview (js/edit-blocks.js).
      const buildTexts = {};
      for (const [path, text] of Object.entries(source.texts)) {
        if (/^chapters\/[^/]+\.md$/i.test(path)) buildTexts[path] = markBlocks(path, text);
      }
      // Previews always serve narration themselves, from the audio branch.
      const result = await runBuild(
        { source, template, slug: where.slug, target: "pages", clips: narration.clips, buildTexts },
        (text) => progress(text, { detail: true }),
      );
      const outcome = { repo, branch, commit: source.commitSha, report: result.report, buildError: result.buildError || null };
      if (app.repo() !== repo) return outcome;
      renderProblems(source, result.report, config);
      if (result.buildError) {
        steps.fail(`The book didn't build: ${result.buildError}`);
        $("preview-status").textContent = "The book didn't build, so there's nothing to show. Ask your AI to fix what's listed here.";
        app.log(`Preview of ${branch} failed: ${result.buildError}`, "err");
        return outcome;
      }
      outcome.chapterCount = result.site.chapterCount;
      outcome.missingClips = config.audioEnabled ? result.site.missingClips.length : 0;
      // The author's own rebuild (a tool they added): the page isn't swapped from under their typing, and isn't
      // swapped for a build that's out of date: if the author saved again meanwhile (deleted the tool they just
      // added, say), what was built would bring it back, so the build is dropped and made again.
      if (settle) {
        await idle();
        if (have) {
          // Shown only once the change is saved (the preview's record of the chapter is then what was built).
          if (!built || built.texts[local.path] !== local.text) return { stale: true };
          source.commitSha = built.sha;
        }
        const head = await app.gh().headSha(repo, branch);
        if (head && head !== source.commitSha) return { stale: true };
      }
      progress("Showing the preview…");
      const open = reopen;
      reopen = null;
      const url = await showPreview({ iframe: $("preview-frame"), gh: app.gh(), source, site: result.site, audio: narration, open });
      if (app.repo() !== repo) return outcome;
      built = { repo, branch, sha: source.commitSha, savedAt: source.savedAt, texts: source.texts, source };
      edit.reset();
      ai.ready(/#p=([\w-]+)/.exec(url)?.[1]);
      $("preview-open").href = url;
      renderPhoneTime();
      renderHead();
      steps.done();
      $("preview-steps").hidden = true;
      const seconds = ((performance.now() - started) / 1000).toFixed(1);
      const missing = result.site.missingClips.length;
      $("preview-status").textContent =
        `Built ${result.site.chapterCount} chapter page(s) in ${seconds}s, from what was saved ${savedAgo(source.savedAt) || "last"}.` +
        (missing && config.audioEnabled ? ` ${missing} narration clip(s) aren't recorded yet.` : "");
      app.log(`Previewed ${repo} ${branch} (${source.commitSha.slice(0, 7)}).`, "ok");
      return outcome;
    } catch (err) {
      steps.fail(err.message);
      $("problems-card").removeAttribute("aria-busy");
      $("problems-title").textContent = "Couldn't check the book";
      $("problems-text").textContent = err.message;
      app.log(`Preview failed: ${err.message}`, "err");
      if (rethrow) throw err;
    } finally {
      app.busy(false);
      if (quietly) {
        if (!own) ai.building(false);
      } else if (app.repo() === repo) setBuilding(false);
    }
  }

  /**
   * Builds and checks a branch without showing it: a build the AI assistant asked for, of a branch other than the one
   * open. Only the log says so.
   * @returns {Promise<{ repo, branch, commit, report, buildError, chapterCount?, missingClips? }>}
   */
  async function checkQuietly(repo, branch) {
    app.busy(true);
    try {
      const source = await loadBookSource(app.gh(), repo, branch, { progress: () => {} });
      const config = JSON.parse(source.texts["config.json"]);
      const where = await publishTarget(repo, config);
      const [template, narration] = await Promise.all([fetchTemplate(config), loadAudio(app.gh(), repo)]);
      const result = await runBuild({ source, template, slug: where.slug, target: "pages", clips: narration.clips }, () => {});
      const outcome = { repo, branch, commit: source.commitSha, report: result.report, buildError: result.buildError || null };
      if (result.buildError) {
        app.log(`Preview of ${branch} failed: ${result.buildError}`, "err");
        return outcome;
      }
      outcome.chapterCount = result.site.chapterCount;
      outcome.missingClips = config.audioEnabled ? result.site.missingClips.length : 0;
      app.log(`Built and checked ${repo} ${branch} (${source.commitSha.slice(0, 7)}) for your AI assistant.`, "ok");
      return outcome;
    } catch (err) {
      app.log(`Preview failed: ${err.message}`, "err");
      throw err;
    } finally {
      app.busy(false);
    }
  }

  /** Resolves when the author isn't typing or saving, or after a while anyway. */
  async function idle(limitMs = 20_000) {
    const until = Date.now() + limitMs;
    while ((ai.typing || edit.busy() || edit.conflicted) && Date.now() < until) await new Promise((r) => setTimeout(r, 300));
  }

  let background = null;
  let backgroundAgain = false;

  /**
   * Builds the branch again without wiping the preview: it stays as it is, editable, while the build runs, and is
   * replaced when it's ready (and the author has stopped typing). Asked again meanwhile, it builds once more after.
   */
  function rebuildInBackground({ local = null } = {}) {
    if (!showingNow()) return Promise.resolve();
    if (background) {
      backgroundAgain = true;
      return background;
    }
    background = (async () => {
      try {
        let now = local;
        for (let round = 0; round < 5; round++) {
          backgroundAgain = false;
          if (!now) await idle();
          reopen = edit.keepPlace();
          const result = await build({ quiet: true, own: true, settle: true, local: now });
          now = null;
          if (result?.stale) backgroundAgain = true;
          if (!backgroundAgain) break;
        }
      } finally {
        background = null;
      }
    })();
    return background;
  }

  /** Builds the branch unless the preview already shows what's saved on it (or force). */
  async function refresh({ force = false } = {}) {
    const repo = app.repo();
    const branch = app.branch();
    if (!repo || !branch || app.isBusy()) return;
    renderHead();
    if (!force && built?.repo === repo && built.branch === branch) {
      const sha = await app.gh().headSha(repo, branch);
      if (app.repo() !== repo || app.branch() !== branch) return;
      if (sha === built.sha) return;
      // The page isn't swapped from under the author while they're typing or a save is out: it waits for them to stop.
      if (ai.typing || edit.busy() || edit.conflicted) {
        ai.defer();
        if (edit.on) edit.noteNewWriting();
        return;
      }
      $("preview-status").textContent = "There's new writing: updating the preview…";
      const was = built.texts;
      // The page shows again where the author was, scrolled as it was.
      reopen = edit.keepPlace();
      await build({ quiet: true });
      // What changed since the preview was built came from the AI (the author's own saves are already in it).
      if (built && built.repo === repo && built.branch === branch && built.texts !== was) ai.wrote(was, built.texts);
      // When each draft was saved has changed too.
      if (app.repo() === repo) await renderPicker(repo, { fresh: true });
      return;
    }
    await build();
  }

  // ----- Watching for new writing ------------------------------------------

  function watch() {
    clearInterval(timer);
    timer = setInterval(() => {
      if (!visible || document.visibilityState !== "visible" || !built || app.isBusy()) return;
      refresh().catch((err) => console.warn(`Couldn't look for new writing on ${app.branch()}:`, err));
    }, WATCH_MS);
  }

  document.addEventListener("visibilitychange", () => {
    if (visible && document.visibilityState === "visible" && built) {
      refresh().catch((err) => console.warn(`Couldn't look for new writing on ${app.branch()}:`, err));
    }
  });

  // ----- Showing ------------------------------------------------------------

  return {
    /** Opens the draft preview card for the branch being previewed (from the overview). */
    openShare() {
      share.open();
    },
    /** The Preview tab is showing: pick what to preview, and build it unless it's already showing. */
    async show() {
      visible = true;
      watch();
      renderAi();
      const repo = app.repo();
      if (!repo) return;
      renderHead();
      if (!built || built.repo !== repo) {
        setBuilding(true);
        showProblemsLoading();
      }
      try {
        const { drafts } = await loadDrafts(app.gh(), repo);
        // The author may have moved on meanwhile: pick a branch only for a preview that's showing.
        if (app.repo() !== repo || !visible) return;
        // The author's own draft when it has new writing, else an older branch with some; co-authors' drafts are
        // a choice in the list.
        app.drafts.learn(repo, drafts);
        const writing = whoseWriting(drafts, app.login());
        const draft = writing.own || writing.older;
        newest = draft ? { repo, name: draft.name } : null;
        if (!app.branchChosen()) app.useBranch(draft ? draft.name : MANUSCRIPT_BRANCH, { chosen: false });
      } catch (err) {
        app.log(`Couldn't find ${repo}'s newest draft, so this previews ${app.branch()}: ${err.message}`, "err");
      }
      if (app.repo() !== repo || !visible) return;
      renderPicker(repo);
      await refresh();
      if (app.repo() === repo && !app.isBusy()) setBuilding(false);
    },

    /** Edits still saving. */
    isDirty: () => edit.busy(),

    /** Builds the open book and branch now and shows it, and says what the check found (for the AI assistant). */
    buildNow: () => build({ rethrow: true, quiet: true }),

    /**
     * What the author sees in the preview, for the AI's current_view: the book and branch it was built from, whether Edit
     * is on, and the page's paragraphs on screen and selected words. Null when no preview is showing.
     */
    async describe() {
      if (!visible || !built) return null;
      return { branch: built.branch, editing: edit.on, ...(await ai.view()) };
    },

    /** Builds and checks another book or branch without showing it. */
    checkQuietly,

    /** The chapter in view, for the prompt that connects an AI (see js/views/preview-ai.js). */
    chapterShown: () => ai.chapterShown(),
    /** The book and draft the preview has built, or null. */
    built: () => built,

    /** The author left the Preview tab: stop watching for new writing. */
    hide() {
      visible = false;
      clearInterval(timer);
    },

    /** Another book is opening. */
    clear() {
      ai.clear();
      built = null;
      newest = null;
      items = [];
      edit.set(false);
      edit.reset();
      $("edit-start").hidden = true;
      renderMode();
      $("preview-steps").replaceChildren();
      $("preview-steps").hidden = true;
      $("preview-status").textContent = "";
      $("preview-pick").hidden = true;
      $("preview-other").setAttribute("aria-expanded", "false");
      $("preview-pick-select").replaceChildren();
      setBuilding(true);
      showProblemsLoading();
      renderHead();
    },
  };
}
