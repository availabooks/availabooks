// Where a book stands on the way out, as the Publish screen's timeline
// (js/views/publish.js): add the draft's writing to the book, stage it (a
// review copy on the book's GitHub Pages, for every book), then publish that
// staged version: to availabooks.org for a book an AvailaBooks admin
// authorized, otherwise to a website in the author's own cloud.
// No DOM and no network here, so it can be tested in Node.

import { savedAgo } from "./book-home.js";
import { MANUSCRIPT_BRANCH } from "./github.js";

/**
 * @typedef {"done" | "current" | "option" | "todo" | "locked" | "theirs" | "waiting"} StepState
 *   done: finished; current: its button is the next thing to press; option: can be done, but needn't be;
 *   todo: happens as part of the next step; locked: something else first; theirs: a co-author's to do, and the
 *   other steps go ahead without it; waiting: done here, and availabooks.org is putting it up.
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
 * @param {string | null} [facts.live] - The site commit availabooks.org is serving (js/live-watch.js, liveCommit):
 *   null for none, undefined when that isn't known.
 * @param {{ url: string, siteCommit?: string | null } | null} [facts.cloud] - The book's website in the author's
 *   cloud, as last published (vault.loadBookSite; other books).
 * @param {CloudReady} [facts.cloudReady]
 * @returns {{ title: string, steps: { id: string, title: string, state: StepState, text: string }[], next: string | null, finished: boolean }}
 */
export function publishTimeline({ branch, label = branch, aheadBy, files = [], theirs = false, manuscript, staged = null, stagedUrl = null, listed, published = null, live, cloud = null, cloudReady = "ready" }) {
  const steps = [];
  const newWriting = branch !== MANUSCRIPT_BRANCH && aheadBy > 0;
  const mergeNeeded = newWriting && !theirs;
  if (branch !== MANUSCRIPT_BRANCH) {
    steps.push({
      id: "merge",
      title: `Add ${label} to the manuscript`,
      state: mergeNeeded ? "todo" : newWriting ? "theirs" : "done",
      text: mergeNeeded
        ? `${changedNote(files)}. When you press Stage, this draft goes into the manuscript first.`
        : newWriting
          ? `${changedNote(files)} in ${label}, and only they can add ${files.length === 1 ? "it" : "them"} to the manuscript. The steps below stage and publish the manuscript without this writing.`
          : `Everything in ${label} is in the manuscript.`,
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
        ? "The staged copy is the manuscript as it is now, on GitHub Pages for you to read. Readers don't get it until you publish."
        : "The manuscript is staged, but there's no review copy on GitHub Pages to look at. You can still publish it."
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
    const state = publishedState(staged, published, live);
    Object.assign(step, {
      state: state === "live" ? "done" : state === "going" ? "waiting" : "current",
      text: state === "live"
        ? "Readers on availabooks.org have this version."
        : state === "going"
        ? "You published this version, and availabooks.org is putting it up. That usually takes 2 to 3 minutes. You can close this page; it keeps going."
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
  const finished = steps.every((s) => s.state === "done" || s.state === "option" || s.state === "theirs");
  return {
    title: finished
      ? "Your book is published"
      : step.state === "waiting"
        ? "Your book is going live"
        : fresh
          ? "Staged, not published yet"
          : mergeNeeded
            ? "Publish the new writing"
            : "Publish your book",
    steps,
    next,
    finished,
  };
}

/** Whether availabooks.org has the staged build: "live", "going" (published, not up yet) or "not". */
function publishedState(staged, published, live) {
  if (!staged) return "not";
  if (live !== undefined && live === staged.sha) return "live";
  if (published?.sha !== staged.sha) return "not";
  return live === undefined ? "live" : "going";
}

/**
 * Which version is where, for the top of the Publish screen: the manuscript (and whether the chosen draft is in
 * it), the staged copy, and what readers have.
 * @param {object} facts - As for publishTimeline.
 * @returns {{ id: "manuscript" | "staged" | "readers", label: string, text: string }[]}
 */
export function whereItIs({ branch, label = branch, aheadBy, manuscript, staged = null, listed, published = null, live, cloud = null }, now = new Date()) {
  const made = (build) => (build?.builtAt ? `, made ${savedAgo(build.builtAt, now)}` : "");
  const rows = [
    {
      id: "manuscript",
      label: "Manuscript",
      text: branch === MANUSCRIPT_BRANCH ? "The book as a whole: every draft that's been added." : aheadBy > 0 ? `Doesn't have the new writing in ${label} yet.` : `Has everything in ${label}.`,
    },
    {
      id: "staged",
      label: "Staged copy",
      text: !staged
        ? "None yet."
        : staged.commit === manuscript
          ? `A copy of the manuscript as it is now${made(staged)}.`
          : `A copy of an older manuscript${made(staged)}. It doesn't have the manuscript's newest changes.`,
    },
  ];
  const state = listed ? publishedState(staged, published, live) : staged && cloud?.siteCommit === staged.sha ? "live" : "not";
  const has = listed ? (live === undefined ? Boolean(published) : Boolean(live)) : Boolean(cloud);
  // When the version readers have was made, if it's the one the published branch or the cloud's record describes.
  const theirs = listed ? (live === undefined || live === published?.sha ? published : null) : cloud;
  rows.push({
    id: "readers",
    label: listed ? "On availabooks.org" : "In your cloud",
    text:
      state === "live"
        ? "The same version as the staged copy. It's published."
        : state === "going"
          ? `The staged copy is on its way. ${has ? "Until it's up, readers have an older version." : "Readers can't see the book until it's up."}`
          : !has
            ? "Nothing yet: the book isn't published."
            : staged
              ? `An older version${made(theirs)}. The staged copy isn't published.`
              : `The version readers have${made(theirs)}.`,
  });
  return rows;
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
