// What pressing Publish does for a book, worked out from where it stands:
// which of merge, build, save, wait for GitHub Pages and put on
// availabooks.org are needed, and what to call each. The Publish screen
// (js/views/publish.js) runs the steps. No DOM and no network here, so it can
// be tested in Node.

import { MANUSCRIPT_BRANCH } from "./github.js";

/**
 * @param {object} facts
 * @param {string} facts.branch - The branch being published: a draft, or manuscript.
 * @param {number} facts.aheadBy - The draft's commits manuscript doesn't have (0 for manuscript).
 * @param {string | null} facts.manuscript - manuscript's head commit.
 * @param {{ sha: string, commit: string | null } | null} facts.staged - The site branch's build info.
 * @param {{ sha: string } | null} facts.published - The published branch's build info (listed books).
 * @param {boolean} facts.listed - availabooks.org lists the book.
 * @param {"publish" | "review"} facts.choice - Publish to availabooks.org, or share a review copy first (listed books).
 * @returns {{ steps: { id: string, doing: string, done: string }[], title: string, nothing: string | null }}
 *   nothing: why there's nothing to do, when there isn't.
 */
export function publishPlan({ branch, aheadBy, manuscript, staged, published, listed, choice }) {
  const merge = branch !== MANUSCRIPT_BRANCH && aheadBy > 0;
  const rebuild = merge || !staged || staged.commit !== manuscript;
  const review = listed && choice === "review";
  const steps = [];
  if (merge) steps.push({ id: "merge", doing: "Adding the new writing to your book", done: "Added the new writing to your book" });
  if (rebuild) {
    steps.push({ id: "build", doing: "Building the book", done: "Built the book" });
    steps.push(
      listed
        ? { id: "save", doing: "Making the review copy", done: "Made the review copy" }
        : { id: "save", doing: "Saving the book", done: "Saved the book" },
    );
  }
  if (listed && !review) {
    const behind = rebuild || !published || published.sha !== staged?.sha;
    if (behind) steps.push({ id: "publish", doing: "Putting it on availabooks.org", done: "It's on availabooks.org" });
  } else if (rebuild) {
    steps.push(
      review
        ? { id: "pages", doing: "Putting the review copy at its address", done: "The review copy is ready" }
        : { id: "pages", doing: "Putting it at its web address", done: "It's at its web address" },
    );
  }

  let nothing = null;
  if (!steps.length) {
    if (review) nothing = "Your review copy already has everything in your book.";
    else if (listed) nothing = "availabooks.org already has everything in your book.";
    else nothing = "Your book's web address already has everything in it.";
  }
  return { steps, title: merge ? "Publish the new writing" : "Publish your book", nothing };
}

/**
 * Which step a line of staging's progress belongs to: building until the build is checked, then saving.
 * @param {string} text - What stage() reported (js/publish.js).
 */
export function stageStep(text) {
  return /^(Comparing with the last staged|Uploading|Saving the build|Let |Starting the GitHub Pages|\d+ of \d+$)/.test(text)
    ? "save"
    : "build";
}
