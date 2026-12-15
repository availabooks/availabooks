// Merging a branch into manuscript, staging and publishing the book.
//
// Stage builds manuscript in the browser, makes the site branch hold exactly
// that build, and starts the book repository's pages.yml, which puts it on the
// book's GitHub Pages. For a book availabooks.org doesn't list, that's where
// readers find it. For a listed book it's a staged copy to review and share,
// and Publish points the published branch at it; availabooks.org copies that
// branch (github.com/availabooks/availabooks, site/scripts/assemble.mjs).

import { sha1Hex } from "availabooks-build/sha1.js";
import { MANUSCRIPT_BRANCH, PUBLISHED_BRANCH, SITE_BRANCH } from "./github.js";
import { loadBookSource } from "./book-source.js";
import { fetchTemplate, loadAudio, pagesUrl, publishTarget, runBuild } from "./preview/host.js";
import { PAGES_WORKFLOW, workflowChanges } from "./instructions.js";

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
 * uploading. Images reuse the source's blobs; a generated file whose blob the
 * repository already has (from the last stage) isn't uploaded again.
 *
 * Narration clips: when the audio branch's root tree is known (audio.treeSha)
 * and holds only files, the site's audio/ folder is that tree, as it is, so
 * GitHub needn't assemble a folder of thousands of clips (a request that big
 * times out). Otherwise each clip reuses the audio branch's blob.
 * @param {object} site - The worker's site (lists of [key, value]).
 * @param {{ images: Record<string, string>, files: Record<string, { size: number }> }} source
 * @param {{ files: Record<string, { sha: string, size: number }>, treeSha?: string } | null} audio
 * @param {Set<string>} existing - Blob shas already in the repository.
 * @returns {{ tree: Record<string, string | { tree: string }>, upload: [string, string | Uint8Array][], bytes: number, missing: string[] }}
 *   tree: path -> blob sha, or { tree } for a whole folder; upload: files to create; missing:
 *   copies/clips whose blob wasn't found.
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
  const clips = [...site.clips];
  const wholeFolder =
    clips.length > 0 &&
    Boolean(audio?.treeSha) &&
    clips.every(([path]) => path.startsWith("audio/") && !path.slice("audio/".length).includes("/")) &&
    Object.keys(audio.files).every((name) => !name.includes("/"));
  for (const [path, id] of clips) {
    const file = audio?.files[`${id}.mp3`];
    if (!file) missing.push(path);
    else if (!wholeFolder) {
      tree[path] = file.sha;
      bytes += file.size || 0;
    }
  }
  if (wholeFolder) {
    tree.audio = { tree: audio.treeSha };
    for (const file of Object.values(audio.files)) bytes += file.size || 0;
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

/**
 * What a branch holding a build (site or published) was built from, from its build.json, or null
 * when the branch doesn't exist or has none.
 * @returns {Promise<{ sha: string, commit: string | null, builtAt: string | null, target: string | null, slug: string | null } | null>}
 */
export async function buildInfo(gh, repo, branch) {
  const { files, commitSha } = await gh.branchFiles(repo, branch);
  if (!commitSha || !files["build.json"]) return null;
  try {
    const info = JSON.parse(await gh.blobText(repo, files["build.json"].sha));
    return { sha: commitSha, commit: info.commit || null, builtAt: info.builtAt || null, target: info.target || null, slug: info.slug || null };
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
 * Starts the book's pages.yml. GitHub answers 404 for a workflow that isn't on the repository's
 * default branch (or that it hasn't noticed yet, just after it was added). For a book that only
 * lives on GitHub Pages that's an error; for a listed book it only means there's no staged copy
 * to look at, so it's a warning.
 * @returns {Promise<string | null>} a warning, or null when the workflow started
 */
export async function startPagesWorkflow(gh, repo, { listed = false } = {}) {
  try {
    await gh.dispatchWorkflow(repo, PAGES_WORKFLOW, MANUSCRIPT_BRANCH);
    return null;
  } catch (err) {
    if (err.status !== 404) throw err;
    const info = await gh.repo(repo).catch(() => null);
    const defaultBranch = info?.default_branch;
    const why =
      defaultBranch && defaultBranch !== MANUSCRIPT_BRANCH
        ? `GitHub only starts workflows on the repository's default branch, which is ${defaultBranch}, not ${MANUSCRIPT_BRANCH}. Make ${MANUSCRIPT_BRANCH} the default branch (the repository's Settings > General > Default branch).`
        : `GitHub hasn't noticed ${PAGES_WORKFLOW} yet, which can take a minute after it's added.`;
    if (!listed) {
      throw new PublishError(`The build is saved in the ${SITE_BRANCH} branch, but the workflow that puts it on GitHub Pages couldn't start. ${why} Then stage again.`);
    }
    return `The build is staged, but the workflow that puts the staged copy on GitHub Pages couldn't start, so there's no staged copy to look at. ${why} You can still publish it.`;
  }
}

export class PublishError extends Error {
  constructor(message, details = {}) {
    super(message);
    Object.assign(this, details);
  }
}

/**
 * Stages the book: builds manuscript as it is (merging a branch into it is a separate step,
 * mergeIntoManuscript), saves the build to the site branch and puts it on the book's GitHub Pages.
 * @param {object} options
 * @param {ReturnType<import("./github.js").createGitHub>} options.gh
 * @param {string} options.repo
 * @param {object} options.bundle - gen/instructions.json, for the workflow.
 * @param {boolean} [options.ignoreProblems] - Stage even when the check finds errors.
 * @param {(text: string, options?: { detail?: boolean }) => void} [options.progress] - A new
 *   step, or with detail an update to the running one (steps.js).
 * @returns {Promise<{ listed: boolean, slug: string, url: string, stagedUrl: string | null, commit: string,
 *   siteCommit: string, uploaded: number, report: object, warnings: string[], missingClips: string[] }>}
 *   url: where readers find the book (availabooks.org for a listed book); stagedUrl: the GitHub Pages
 *   copy, or null when it couldn't be put there.
 */
export async function stage({ gh, repo, bundle, ignoreProblems = false, progress = () => {} }) {
  // 0. The workflow that puts the build on GitHub Pages goes into manuscript first, so the build is
  // of manuscript as it ends up: installing it afterwards would leave manuscript a commit ahead of
  // its staged copy, and the book would look changed since it was staged.
  progress("Checking the GitHub Pages workflow…");
  const install = await gh.commitToBranch(repo, MANUSCRIPT_BRANCH, ({ files, readText }) => workflowChanges(bundle, PAGES_WORKFLOW, files, readText));
  if (install) progress(`Installed ${PAGES_WORKFLOW} in ${MANUSCRIPT_BRANCH}.`);

  // 1. Build manuscript as it is now. A listed book's narration plays from audio.availabooks.org,
  // which every availabooks.org deploy fills from the audio branch, so its staged copy carries no
  // clips: it stays small (a narrated book's clips can be hundreds of MB, more than GitHub Pages'
  // deploy takes) and is the very build availabooks.org serves. Any other book serves its clips
  // from its own audio/ folder.
  const source = await loadBookSource(gh, repo, MANUSCRIPT_BRANCH, { progress });
  const config = JSON.parse(source.texts["config.json"]);
  const where = await publishTarget(repo, config, { strict: true });
  const listed = where.target === "availabooks";
  const target = listed ? "availabooks" : "pages";
  progress("Reading the page template and narration…");
  const [template, audio] = await Promise.all([fetchTemplate(config), loadAudio(gh, repo)]);
  progress("Building and checking the book…");
  const result = await runBuild({ source, template, slug: where.slug, target, clips: audio.clips }, (text) =>
    progress(text, { detail: true }),
  );
  // The book's config and files go with the check's report, so its problems can be told by chapter title.
  const book = { report: result.report, config, paths: Object.keys(source.files) };
  if (result.buildError) throw new PublishError(`The book didn't build: ${result.buildError}`, book);
  if (result.report.errors && !ignoreProblems) {
    throw new PublishError(`The check found ${result.report.errors} problem(s). They're listed below.`, { ...book, problems: true });
  }

  // 2. The site branch becomes the build.
  progress("Comparing with the last staged build…");
  const warnings = [...result.site.warnings];
  const current = await gh.branchFiles(repo, SITE_BRANCH);
  const existing = new Set(Object.values(current.files).map((file) => file.sha));
  const plan = planSite(result.site, source, listed ? null : audio, existing);
  if (plan.missing.length) throw new PublishError(`These files went missing while staging: ${plan.missing.slice(0, 5).join(", ")}. Try again.`);
  let pagesOk = true;
  if (plan.bytes > PAGES_LIMIT_BYTES) {
    const tooBig = `The book is ${Math.round(plan.bytes / 1e6)} MB, over GitHub Pages' 1 GB limit`;
    if (!listed) throw new PublishError(`${tooBig}. Make its images or narration smaller.`);
    warnings.push(`${tooBig}, so there's no staged copy on GitHub Pages. You can still publish it to availabooks.org.`);
    pagesOk = false;
  }
  progress(`Uploading changed pages (${plan.upload.length})…`);
  const uploaded = await gh.createBlobs(repo, plan.upload, (done, total) => progress(`${done} of ${total}`, { detail: true }));
  for (const [path, sha] of uploaded) plan.tree[path] = sha;
  progress(`Saving the build to the ${SITE_BRANCH} branch…`);
  const siteCommit = await gh.replaceBranch(repo, SITE_BRANCH, plan.tree, `Staged build of ${MANUSCRIPT_BRANCH} ${source.commitSha.slice(0, 7)}`);

  // 3. pages.yml puts it on the book's GitHub Pages.
  if (pagesOk) {
    try {
      await gh.enablePages(repo);
    } catch (err) {
      // GitHub's Free plan has no Pages for a private repository.
      if (!listed) throw err;
      warnings.push(`GitHub Pages couldn't be turned on (${err.message}), so there's no staged copy to look at. A private repository needs a paid GitHub plan for Pages. You can still publish it to availabooks.org.`);
      pagesOk = false;
    }
  }
  if (pagesOk) {
    // A github-pages environment that only lets other branches deploy (left from older setups)
    // makes the workflow fail with "Branch manuscript is not allowed to deploy to github-pages".
    try {
      if (await gh.allowPagesBranch(repo, MANUSCRIPT_BRANCH)) progress(`Let ${MANUSCRIPT_BRANCH} deploy to GitHub Pages (the github-pages environment's branch rules).`);
    } catch (err) {
      warnings.push(
        `GitHub Pages may refuse this deploy: the repository's github-pages environment doesn't let ${MANUSCRIPT_BRANCH} deploy, and adding it didn't work (${err.message}). ` +
          `Add it in the repository's Settings > Environments > github-pages > Deployment branches and tags, or give the token Administration: Read and write, then stage again.`,
      );
    }
    progress("Starting the GitHub Pages workflow…");
    const warning = await startPagesWorkflow(gh, repo, { listed });
    if (warning) {
      warnings.push(warning);
      pagesOk = false;
    }
  }

  return {
    listed,
    slug: where.slug,
    url: where.url,
    stagedUrl: pagesOk ? pagesUrl(repo) : null,
    commit: source.commitSha,
    siteCommit: siteCommit.commitSha,
    uploaded: plan.upload.length,
    report: result.report,
    warnings,
    missingClips: result.site.missingClips,
  };
}

/**
 * Publishes a listed book's staged build to availabooks.org: points the published branch at the
 * site branch's commit. Builds nothing, so readers get exactly what was staged. (Author Tools then
 * asks publish.availabooks.org to deploy it; live-watch.js.)
 * @returns {Promise<{ slug: string, url: string, siteCommit: string, commit: string | null, builtAt: string | null }>}
 */
export async function publishStaged({ gh, repo, progress = () => {} }) {
  const where = await publishTarget(repo, {}, { strict: true });
  if (where.target !== "availabooks") {
    throw new PublishError(`availabooks.org doesn't list ${repo}, so there's nothing to publish there: its staged copy on GitHub Pages is where readers find it.`);
  }
  progress("Reading the staged build…");
  const staged = await buildInfo(gh, repo, SITE_BRANCH);
  if (!staged) throw new PublishError(`Nothing is staged yet. Stage ${MANUSCRIPT_BRANCH} first.`);
  if (staged.slug !== where.slug) {
    throw new PublishError(`The staged build was made as '${staged.slug}', but availabooks.org lists this book as '${where.slug}'. Stage it again.`);
  }
  progress(`Pointing the ${PUBLISHED_BRANCH} branch at it…`);
  await gh.setBranch(repo, PUBLISHED_BRANCH, staged.sha);
  return { slug: where.slug, url: where.url, siteCommit: staged.sha, commit: staged.commit, builtAt: staged.builtAt };
}
