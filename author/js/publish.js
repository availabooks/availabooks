// Merging a branch into manuscript and publishing the book.
//
// Publishing builds manuscript in the browser and puts it on a website in the
// author's own useMyCloud hub (publishToCloud), at
// https://site-<name>.<their-subdomain>.workers.dev: that is where readers
// find the book, and the copy to review. The same build is saved to the book's
// site branch, a record in the repository of what is online. A book an
// AvailaBooks admin authorized (at admin.availabooks.org) can be published to
// availabooks.org too (publishToAvailabooks): publish.availabooks.org checks
// the book is authorized, approves that commit and deploys it, and the
// published branch is pointed at it (github.com/availabooks/availabooks,
// publisher/ and site/scripts/assemble.mjs). Books are no longer put on GitHub
// Pages; a copy put there before stays as it was.

import { sha1Hex } from "availabooks-build/sha1.js";
import { MANUSCRIPT_BRANCH, PUBLISHED_BRANCH, SITE_BRANCH } from "./github.js";
import { loadBookSource } from "./book-source.js";
import { cachedBlobs } from "./blob-cache.js";
import { fetchTemplate, loadAudio, publishTarget, runBuild } from "./preview/host.js";

const encoder = new TextEncoder();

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
 * Every file of a build, with its contents: the pages it made, plus the images and narration clips it
 * reuses from the book's branches (downloaded once and kept in this browser, blob-cache.js).
 * @param {object} options
 * @param {{ files: [string, string | Uint8Array][], copies: Iterable<[string, string]>, clips: Iterable<[string, string]> }} options.site
 * @param {{ images: Record<string, string> }} options.source
 * @param {{ files: Record<string, { sha: string }> } | null} options.audio
 * @param {(shas: string[], progress: (done: number, total: number) => void) => Promise<Map<string, Uint8Array>>} options.blobs
 * @returns {Promise<Map<string, string | Uint8Array>>}
 */
export async function websiteFiles({ site, source, audio, blobs, progress = () => {} }) {
  const out = new Map(site.files);
  const wanted = []; // [path, sha]
  const missing = [];
  for (const [path, from] of site.copies) {
    const sha = source.images[from];
    if (sha) wanted.push([path, sha]);
    else missing.push(path);
  }
  for (const [path, id] of site.clips) {
    const sha = audio?.files[`${id}.mp3`]?.sha;
    if (sha) wanted.push([path, sha]);
    else missing.push(path);
  }
  if (missing.length) throw new PublishError(`These files went missing while publishing: ${missing.slice(0, 5).join(", ")}. Try again.`);
  if (wanted.length) {
    const bytes = await blobs(
      wanted.map(([, sha]) => sha),
      progress,
    );
    for (const [path, sha] of wanted) out.set(path, bytes.get(sha));
  }
  return out;
}

/**
 * Saves a build to the site branch: the record of what is online, and what publishing to availabooks.org
 * takes. Only GitHub sees it; nothing puts the site branch on GitHub Pages any more.
 * @returns {Promise<string>} the site branch's new commit
 */
export async function saveSiteBranch({ gh, repo, built, progress = () => {} }) {
  progress("Comparing with the last saved build…");
  const current = await gh.branchFiles(repo, SITE_BRANCH);
  const existing = new Set(Object.values(current.files).map((file) => file.sha));
  const plan = planSite(built.result.site, built.source, built.listed ? null : built.audio, existing);
  if (plan.missing.length) throw new PublishError(`These files went missing while saving the build: ${plan.missing.slice(0, 5).join(", ")}. Try again.`);
  progress(`Saving the build to the ${SITE_BRANCH} branch (${plan.upload.length} changed)…`);
  const uploaded = await gh.createBlobs(repo, plan.upload, (done, total) => progress(`${done} of ${total}`, { detail: true }));
  for (const [path, sha] of uploaded) plan.tree[path] = sha;
  const commit = await gh.replaceBranch(repo, SITE_BRANCH, plan.tree, `Build of ${MANUSCRIPT_BRANCH} ${built.source.commitSha.slice(0, 7)} (Author Tools)`);
  return commit.commitSha;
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

/** How many bytes a website file takes: text as UTF-8, or the bytes as they are. */
export function byteSize(content) {
  if (typeof content === "string") return new TextEncoder().encode(content).byteLength;
  if (content instanceof Blob) return content.size;
  return content?.byteLength ?? 0;
}

const MB = 1024 * 1024;
const megabytes = (bytes) => `${(bytes / MB).toFixed(bytes < 10 * MB ? 1 : 0)} MB`;

/** The website's files bigger than the cloud takes, biggest first: [{ path, bytes }]. */
export function tooBigFiles(files, maxFileBytes) {
  if (!maxFileBytes) return [];
  return [...files]
    .map(([path, content]) => ({ path, bytes: byteSize(content) }))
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
 * Publishes the book: builds manuscript and puts it on its website in the author's cloud, then saves the
 * build to the site branch (for a listed book, ready to publish to availabooks.org).
 * @param {object} options
 * @param {ReturnType<import("./github.js").createGitHub>} options.gh
 * @param {{ publishWebsite: Function, loadBookSite: Function, saveBookSite: Function }} options.vault - js/vault.js
 * @param {string} options.repo
 * @param {boolean} [options.ignoreProblems] - Publish even when the check finds errors.
 * @param {(text: string, options?: { detail?: boolean }) => void} [options.progress]
 * @param {Function} [options.blobs] - for tests; downloads blobs by sha
 * @returns {Promise<{ name: string, url: string, commit: string, builtAt: string, slug: string, listed: boolean,
 *   siteCommit: string, report: object, warnings: string[], missingClips: string[] }>}
 */
export async function publishToCloud({ gh, vault, repo, ignoreProblems = false, progress = () => {}, blobs }) {
  const built = await buildBook({ gh, repo, ignoreProblems, progress });
  const { result, config, where, listed } = built;

  progress("Gathering the book's pictures and narration…");
  const files = await websiteFiles({
    site: result.site,
    source: built.source,
    audio: listed ? null : built.audio,
    blobs: blobs || ((shas, onProgress) => cachedBlobs(shas, (sha) => gh.blobBytes(repo, sha), onProgress)),
    progress: (done, total) => progress(`${done} of ${total}`, { detail: true }),
  });

  // Before sending anything: a file the cloud can't take would stop the upload part way.
  const limits = await vault.websiteLimits?.();
  const big = tooBigFiles(files, limits?.maxFileBytes);
  if (big.length) throw new PublishError(tooBigMessage(big, limits), { cloud: "file_too_large", tooBig: big });

  const saved = await vault.loadBookSite(repo).catch(() => null);
  const title = config.title || where.slug;
  const onProgress = ({ stage, done, total }) => {
    if (stage === "uploading") progress(total ? `Sending to your cloud: ${done} of ${total} changed files` : "Sending to your cloud…");
    else if (stage === "publishing") progress("Putting it online…");
    else progress("Preparing the files for your cloud…");
  };
  let name = saved?.name || websiteName(where.slug);
  let site;
  for (let attempt = 1; ; attempt++) {
    try {
      site = await vault.publishWebsite(name, files, { title, onProgress });
      break;
    } catch (err) {
      // Something else in the cloud has the name: the first time only, pick the next free one.
      if (err?.code === "name_taken" && !saved && attempt < 5) {
        name = websiteName(where.slug, `-${attempt + 1}`);
        continue;
      }
      throw new PublishError(cloudPublishMessage(err), { cloud: err?.code || true });
    }
  }

  const siteCommit = await saveSiteBranch({ gh, repo, built, progress });
  const record = {
    name,
    url: site.url,
    commit: built.source.commitSha,
    builtAt: new Date().toISOString(),
    slug: where.slug,
    listed,
    siteCommit,
  };
  await vault.saveBookSite(repo, record);
  return { ...record, report: result.report, warnings: [...result.site.warnings], missingClips: result.site.missingClips };
}

const PUBLISHER_MESSAGES = {
  "not-listed": "AvailaBooks hasn't authorized this book for availabooks.org, or no longer does. Ask AvailaBooks if you'd like it there.",
  "not-staged": "availabooks.org couldn't find this build in your book's repository. Publish to your cloud again, then try again.",
  "not-ready": "availabooks.org isn't taking books right now. Try again later, or ask AvailaBooks.",
  unreachable: "Couldn't reach availabooks.org's publisher. Check your connection and try again.",
};

/**
 * Publishes a listed book's saved build (the site branch) to availabooks.org. publish.availabooks.org
 * checks AvailaBooks authorized the book and approves that very commit, so readers there get exactly what is on the author's
 * cloud; then the published branch points at it. Builds nothing.
 * @param {object} options
 * @param {(repository: string, commit: string) => Promise<{ status: string }>} options.approve
 *   live-watch.js requestApproval
 * @returns {Promise<{ slug: string, url: string, siteCommit: string, commit: string | null, builtAt: string | null,
 *   deploy: string }>}
 */
export async function publishToAvailabooks({ gh, repo, approve, progress = () => {} }) {
  const where = await publishTarget(repo, {}, { strict: true });
  if (where.target !== "availabooks") throw new PublishError(PUBLISHER_MESSAGES["not-listed"], { status: "not-listed" });
  progress("Reading the saved build…");
  const staged = await buildInfo(gh, repo, SITE_BRANCH);
  if (!staged) throw new PublishError("Publish the book to your cloud first: availabooks.org takes exactly that build.");
  if (staged.slug !== where.slug) {
    throw new PublishError(`The saved build was made as '${staged.slug}', but availabooks.org lists this book as '${where.slug}'. Publish it to your cloud again.`);
  }
  progress("Asking availabooks.org to take it…");
  const answer = await approve(repo, staged.sha);
  if (!["deploying", "live", "approved"].includes(answer.status)) {
    throw new PublishError(PUBLISHER_MESSAGES[answer.status] || `availabooks.org's publisher answered "${answer.status}".`, { status: answer.status });
  }
  progress(`Pointing the ${PUBLISHED_BRANCH} branch at it…`);
  await gh.setBranch(repo, PUBLISHED_BRANCH, staged.sha);
  return {
    slug: where.slug,
    url: where.url,
    siteCommit: staged.sha,
    commit: staged.commit,
    builtAt: staged.builtAt,
    deploy: answer.status,
  };
}
