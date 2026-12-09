// What each of a book's clips looks like on the page, and the counts shown in
// the chapter bar and the table of contents. Pure functions of the job
// (background/state.js), shared by content/onPage.js and the tests.
//
// A content script can't import modules, so this is a plain script that sets
// globalThis.availaNarrationSummary; the manifest lists it before onPage.js,
// and the tests import() it for the same global.

(() => {
  /**
   * How a clip shows on the page.
   * @param {any} item - A job item.
   * @param {any} job
   * @returns {"working" | "queued" | "failed" | "has" | "missing"}
   */
  function itemState(item, job) {
    if (item.status === "generating" || item.status === "uploading") return "working";
    if (item.selected && item.status === "pending") return "queued";
    if (item.status === "failed") return "failed";
    if (item.hasExistingAudio || item.status === "done") return "has";
    return "missing";
  }

  /**
   * Counts of clips by state, each clip once (the same text twice is one clip).
   * @param {any[]} items
   * @param {any} job
   */
  function countItems(items, job) {
    const counts = { total: 0, has: 0, missing: 0, working: 0, queued: 0, failed: 0 };
    const seen = new Set();
    for (const item of items) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      counts.total += 1;
      counts[itemState(item, job)] += 1;
    }
    return counts;
  }

  /** @param {any} chapter @param {any} job */
  function chapterCounts(chapter, job) {
    return countItems(chapter.items, job);
  }

  /** @param {any} job */
  function bookCounts(job) {
    return countItems(job.chapters.flatMap((chapter) => chapter.items), job);
  }

  /**
   * The clips "Generate missing" asks for: missing or failed, with words to
   * read, each once, in book order.
   * @param {any[]} items
   * @param {any} job
   */
  function missingIds(items, job) {
    const ids = new Set();
    for (const item of items) {
      const state = itemState(item, job);
      if ((state === "missing" || state === "failed") && item.text) ids.add(item.id);
    }
    return [...ids];
  }

  /**
   * The clips "Regenerate" asks for: every clip read in one of `roles`
   * ("heading", "body"), made or not, with words to read, each once, in book
   * order. Clips being made now are left out (they're being made already).
   * @param {any[]} items
   * @param {any} job
   * @param {string[]} roles
   */
  function roleIds(items, job, roles) {
    const wanted = new Set(roles);
    const ids = new Set();
    for (const item of items) {
      if (item.text && wanted.has(item.role || "body") && itemState(item, job) !== "working") ids.add(item.id);
    }
    return [...ids];
  }

  /**
   * "42 of 50 have audio · 8 missing", plus what is being made, queued or failed.
   * @param {ReturnType<typeof countItems>} counts
   */
  function countsText(counts) {
    const parts = [`${counts.has} of ${counts.total} ${counts.total === 1 ? "has" : "have"} audio`];
    if (counts.missing) parts.push(`${counts.missing} missing`);
    if (counts.working) parts.push(`${counts.working} being made`);
    if (counts.queued) parts.push(`${counts.queued} queued`);
    if (counts.failed) parts.push(`${counts.failed} failed`);
    return parts.join(" · ");
  }

  globalThis.availaNarrationSummary = { itemState, countItems, chapterCounts, bookCounts, missingIds, roleIds, countsText };
})();
