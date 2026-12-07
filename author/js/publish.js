// Merging a branch into manuscript, and publishing the book: build
// manuscript in the browser, make the site branch hold exactly that build,
// then start the book repository's workflow, which puts it online (GitHub
// Pages, or availabooks.org for books in its catalog).

import { sha1Hex } from "availabooks-build/sha1.js";
import { MANUSCRIPT_BRANCH, SITE_BRANCH } from "./github.js";
import { loadBookSource } from "./book-source.js";
import { fetchTemplate, loadAudio, publishTarget, runBuild } from "./preview/host.js";
import { AVAILABOOKS_WORKFLOW, PAGES_WORKFLOW, workflowChanges } from "./instructions.js";

const encoder = new TextEncoder();
const PAGES_LIMIT_BYTES = 1000 * 1000 * 1000;

/** A file's git blob sha, as GitHub will name it. */
export function gitBlobSha(data) {
  const bytes = typeof data === "string" ? encoder.encode(data) : data;
  const header = encoder.encode(`blob ${bytes.length}\0`);
  const all = new Uint8Array(header.length + bytes.length);
  all.set(header);
  all.set(bytes, header.length);
  return sha1Hex(all);
}

/**
 * The site branch's tree for a build, and which generated files need
 * uploading. Images reuse the source's blobs and clips the audio branch's;
 * a generated file whose blob the repository already has (from the last
 * publish) isn't uploaded again.
 * @param {object} site - The worker's site (lists of [key, value]).
 * @param {{ images: Record<string, string>, files: Record<string, { size: number }> }} source
 * @param {{ files: Record<string, { sha: string, size: number }> } | null} audio
 * @param {Set<string>} existing - Blob shas already in the repository.
 * @returns {{ tree: Record<string, string>, upload: [string, string | Uint8Array][], bytes: number, missing: string[] }}
 *   tree: path -> blob sha; upload: files to create; missing: copies/clips whose blob wasn't found.
 */
export function planSite(site, source, audio, existing) {
  const tree = {};
  const upload = [];
  const missing = [];
  let bytes = 0;
  for (const [path, data] of site.files) {
    const sha = gitBlobSha(data);
    tree[path] = sha;
    bytes += typeof data === "string" ? encoder.encode(data).length : data.length;
    if (!existing.has(sha)) upload.push([path, data]);
  }
  for (const [path, from] of site.copies) {
    const sha = source.images[from];
    if (!sha) missing.push(path);
    else {
      tree[path] = sha;
      bytes += source.files[from]?.size || 0;
    }
  }
  for (const [path, id] of site.clips) {
    const file = audio?.files[`${id}.mp3`];
    if (!file) missing.push(path);
    else {
      tree[path] = file.sha;
      bytes += file.size || 0;
    }
  }
  return { tree, upload, bytes, missing };
}

/**
 * Merges a branch into manuscript on GitHub.
 * @returns {Promise<{ merged: boolean, upToDate?: boolean, sha?: string }>}
 * @throws {PublishError} with conflict: true when the two changed the same lines.
 */
export async function mergeIntoManuscript(gh, repo, branch) {
  const result = await gh.merge(repo, MANUSCRIPT_BRANCH, branch, `Merge ${branch} into ${MANUSCRIPT_BRANCH} (Author Tools)`);
  if (result.conflict) {
    throw new PublishError(
      `${branch} and ${MANUSCRIPT_BRANCH} both changed the same lines, so they can't be merged automatically. Ask your AI assistant to "merge ${MANUSCRIPT_BRANCH} into this branch and resolve the conflicts" and push, then merge again.`,
      { conflict: true },
    );
  }
  return result;
}

/** The manuscript commit the site branch was last built from (its build.json), or null. */
export async function lastPublished(gh, repo) {
  const { files } = await gh.branchFiles(repo, SITE_BRANCH);
  if (!files["build.json"]) return null;
  try {
    const info = JSON.parse(await gh.blobText(repo, files["build.json"].sha));
    return { commit: info.commit || null, builtAt: info.builtAt || null, target: info.target || null };
  } catch {
    return null;
  }
}

/**
 * config.json's text with narration turned on ("audioEnabled": true), or null
 * when it's already on. Keeps the rest of the file as it was.
 * @param {string} text
 */
export function withNarrationOn(text) {
  const config = JSON.parse(text);
  if (config.audioEnabled === true) return null;
  return `${JSON.stringify({ ...config, audioEnabled: true }, null, 2)}
`;
}

/**
 * Starts the book's publishing workflow. GitHub answers 404 for a workflow that isn't on the
 * repository's default branch (or that it hasn't noticed yet, just after it was added). For GitHub
 * Pages that workflow does the deploying, so that's an error; for availabooks.org it only records
 * the publish (availabooks.org picks up the site branch on its own), so it's a warning.
 * @returns {Promise<string | null>} a warning, or null when the workflow started
 */
export async function startPublishWorkflow(gh, repo, workflow, target) {
  try {
    await gh.dispatchWorkflow(repo, workflow, MANUSCRIPT_BRANCH);
    return null;
  } catch (err) {
    if (err.status !== 404) throw err;
    const info = await gh.repo(repo).catch(() => null);
    const defaultBranch = info?.default_branch;
    const why =
      defaultBranch && defaultBranch !== MANUSCRIPT_BRANCH
        ? `GitHub only starts workflows on the repository's default branch, which is ${defaultBranch}, not ${MANUSCRIPT_BRANCH}. Make ${MANUSCRIPT_BRANCH} the default branch (the repository's Settings > General > Default branch).`
        : `GitHub hasn't noticed ${workflow} yet, which can take a minute after it's added.`;
    if (target === "pages") {
      throw new PublishError(`The build is saved in the ${SITE_BRANCH} branch, but the workflow that puts it on GitHub Pages couldn't start. ${why} Then publish again.`);
    }
    return `${workflow} couldn't start, so the book's Actions tab won't show this publish. ${why} That doesn't affect availabooks.org, which picks up the ${SITE_BRANCH} branch on its own.`;
  }
}

export class PublishError extends Error {
  constructor(message, details = {}) {
    super(message);
    Object.assign(this, details);
  }
}

/**
 * Publishes the book: builds manuscript as it is (merging a branch into it is
 * a separate step, mergeIntoManuscript).
 * @param {object} options
 * @param {ReturnType<import("./github.js").createGitHub>} options.gh
 * @param {string} options.repo
 * @param {object} options.bundle - gen/instructions.json, for the workflows.
 * @param {boolean} [options.ignoreProblems] - Publish even when the check finds errors.
 * @param {(text: string, options?: { detail?: boolean }) => void} [options.progress] - A new
 *   step, or with detail an update to the running one (steps.js).
 * @returns {Promise<{ target: string, url: string, commit: string, siteCommit: string, workflow: string,
 *   report: object, warnings: string[], missingClips: string[] }>}
 */
export async function publish({ gh, repo, bundle, ignoreProblems = false, progress = () => {} }) {
  // 1. Build manuscript as it is now.
  const source = await loadBookSource(gh, repo, MANUSCRIPT_BRANCH, { progress });
  const config = JSON.parse(source.texts["config.json"]);
  const where = await publishTarget(repo, config, { strict: true });
  progress("Reading the page template and narration…");
  const [template, audio] = await Promise.all([fetchTemplate(config), loadAudio(gh, repo)]);
  progress("Building and checking the book…");
  const result = await runBuild({ source, template, slug: where.slug, target: where.target, clips: audio.clips }, (text) =>
    progress(text, { detail: true }),
  );
  if (result.buildError) throw new PublishError(`The book didn't build: ${result.buildError}`, { report: result.report });
  if (result.report.errors && !ignoreProblems) {
    throw new PublishError(`The check found ${result.report.errors} problem(s). Fix them, or publish anyway.`, { report: result.report, problems: true });
  }

  // 2. The site branch becomes the build.
  progress("Comparing with the last published build…");
  const current = await gh.branchFiles(repo, SITE_BRANCH);
  const existing = new Set(Object.values(current.files).map((file) => file.sha));
  const plan = planSite(result.site, source, where.target === "pages" ? audio : null, existing);
  if (plan.missing.length) throw new PublishError(`These files went missing while publishing: ${plan.missing.slice(0, 5).join(", ")}. Try again.`);
  if (where.target === "pages" && plan.bytes > PAGES_LIMIT_BYTES) {
    throw new PublishError(`The book is ${Math.round(plan.bytes / 1e6)} MB, over GitHub Pages' 1 GB limit. Make its images or narration smaller.`);
  }
  progress(`Uploading changed pages (${plan.upload.length})…`);
  const uploaded = await gh.createBlobs(repo, plan.upload, (done, total) => progress(`${done} of ${total}`, { detail: true }));
  for (const [path, sha] of uploaded) plan.tree[path] = sha;
  progress("Saving the build to the site branch…");
  const siteCommit = await gh.replaceBranch(repo, SITE_BRANCH, plan.tree, `Build of ${MANUSCRIPT_BRANCH} ${source.commitSha.slice(0, 7)} for ${where.target === "pages" ? "GitHub Pages" : "availabooks.org"}`);

  // 3. The workflow puts it online.
  const workflow = where.target === "pages" ? PAGES_WORKFLOW : AVAILABOOKS_WORKFLOW;
  progress("Checking the publishing workflow…");
  const install = await gh.commitToBranch(repo, MANUSCRIPT_BRANCH, ({ files, readText }) => workflowChanges(bundle, workflow, files, readText));
  if (install) progress(`Installed ${workflow} in ${MANUSCRIPT_BRANCH}.`);
  if (where.target === "pages") await gh.enablePages(repo);
  progress("Starting the publishing workflow…");
  const workflowWarning = await startPublishWorkflow(gh, repo, workflow, where.target);

  return {
    target: where.target,
    slug: where.slug,
    url: where.url,
    commit: source.commitSha,
    siteCommit: siteCommit.commitSha,
    workflow,
    uploaded: plan.upload.length,
    report: result.report,
    warnings: workflowWarning ? [...result.site.warnings, workflowWarning] : result.site.warnings,
    missingClips: result.site.missingClips,
  };
}
