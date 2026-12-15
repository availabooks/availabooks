// Where a book stands on the way out, as the Publish screen's timeline
// (js/views/publish.js): add the draft's writing to the book, make the review
// copy (the site branch, put on the book's GitHub Pages), then, for a book
// availabooks.org lists, publish that copy there. Each step unlocks the next:
// nothing is published until its review copy has been made and is up. A book
// at its own address has no third step: its "review copy" is the book.
// No DOM and no network here, so it can be tested in Node.

import { MANUSCRIPT_BRANCH } from "./github.js";

/**
 * @typedef {"done" | "current" | "waiting" | "warn" | "todo" | "locked"} StepState
 *   done: finished; current: its button is the next thing to press; waiting: GitHub is still on it;
 *   warn: done, with something to know; todo: happens as part of the next step; locked: an earlier step first.
 */

/**
 * @param {object} facts
 * @param {string} facts.branch - The branch being published: a draft, or manuscript.
 * @param {number} facts.aheadBy - The draft's commits manuscript doesn't have (0 for manuscript).
 * @param {string[]} [facts.files] - The files the draft changes.
 * @param {string | null} facts.manuscript - manuscript's head commit.
 * @param {{ sha: string, commit: string | null, builtAt?: string | null } | null} facts.staged - The site branch's build info.
 * @param {{ sha: string } | null} facts.published - The published branch's build info (listed books).
 * @param {boolean} facts.listed - availabooks.org lists the book.
 * @param {{ status: string, conclusion: string | null, url?: string, createdAt?: string } | null} [facts.pagesRun] - The latest GitHub Pages run.
 * @returns {{ title: string, steps: { id: string, title: string, state: StepState, text: string }[], next: string | null, finished: boolean }}
 */
export function publishTimeline({ branch, aheadBy, files = [], manuscript, staged, published, listed, pagesRun = null }) {
  const steps = [];
  const mergeNeeded = branch !== MANUSCRIPT_BRANCH && aheadBy > 0;
  if (branch !== MANUSCRIPT_BRANCH) {
    steps.push({
      id: "merge",
      title: "Add the new writing to your book",
      state: mergeNeeded ? "todo" : "done",
      text: mergeNeeded
        ? `${changedNote(files)} on ${branch}. ${listed ? "Making the review copy" : "Publishing"} adds ${files.length === 1 ? "it" : "them"} to your book.`
        : "This writing is in your book.",
    });
  }

  // The copy on the site branch is of the book as it is now.
  const fresh = !mergeNeeded && Boolean(staged) && staged.commit === manuscript;
  // GitHub Pages hasn't put this copy up when no run started after it was saved (say, its workflow couldn't start).
  const ranAfter = Boolean(pagesRun) && !(staged?.builtAt && pagesRun.createdAt && Date.parse(pagesRun.createdAt) < Date.parse(staged.builtAt) - 60_000);
  const running = ranAfter && pagesRun.status !== "completed";
  const failed = ranAfter && pagesRun.status === "completed" && pagesRun.conclusion && pagesRun.conclusion !== "success";
  const stage = { id: "stage", title: listed ? "Make a review copy" : "Put it on its web address" };
  if (fresh && running) {
    Object.assign(stage, { state: "waiting", text: `GitHub is putting ${listed ? "the review copy" : "it"} up. Usually a minute or two.` });
  } else if (fresh && failed) {
    Object.assign(
      stage,
      listed
        ? { state: "warn", text: "The review copy was made, but GitHub Pages couldn't put it up. You can still publish it, or make it again." }
        : { state: "current", text: "GitHub Pages couldn't put it up last time. Often trying again is enough." },
    );
  } else if (fresh && !ranAfter) {
    Object.assign(
      stage,
      listed
        ? { state: "warn", text: "The review copy is saved, but GitHub Pages hasn't put it up. You can still publish it, or make it again." }
        : { state: "current", text: "Your book is built and saved, but GitHub Pages hasn't put it up yet. Try again to finish." },
    );
  } else if (fresh) {
    Object.assign(stage, { state: "done", text: listed ? "Ready to read, or to send to an editor." : "Your book is up at its web address." });
  } else {
    Object.assign(stage, {
      state: "current",
      text: listed
        ? staged
          ? "Your book has changed since its last review copy. Build it and put a copy at its own web address to read through."
          : "Build the book and put a copy at its own web address, to read through before readers see it."
        : "Build the book and put it at its web address, where readers find it.",
    });
  }
  steps.push(stage);

  if (listed) {
    const ready = stage.state === "done" || stage.state === "warn";
    const live = ready && published?.sha === staged.sha;
    steps.push({
      id: "publish",
      title: "Publish to availabooks.org",
      state: !ready ? "locked" : live ? "done" : "current",
      text: !ready
        ? "Make the review copy first. Readers get exactly that copy."
        : live
          ? "Readers on availabooks.org have this version."
          : "Readers see the review copy, exactly as it is, 2 to 3 minutes after you publish.",
    });
  }

  const next = steps.find((s) => s.state === "current" || s.state === "waiting")?.id || null;
  const finished = steps.every((s) => s.state === "done" || (s.state === "warn" && !listed));
  return {
    title: finished ? "Your book is published" : mergeNeeded ? "Publish the new writing" : "Publish your book",
    steps,
    next,
    finished,
  };
}

/** "2 chapters changed", or files when none are chapters. */
export function changedNote(files) {
  const chapters = files.filter((path) => /^chapters\/[^/]+\.md$/i.test(path)).length;
  if (chapters) return `${chapters} chapter${chapters === 1 ? "" : "s"} changed`;
  return `${files.length} file${files.length === 1 ? "" : "s"} changed`;
}

/**
 * Which part of making the review copy a line of staging's progress belongs to: building until the
 * build is checked, then saving.
 * @param {string} text - What stage() reported (js/publish.js).
 */
export function stageStep(text) {
  return /^(Comparing with the last staged|Uploading|Saving the build|Let |Starting the GitHub Pages|\d+ of \d+$)/.test(text)
    ? "save"
    : "build";
}
