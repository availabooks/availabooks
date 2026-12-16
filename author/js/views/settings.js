// Settings (#/book/<owner>/<repo>/settings): the book in brief (with Book
// details a click away), its AI, and Advanced, closed until opened, for people
// who know GitHub.
//
// Your AI says whether the book carries the current house style (the AI
// instructions Author Tools installs) and, when it doesn't, updates it in one
// click; it never commits by itself. "Anything your AI should always remember"
// is the "Always remember" section of AGENTS.md on manuscript, saved as the
// author types.

import { readDetails, rememberText, withRemember } from "../book-details.js";
import { installedVersion, instructionsChanges, PAGES_WORKFLOW, workflowState } from "../instructions.js";
import { MANUSCRIPT_BRANCH } from "../github.js";
import { ghost, ghostLines } from "../skeleton.js";

const TYPING_PAUSE = 1200;
// Publish shows its separate merge, stage and publish steps open (Advanced).
export const SEPARATE_STEPS_KEY = "author-tools.separateSteps";

const $ = (id) => document.getElementById(id);

/** "a few seconds ago", "3 minutes ago", "2 hours ago": how long ago something was saved. */
export function savedAgo(time, now = Date.now()) {
  const minutes = Math.floor((now - time) / 60_000);
  if (minutes < 1) return "a few seconds ago";
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? "" : "s"} ago`;
  const hours = Math.floor(minutes / 60);
  return `${hours} hour${hours === 1 ? "" : "s"} ago`;
}

/**
 * @param {{
 *   gh: () => ReturnType<import("../github.js").createGitHub>,
 *   log: (text: string, kind?: string) => void,
 *   repo: () => string | null,
 *   target: () => ({ target: string, url: string } | null),
 *   bundle: () => Promise<object>,
 *   isBusy: () => boolean,
 *   busy: (on: boolean) => void,
 *   onInstructions: () => void,
 * }} app
 */
export function createSettings(app) {
  const s = {
    repo: null,
    loads: 0,
    remember: { saved: null, timer: null, saving: null, again: false, savedAt: null, error: "" },
    title: "",
  };

  async function load() {
    const repo = app.repo();
    const mine = ++s.loads;
    s.repo = repo;
    Object.assign(s.remember, { saved: null, savedAt: null, error: "" });
    renderLoading();
    $("adv-repo").textContent = repo;
    $("adv-repo").href = `https://github.com/${repo}`;
    $("adv-runs").href = `https://github.com/${repo}/actions/workflows/${PAGES_WORKFLOW}`;
    const [about, ai] = await Promise.allSettled([loadAbout(repo, mine), loadAi(repo, mine)]);
    for (const [what, result] of [["the book's details", about], ["its AI instructions", ai]]) {
      if (result.status === "rejected") app.log(`Couldn't load ${what} for ${repo}: ${result.reason.message}`, "err");
    }
  }

  function renderLoading() {
    $("about-card").setAttribute("aria-busy", "true");
    $("about-list").replaceChildren(...[0, 1, 2].flatMap(() => [ghost("ghost-line", { width: "5rem" }), ghost("ghost-line", { width: "70%" })]));
    $("ai-settings").setAttribute("aria-busy", "true");
    $("house-style").replaceChildren(ghostLines(2));
    $("house-update").hidden = true;
    $("house-result").textContent = "";
    $("remember").value = "";
    $("remember").disabled = true;
    $("remember-status").textContent = "";
    $("instr-status").replaceChildren(ghost("ghost-line", { width: "8rem" }));
    $("instr-files").replaceChildren();
    $("instr-files").hidden = true;
    $("instr-files-toggle").hidden = true;
    $("instr-files-toggle").setAttribute("aria-expanded", "false");
  }

  // ----- About the book ----------------------------------------------------------

  async function loadAbout(repo, mine) {
    let found;
    try {
      found = await app.gh().fileAt(repo, "config.json", MANUSCRIPT_BRANCH);
    } catch (err) {
      if (mine === s.loads) aboutRows([["Couldn't load", err.message]]);
      throw err;
    }
    if (mine !== s.loads) return;
    let details = null;
    try {
      details = found ? readDetails(JSON.parse(found.text)) : null;
    } catch (err) {
      aboutRows([["config.json", `isn't valid JSON (${err.message}). Fix it under Advanced, below.`]]);
      return;
    }
    if (!details) {
      aboutRows([["config.json", `This book has none on ${MANUSCRIPT_BRANCH}.`]]);
      return;
    }
    s.title = details.title;
    showAbout(details);
  }

  /** The About card, from the book's details (also after Book details saves). */
  function showAbout(details) {
    const where = app.target();
    const address = where?.target === "availabooks" ? `availabooks.org/${details.appSlug}` : (where?.url || "").replace(/^https:\/\//, "");
    aboutRows([
      ["Title", details.title || "Untitled"],
      ["By", details.authors.join(", ") || "No author yet"],
      ...(details.subject ? [["Subject", details.subject]] : []),
      ["Chapters", details.chapters.length ? `${details.chapters.length}` : "None yet"],
      ["Web address", address],
    ]);
  }

  function aboutRows(rows) {
    $("about-card").setAttribute("aria-busy", "false");
    $("about-list").replaceChildren(
      ...rows.flatMap(([term, value]) => {
        const dt = document.createElement("dt");
        dt.textContent = term;
        const dd = document.createElement("dd");
        dd.textContent = value;
        return [dt, dd];
      }),
    );
  }

  // ----- Your AI: the house style --------------------------------------------------

  async function loadAi(repo, mine) {
    const [bundle, { files, commitSha }] = await Promise.all([app.bundle(), app.gh().branchFiles(repo, MANUSCRIPT_BRANCH)]);
    if (mine !== s.loads) return;
    if (!commitSha) {
      house("warn", `This book has no ${MANUSCRIPT_BRANCH} branch yet, so there's nowhere to keep its house style or your notes.`);
      $("instr-status").textContent = `No ${MANUSCRIPT_BRANCH} branch.`;
      $("ai-settings").setAttribute("aria-busy", "false");
      return;
    }
    const readText = (path) => app.gh().blobText(repo, files[path].sha);
    const [version, changes, workflow, agents] = await Promise.all([
      installedVersion(files, readText),
      instructionsChanges(bundle, files, readText),
      workflowState(bundle, PAGES_WORKFLOW, files, readText),
      files["AGENTS.md"] ? readText("AGENTS.md") : null,
    ]);
    if (mine !== s.loads) return;
    $("ai-settings").setAttribute("aria-busy", "false");
    if (!changes) {
      house("ok", "✓ Your book carries the latest Availabooks house style, which any AI follows. We keep it up to date for you.");
    } else if (version) {
      house("warn", "A newer Availabooks house style is ready for your book. Update it so your AI follows the newest rules.");
      showUpdate("Update");
    } else {
      house("warn", "Your book doesn't carry the Availabooks house style yet, so your AI doesn't know how to write it. Add it in one click.");
      showUpdate("Add the house style");
    }

    // Advanced: the files themselves.
    $("instr-status").textContent = !changes
      ? `Up to date (version ${bundle.version}) · `
      : version
        ? `Version ${version} installed; the newest is ${bundle.version} · `
        : "Not installed · ";
    if (workflow === "custom") $("instr-status").textContent += `.github/workflows/${PAGES_WORKFLOW} wasn't made by Author Tools, so Author Tools leaves it alone · `;
    const list = $("instr-files");
    list.replaceChildren();
    const lines = changes
      ? [
          ...Object.keys(changes.putText).map((path) => [path, files[path] ? "changes" : "new"]),
          ...changes.remove.map((path) => [path, "removed"]),
        ]
      : Object.keys(files)
          .filter((path) => path.startsWith(".claude/skills/availabooks/") || path === "AGENTS.md" || path.startsWith(".github/workflows/"))
          .map((path) => [path, ""]);
    for (const [path, what] of lines) {
      const li = document.createElement("li");
      const code = document.createElement("code");
      code.textContent = path;
      li.append(code, what ? ` (${what})` : "");
      list.append(li);
    }
    $("instr-files-toggle").hidden = !lines.length;
    $("instr-files-toggle").textContent = changes ? "see what Update changes" : "see files";

    // What to always remember.
    s.remember.saved = rememberText(agents);
    $("remember").value = s.remember.saved;
    $("remember").disabled = false;
    renderRemember();
  }

  function house(kind, text) {
    const box = $("house-style");
    box.className = `house-style ${kind}`;
    box.textContent = text;
    $("house-update").hidden = true;
  }

  function showUpdate(label) {
    const button = $("house-update");
    button.textContent = label;
    button.hidden = false;
    button.disabled = app.isBusy();
  }

  /** Adds or updates the house style on manuscript: one commit, only when the author clicks. */
  async function updateHouseStyle() {
    if (app.isBusy()) throw new Error("Something else is running for this book. Try again when it's done.");
    const repo = s.repo || app.repo();
    app.busy(true);
    $("house-result").textContent = "Updating…";
    try {
      const bundle = await app.bundle();
      const result = await app.gh().commitToBranch(repo, MANUSCRIPT_BRANCH, ({ files, readText }) => instructionsChanges(bundle, files, readText));
      if (s.repo !== repo) return;
      $("house-result").textContent = result
        ? "Done. New AI sessions follow it; one that's already open picks it up when it next starts from the book."
        : "It was already up to date.";
      app.log(`Updated the AI instructions in ${repo}${result ? ` (${result.commitSha.slice(0, 7)})` : ""}.`, "ok");
      app.onInstructions();
      if (s.repo === repo) await loadAi(repo, s.loads);
    } catch (err) {
      $("house-result").textContent = `Couldn't update it: ${err.message}`;
      app.log(`Couldn't update the AI instructions in ${repo}: ${err.message}`, "err");
      throw err;
    } finally {
      app.busy(false);
    }
  }

  // ----- Your AI: always remember ---------------------------------------------------

  function rememberDirty() {
    return s.remember.saved !== null && $("remember").value.trim() !== s.remember.saved.trim();
  }

  function saveRememberSoon(wait) {
    clearTimeout(s.remember.timer);
    s.remember.timer = setTimeout(() => {
      s.remember.timer = null;
      saveRemember();
    }, wait);
    renderRemember();
  }

  async function saveRemember() {
    const r = s.remember;
    clearTimeout(r.timer);
    r.timer = null;
    if (r.saving) {
      r.again = true;
      return r.saving;
    }
    if (!rememberDirty()) return renderRemember();
    const repo = s.repo;
    const text = $("remember").value;
    r.error = "";
    r.saving = (async () => {
      renderRemember();
      try {
        const result = await app.gh().commitToBranch(repo, MANUSCRIPT_BRANCH, async ({ readText }) => {
          const now = await readText("AGENTS.md");
          const out = withRemember(now, text, s.title || repo.split("/")[1]);
          return out === now ? null : { message: "What your AI should always remember about this book (Author Tools)", putText: { "AGENTS.md": out } };
        });
        if (s.repo !== repo) return;
        r.saved = text;
        r.savedAt = Date.now();
        app.log(`Saved what the AI should always remember in ${repo}${result ? ` (${result.commitSha.slice(0, 7)})` : ""}.`, "ok");
        app.onInstructions();
      } catch (err) {
        if (s.repo !== repo) return;
        r.error = err.message;
        app.log(`Couldn't save what the AI should always remember in ${repo}: ${err.message}`, "err");
      } finally {
        r.saving = null;
      }
      if (r.again) {
        r.again = false;
        if (rememberDirty() && !r.error) await saveRemember();
      }
      renderRemember();
    })();
    return r.saving;
  }

  function renderRemember() {
    const r = s.remember;
    const status = $("remember-status");
    status.className = "save-state";
    status.replaceChildren();
    if (r.saved === null) return;
    if (r.saving) status.textContent = "Saving…";
    else if (r.error) {
      status.classList.add("err");
      const again = document.createElement("button");
      again.type = "button";
      again.className = "link-btn";
      again.textContent = "Try again";
      again.addEventListener("click", () => saveRemember());
      status.append(`Not saved: ${r.error} `, again);
    } else if (rememberDirty()) status.textContent = "Saving in a moment…";
    else if (r.savedAt) {
      status.classList.add("ok");
      status.textContent = `✓ Saved · ${savedAgo(r.savedAt)}`;
    }
  }

  // ----- Events ----------------------------------------------------------------

  $("house-update").addEventListener("click", () => updateHouseStyle().catch(() => {}));
  $("remember").addEventListener("input", () => saveRememberSoon(TYPING_PAUSE));
  $("remember").addEventListener("blur", () => saveRemember());
  $("instr-files-toggle").addEventListener("click", () => {
    const open = $("instr-files").hidden;
    $("instr-files").hidden = !open;
    $("instr-files-toggle").setAttribute("aria-expanded", String(open));
  });
  $("adv-separate").checked = localStorage.getItem(SEPARATE_STEPS_KEY) === "1";
  $("adv-separate").addEventListener("change", () => {
    if ($("adv-separate").checked) localStorage.setItem(SEPARATE_STEPS_KEY, "1");
    else localStorage.removeItem(SEPARATE_STEPS_KEY);
  });
  setInterval(() => {
    if (s.remember.savedAt && !s.remember.saving) renderRemember();
  }, 30_000);

  return {
    /** Shows the open book's settings, loading them each time (they're a few small reads). */
    show() {
      const repo = app.repo();
      if (!repo) return;
      if (repo !== s.repo || !rememberDirty()) load().catch((err) => app.log(`Couldn't show the settings: ${err.message}`, "err"));
    },
    /** Leaving saves what's waiting. */
    hide() {
      if (s.remember.timer) saveRemember();
    },
    clear() {
      if (s.remember.timer) saveRemember();
      s.loads++;
      s.repo = null;
    },
    /** Book details saved: the About card follows. */
    detailsSaved(details) {
      s.title = details.title;
      if (s.repo === app.repo()) showAbout(details);
    },
    busy(on) {
      $("house-update").disabled = on;
    },
    updateHouseStyle,
    isDirty: () => Boolean(s.remember.timer || s.remember.saving) || rememberDirty(),
  };
}
