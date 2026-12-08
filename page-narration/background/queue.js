// Which clip the run makes next, and how a request from the page joins the
// queue. Pure functions of the job (state.js), so they can be tested in Node.

/**
 * The next selected, pending item, with its chapter index: the one asked for
 * on the page most recently (highest priority) first, then book order.
 * @param {any} job
 * @returns {{ chapterIndex: number, item: any } | null}
 */
export function nextItem(job) {
  let best = null;
  for (const [chapterIndex, chapter] of job.chapters.entries()) {
    for (const item of chapter.items) {
      if (item.selected && item.status === "pending" && item.priority && (!best || item.priority > best.item.priority)) {
        best = { chapterIndex, item };
      }
    }
  }
  if (best) return best;
  for (const [chapterIndex, chapter] of job.chapters.entries()) {
    const item = chapter.items.find((candidate) => candidate.selected && candidate.status === "pending");
    if (item) return { chapterIndex, item };
  }
  return null;
}

/**
 * The job with `ids` asked for from the page: each is queued (selected,
 * pending), again if it was made already (Regenerate), ahead of what was
 * queued before, which stays queued.
 * @param {any} job
 * @param {string[]} ids
 * @param {number} now - Date.now(); the request's priority.
 */
export function askForClips(job, ids, now) {
  const wanted = new Set(ids);
  return mapItems(job, (item) => {
    if (!wanted.has(item.id) || item.status === "generating" || item.status === "uploading") return item;
    return { ...item, selected: true, status: "pending", error: null, priority: now };
  });
}

/** The job with nothing queued (what is being made now is finished). */
export function clearQueue(job) {
  return mapItems(job, (item) => (item.selected && item.status === "pending" ? { ...item, selected: false, priority: null } : item));
}

function mapItems(job, change) {
  return { ...job, chapters: job.chapters.map((chapter) => ({ ...chapter, items: chapter.items.map(change) })) };
}
