// The author's draft on the site (js/drafts.js has the rules): getting it ready to edit, and "Add my changes to the
// manuscript" with its conflict chooser.
//
// - prepare(repo): the author's draft, made from the manuscript if they have none, with the manuscript's newest
//   writing brought in when that needs no choices. It runs when the author starts editing (a chapter, or in the
//   preview), not when a page opens: nothing is committed because a page was opened.
// - add(repo, branch): brings the manuscript into the draft and moves the manuscript up to it. When both changed
//   the same files, a dialog shows each one side by side ("Yours" and "In the manuscript") and asks which to keep;
//   nothing is written until every file has a choice. A file the author wants combined is combined in the draft
//   first (the chooser says so), then kept as theirs.

import { MANUSCRIPT_BRANCH } from "../github.js";
import { addToManuscript, branchLabel, DraftError, ensureDraft, isCoauthorsDraft, syncDraft } from "../drafts.js";
import { forgetDrafts } from "./book-home.js";

const MAX_SHOWN = 4000; // characters of each side shown in the chooser

/**
 * @param {object} app
 * @param {() => any} app.gh
 * @param {(text: string, kind?: string) => void} app.log
 * @param {() => string | null} app.login - The signed-in GitHub account.
 * @param {() => string | null} [app.repo] - The open book, for naming its drafts by who wrote them.
 * @param {(repo: string) => void} [app.onChanged] - The manuscript or a draft moved: refresh what shows it.
 */
export function createDraftFlow(app) {
  // Who wrote each draft's new commits, as last loaded: `${repo} ${branch}` -> logins, or null when not known.
  const writers = new Map();
  /** Remembers who wrote a book's drafts, so each is called what it is. */
  function learn(repo, drafts) {
    for (const { name, authors } of drafts) {
      const key = `${repo} ${name}`;
      // Once it's in the manuscript a draft has no new commits: it stays whose it was.
      if (authors?.length === 0 && writers.get(key)) continue;
      writers.set(key, authors || null);
    }
  }

  const label = (branch) => branchLabel(branch, { me: app.login() || undefined, authors: writers.get(`${app.repo?.()} ${branch}`) });
  /** The label inside a sentence: "your draft", "bob’s draft", "the draft “new-intro”". */
  const named = (branch) => label(branch).replace(/^Your draft$/, "your draft").replace(/^Draft “/, "the draft “");

  // ----- The chooser ---------------------------------------------------------

  let dialog = null;
  function chooserDialog() {
    if (dialog) return dialog;
    dialog = document.createElement("dialog");
    dialog.className = "dialog conflict-dialog";
    dialog.setAttribute("aria-labelledby", "cf-heading");
    dialog.innerHTML = `
      <div class="dialog-head">
        <div>
          <h2 id="cf-heading" class="display">Choose what to keep</h2>
          <p id="cf-intro" class="muted"></p>
        </div>
        <button type="button" class="icon-btn close-btn" data-cf="cancel" aria-label="Close">×</button>
      </div>
      <div id="cf-files" class="cf-files"></div>
      <p class="hint">To keep parts of both, close this, combine them in your draft (or ask your AI to), then add it again and keep yours.</p>
      <div class="button-row end">
        <button type="button" data-cf="cancel">Not now</button>
        <button type="button" data-cf="go" class="primary">Add to the manuscript</button>
      </div>`;
    document.body.appendChild(dialog);
    return dialog;
  }

  /**
   * Asks which version of each conflicting file to keep.
   * @returns {Promise<Record<string, "mine" | "theirs"> | null>} null when the author closes it.
   */
  async function choose(repo, branch, paths) {
    const box = chooserDialog();
    const gh = app.gh();
    const files = box.querySelector("#cf-files");
    box.querySelector("#cf-intro").textContent =
      `${label(branch)} and the manuscript both changed ${paths.length === 1 ? "this file" : `these ${paths.length} files`} since your draft last caught up. ` +
      "For each, keep your version or the manuscript's.";
    files.replaceChildren();
    const texts = await Promise.all(
      paths.map(async (path) => {
        const [mine, theirs] = await Promise.all([gh.fileAt(repo, path, branch), gh.fileAt(repo, path, MANUSCRIPT_BRANCH)]);
        return { path, mine: mine?.text ?? null, theirs: theirs?.text ?? null };
      }),
    );
    texts.forEach(({ path, mine, theirs }, i) => {
      const section = document.createElement("fieldset");
      section.className = "cf-file";
      const legend = document.createElement("legend");
      legend.textContent = path;
      section.appendChild(legend);
      const sides = document.createElement("div");
      sides.className = "cf-sides";
      for (const [value, heading, text] of [
        ["mine", "Yours", mine],
        ["theirs", "In the manuscript", theirs],
      ]) {
        const side = document.createElement("label");
        side.className = "cf-side";
        const pick = document.createElement("input");
        pick.type = "radio";
        pick.name = `cf-${i}`;
        pick.value = value;
        pick.dataset.path = path;
        const title = document.createElement("span");
        title.className = "cf-side-title";
        title.textContent = heading;
        const body = document.createElement("pre");
        body.className = "cf-text";
        body.textContent =
          text === null ? "(deleted)" : text.length > MAX_SHOWN ? `${text.slice(0, MAX_SHOWN)}\n… (${text.length - MAX_SHOWN} more characters)` : text;
        side.append(pick, title, body);
        sides.appendChild(side);
      }
      section.appendChild(sides);
      files.appendChild(section);
    });

    const go = box.querySelector('[data-cf="go"]');
    const chosen = () => Object.fromEntries([...box.querySelectorAll("input[type=radio]:checked")].map((r) => [r.dataset.path, r.value]));
    const update = () => {
      go.disabled = Object.keys(chosen()).length < paths.length;
    };
    files.addEventListener("change", update);
    update();
    box.showModal();
    return new Promise((resolve) => {
      const finish = (answer) => {
        files.removeEventListener("change", update);
        box.removeEventListener("click", onClick);
        box.removeEventListener("cancel", onCancel);
        box.close();
        resolve(answer);
      };
      const onClick = (event) => {
        const which = event.target.closest("[data-cf]")?.dataset.cf;
        if (which === "cancel") finish(null);
        else if (which === "go" && !go.disabled) finish(chosen());
      };
      const onCancel = (event) => {
        event.preventDefault();
        finish(null);
      };
      box.addEventListener("click", onClick);
      box.addEventListener("cancel", onCancel);
    });
  }

  // ----- Getting the draft ready, and adding it --------------------------------

  /**
   * The author's draft, ready to edit: made if needed, and with the manuscript's newest writing in when that needs
   * no choices. Never throws for the catching up: a draft that can't catch up quietly is still the draft.
   * @returns {Promise<{ branch: string, created: boolean, caughtUp: boolean }>}
   */
  async function prepare(repo) {
    const login = app.login();
    if (!login) throw new DraftError("Sign in first: your draft is named after your GitHub account.");
    const gh = app.gh();
    const { branch, created } = await ensureDraft(gh, repo, login);
    if (created) {
      app.log(`Started your draft of ${repo} (${branch}), from the manuscript.`, "ok");
      forgetDrafts(repo);
      return { branch, created, caughtUp: false };
    }
    let caughtUp = false;
    try {
      const synced = await syncDraft(gh, repo, branch, { label: "your draft" });
      if (synced.status === "updated") {
        caughtUp = true;
        forgetDrafts(repo);
        app.log(`Brought the manuscript's newest writing into your draft of ${repo} (${synced.files.length} file${synced.files.length === 1 ? "" : "s"}).`, "ok");
      } else if (synced.status === "conflict") {
        app.log(`Your draft of ${repo} and the manuscript both changed ${synced.conflicts.join(", ")}; you'll choose which to keep when you add your draft.`);
      }
    } catch (err) {
      app.log(`Couldn't bring the manuscript into your draft of ${repo}: ${err.message}`, "err");
    }
    return { branch, created, caughtUp };
  }

  /**
   * Adds a draft to the manuscript, asking about conflicts.
   * @returns {Promise<{ status: string, files?: string[] } | null>} null when the author closed the chooser.
   */
  async function add(repo, branch, { onProgress = () => {} } = {}) {
    const gh = app.gh();
    if (isCoauthorsDraft(branch, app.login())) {
      // Not named after this author: theirs all the same when they wrote all of it.
      const { authors } = await gh.compare(repo, MANUSCRIPT_BRANCH, branch);
      learn(repo, [{ name: branch, authors }]);
      if (isCoauthorsDraft(branch, app.login(), authors)) {
        throw new DraftError(`This is ${named(branch)}, so only they can add it to the manuscript. You can still preview it.`);
      }
    }
    let choices = {};
    for (;;) {
      onProgress(`Adding ${named(branch)} to the manuscript…`);
      const result = await addToManuscript(gh, repo, branch, { choices, label: named(branch) });
      if (result.status !== "conflict") {
        forgetDrafts(repo);
        if (result.status === "added") {
          app.log(`Added ${named(branch)} to the manuscript of ${repo} (${result.files.length} file${result.files.length === 1 ? "" : "s"}).`, "ok");
          app.onChanged?.(repo);
        }
        return result;
      }
      onProgress("Both changed the same files: choose what to keep.");
      const picked = await choose(repo, branch, result.conflicts);
      if (!picked) return null;
      choices = { ...choices, ...picked };
    }
  }

  return { prepare, add, choose, label, named, learn };
}
