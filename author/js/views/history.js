// The Version history page, under the Overview tab: the author's draft's saved versions, published editions, and
// what's been added to the manuscript (js/history.js says each in words; js/drafts.js does the work).
//
// - Your draft: each saved version, newest first by day. "Go back to this version" makes the draft hold that
//   version's files again, as a new save on top (restoreVersion), so going back can itself be undone from here.
// - Published editions (the edition-YYYY-MM-DD tags each publish makes) and the manuscript's own history: "Bring this
//   into your draft" puts that version's files in the author's draft, the same way. The manuscript is never changed
//   from here: the author adds their draft to it, as for any writing.
// Every change asks first, and says it can be undone.

import { MANUSCRIPT_BRANCH } from "../github.js";
import { draftBranchFor, EDITION_PREFIX, ensureDraft, restoreVersion, versions } from "../drafts.js";
import { byDay, describeVersion, editions, timeOfDay } from "../history.js";
import { chapterList, savedAgo } from "../book-home.js";
import { ghostLines } from "../skeleton.js";
import { forgetDrafts } from "./book-home.js";

const DRAFT_COUNT = 40;
const MANUSCRIPT_COUNT = 20;

/**
 * @param {object} app
 * @param {() => any} app.gh
 * @param {(text: string, kind?: string) => void} app.log
 * @param {() => string | null} app.repo
 * @param {() => string | null} app.login - The signed-in GitHub account: whose draft is "yours".
 * @param {(branch: string) => void} app.preview - Preview a branch (after a change, the author's draft).
 * @param {(repo: string) => void} [app.onChanged] - The author's draft moved.
 * @param {(message: string) => boolean} [app.confirm] - Asks before a change; window.confirm by default.
 */
export function createHistoryView(app) {
  const $ = (id) => document.getElementById(id);
  const ask = app.confirm || ((message) => window.confirm(message));
  let shown = null; // the repo shown, so a slow load for another book is dropped
  let working = false;

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  function button(text, onClick, kind = "link-btn") {
    const b = el("button", kind, text);
    b.type = "button";
    b.addEventListener("click", onClick);
    return b;
  }

  function githubLink(repo, sha) {
    const a = el("a", "small", "See the change ↗");
    a.href = `https://github.com/${repo}/commit/${sha}`;
    a.target = "_blank";
    a.rel = "noopener";
    return a;
  }

  function setBusy(id) {
    const box = $(id);
    box.setAttribute("aria-busy", "true");
    box.replaceChildren(ghostLines(3));
  }

  function setEmpty(id, text) {
    const box = $(id);
    box.removeAttribute("aria-busy");
    box.replaceChildren(el("p", "muted", text));
  }

  /** A list of versions grouped by day; `actions(version, index)` gives each row's buttons. */
  function renderVersions(id, repo, list, titles, actions) {
    const box = $(id);
    box.removeAttribute("aria-busy");
    box.replaceChildren();
    let index = 0;
    for (const group of byDay(list)) {
      box.append(el("h4", "history-day", group.day));
      const ol = el("ol", "history-rows");
      for (const v of group.versions) {
        const li = el("li", "history-row");
        const what = el("div", "history-what");
        what.append(el("span", "history-title", describeVersion(v, titles)));
        what.append(el("span", "muted small", [timeOfDay(v.date), v.author].filter(Boolean).join(" · ")));
        const row = el("div", "history-actions");
        row.append(...actions(v, index), githubLink(repo, v.sha));
        li.append(what, row);
        ol.appendChild(li);
        index++;
      }
      box.appendChild(ol);
    }
  }

  async function chapterTitles(gh, repo) {
    try {
      const { files } = await gh.branchFiles(repo, MANUSCRIPT_BRANCH);
      const config = files["config.json"] ? JSON.parse(await gh.blobText(repo, files["config.json"].sha)) : null;
      return Object.fromEntries(chapterList(config, Object.keys(files)).map((c) => [c.path, c.title]));
    } catch {
      return {};
    }
  }

  /** Puts a version's files in the author's draft, after asking. */
  async function bringBack(repo, sha, question, done) {
    if (working || !ask(question)) return;
    working = true;
    const gh = app.gh();
    $("hist-status").textContent = "Saving…";
    try {
      const login = app.login();
      const { branch } = await ensureDraft(gh, repo, login);
      const result = await restoreVersion(gh, repo, branch, sha, { label: "your draft" });
      forgetDrafts(repo);
      if (result.status === "unchanged") {
        app.log("Your draft already holds that version: nothing changed.");
      } else {
        app.log(`${done} (${result.commit.slice(0, 7)}). Going back is in Version history too.`, "ok");
        app.onChanged?.(repo);
      }
      $("hist-status").textContent = result.status === "unchanged" ? "Nothing changed." : done;
    } catch (err) {
      app.log(`Couldn't change your draft of ${repo}: ${err.message}`, "err");
      $("hist-status").textContent = err.message;
    } finally {
      working = false;
    }
    if (shown === repo) await load(repo);
  }

  async function load(repo) {
    const gh = app.gh();
    const login = app.login();
    const draft = login ? draftBranchFor(login) : null;
    const [draftHead, titles, mine, theirs, tags] = await Promise.all([
      draft ? gh.headSha(repo, draft) : null,
      chapterTitles(gh, repo),
      draft ? versions(gh, repo, draft, DRAFT_COUNT).catch(() => []) : [],
      versions(gh, repo, MANUSCRIPT_BRANCH, MANUSCRIPT_COUNT).catch(() => []),
      gh.tagsStartingWith(repo, EDITION_PREFIX).catch(() => []),
    ]);
    if (shown !== repo) return;

    // Your draft
    if (!draftHead) {
      $("hist-draft-note").textContent = "";
      setEmpty("hist-draft", "You don't have a draft of this book yet. It starts the first time you or your AI write.");
    } else {
      $("hist-draft-note").textContent = mine.length >= DRAFT_COUNT ? `The newest ${DRAFT_COUNT}` : "";
      renderVersions("hist-draft", repo, mine, titles, (v, i) =>
        i === 0
          ? [el("span", "chip chip-ok", "Now"), button("Preview", () => app.preview(draft))]
          : [
              button("Go back to this version", () =>
                bringBack(
                  repo,
                  v.sha,
                  `Your draft will go back to how it was ${savedAgo(v.date) || "then"} ("${describeVersion(v, titles)}").\n\n` +
                    "This adds a new version on top, so you can undo it from Version history.",
                  "Your draft went back to an earlier version",
                ),
              ),
            ],
      );
    }

    // Published editions
    const list = editions(tags);
    if (!list.length) setEmpty("hist-editions", "Nothing published yet. Each time you publish, the edition is kept here.");
    else {
      const box = $("hist-editions");
      box.removeAttribute("aria-busy");
      const ol = el("ol", "history-rows");
      for (const edition of list) {
        const when = edition.label.replace(/^Published/, "published"); // "published 16 Dec 2026"
        const li = el("li", "history-row");
        const what = el("div", "history-what");
        what.append(el("span", "history-title", edition.label));
        const row = el("div", "history-actions");
        row.append(
          button("Bring this into your draft", () =>
            bringBack(
              repo,
              edition.sha,
              `Your draft will hold the book as it was ${when}, in place of what it holds now.\n\n` +
                "This adds a new version on top, so you can undo it. The book changes only when you add your draft to the manuscript.",
              `Your draft now holds the edition ${when}`,
            ),
          ),
          githubLink(repo, edition.sha),
        );
        li.append(what, row);
        ol.appendChild(li);
      }
      box.replaceChildren(ol);
    }

    // The manuscript
    if (!theirs.length) setEmpty("hist-manuscript", "The manuscript has no history to show.");
    else
      renderVersions("hist-manuscript", repo, theirs, titles, (v, i) =>
        i === 0
          ? [el("span", "chip chip-ok", "The book now")]
          : [
              button("Bring this into your draft", () =>
                bringBack(
                  repo,
                  v.sha,
                  `Your draft will hold the manuscript as it was ${savedAgo(v.date) || "then"}, in place of what it holds now.\n\n` +
                    "This adds a new version on top, so you can undo it. The book changes only when you add your draft to the manuscript.",
                  "Your draft now holds an earlier version of the manuscript",
                ),
              ),
            ],
      );
  }

  return {
    async show() {
      const repo = app.repo();
      if (!repo) return;
      if (shown !== repo) for (const id of ["hist-draft", "hist-editions", "hist-manuscript"]) setBusy(id);
      shown = repo;
      try {
        await load(repo);
      } catch (err) {
        if (shown !== repo) return;
        app.log(`Couldn't load ${repo}'s version history: ${err.message}`, "err");
        setEmpty("hist-draft", `Couldn't load the history: ${err.message}`);
        setEmpty("hist-editions", "");
        setEmpty("hist-manuscript", "");
      }
    },
    hide() {
      shown = null;
    },
  };
}
