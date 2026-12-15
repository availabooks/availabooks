// What the Your books shelf says about each book, worked out from its
// branches. No DOM and no network here, so it can be tested in Node.

import { MANUSCRIPT_BRANCH, PUBLISHED_BRANCH, SITE_BRANCH, AUDIO_BRANCH } from "./github.js";

/** Branches that hold builds or narration, never a draft of the book. */
export const NOT_DRAFTS = new Set([SITE_BRANCH, PUBLISHED_BRANCH, AUDIO_BRANCH, "gh-pages"]);

/** The branches an AI (or a person) may have written on: everything but manuscript and the build branches. */
export function draftBranches(branches) {
  return branches.filter((branch) => branch.name !== MANUSCRIPT_BRANCH && !NOT_DRAFTS.has(branch.name));
}

/**
 * The book's status on the shelf.
 * @param {object} facts
 * @param {boolean} facts.listed - availabooks.org lists the book.
 * @param {boolean} facts.newWriting - Some draft has commits manuscript doesn't.
 * @param {boolean} facts.staged - The site branch exists (a review copy, or for an unlisted book the book itself).
 * @param {boolean} facts.published - The published branch exists.
 * @returns {{ kind: "new" | "ok" | "review" | "draft", label: string }}
 */
export function shelfStatus({ listed, newWriting, staged, published }) {
  if (newWriting) return { kind: "new", label: "New writing to review" };
  if (listed && staged && !published) return { kind: "review", label: "Review copy shared" };
  if (staged || published) return { kind: "ok", label: "Up to date" };
  return { kind: "draft", label: "Not online yet" };
}

/** Where readers find the book, for the line under its status. */
export function whereLine({ listed, staged, published }) {
  if (listed) return published ? "Online at availabooks.org" : "Not yet on availabooks.org";
  return staged ? "Online at its own web address" : "Not online yet";
}

/** "edited today", "edited yesterday", "edited 3 days ago", "edited last week", or a date. */
export function editedAgo(iso, now = new Date()) {
  if (!iso) return "";
  const then = new Date(iso);
  const day = 24 * 60 * 60 * 1000;
  const startOf = (date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const days = Math.round((startOf(now) - startOf(then)) / day);
  if (days <= 0) return "edited today";
  if (days === 1) return "edited yesterday";
  if (days < 7) return `edited ${days} days ago`;
  if (days < 14) return "edited last week";
  return `edited ${then.toLocaleDateString(undefined, { day: "numeric", month: "short", year: then.getFullYear() === now.getFullYear() ? undefined : "numeric" })}`;
}

// Cover colours: dark enough for white text (at least 4.5:1), told apart by lightness as well as hue.
const COVERS = ["#2e4a7d", "#6b4a2e", "#3d6b55", "#5b3d6b", "#7d2e3f", "#2e6670", "#4a4f5c", "#6b5a1f"];

/** A cover colour that stays the same for a book. */
export function coverColor(name) {
  let hash = 0;
  for (const char of name) hash = (hash * 31 + char.codePointAt(0)) >>> 0;
  return COVERS[hash % COVERS.length];
}

/** The name to show for a book: its description (New book sets it to the title), else the repository name. */
export function bookTitle(repo) {
  return repo.description?.trim() || repo.fullName.split("/")[1];
}
