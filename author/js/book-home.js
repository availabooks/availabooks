// What a book's home screen says: its chapters with their titles, the
// author's draft and co-authors' drafts with writing the manuscript doesn't
// have, and the one next step to show. No DOM and no network here, so it can be tested in Node.

import { draftBranchFor, draftOwner, isCoauthorsDraft } from "./drafts.js";

const CHAPTER = /^chapters\/([^/]+)\.md$/i;

/** The chapter list config.json gives titles from: versions.default's, else the first version's. */
function configChapters(config) {
  const versions = config?.versions || {};
  const version = versions.default || Object.values(versions)[0];
  return Array.isArray(version?.chapters) ? version.chapters : [];
}

/** "07-advanced-filtering" → "Advanced filtering", for a chapter config.json doesn't name. */
function titleFromName(base) {
  const words = base.replace(/^[\d._-]+/, "").replace(/[-_]+/g, " ").trim();
  return words ? words[0].toUpperCase() + words.slice(1) : base;
}

/**
 * The book's chapters, in the order the build reads them (file-name order,
 * as build/book.js listChapters), each with its title from config.json: the
 * entry whose id the file's name ends with.
 * @param {object | null} config - config.json, parsed.
 * @param {string[]} paths - The branch's files.
 * @returns {{ path: string, title: string }[]}
 */
export function chapterList(config, paths) {
  const entries = configChapters(config);
  return paths
    .map((path) => CHAPTER.exec(path))
    .filter(Boolean)
    .sort((a, b) => a[1].localeCompare(b[1], undefined, { numeric: true, sensitivity: "base" }))
    .map(([path, base]) => {
      const entry = entries.find((c) => c?.id && (base === c.id || base.endsWith(`-${c.id}`) || base.endsWith(`_${c.id}`)));
      return { path, title: entry?.title || titleFromName(base) };
    });
}

/**
 * The draft to preview: of the drafts with writing manuscript doesn't have,
 * the one saved most recently.
 * @param {{ name: string, aheadBy: number, savedAt: string | null }[]} drafts
 */
export function newestDraft(drafts) {
  const time = (draft) => (draft.savedAt ? Date.parse(draft.savedAt) : 0);
  return drafts.filter((draft) => draft.aheadBy > 0).sort((a, b) => time(b) - time(a))[0] || null;
}

/**
 * Whose writing is where (js/drafts.js): the signed-in author's draft, co-authors' drafts with writing the
 * manuscript doesn't have yet, and the newest older branch with new writing (from before drafts, such as one an AI
 * named), which the overview still offers when the author's own draft has nothing new. A draft- branch named after
 * something else, but written by this author, counts as one of those.
 * @param {{ name: string, aheadBy: number, behindBy?: number, files: string[], savedAt: string | null, authors?: string[] | null }[]} drafts
 * @param {string | null} me - The signed-in GitHub login.
 * @returns {{ mine: string | null, own: object | null, coauthors: object[], older: object | null, others: object[] }}
 *   mine: the author's draft's name (null when signed out); own: its entry when it has new writing;
 *   others: the author's other draft- branches with new writing, besides the one offered (own, else older).
 */
export function whoseWriting(drafts, me) {
  const mine = me ? draftBranchFor(me) : null;
  const time = (draft) => (draft.savedAt ? Date.parse(draft.savedAt) : 0);
  const ahead = drafts.filter((d) => d.aheadBy > 0).sort((a, b) => time(b) - time(a));
  const own = ahead.find((d) => d.name === mine) || null;
  const theirs = (d) => isCoauthorsDraft(d.name, me, d.authors);
  const older = ahead.find((d) => d.name !== mine && !theirs(d)) || null;
  return {
    mine,
    own,
    coauthors: ahead.filter(theirs),
    older,
    others: ahead.filter((d) => draftOwner(d.name) && d.name !== mine && !theirs(d) && d !== (own || older)),
  };
}

/**
 * The co-authors' drafts that changed a chapter and haven't been added to the manuscript yet, for a warning when the
 * author opens it.
 * @returns {string[]} their drafts' branch names
 */
export function othersEditing(path, drafts, me) {
  return drafts.filter((d) => d.aheadBy > 0 && isCoauthorsDraft(d.name, me, d.authors) && d.files.includes(path)).map((d) => d.name);
}

/**
 * The one next step for the book.
 * @param {object} facts
 * @param {string | null} facts.manuscript - manuscript's head commit, null when there's no manuscript branch.
 * @param {object | null} facts.draft - newestDraft's answer.
 * @param {{ commit: string | null, sha: string } | null} facts.staged - The site branch's build info: the last
 *   build staged (its review copy is on GitHub Pages).
 * @param {{ sha: string } | null} facts.published - The published branch's build info (listed books).
 * @param {boolean} facts.listed - An AvailaBooks admin authorized the book: it publishes to availabooks.org.
 * @param {{ url: string, siteCommit?: string } | null} [facts.cloud] - The book's website in the author's cloud
 *   (other books); null when it has none, undefined when that isn't known.
 * @returns {{ kind: string, stage: number }} kind: "no-manuscript", "new-writing", "start", "changed",
 *   "staged" or "up-to-date"; stage: how far along written (0), preview (1), publish (2) it is.
 *   "changed": the book has writing that isn't staged yet. "staged": the review copy is of the book as it is,
 *   but readers don't have it yet: publish it.
 */
export function nextStep({ manuscript, draft, staged, published, listed, cloud }) {
  if (!manuscript) return { kind: "no-manuscript", stage: 0 };
  if (draft) return { kind: "new-writing", stage: 1 };
  if (!staged && !published) return { kind: "start", stage: 0 };
  if (!staged || staged.commit !== manuscript) return { kind: "changed", stage: 1 };
  const out = listed ? published?.sha !== staged.sha : cloud !== undefined && cloud?.siteCommit !== staged.sha;
  if (out) return { kind: "staged", stage: 2 };
  return { kind: "up-to-date", stage: 3 };
}

/** The chapters a draft changed, by title, in book order. */
export function changedChapters(chapters, files) {
  const changed = new Set(files);
  return chapters.filter((chapter) => changed.has(chapter.path));
}

/** "just now", "12 minutes ago", "3 hours ago", "yesterday", "4 days ago", or a date. */
export function savedAgo(iso, now = new Date()) {
  if (!iso) return "";
  const minutes = Math.round((now - new Date(iso)) / 60000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? "" : "s"} ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} hour${hours === 1 ? "" : "s"} ago`;
  const days = Math.round(hours / 24);
  if (days === 1) return "yesterday";
  if (days < 7) return `${days} days ago`;
  return `on ${new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short" })}`;
}

/** "Joins", "Joins and Grouping", "Joins, Grouping and 2 more". */
export function nameList(names, most = 3) {
  if (names.length <= most) return names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
  return `${names.slice(0, most - 1).join(", ")} and ${names.length - most + 1} more`;
}
