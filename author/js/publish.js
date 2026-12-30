// Merging a branch into manuscript, staging the book and publishing it.
//
// Staging (stage) builds manuscript in the browser, saves the build to the
// book's site branch and puts it on the book's GitHub Pages
// (https://<owner>.github.io/<repo>/): the review copy, for every book,
// before anything goes live. Publishing then takes exactly that staged build:
// - a book an AvailaBooks admin authorized (at admin.availabooks.org) goes to
//   availabooks.org (publishToAvailabooks): the published branch is pointed at
//   the site branch's commit, which takes write access to the book, and
//   publish.availabooks.org checks the authorization, approves that commit and
//   deploys it (github.com/availabooks/availabooks, publisher/ and
//   site/scripts/assemble.mjs);
// - any other book goes on a website in the author's own useMyCloud hub
//   (publishStagedToCloud), at https://site-<name>.<their-subdomain>.workers.dev.
// The build's links and narration are relative, so the same files work on
// GitHub Pages and at the root of the cloud's website.
// Each publish tags the manuscript commit the build came from as an edition
// (edition-YYYY-MM-DD, js/drafts.js tagEdition), so published versions are
// named checkpoints in the book's history.

import { sha1Hex } from "availabooks-build/sha1.js";
import { MANUSCRIPT_BRANCH, PUBLISHED_BRANCH, SITE_BRANCH } from "./github.js";
import { loadBookSource } from "./book-source.js";
import { cachedBlobs } from "./blob-cache.js";
import { fetchTemplate, loadAudio, pagesUrl, publishTarget, runBuild } from "./preview/host.js";
import { PAGES_WORKFLOW, workflowChanges } from "./instructions.js";
import { tagEdition } from "./drafts.js";

const encoder = new TextEncoder();
/** GitHub Pages takes sites up to 1 GB. */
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

export class PublishError extends Error {
  constructor(message, details = {}) {
    super(message);
    Object.assign(this, details);
  }
}

/**
 * The name of a book's website in the author's cloud, from its slug: lowercase letters, digits and
 * dashes, at most 40 characters (the hub's rule for app and website names).
 */
export function websiteName(slug, suffix = "") {
  const base =
    String(slug || "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "book";
  return `${base.slice(0, 40 - suffix.length).replace(/-+$/, "")}${suffix}`;
}

/**
 * Builds manuscript as it is now and checks it.
 * A listed book's narration plays from audio.availabooks.org, which every availabooks.org deploy fills
 * from the audio branch, so its build carries no clips and is the very build availabooks.org serves.
 * Any other book serves its clips from its own audio/ folder.
 * @returns {Promise<{ source, config, where, listed: boolean, audio, result }>}
 * @throws {PublishError} with report (and problems: true when the check found errors).
 */
export async function buildBook({ gh, repo, ignoreProblems = false, progress = () => {} }) {
  const source = await loadBookSource(gh, repo, MANUSCRIPT_BRANCH, { progress });
  const config = JSON.parse(source.texts["config.json"]);
  const where = await publishTarget(repo, config, { strict: true });
  const listed = where.target === "availabooks";
  progress("Reading the page template and narration…");
  const [template, audio] = await Promise.all([fetchTemplate(config), loadAudio(gh, repo)]);
  progress("Building and checking the book…");
  const result = await runBuild({ source, template, slug: where.slug, target: listed ? "availabooks" : "pages", clips: audio.clips }, (text) =>
    progress(text, { detail: true }),
  );
  // The book's config and files go with the check's report, so its problems can be told by chapter title.
  const book = { report: result.report, config, paths: Object.keys(source.files) };
  if (result.buildError) throw new PublishError(`The book didn't build: ${result.buildError}`, book);
  if (result.report.errors && !ignoreProblems) {
    throw new PublishError(`The check found ${result.report.errors} problem(s). They're listed below.`, { ...book, problems: true });
  }
  return { source, config, where, listed, audio, result };
}

/**
 * Starts the book's pages.yml. GitHub answers 404 for a workflow that isn't on the repository's
 * default branch (or that it hasn't noticed yet, just after it was added).
 * @returns {Promise<string | null>} a warning, or null when the workflow started
 */
export async function startPagesWorkflow(gh, repo) {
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
    return `The build is staged, but the workflow that puts it on GitHub Pages couldn't start, so there's no review copy to look at. ${why} Then stage again.`;
  }
}

/**
 * Stages the book: builds manuscript as it is (merging a branch into it is a separate step,
 * mergeIntoManuscript), saves the build to the site branch and puts it on the book's GitHub Pages,
 * the review copy. Publishing takes the site branch, so a review copy GitHub Pages couldn't take (a
 * private repository on GitHub's Free plan, or over 1 GB) is a warning, not a stop.
 * @param {object} options
 * @param {ReturnType<import("./github.js").createGitHub>} options.gh
 * @param {string} options.repo
 * @param {object} options.bundle - gen/instructions.json, for the workflow.
 * @param {boolean} [options.ignoreProblems] - Stage even when the check finds errors.
 * @param {(text: string, options?: { detail?: boolean }) => void} [options.progress]
 * @returns {Promise<{ listed: boolean, slug: string, stagedUrl: string | null, commit: string, siteCommit: string,
 *   uploaded: number, report: object, warnings: string[], missingClips: string[] }>}
 *   stagedUrl: the GitHub Pages copy, or null when it couldn't be put there.
 */
export async function stage({ gh, repo, bundle, ignoreProblems = false, progress = () => {} }) {
  // 0. The workflow that puts the build on GitHub Pages goes into manuscript first, so the build is
  // of manuscript as it ends up: installing it afterwards would leave manuscript a commit ahead of
  // its staged copy, and the book would look changed since it was staged.
  progress("Checking the GitHub Pages workflow…");
  const install = await gh.commitToBranch(repo, MANUSCRIPT_BRANCH, ({ files, readText }) => workflowChanges(bundle, PAGES_WORKFLOW, files, readText));
  if (install) progress(`Installed ${PAGES_WORKFLOW} in ${MANUSCRIPT_BRANCH}.`);

  // 1. Build manuscript as it is now.
  const built = await buildBook({ gh, repo, ignoreProblems, progress });
  const { result, source, listed, where } = built;

  // 2. The site branch becomes the build.
  progress("Comparing with the last staged build…");
  const warnings = [...result.site.warnings];
  const current = await gh.branchFiles(repo, SITE_BRANCH);
  const existing = new Set(Object.values(current.files).map((file) => file.sha));
  const plan = planSite(result.site, source, listed ? null : built.audio, existing);
  if (plan.missing.length) throw new PublishError(`These files went missing while staging: ${plan.missing.slice(0, 5).join(", ")}. Try again.`);
  progress(`Saving the build to the ${SITE_BRANCH} branch (${plan.upload.length} changed)…`);
  const uploaded = await gh.createBlobs(repo, plan.upload, (done, total) => progress(`${done} of ${total}`, { detail: true }));
  for (const [path, sha] of uploaded) plan.tree[path] = sha;
  const siteCommit = await gh.replaceBranch(repo, SITE_BRANCH, plan.tree, `Staged build of ${MANUSCRIPT_BRANCH} ${source.commitSha.slice(0, 7)}`);

  // 3. pages.yml puts it on the book's GitHub Pages.
  let pagesOk = true;
  if (plan.bytes > PAGES_LIMIT_BYTES) {
    warnings.push(`The book is ${Math.round(plan.bytes / 1e6)} MB, over GitHub Pages' 1 GB limit, so there's no review copy on GitHub Pages. You can still publish it.`);
    pagesOk = false;
  }
  if (pagesOk) {
    progress("Turning on GitHub Pages…");
    try {
      await gh.enablePages(repo);
    } catch (err) {
      // GitHub's Free plan has no Pages for a private repository.
      warnings.push(`GitHub Pages couldn't be turned on (${err.message}), so there's no review copy to look at. A private repository needs a paid GitHub plan for Pages. You can still publish it.`);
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
    const warning = await startPagesWorkflow(gh, repo);
    if (warning) {
      warnings.push(warning);
      pagesOk = false;
    }
  }

  return {
    listed,
    slug: where.slug,
    stagedUrl: pagesOk ? pagesUrl(repo) : null,
    commit: source.commitSha,
    siteCommit: siteCommit.commitSha,
    uploaded: plan.upload.length,
    report: result.report,
    warnings,
    missingClips: result.site.missingClips,
  };
}

const CLOUD_ERRORS = {
  hosting_not_connected:
    "Your cloud can't put websites online yet: turn on app hosting in your cloud's dashboard (Developers tab), then publish again.",
  vault_not_enabled: "Your cloud keeps websites in its File Vault, which isn't turned on. Update your cloud, or add a File Vault from its dashboard, then publish again.",
  not_supported: "Your cloud is one useMyCloud runs for you, and those can't publish websites yet.",
  file_too_large: null, // the hub says which limit, and that a File Vault lifts it
  files_full: null,
  quota_exceeded: null, // the hub's own message says how big and what to do
  scope_required: "Your cloud hasn't let Author Tools publish websites yet. Press \"Let Author Tools publish\", then publish again.",
  not_connected: "Author Tools isn't connected to your cloud. Sign in with your cloud again, then publish.",
};


const MB = 1024 * 1024;
const megabytes = (bytes) => `${(bytes / MB).toFixed(bytes < 10 * MB ? 1 : 0)} MB`;

/**
 * The website's files bigger than the cloud takes, biggest first.
 * @param {Iterable<[string, number]>} sizes - path -> bytes.
 * @param {number | undefined} maxFileBytes
 * @returns {{ path: string, bytes: number }[]}
 */
export function tooBigFiles(sizes, maxFileBytes) {
  if (!maxFileBytes) return [];
  return [...sizes]
    .map(([path, bytes]) => ({ path, bytes }))
    .filter((file) => file.bytes > maxFileBytes)
    .sort((a, b) => b.bytes - a.bytes);
}

/**
 * What to tell the author when files are too big for their cloud. A cloud without a File Vault keeps
 * websites in its database, which takes small files only: a File Vault lifts that.
 * @param {{ path: string, bytes: number }[]} big
 * @param {{ storage?: string, maxFileBytes: number }} limits
 */
export function tooBigMessage(big, { storage, maxFileBytes }) {
  const named = big.slice(0, 3).map((file) => `${file.path} (${megabytes(file.bytes)})`).join(", ");
  const more = big.length > 3 ? ` and ${big.length - 3} more` : "";
  const count = big.length === 1 ? "One file is" : `${big.length} files are`;
  if (storage === "d1") {
    return (
      `Your cloud keeps websites in its database, which takes files up to ${megabytes(maxFileBytes)} each. ${count} bigger: ` +
      `${named}${more}. Add a File Vault from your cloud's dashboard to publish them, then publish again.`
    );
  }
  return `Your cloud takes website files up to ${megabytes(maxFileBytes)} each. ${count} bigger: ${named}${more}. Make ${big.length === 1 ? "it" : "them"} smaller, then publish again.`;
}

/** Plain words for an error from the author's cloud while publishing. */
export function cloudPublishMessage(err) {
  return CLOUD_ERRORS[err?.code] || err?.message || "Your cloud couldn't publish the book.";
}

/**
 * Publishes the staged build (the site branch, exactly as staged) on a website in the author's cloud,
 * for a book availabooks.org doesn't take. Builds nothing: readers get the review copy they checked.
 * @param {object} options
 * @param {ReturnType<import("./github.js").createGitHub>} options.gh
 * @param {ReturnType<import("./vault.js").createVault>} options.vault
 * @param {string} options.repo
 * @param {(text: string, options?: { detail?: boolean }) => void} [options.progress]
 * @param {(shas: string[], progress: (done: number, total: number) => void) => Promise<Map<string, Uint8Array>>} [options.blobs]
 * @returns {Promise<{ name: string, url: string, commit: string | null, siteCommit: string, builtAt: string | null,
 *   publishedAt: string, slug: string }>}
 */
export async function publishStagedToCloud({ gh, vault, repo, progress = () => {}, blobs }) {
  progress("Reading the staged build…");
  const staged = await buildInfo(gh, repo, SITE_BRANCH);
  if (!staged) throw new PublishError("Nothing is staged yet. Stage your book first: publishing puts exactly that version online.");
  if (staged.target && staged.target !== "pages") {
    throw new PublishError("The staged build was made for availabooks.org, so it can't go in your cloud as it is. Stage it again, then publish.");
  }
  const { files } = await gh.branchFiles(repo, SITE_BRANCH);
  const entries = Object.entries(files);

  // Before sending anything: a file the cloud can't take would stop the upload part way.
  const limits = await vault.websiteLimits?.();
  const big = tooBigFiles(
    entries.map(([path, file]) => [path, file.size || 0]),
    limits?.maxFileBytes,
  );
  if (big.length) throw new PublishError(tooBigMessage(big, limits), { cloud: "file_too_large", tooBig: big });

  progress("Gathering the staged files…");
  const bytes = await (blobs || ((shas, onProgress) => cachedBlobs(shas, (sha) => gh.blobBytes(repo, sha), onProgress)))(
    entries.map(([, file]) => file.sha),
    (done, total) => progress(`${done} of ${total}`, { detail: true }),
  );
  const website = new Map(entries.map(([path, file]) => [path, bytes.get(file.sha)]));

  const saved = await vault.loadBookSite(repo).catch(() => null);
  const slug = staged.slug || repo.split("/")[1];
  const title = await stagedTitle(gh, repo, files).catch(() => null) || slug;
  const onProgress = ({ stage: step, done, total }) => {
    if (step === "uploading") progress(total ? `Sending to your cloud: ${done} of ${total} changed files` : "Sending to your cloud…");
    else if (step === "publishing") progress("Putting it online…");
    else progress("Preparing the files for your cloud…");
  };
  let name = saved?.name || websiteName(slug);
  let site;
  for (let attempt = 1; ; attempt++) {
    try {
      site = await vault.publishWebsite(name, website, { title, onProgress });
      break;
    } catch (err) {
      // Something else in the cloud has the name: the first time only, pick the next free one.
      if (err?.code === "name_taken" && !saved && attempt < 5) {
        name = websiteName(slug, `-${attempt + 1}`);
        continue;
      }
      throw new PublishError(cloudPublishMessage(err), { cloud: err?.code || true });
    }
  }

  const record = {
    name,
    url: site.url,
    commit: staged.commit,
    siteCommit: staged.sha,
    builtAt: staged.builtAt,
    publishedAt: new Date().toISOString(),
    slug,
  };
  await vault.saveBookSite(repo, record);
  return { ...record, edition: await markEdition(gh, repo, staged.commit) };
}

/** The book's title, from the staged build.json's catalog entry. */
async function stagedTitle(gh, repo, files) {
  if (!files["build.json"]) return null;
  return JSON.parse(await gh.blobText(repo, files["build.json"].sha))?.catalog?.title || null;
}

/**
 * Tags the manuscript commit a published build came from as an edition. A tag that can't be made (no commit in
 * the build, a token that can't write tags) doesn't stop the publish: the edition is just left unnamed.
 * @returns {Promise<string | null>} the edition's name
 */
export async function markEdition(gh, repo, commit) {
  if (!commit) return null;
  try {
    return (await tagEdition(gh, repo, commit)).name;
  } catch (err) {
    console.warn(`Couldn't tag the edition of ${repo} at ${commit}:`, err?.message || err);
    return null;
  }
}

/** Puts the published branch back where it was (null: there was none) after a publish availabooks.org didn't take. */
async function restorePublished(gh, repo, sha) {
  try {
    if (sha) await gh.setBranch(repo, PUBLISHED_BRANCH, sha);
    else await gh.deleteBranch(repo, PUBLISHED_BRANCH);
  } catch (err) {
    console.warn(`Couldn't put ${repo}'s ${PUBLISHED_BRANCH} branch back:`, err?.message || err);
  }
}

const PUBLISHER_MESSAGES = {
  "not-listed": "AvailaBooks hasn't authorized this book for availabooks.org, or no longer does. Ask AvailaBooks if you'd like it there.",
  "not-published": "availabooks.org couldn't see this version in your book's repository yet. Try again in a minute.",
  "not-manuscript": "availabooks.org publishes only builds of the manuscript, and this one isn't. Stage the manuscript again, then publish.",
  "not-ready": "availabooks.org isn't taking books right now. Try again later, or ask AvailaBooks.",
  unreachable: "Couldn't reach availabooks.org's publisher. Check your connection and try again.",
};

/**
 * Publishes an authorized book's staged build (the site branch) to availabooks.org. The published branch is
 * pointed at it first: only someone with write access to the book can do that, and publish.availabooks.org approves
 * only that branch's commit, so nobody else can publish the book. It then checks AvailaBooks authorized the book and
 * approves that very commit, so readers there get exactly the review copy. When it doesn't, the published branch goes
 * back to where it was, so the book doesn't look published. Builds nothing.
 * @param {object} options
 * @param {(repository: string, commit: string) => Promise<{ status: string }>} options.approve
 *   live-watch.js requestApproval
 * @param {(ms: number) => Promise<void>} [options.wait]
 * @returns {Promise<{ slug: string, url: string, siteCommit: string, commit: string | null, builtAt: string | null,
 *   deploy: string }>}
 */
export async function publishToAvailabooks({ gh, repo, approve, progress = () => {}, wait = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const where = await publishTarget(repo, {}, { strict: true });
  if (where.target !== "availabooks") throw new PublishError(PUBLISHER_MESSAGES["not-listed"], { status: "not-listed" });
  progress("Reading the staged build…");
  const staged = await buildInfo(gh, repo, SITE_BRANCH);
  if (!staged) throw new PublishError("Nothing is staged yet. Stage your book first: availabooks.org takes exactly that version.");
  if (staged.slug !== where.slug || (staged.target && staged.target !== "availabooks")) {
    throw new PublishError(`The staged build wasn't made for availabooks.org's address for this book ('${where.slug}'). Stage it again, then publish.`);
  }
  progress(`Pointing the ${PUBLISHED_BRANCH} branch at it…`);
  const before = await gh.headSha(repo, PUBLISHED_BRANCH);
  if (before !== staged.sha) await gh.setBranch(repo, PUBLISHED_BRANCH, staged.sha);
  progress("Asking availabooks.org to take it…");
  let answer = await approve(repo, staged.sha);
  // GitHub can take a moment to show the publisher where the branch is now.
  for (const ms of [1500, 3000, 6000]) {
    if (answer.status !== "not-published") break;
    await wait(ms);
    answer = await approve(repo, staged.sha);
  }
  if (!["deploying", "live", "approved"].includes(answer.status)) {
    if (before !== staged.sha) await restorePublished(gh, repo, before);
    throw new PublishError(PUBLISHER_MESSAGES[answer.status] || `availabooks.org's publisher answered "${answer.status}".`, { status: answer.status });
  }
  const edition = await markEdition(gh, repo, staged.commit);
  return {
    slug: where.slug,
    url: where.url,
    siteCommit: staged.sha,
    commit: staged.commit,
    builtAt: staged.builtAt,
    deploy: answer.status,
    edition,
  };
}
