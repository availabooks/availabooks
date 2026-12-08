// The job: the book whose staged pages are open, and its clips. Kept in
// chrome.storage.local, so it survives MV3 service worker restarts, and so
// the pages (content/onPage.js) can read it and redraw when it changes.
//
// Job shape:
// {
//   slug: string,               // the staged site's first folder (the repository's name)
//   audioSlug: string,          // the clip namespace the book was built with
//   repository: string | null,  // owner/repo; clips go to its audio branch
//   bookTitle: string, url: string,
//   siteBase: string,           // the folder of the book.json read, no trailing slash;
//                               //   pages under it are this book's
//   siteBuiltAt: string | null, // build.json's builtAt when loaded; staged again since → reload
//   narration: { voices: { heading, body }, speed } | null,  // config.json's, from book.json
//   clipsChecked: boolean,      // Author Tools said which clips exist
//   lastClipCheck: number,      // when it last did
//   voicewaveTabId: number | null,
//   running: boolean,
//   error: string | null,       // why the last run stopped
//   runStartedAt: number,       // clips made since can be reused for repeated text
//   stats: { clips: number, ms: number },
//   chapters: [{
//     href, label, title,
//     items: [{ id, text, role: "heading" | "body", midParagraph, hasExistingAudio,
//               selected, status, error, audioVersion, priority }],
//   }],
// }
// item.selected: asked for and not yet made (queue.js).
// item.priority: when it was asked for; the latest request is made first.
// item.status: "pending" | "generating" | "uploading" | "done" | "failed"

export const JOB_KEY = "pageNarrationJob";
export const LOAD_PROGRESS_KEY = "pageNarrationLoadProgress";

export async function getJob() {
  const { [JOB_KEY]: job } = await chrome.storage.local.get(JOB_KEY);
  return job || null;
}

export async function setJob(job) {
  await chrome.storage.local.set({ [JOB_KEY]: job });
}

/** Shown on the page while a book is loading; null when done. */
export async function setLoadProgress(text) {
  await chrome.storage.local.set({ [LOAD_PROGRESS_KEY]: text });
}
