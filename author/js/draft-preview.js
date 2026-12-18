// Draft previews: a copy of a draft on a website in the author's own useMyCloud hub, at
// https://site-<book>-<branch>.<their-subdomain>.workers.dev, for co-authors to read before the draft is added
// to the manuscript.
//
// The live preview (js/preview/) stays the author's own: it is built in the browser and shown from
// preview.availabooks.org, which is fast but can't be opened by anyone else. Sharing puts that branch, as it
// is saved now, on a public website in the author's cloud, which the author owns: a book there isn't shown at
// an availabooks.org address, and nobody needs a GitHub account to read it. Each branch keeps its own
// website, so the link a co-author was sent stays the same when the author shares again.
//
// It's built like the preview (target "pages", narration served from the book's own audio/ folder), but
// without the preview's editing marks, and the check's problems don't stop it: it's for reading, not readers.

import { MANUSCRIPT_BRANCH } from "./github.js";
import { loadBookSource } from "./book-source.js";
import { cachedBlobs } from "./blob-cache.js";
import { fetchTemplate, loadAudio, publishTarget, runBuild } from "./preview/host.js";
import { cloudPublishMessage, PublishError, tooBigFiles, tooBigMessage, websiteName } from "./publish.js";

const encoder = new TextEncoder();

/** Asks search engines not to list a draft preview: it's for the co-authors it was sent to. */
export const DRAFT_PREVIEW_ROBOTS = "User-agent: *\nDisallow: /\n";

/**
 * A draft preview's website name: the book's slug, then the branch, in the hub's 40 characters (lowercase
 * letters, digits and dashes). The book's slug is shortened first, so drafts of one book stay apart.
 * @param {string} slug
 * @param {string} branch
 * @param {string} [suffix] - "-2" and so on, when the name is taken
 */
export function draftPreviewName(slug, branch, suffix = "") {
  const part = websiteName(branch, "").slice(0, 30).replace(/-+$/, "") || "draft";
  const room = 40 - part.length - 1 - suffix.length;
  const book = websiteName(slug).slice(0, Math.max(room, 1)).replace(/-+$/, "") || "book";
  return `${book}-${part}${suffix}`;
}

/**
 * What a draft preview's website holds: the build's own files as they are, images from the branch's blobs,
 * narration clips from the audio branch's blobs, and a robots.txt asking not to be listed.
 * @param {{ files: Iterable<[string, string | Uint8Array]>, copies: Iterable<[string, string]>, clips: Iterable<[string, string]> }} site
 * @param {{ images: Record<string, string>, files: Record<string, { size?: number }> }} source
 * @param {{ files: Record<string, { sha: string, size?: number }> } | null} audio
 * @returns {{ data: Map<string, string | Uint8Array>, blobs: Map<string, { sha: string, size: number }>, missing: string[] }}
 *   data: files the build made; blobs: files to download by blob sha; missing: images or clips not found.
 */
export function draftPreviewFiles(site, source, audio) {
  const data = new Map();
  const blobs = new Map();
  const missing = [];
  for (const [path, content] of site.files) data.set(path, content);
  for (const [path, from] of site.copies) {
    const sha = source.images[from];
    if (sha) blobs.set(path, { sha, size: source.files[from]?.size || 0 });
    else missing.push(path);
  }
  for (const [path, id] of site.clips) {
    const file = audio?.files?.[`${id}.mp3`];
    if (file) blobs.set(path, { sha: file.sha, size: file.size || 0 });
    else missing.push(path);
  }
  data.set("robots.txt", DRAFT_PREVIEW_ROBOTS);
  return { data, blobs, missing };
}

const byteLength = (content) => (typeof content === "string" ? encoder.encode(content).length : content.length);

/** Builds a branch as the preview does (no editing marks), for a draft preview. */
async function buildBranch({ gh, repo, branch, progress }) {
  const source = await loadBookSource(gh, repo, branch, { progress });
  const config = JSON.parse(source.texts["config.json"]);
  const where = await publishTarget(repo, config);
  progress("Loading the page template and narration…");
  const [template, audio] = await Promise.all([fetchTemplate(config), loadAudio(gh, repo)]);
  progress("Building the book…");
  const result = await runBuild({ source, template, slug: where.slug, target: "pages", clips: audio.clips }, (text) =>
    progress(text, { detail: true }),
  );
  return { source, config, slug: where.slug, audio, result };
}

/**
 * Shares a branch as a draft preview: builds it as it's saved now and puts it on a public website in the
 * author's cloud, then remembers where (vault.saveDraftPreview). Sharing again updates the same website, and
 * the hub takes only the files it doesn't have yet.
 * @param {object} options
 * @param {ReturnType<import("./github.js").createGitHub>} options.gh
 * @param {ReturnType<import("./vault.js").createVault>} options.vault
 * @param {string} options.repo
 * @param {string} options.branch
 * @param {(text: string, options?: { detail?: boolean }) => void} [options.progress]
 * @param {(shas: string[], progress: (done: number, total: number) => void) => Promise<Map<string, Uint8Array>>} [options.blobs]
 * @param {typeof buildBranch} [options.build] - for tests
 * @returns {Promise<{ name: string, url: string, branch: string, commit: string, savedAt: string | null, sharedAt: string,
 *   missing: string[] }>}
 */
export async function shareDraftPreview({ gh, vault, repo, branch, progress = () => {}, blobs, build = buildBranch }) {
  if (branch === MANUSCRIPT_BRANCH) {
    throw new PublishError("A draft preview is of a draft. To let others read the manuscript, stage it: that makes the review copy.");
  }
  const { source, config, slug, audio, result } = await build({ gh, repo, branch, progress });
  if (result.buildError) throw new PublishError(`The book didn't build: ${result.buildError}`);
  const { data, blobs: wanted, missing } = draftPreviewFiles(result.site, source, audio);

  // Before sending anything: a file the cloud can't take would stop the upload part way.
  const limits = await vault.websiteLimits?.();
  const sizes = [...[...data].map(([path, content]) => [path, byteLength(content)]), ...[...wanted].map(([path, file]) => [path, file.size])];
  const big = tooBigFiles(sizes, limits?.maxFileBytes);
  if (big.length) throw new PublishError(tooBigMessage(big, limits), { cloud: "file_too_large", tooBig: big });

  progress("Gathering the pictures and narration…");
  const shas = [...new Set([...wanted.values()].map((file) => file.sha))];
  const bytes = shas.length
    ? await (blobs || ((list, onProgress) => cachedBlobs(list, (sha) => gh.blobBytes(repo, sha), onProgress)))(shas, (done, total) =>
        progress(`${done} of ${total}`, { detail: true }),
      )
    : new Map();
  const website = new Map(data);
  for (const [path, file] of wanted) website.set(path, bytes.get(file.sha));

  const saved = await vault.loadDraftPreview(repo, branch).catch(() => null);
  const title = `${config.title || slug} (draft preview)`;
  const onProgress = ({ stage: step, done, total }) => {
    if (step === "uploading") progress(total ? `Sending to your cloud: ${done} of ${total} changed files` : "Sending to your cloud…");
    else if (step === "publishing") progress("Putting it online…");
    else progress("Preparing the files for your cloud…");
  };
  let name = saved?.name || draftPreviewName(slug, branch);
  let site;
  for (let attempt = 1; ; attempt++) {
    try {
      site = await vault.publishWebsite(name, website, { title, access: "public", onProgress });
      break;
    } catch (err) {
      // Something else in the cloud has the name: the first time only, pick the next free one.
      if (err?.code === "name_taken" && !saved && attempt < 5) {
        name = draftPreviewName(slug, branch, `-${attempt + 1}`);
        continue;
      }
      throw new PublishError(cloudPublishMessage(err), { cloud: err?.code || true });
    }
  }

  const record = { name, url: site.url, branch, commit: source.commitSha, savedAt: source.savedAt || null, sharedAt: new Date().toISOString() };
  await vault.saveDraftPreview(repo, branch, record);
  return { ...record, missing };
}

/**
 * Stops sharing a draft preview: deletes its website from the author's cloud and forgets it. A website that's
 * already gone isn't an error.
 */
export async function stopDraftPreview({ vault, repo, branch }) {
  const saved = await vault.loadDraftPreview(repo, branch);
  if (saved) {
    try {
      await vault.deleteWebsite(saved.name);
    } catch (err) {
      if (err?.code !== "not_found") throw new PublishError(cloudPublishMessage(err), { cloud: err?.code || true });
    }
  }
  await vault.clearDraftPreview(repo, branch);
}

/**
 * Where a shared draft preview stands against the branch as it is now: "current", "behind" (the branch has
 * saves since; ahead says how many when known), or "added" (the draft is in the manuscript now, so the preview
 * shows writing that's no longer only in the draft).
 * @param {{ commit: string } | null} record
 * @param {{ head: string | null, aheadBy?: number | null, inManuscript?: boolean }} now
 */
export function draftPreviewState(record, { head, aheadBy = null, inManuscript = false }) {
  if (!record) return { state: "none" };
  if (inManuscript) return { state: "added" };
  if (!head || head === record.commit) return { state: "current" };
  return { state: "behind", saves: aheadBy };
}
