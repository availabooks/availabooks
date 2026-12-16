// Where a book stands on the way out, as the Publish screen's timeline
// (js/views/publish.js): add the draft's writing to the book, then publish it
// to the author's own cloud, a website at its own address where readers find
// it. Publishing to availabooks.org is an option after that, for a book an
// AvailaBooks admin authorized; readers there get exactly the build on the
// author's cloud.
// No DOM and no network here, so it can be tested in Node.

import { MANUSCRIPT_BRANCH } from "./github.js";

/**
 * @typedef {"done" | "current" | "option" | "todo" | "locked"} StepState
 *   done: finished; current: its button is the next thing to press; option: can be done, but needn't be;
 *   todo: happens as part of the next step; locked: something else first.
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
 * @param {number} facts.aheadBy - The draft's commits manuscript doesn't have (0 for manuscript).
 * @param {string[]} [facts.files] - The files the draft changes.
 * @param {string | null} facts.manuscript - manuscript's head commit.
 * @param {{ url: string, commit: string, siteCommit?: string | null } | null} facts.cloud - The book's website in the
 *   author's cloud, as last published (vault.loadBookSite).
 * @param {CloudReady} [facts.cloudReady]
 * @param {{ sha: string } | null} [facts.staged] - The site branch's build info (listed books).
 * @param {{ sha: string } | null} [facts.published] - The published branch's build info (listed books).
 * @param {boolean} facts.listed - availabooks.org lists the book.
 * @returns {{ title: string, steps: { id: string, title: string, state: StepState, text: string }[], next: string | null, finished: boolean }}
 */
export function publishTimeline({ branch, aheadBy, files = [], manuscript, cloud, cloudReady = "ready", staged = null, published = null, listed }) {
  const steps = [];
  const mergeNeeded = branch !== MANUSCRIPT_BRANCH && aheadBy > 0;
  if (branch !== MANUSCRIPT_BRANCH) {
    steps.push({
      id: "merge",
      title: "Add the new writing to your book",
      state: mergeNeeded ? "todo" : "done",
      text: mergeNeeded
        ? `${changedNote(files)} on ${branch}. Publishing adds ${files.length === 1 ? "it" : "them"} to your book.`
        : "This writing is in your book.",
    });
  }

  // The website is of the book as it is now.
  const fresh = !mergeNeeded && Boolean(cloud) && cloud.commit === manuscript;
  const step = { id: "cloud", title: "Publish to your cloud" };
  if (fresh) {
    Object.assign(step, { state: "done", text: "Your book is online at its own address in your cloud. Share it with anyone." });
  } else {
    const blocked = {
      allow: "First let Author Tools publish websites in your cloud (you do this once). Then publishing builds your book and puts it online there.",
      update: "Your cloud needs an update before it can publish websites. Update it from its dashboard, then come back.",
      hosting: "Your cloud can't put websites online yet. Turn on app hosting in its dashboard (Developers tab), then come back.",
      unsupported: "Your cloud is one useMyCloud runs for you, and those can't publish websites yet, so Author Tools can't put your book online there.",
    }[cloudReady];
    Object.assign(step, {
      state: "current",
      text:
        blocked ||
        (cloud
          ? "Your book has changed since you last published it. Publishing builds it and puts the new version at its address."
          : "Build your book and put it online at its own address in your cloud, where readers find it. Nothing is online until you do."),
    });
  }
  steps.push(step);

  // availabooks.org takes exactly the build on the author's cloud (the site branch), once AvailaBooks
  // authorized the book (admin.availabooks.org).
  const ready = fresh && listed && Boolean(cloud.siteCommit) && staged?.sha === cloud.siteCommit;
  const live = ready && published?.sha === staged.sha;
  steps.push({
    id: "publish",
    title: "Also publish to availabooks.org",
    state: !listed || !ready ? "locked" : live ? "done" : "option",
    text: !listed
      ? "availabooks.org, AvailaBooks' library of free books, takes a book once AvailaBooks has authorized it. Ask AvailaBooks if you'd like yours there."
      : !ready
        ? "Optional. AvailaBooks has authorized this book for availabooks.org. Publish to your cloud first: availabooks.org gets exactly that version."
        : live
          ? "Readers on availabooks.org have this version."
          : "Optional. AvailaBooks has authorized this book for availabooks.org. Readers there see this version 2 to 3 minutes after you publish it.",
  });

  const next = steps.find((s) => s.state === "current")?.id || null;
  const finished = steps.every((s) => s.state !== "current" && s.state !== "todo");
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
 * Which part of publishing a line of its progress belongs to: building until the book is built and
 * checked, then sending it to the cloud, then (listed books) saving the build for availabooks.org; null
 * for a line that only counts ("3 of 40"), which stays with the part it is in.
 * @param {string} text - What publishToCloud reported (js/publish.js).
 * @returns {"build" | "cloud" | "save" | null}
 */
export function publishPart(text) {
  if (/^\d+ of \d+$/.test(text)) return null;
  if (/^(Comparing with the last saved|Saving the build)/.test(text)) return "save";
  if (/^(Gathering the book's|Preparing the files|Sending to your cloud|Putting it online)/.test(text)) return "cloud";
  return "build";
}
