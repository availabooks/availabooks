// Where a book stands on the way out, as the Publish screen's timeline
// (js/views/publish.js): add the draft's writing to the book, stage it (a
// review copy on the book's GitHub Pages, for every book), then publish that
// staged version: to availabooks.org for a book an AvailaBooks admin
// authorized, otherwise to a website in the author's own cloud.
// No DOM and no network here, so it can be tested in Node.

import { MANUSCRIPT_BRANCH } from "./github.js";

/**
 * @typedef {"done" | "current" | "option" | "todo" | "locked" | "theirs"} StepState
 *   done: finished; current: its button is the next thing to press; option: can be done, but needn't be;
 *   todo: happens as part of the next step; locked: something else first; theirs: a co-author's to do, and the
 *   other steps go ahead without it.
 */

/**
 * @typedef {"ready" | "allow" | "update" | "hosting" | "unsupported" | "unknown"} CloudReady
 *   Whether the author's cloud can take the book (vault.websiteSupport): ready; allow (the author lets Author
 *   Tools publish there, once); update (the cloud is too old); hosting (app hosting is off); unsupported (a cloud
 *   useMyCloud runs for the author, which can't publish websites); unknown (it couldn't be asked: try anyway).
 */

/**
 * @param {object} facts
 * @param {string} facts.branch - The branch being published: a draft, or manuscript.
 * @param {string} [facts.label] - The branch in words, inside a sentence: "your draft", "bob’s draft".
 * @param {number} facts.aheadBy - The draft's commits manuscript doesn't have (0 for manuscript).
 * @param {string[]} [facts.files] - The files the draft changes.
 * @param {boolean} [facts.theirs] - The draft is a co-author's (js/drafts.js, isCoauthorsDraft): only they add it.
 * @param {string | null} facts.manuscript - manuscript's head commit.
 * @param {{ sha: string, commit: string | null, target: string | null } | null} facts.staged - The site branch's build info.
 * @param {string | null} [facts.stagedUrl] - The review copy on GitHub Pages, or null when Pages is off.
 * @param {boolean} facts.listed - An AvailaBooks admin authorized the book: it publishes to availabooks.org.
 * @param {{ sha: string } | null} [facts.published] - The published branch's build info (listed books).
 * @param {{ url: string, siteCommit?: string | null } | null} [facts.cloud] - The book's website in the author's
 *   cloud, as last published (vault.loadBookSite; other books).
 * @param {CloudReady} [facts.cloudReady]
 * @returns {{ title: string, steps: { id: string, title: string, state: StepState, text: string }[], next: string | null, finished: boolean }}
 */
export function publishTimeline({ branch, label = branch, aheadBy, files = [], theirs = false, manuscript, staged = null, stagedUrl = null, listed, published = null, cloud = null, cloudReady = "ready" }) {
  const steps = [];
  const newWriting = branch !== MANUSCRIPT_BRANCH && aheadBy > 0;
  const mergeNeeded = newWriting && !theirs;
  if (branch !== MANUSCRIPT_BRANCH) {
    steps.push({
      id: "merge",
      title: "Add the new writing to the manuscript",
      state: mergeNeeded ? "todo" : newWriting ? "theirs" : "done",
      text: mergeNeeded
        ? `${changedNote(files)} in ${label}. When you press Stage, ${files.length === 1 ? "it's" : "they're"} added to the manuscript first.`
        : newWriting
          ? `${changedNote(files)} in ${label}, and only they can add ${files.length === 1 ? "it" : "them"} to the manuscript. The steps below stage and publish the manuscript without this writing.`
          : "This writing is in the manuscript.",
    });
  }

  // The staged build is of the book as it is now, made for where it publishes.
  const fresh = !mergeNeeded && Boolean(staged) && staged.commit === manuscript && (!staged.target || staged.target === (listed ? "availabooks" : "pages"));
  steps.push({
    id: "stage",
    title: "Stage a review copy",
    state: fresh ? "done" : "current",
    text: fresh
      ? stagedUrl
        ? "Your review copy is on GitHub Pages. Read it there: nothing goes live until you publish."
        : "Your book is staged, but there's no review copy on GitHub Pages to look at. You can still publish it."
      : staged
        ? "Your book has changed since you staged it. Staging builds and checks it again and puts the new review copy on GitHub Pages."
        : "Build and check your book, and put a review copy on GitHub Pages to read before anything goes live.",
  });

  const step = { id: "publish", title: listed ? "Publish to availabooks.org" : "Publish to your cloud" };
  if (!fresh) {
    Object.assign(step, {
      state: "locked",
      text: listed
        ? "AvailaBooks has authorized this book for availabooks.org. Stage it first: publishing puts exactly the staged version there."
        : "Stage it first: publishing puts exactly the staged version online at its own address in your cloud.",
    });
  } else if (listed) {
    const live = published?.sha === staged.sha;
    Object.assign(step, {
      state: live ? "done" : "current",
      text: live
        ? "Readers on availabooks.org have this version."
        : "AvailaBooks has authorized this book for availabooks.org. Readers there see the staged version 2 to 3 minutes after you publish it.",
    });
  } else if (cloud?.siteCommit === staged.sha) {
    Object.assign(step, { state: "done", text: "Your book is online at its own address in your cloud. Share it with anyone." });
  } else {
    const blocked = {
      allow: "First let Author Tools publish websites in your cloud (you do this once). Then publishing puts the staged version online there.",
      update: "Your cloud needs an update before it can publish websites. Update it from its dashboard, then come back.",
      hosting: "Your cloud can't put websites online yet. Turn on app hosting in its dashboard (Developers tab), then come back.",
      unsupported: "Your cloud is one useMyCloud runs for you, and those can't publish websites yet, so Author Tools can't put your book online there.",
    }[cloudReady];
    Object.assign(step, {
      state: "current",
      text:
        blocked ||
        (cloud
          ? "Your cloud has an older version. Publishing puts the staged version at the same address."
          : "Put the staged version online at its own address in your cloud, where readers find it."),
    });
  }
  steps.push(step);

  const next = steps.find((s) => s.state === "current")?.id || null;
  const finished = steps.every((s) => s.state !== "current" && s.state !== "todo" && s.state !== "locked");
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
 * Which part of staging a line of its progress belongs to: building until the book is built and
 * checked, then saving it to the site branch, then putting it on GitHub Pages; null for a line that
 * only counts ("3 of 40"), which stays with the part it is in.
 * @param {string} text - What stage reported (js/publish.js).
 * @returns {"build" | "save" | "pages" | null}
 */
export function stagePart(text) {
  if (/^\d+ of \d+$/.test(text)) return null;
  if (/^(Comparing with the last staged|Saving the build)/.test(text)) return "save";
  if (/^(Turning on GitHub Pages|Let .* deploy to GitHub Pages|Starting the GitHub Pages)/.test(text)) return "pages";
  return "build";
}

/**
 * Which part of publishing to the author's cloud a line belongs to: gathering the staged files, then
 * sending them; null for a count.
 * @param {string} text - What publishStagedToCloud reported (js/publish.js).
 * @returns {"gather" | "cloud" | null}
 */
export function cloudPart(text) {
  if (/^\d+ of \d+$/.test(text)) return null;
  if (/^(Preparing the files|Sending to your cloud|Putting it online)/.test(text)) return "cloud";
  return "gather";
}
