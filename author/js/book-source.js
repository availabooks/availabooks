// Loads a book's source from one of its GitHub branches, as the build needs
// it: the text files it reads (config.json, chapters, assessments,
// skills.yaml) downloaded, and the images only named, by their blob shas.
// The build only asks whether an image exists; the preview downloads an
// image when a page shows it, and publishing reuses its blob as it is.

import { cachedBlobs } from "./blob-cache.js";

/** Whether the build reads a file's text. */
export function isBuildText(path) {
  return (
    path === "config.json" ||
    path === "skills.yaml" ||
    /^chapters\/[^/]+\.md$/i.test(path) ||
    /^assessments\/[^/]+\.json$/i.test(path)
  );
}

export function isImage(path) {
  return path.startsWith("images/");
}

/**
 * @typedef {{
 *   repo: string,
 *   branch: string,
 *   commitSha: string,
 *   savedAt: string | null,
 *   texts: Record<string, string>,
 *   images: Record<string, string>,
 *   files: Record<string, { sha: string, size: number }>,
 * }} BookSource
 *   texts: path -> text; images: path -> blob sha; files: every file on the branch.
 */

/**
 * @param {ReturnType<import("./github.js").createGitHub>} gh
 * @param {string} repo
 * @param {string} branch
 * @param {{ progress?: (text: string) => void }} [options]
 * @returns {Promise<BookSource>}
 */
export async function loadBookSource(gh, repo, branch, { progress = () => {} } = {}) {
  progress(`Reading ${branch}…`);
  const { commitSha, savedAt, files } = await gh.branchFiles(repo, branch);
  if (!commitSha) throw new Error(`${repo} has no branch named ${branch}.`);
  if (!files["config.json"]) throw new Error(`${branch} has no config.json, so it isn't a book.`);

  const textPaths = Object.keys(files).filter(isBuildText);
  const blobs = await cachedBlobs(
    textPaths.map((path) => files[path].sha),
    (sha) => gh.blobBytes(repo, sha),
    (done, total) => progress(`Downloading the book's text: ${done} of ${total} files`, { detail: true }),
  );
  const decoder = new TextDecoder("utf-8");
  const texts = {};
  for (const path of textPaths) texts[path] = decoder.decode(blobs.get(files[path].sha));

  const images = {};
  for (const [path, info] of Object.entries(files)) {
    if (isImage(path)) images[path] = info.sha;
  }
  return { repo, branch, commitSha, savedAt, texts, images, files };
}

/** The repository's slug for the build: config.appSlug, or the repository's name. */
export function bookSlug(config, repo) {
  return config.appSlug || repo.split("/")[1].toLowerCase();
}
