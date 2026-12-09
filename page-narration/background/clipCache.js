// A copy of each clip this extension made lately, in chrome.storage.local, so
// the page's Play plays it at once: before Author Tools has committed it, and
// in the new voice after a Regenerate (GitHub's raw files can lag behind).
// Committing is still Author Tools' job; this is only for listening.
//
//   pageNarrationClip:<owner/repo>:<id> → { base64, version }
//   pageNarrationClipIndex              → { [that key]: version }
//
// version is the item's audioVersion (when it was made). content/onPage.js
// reads the copy directly; pruneClipIndex is pure and tested in Node.

export const CLIP_PREFIX = "pageNarrationClip:";
export const CLIP_INDEX_KEY = "pageNarrationClipIndex";
export const KEEP_CLIPS = 300;
export const KEEP_MS = 7 * 24 * 60 * 60 * 1000;

/** The storage key of a clip's copy. */
export function clipKey(repo, id) {
  return `${CLIP_PREFIX}${repo}:${id}`;
}

/**
 * Which copies to keep and which to drop: none older than KEEP_MS, and only
 * the newest KEEP_CLIPS.
 * @param {Record<string, number>} index - key → version
 * @param {number} now
 * @returns {{ index: Record<string, number>, drop: string[] }}
 */
export function pruneClipIndex(index, now) {
  const entries = Object.entries(index || {}).sort((a, b) => b[1] - a[1]);
  const keep = entries.filter(([, version], i) => i < KEEP_CLIPS && now - version <= KEEP_MS);
  const kept = new Set(keep.map(([key]) => key));
  return { index: Object.fromEntries(keep), drop: entries.map(([key]) => key).filter((key) => !kept.has(key)) };
}

/**
 * Keeps a copy of a clip just made. Never throws: without the copy, Play
 * uses the committed file.
 */
export async function rememberClip(repo, id, base64, version) {
  try {
    const key = clipKey(repo, id);
    const stored = await chrome.storage.local.get(CLIP_INDEX_KEY);
    const { index, drop } = pruneClipIndex({ ...stored[CLIP_INDEX_KEY], [key]: version }, Date.now());
    await chrome.storage.local.set({ [key]: { base64, version }, [CLIP_INDEX_KEY]: index });
    if (drop.length) await chrome.storage.local.remove(drop);
  } catch (err) {
    console.warn(`Couldn't keep a copy of clip ${id}: ${err?.message || err}`);
  }
}
