// Copied from availabooks/availabooks author/js/github.js by author-hub/scripts/build.mjs. Edit it there.

// GitHub REST calls for the author tools. Everything runs in the browser with
// the author's own token, sent only to api.github.com.
//
// Commits are made with the Git Data API (blobs, a tree, a commit, then the
// branch ref moved), so many files land in one commit. A branch that moves
// under us is never overwritten: commitToBranch rebuilds its commit on top of
// the new head and tries again. The exception is replaceBranch, used for the
// `site` branch, which only ever holds the latest staged build, and setBranch, which points
// `published` at a staged build.
//
// Branches a book repository has:
//   manuscript  the book's source (the default branch); only merges from drafts reach it
//   draft-<login>  each author's draft, where they and their AI write (js/drafts.js)
//   site       the latest staged build (written by Stage; on the book's GitHub Pages)
//   published   the staged build availabooks.org serves, for a listed book (moved by Publish)
//   audio       narration clips: flat <id>.mp3 plus clips.json

const API = "https://api.github.com";
export const AUDIO_BRANCH = "audio";
export const SITE_BRANCH = "site";
export const PUBLISHED_BRANCH = "published";
export const MANUSCRIPT_BRANCH = "manuscript";
export const CLIPS_FILE = "clips.json";
export const CLIP_NAME = /^([0-9a-z]{4,12}(?:-[0-9]+)?)\.mp3$/;

const COMMIT_TRIES = 4;
const BLOB_CONCURRENCY = 6;

export class GitHubError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

/**
 * Whether a deployment branch rule's name ("manuscript", "release/*", "**") covers a branch.
 * GitHub matches these like File.fnmatch: * stays within a path segment, ** crosses them.
 */
export function branchRuleMatches(rule, branch) {
  const pattern = String(rule)
    .split(/(\*\*|\*|\?)/)
    .map((part) => (part === "**" ? ".*" : part === "*" ? "[^/]*" : part === "?" ? "[^/]" : part.replace(/[.+^${}()|[\]\\]/g, "\\$&")))
    .join("");
  return new RegExp(`^${pattern}$`).test(branch);
}

/**
 * @param {string} token
 * @param {{ fetch?: typeof fetch }} [options] - fetch: a stand-in, for tests.
 */
/**
 * The fine-grained token permission a repository API path needs, so a refusal can name it.
 * @returns {{ permission: string, what: string } | null}
 */
export function permissionFor(path) {
  if (/\/repos\/[^/]+\/[^/]+\/pages\b/.test(path)) return { permission: "Pages: Read and write", what: "turn on or read GitHub Pages" };
  if (/\/repos\/[^/]+\/[^/]+\/actions\//.test(path)) return { permission: "Actions: Read and write", what: "start or read the GitHub Pages workflow" };
  if (/\/repos\/[^/]+\/[^/]+\/environments\//.test(path)) return { permission: "Administration: Read and write", what: "change the github-pages environment" };
  if (/\/repos\/[^/]+\/[^/]+\/pulls\b/.test(path)) return { permission: "Pull requests: Read and write", what: "ask for a draft to be reviewed" };
  if (/\/repos\/[^/]+\/[^/]+\/(git|merges|contents)\b/.test(path)) return { permission: "Contents: Read and write", what: "change the book's files" };
  return null;
}

export function createGitHub(token, { fetch: fetchImpl = (...args) => fetch(...args) } = {}) {
  async function call(method, path, body, { accept, allow404 = false, allow = [] } = {}) {
    const request = () =>
      fetchImpl(path.startsWith("http") ? path : `${API}${path}`, {
        method,
        headers: {
          Accept: accept === "raw" ? "application/vnd.github.raw" : accept || "application/vnd.github+json",
          Authorization: `Bearer ${token}`,
          "X-GitHub-Api-Version": "2022-11-28",
          ...(body ? { "Content-Type": "application/json" } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
        cache: "no-store",
      });
    let response;
    try {
      response = await request();
    } catch {
      // No answer at all: a dropped connection, or a GitHub error page without CORS headers (a
      // timeout, say), which the browser hides. Once more after a moment; every call here is safe
      // to repeat (blobs, trees and commits are named by their content).
      await new Promise((resolve) => setTimeout(resolve, 2000));
      try {
        response = await request();
      } catch (err) {
        throw new GitHubError(`Couldn't reach GitHub: ${err.message} (${method} ${path.replace(API, "")})`, 0);
      }
    }
    if (allow404 && response.status === 404) return null;
    if (allow.includes(response.status)) return { status: response.status, body: await response.json().catch(() => null) };
    if (!response.ok) {
      let detail = "";
      try {
        detail = (await response.json()).message || "";
      } catch {
        // not JSON
      }
      throw new GitHubError(explain(response.status, detail, path), response.status);
    }
    if (accept === "raw") return response;
    if (response.status === 204) return null;
    return response.json();
  }

  function explain(status, detail, path) {
    if (status === 401) return "GitHub didn't accept the token. Sign out and sign in with a new one.";
    if (status === 403 && /rate limit/i.test(detail)) return "GitHub's rate limit was reached. Wait a few minutes, then try again.";
    if (status === 403 && /workflow/i.test(detail)) {
      return `GitHub refused to change a workflow file (${detail}). The token needs Workflows: Read and write.`;
    }
    if (status === 403 || (status === 404 && /\/git\/(refs|blobs|trees|commits)/.test(path))) {
      const need = permissionFor(path);
      return need
        ? `This token can't ${need.what} in this repository (${detail || `HTTP ${status}`}). It needs ${need.permission}: edit the token on GitHub ` +
            "(Settings > Developer settings > Fine-grained tokens), give it that permission, and try again."
        : `This token can't do that in this repository (${detail || `HTTP ${status}`}). Check the token's permissions.`;
    }
    return `GitHub: ${detail || `HTTP ${status}`} (${path.replace(API, "")})`;
  }

  const raw = (path) => call("GET", path, null, { accept: "raw" });

  // ----- Account and repositories ------------------------------------------------

  async function user() {
    return call("GET", "/user");
  }

  /**
   * Repositories the token can push to, most recently pushed first.
   * @returns {Promise<{ fullName: string, private: boolean, pushedAt: string, description: string, defaultBranch: string }[]>}
   */
  async function pushableRepos() {
    const repos = [];
    for (let page = 1; page <= 10; page++) {
      const batch = await call("GET", `/user/repos?per_page=100&page=${page}&sort=pushed&affiliation=owner,collaborator,organization_member`);
      repos.push(...batch);
      if (batch.length < 100) break;
    }
    return repos
      .filter((repo) => repo.permissions?.push && !repo.archived)
      .map((repo) => ({
        fullName: repo.full_name,
        private: repo.private,
        pushedAt: repo.pushed_at,
        description: repo.description || "",
        defaultBranch: repo.default_branch,
      }));
  }

  async function repo(fullName) {
    return call("GET", `/repos/${fullName}`);
  }

  /** Whether a path exists on the default branch (cheap: one HEAD-like GET). */
  async function hasFile(fullName, path, ref) {
    const result = await call("GET", `/repos/${fullName}/contents/${encodePath(path)}${ref ? `?ref=${encodeURIComponent(ref)}` : ""}`, null, {
      allow404: true,
    });
    return Boolean(result);
  }

  /**
   * A text file at a branch (or the default branch): its text and blob sha, or
   * null when there is no such file. One call for files up to 1 MB.
   * @returns {Promise<{ text: string, sha: string } | null>}
   */
  async function fileAt(fullName, path, ref) {
    const info = await call("GET", `/repos/${fullName}/contents/${encodePath(path)}${ref ? `?ref=${encodeURIComponent(ref)}` : ""}`, null, {
      allow404: true,
    });
    if (!info || Array.isArray(info) || info.type !== "file") return null;
    // Over 1 MB the contents API leaves the content out; the blob has it.
    const text =
      info.encoding === "base64" && typeof info.content === "string"
        ? new TextDecoder().decode(bytesFromBase64(info.content.replace(/\s/g, "")))
        : await blobText(fullName, info.sha);
    return { text, sha: info.sha };
  }

  // ----- Branches, trees and blobs -----------------------------------------------

  /** A branch's head commit sha, or null when the branch doesn't exist. */
  async function headSha(fullName, branch) {
    const ref = await call("GET", `/repos/${fullName}/git/ref/heads/${encodeURIComponent(branch)}`, null, { allow404: true });
    return ref ? ref.object.sha : null;
  }

  /** @returns {Promise<{ name: string, sha: string }[]>} */
  async function listBranches(fullName) {
    const branches = [];
    for (let page = 1; page <= 10; page++) {
      const batch = await call("GET", `/repos/${fullName}/branches?per_page=100&page=${page}`);
      branches.push(...batch.map((branch) => ({ name: branch.name, sha: branch.commit.sha })));
      if (batch.length < 100) break;
    }
    return branches;
  }

  /** A commit: its tree, parents, message, author and date. */
  async function commit(fullName, sha) {
    return call("GET", `/repos/${fullName}/git/commits/${sha}`);
  }

  /**
   * Every file in a commit's tree, by path: { sha, size, mode }.
   * @returns {Promise<{ commitSha: string | null, treeSha: string | null, savedAt: string | null, files: Record<string, { sha: string, size: number, mode: string }> }>}
   */
  async function treeFiles(fullName, commitSha) {
    if (!commitSha) return { commitSha: null, treeSha: null, savedAt: null, files: {} };
    const info = await commit(fullName, commitSha);
    const tree = await call("GET", `/repos/${fullName}/git/trees/${info.tree.sha}?recursive=1`);
    if (tree.truncated) throw new GitHubError("This branch has too many files for GitHub to list in one go.", 0);
    const files = {};
    for (const entry of tree.tree) {
      if (entry.type === "blob") files[entry.path] = { sha: entry.sha, size: entry.size, mode: entry.mode };
    }
    // When the commit was made: the time the author's AI (or the author) saved this writing.
    const savedAt = info.committer?.date || info.author?.date || null;
    return { commitSha, treeSha: info.tree.sha, savedAt, files };
  }

  /** A branch's files (see treeFiles); empty when there is no branch. */
  async function branchFiles(fullName, branch) {
    return treeFiles(fullName, await headSha(fullName, branch));
  }

  async function blobBytes(fullName, sha) {
    const response = await raw(`/repos/${fullName}/git/blobs/${sha}`);
    return new Uint8Array(await response.arrayBuffer());
  }

  async function blobText(fullName, sha) {
    return new TextDecoder().decode(await blobBytes(fullName, sha));
  }

  async function createBlob(fullName, bytes) {
    const { sha } = await call("POST", `/repos/${fullName}/git/blobs`, { content: base64FromBytes(bytes), encoding: "base64" });
    return sha;
  }

  async function createTextBlob(fullName, text) {
    const { sha } = await call("POST", `/repos/${fullName}/git/blobs`, { content: text, encoding: "utf-8" });
    return sha;
  }

  /**
   * Uploads many files as blobs, a few at a time.
   * @param {string} fullName
   * @param {[string, string | Uint8Array][]} entries - path -> text or bytes.
   * @param {(done: number, total: number) => void} [progress]
   * @returns {Promise<Map<string, string>>} path -> blob sha.
   */
  async function createBlobs(fullName, entries, progress = () => {}) {
    const shas = new Map();
    let next = 0;
    async function worker() {
      while (next < entries.length) {
        const [path, data] = entries[next++];
        shas.set(path, typeof data === "string" ? await createTextBlob(fullName, data) : await createBlob(fullName, data));
        progress(shas.size, entries.length);
      }
    }
    await Promise.all(Array.from({ length: Math.min(BLOB_CONCURRENCY, entries.length) }, worker));
    return shas;
  }

  /**
   * One commit on a branch, made from the branch as it is now. `plan` gets the
   * current files (and a reader for text files) and returns the changes, or
   * null for nothing to do. It may throw to refuse. Retried on top of anyone
   * else's push.
   * @param {string} fullName
   * @param {string} branch
   * @param {(current: { files: Record<string, { sha: string, size: number }>, readText: (path: string) => Promise<string | null>,
 *   commitSha: string | null }) =>
   *   Promise<{ message: string, put?: Record<string, string>, putText?: Record<string, string>, remove?: string[] } | null>} plan
   *   put: path -> blob sha already created; putText: path -> text; remove: paths.
   * @returns {Promise<{ commitSha: string, files: Record<string, string> } | null>} The new commit and
   *   every put file's blob sha; null when the plan had nothing to do.
   */
  async function commitToBranch(fullName, branch, plan) {
    for (let attempt = 1; ; attempt++) {
      const current = await branchFiles(fullName, branch);
      const readText = async (path) => (current.files[path] ? blobText(fullName, current.files[path].sha) : null);
      const changes = await plan({ files: current.files, readText, commitSha: current.commitSha });
      if (!changes) return null;

      const entries = [];
      const shas = {};
      for (const [path, sha] of Object.entries(changes.put || {})) {
        entries.push({ path, mode: "100644", type: "blob", sha });
        shas[path] = sha;
      }
      for (const [path, text] of Object.entries(changes.putText || {})) {
        if (current.files[path] && (await readText(path)) === text) continue;
        const sha = await createTextBlob(fullName, text);
        entries.push({ path, mode: "100644", type: "blob", sha });
        shas[path] = sha;
      }
      for (const path of changes.remove || []) {
        if (current.files[path]) entries.push({ path, mode: "100644", type: "blob", sha: null });
      }
      if (entries.length === 0) return null;

      const tree = await call("POST", `/repos/${fullName}/git/trees`, {
        ...(current.treeSha ? { base_tree: current.treeSha } : {}),
        tree: entries,
      });
      const made = await call("POST", `/repos/${fullName}/git/commits`, {
        message: changes.message,
        tree: tree.sha,
        parents: current.commitSha ? [current.commitSha] : [],
      });
      try {
        if (current.commitSha) {
          await call("PATCH", `/repos/${fullName}/git/refs/heads/${encodeURIComponent(branch)}`, { sha: made.sha, force: false });
        } else {
          await call("POST", `/repos/${fullName}/git/refs`, { ref: `refs/heads/${branch}`, sha: made.sha });
        }
        return { commitSha: made.sha, files: shas };
      } catch (err) {
        // 422: someone else moved the branch (or made it) first. Rebuild on theirs.
        if (err.status !== 422 || attempt >= COMMIT_TRIES) throw err;
      }
    }
  }

  /**
   * Makes a branch hold exactly these files, as one commit with no parent,
   * replacing whatever it had (its old commits are dropped). For `site`,
   * which only ever holds the latest build.
   * @param {string} fullName
   * @param {string} branch
   * @param {Record<string, string>} files - path -> blob sha.
   * @param {string} message
   */
  /**
   * Makes a branch hold exactly these files, in one commit with no parents.
   * @param {Record<string, string | { tree: string }>} files - path -> blob sha, or { tree: sha } to
   *   put an existing tree (a whole folder) at that path.
   */
  async function replaceBranch(fullName, branch, files, message) {
    const tree = await call("POST", `/repos/${fullName}/git/trees`, {
      tree: Object.entries(files).map(([path, sha]) =>
        typeof sha === "string" ? { path, mode: "100644", type: "blob", sha } : { path, mode: "040000", type: "tree", sha: sha.tree },
      ),
    });
    const made = await call("POST", `/repos/${fullName}/git/commits`, { message, tree: tree.sha, parents: [] });
    const exists = await headSha(fullName, branch);
    if (exists) {
      await call("PATCH", `/repos/${fullName}/git/refs/heads/${encodeURIComponent(branch)}`, { sha: made.sha, force: true });
    } else {
      await call("POST", `/repos/${fullName}/git/refs`, { ref: `refs/heads/${branch}`, sha: made.sha });
    }
    return { commitSha: made.sha, treeSha: tree.sha };
  }

  /** Points a branch at a commit, making the branch if it doesn't exist; it may move anywhere. */
  async function setBranch(fullName, branch, sha) {
    if (await headSha(fullName, branch)) {
      await call("PATCH", `/repos/${fullName}/git/refs/heads/${encodeURIComponent(branch)}`, { sha, force: true });
    } else {
      await call("POST", `/repos/${fullName}/git/refs`, { ref: `refs/heads/${branch}`, sha });
    }
  }

  /**
   * How `head` relates to `base`.
   * @returns {Promise<{ status: string, aheadBy: number, behindBy: number, files: string[], authors: string[] | null }>}
   *   authors: the GitHub logins that wrote `head`'s own commits, lower case; null when that isn't known for every
   *   one of them (GitHub lists at most 250, and a commit's email may belong to no account).
   */
  async function compare(fullName, base, head) {
    const result = await call("GET", `/repos/${fullName}/compare/${encodeURIComponent(base)}...${encodeURIComponent(head)}`);
    const logins = (result.commits || []).map((c) => c.author?.login?.toLowerCase());
    return {
      status: result.status,
      aheadBy: result.ahead_by,
      behindBy: result.behind_by,
      mergeBase: result.merge_base_commit?.sha || null,
      files: (result.files || []).map((file) => file.filename),
      commits: (result.commits || []).map((c) => ({ sha: c.sha, message: c.commit.message, date: c.commit.author?.date })),
      authors: logins.length === result.ahead_by && logins.every(Boolean) ? [...new Set(logins)] : null,
    };
  }

  /**
   * Merges `head` into `base` on GitHub.
   * @returns {Promise<{ merged: boolean, upToDate?: boolean, conflict?: boolean, sha?: string }>}
   */
  async function merge(fullName, base, head, message) {
    const result = await call("POST", `/repos/${fullName}/merges`, { base, head, commit_message: message }, { allow: [204, 409] });
    if (result === null || result.status === 204) return { merged: false, upToDate: true };
    if (result.status === 409) return { merged: false, conflict: true };
    return { merged: true, sha: result.sha };
  }

  async function deleteBranch(fullName, branch) {
    await call("DELETE", `/repos/${fullName}/git/refs/heads/${encodeURIComponent(branch)}`);
  }

  // ----- Drafts, versions and editions (js/drafts.js) ------------------------------

  /**
   * A tree: `changes` on top of `baseTree`. Returns baseTree itself when there are no changes.
   * @param {Record<string, { sha: string, mode?: string } | null>} changes - path -> blob to put, or null to remove.
   */
  async function createTree(fullName, baseTree, changes) {
    const tree = Object.entries(changes).map(([path, entry]) => ({ path, mode: entry?.mode || "100644", type: "blob", sha: entry ? entry.sha : null }));
    if (tree.length === 0 && baseTree) return baseTree;
    const made = await call("POST", `/repos/${fullName}/git/trees`, { ...(baseTree ? { base_tree: baseTree } : {}), tree });
    return made.sha;
  }

  /** A commit of `tree` with these parents; returns its sha. */
  async function createCommit(fullName, { message, tree, parents }) {
    const made = await call("POST", `/repos/${fullName}/git/commits`, { message, tree, parents });
    return made.sha;
  }

  /**
   * Moves a branch to a commit that has the branch's head in its history (never backwards or sideways).
   * @returns {Promise<boolean>} false when the branch moved first (GitHub's 422), so the caller can start again.
   */
  async function moveBranch(fullName, branch, sha) {
    const result = await call("PATCH", `/repos/${fullName}/git/refs/heads/${encodeURIComponent(branch)}`, { sha, force: false }, { allow: [422] });
    return result?.status !== 422;
  }

  /**
   * A branch's recent commits, newest first: its saved versions.
   * @returns {Promise<{ sha: string, message: string, date: string | null, author: string | null, parents: string[] }[]>}
   */
  async function listCommits(fullName, branch, perPage = 30) {
    const list = await call("GET", `/repos/${fullName}/commits?sha=${encodeURIComponent(branch)}&per_page=${perPage}`);
    return list.map((c) => ({
      sha: c.sha,
      message: c.commit.message,
      date: c.commit.committer?.date || c.commit.author?.date || null,
      author: c.author?.login || c.commit.author?.name || null,
      parents: (c.parents || []).map((p) => p.sha),
    }));
  }

  /** Makes a tag (a lightweight one) at a commit. False when the name is taken. */
  async function createTag(fullName, name, sha) {
    const result = await call("POST", `/repos/${fullName}/git/refs`, { ref: `refs/tags/${name}`, sha }, { allow: [422] });
    return result?.status !== 422;
  }

  /** The tags whose names start with `prefix`. @returns {Promise<{ name: string, sha: string }[]>} */
  async function tagsStartingWith(fullName, prefix) {
    const refs = await call("GET", `/repos/${fullName}/git/matching-refs/tags/${encodeURIComponent(prefix)}`);
    return refs.map((ref) => ({ name: ref.ref.replace(/^refs\/tags\//, ""), sha: ref.object.sha }));
  }

  /**
   * The open pull request from `head` into `base`, made if there is none.
   * @returns {Promise<{ number: number, url: string, created: boolean }>}
   */
  async function openPull(fullName, { head, base, title, body = "" }) {
    const owner = fullName.split("/")[0];
    const open = await call("GET", `/repos/${fullName}/pulls?state=open&head=${encodeURIComponent(`${owner}:${head}`)}&base=${encodeURIComponent(base)}`);
    if (open.length) return { number: open[0].number, url: open[0].html_url, created: false };
    const made = await call("POST", `/repos/${fullName}/pulls`, { head, base, title, body });
    return { number: made.number, url: made.html_url, created: true };
  }

  // ----- Creating a book ---------------------------------------------------------

  /**
   * Makes a repository, with an initial commit (GitHub's Git Data API can't
   * write to an empty repository): under the signed-in account, or under an
   * organization when `org` is given.
   */
  async function createRepo({ name, description = "", isPrivate = false, org = null }) {
    const body = { name, description, private: isPrivate, auto_init: true, has_wiki: false };
    return call("POST", org ? `/orgs/${encodeURIComponent(org)}/repos` : "/user/repos", body);
  }

  async function setDefaultBranch(fullName, branch) {
    return call("PATCH", `/repos/${fullName}`, { default_branch: branch });
  }

  /**
   * Makes a new branch holding exactly these text files, as one commit with no parent, in three
   * requests (the texts go inline in the tree, with no request per blob): for a new book from a
   * Worker, which may make only 50 requests per call.
   * @param {Record<string, string>} texts - path -> text.
   * @returns {Promise<{ commitSha: string }>}
   */
  async function startBranch(fullName, branch, texts, message) {
    const tree = await call("POST", `/repos/${fullName}/git/trees`, {
      tree: Object.entries(texts).map(([path, content]) => ({ path, mode: "100644", type: "blob", content })),
    });
    const made = await call("POST", `/repos/${fullName}/git/commits`, { message, tree: tree.sha, parents: [] });
    await call("POST", `/repos/${fullName}/git/refs`, { ref: `refs/heads/${branch}`, sha: made.sha });
    return { commitSha: made.sha };
  }

  // ----- GitHub Pages and Actions ------------------------------------------------

  /** The repository's Pages settings, or null when Pages is off. */
  async function pages(fullName) {
    return call("GET", `/repos/${fullName}/pages`, null, { allow404: true });
  }

  /** Turns Pages on, deployed by GitHub Actions (or switches it to that). */
  async function enablePages(fullName) {
    const existing = await pages(fullName);
    if (!existing) {
      return call("POST", `/repos/${fullName}/pages`, { build_type: "workflow" });
    }
    if (existing.build_type !== "workflow") {
      await call("PUT", `/repos/${fullName}/pages`, { build_type: "workflow" });
    }
    return pages(fullName);
  }

  /**
   * Lets a branch deploy to the repository's github-pages environment, when that environment
   * only lets some branches deploy (a "custom" deployment branch rule) and none of them is this
   * one. An environment GitHub hasn't made yet, or one with no rule, already lets it.
   * Needs Administration: Read and write (a classic token's repo scope).
   * @returns {Promise<boolean>} true when a rule was added
   */
  async function allowPagesBranch(fullName, branch) {
    const environment = await call("GET", `/repos/${fullName}/environments/github-pages`, null, { allow404: true });
    const policy = environment?.deployment_branch_policy;
    if (!policy?.custom_branch_policies) return false;
    const path = `/repos/${fullName}/environments/github-pages/deployment-branch-policies`;
    const existing = await call("GET", `${path}?per_page=100`);
    const rules = (existing?.branch_policies || []).filter((rule) => (rule.type || "branch") === "branch");
    if (rules.some((rule) => branchRuleMatches(rule.name, branch))) return false;
    await call("POST", path, { name: branch, type: "branch" });
    return true;
  }

  /** Starts a workflow_dispatch workflow (by file name) on a branch. */
  async function dispatchWorkflow(fullName, workflowFile, ref, inputs = {}) {
    await call("POST", `/repos/${fullName}/actions/workflows/${encodeURIComponent(workflowFile)}/dispatches`, { ref, inputs });
  }

  /**
   * A workflow's recent runs, newest first; [] when the workflow doesn't exist.
   * @returns {Promise<{ id: number, status: string, conclusion: string | null, url: string, createdAt: string, event: string }[]>}
   */
  async function workflowRuns(fullName, workflowFile, perPage = 5) {
    const result = await call("GET", `/repos/${fullName}/actions/workflows/${encodeURIComponent(workflowFile)}/runs?per_page=${perPage}`, null, {
      allow404: true,
    });
    return (result?.workflow_runs || []).map((run) => ({
      id: run.id,
      status: run.status,
      conclusion: run.conclusion,
      url: run.html_url,
      createdAt: run.created_at,
      event: run.event,
    }));
  }

  // ----- Narration (the audio branch) --------------------------------------------

  /**
   * Adds clips (and removes others) in one commit, keeping clips.json in step.
   * @param {string} fullName
   * @param {{ id: string, bytes: ArrayBuffer | Uint8Array, ms?: number | null,
   *   voice?: string | null, role?: string | null, speed?: number | null }[]} adds
   *   voice, role (heading or body) and speed say how a clip was made; a clip
   *   uploaded by hand has none.
   * @param {string[]} [removeIds]
   * @param {(text: string) => void} [progress]
   */
  async function saveClips(fullName, adds, removeIds = [], progress = () => {}) {
    // Blobs are made once; only the tree and commit are redone on a retry.
    const blobShas = await createBlobs(
      fullName,
      adds.map((clip) => [clip.id, clip.bytes instanceof Uint8Array ? clip.bytes : new Uint8Array(clip.bytes)]),
      (done, total) => progress(`Uploading ${done} of ${total}…`),
    );
    progress("Committing…");

    const added = today();
    return commitToBranch(fullName, AUDIO_BRANCH, async ({ files, readText }) => {
      const clips = parseClips(await readText(CLIPS_FILE));
      const put = {};
      for (const clip of adds) {
        put[`${clip.id}.mp3`] = blobShas.get(clip.id);
        clips[clip.id] = {
          bytes: clip.bytes.byteLength,
          ...(clip.ms ? { ms: Math.round(clip.ms) } : {}),
          added,
          ...(clip.voice ? { voice: clip.voice } : {}),
          ...(clip.role ? { role: clip.role } : {}),
          ...(typeof clip.speed === "number" ? { speed: clip.speed } : {}),
        };
      }
      const remove = [];
      for (const id of removeIds) {
        delete clips[id];
        if (files[`${id}.mp3`]) remove.push(`${id}.mp3`);
      }
      const parts = [];
      if (adds.length) parts.push(`${adds.length} clip(s) recorded`);
      if (remove.length) parts.push(`${remove.length} removed`);
      return {
        message: `Narration: ${parts.join(", ") || "clips.json"} (author tools)`,
        put,
        putText: { [CLIPS_FILE]: clipsJson(clips) },
        remove,
      };
    });
  }

  /**
   * A JSON file on the audio branch with its version (blob sha) for the next
   * write; { data: null, version: null } when it doesn't exist.
   */
  async function readJson(fullName, name) {
    const { files } = await branchFiles(fullName, AUDIO_BRANCH);
    if (!files[name]) return { data: null, version: null };
    const text = await blobText(fullName, files[name].sha);
    return { data: JSON.parse(text), version: files[name].sha };
  }

  /**
   * Writes a JSON file on the audio branch, only if it is still at `version`
   * (null: doesn't exist yet). Resolves to { ok: true, version } or
   * { ok: false, conflict: { data, version } }.
   */
  async function writeJson(fullName, name, data, version) {
    let conflict = null;
    const result = await commitToBranch(fullName, AUDIO_BRANCH, async ({ files, readText }) => {
      const currentVersion = files[name]?.sha || null;
      if (currentVersion !== (version || null)) {
        const text = await readText(name);
        conflict = { data: text ? JSON.parse(text) : null, version: currentVersion };
        return null;
      }
      return { message: `Narration: ${name} updated (author tools)`, putText: { [name]: `${JSON.stringify(data, null, 1)}\n` } };
    });
    if (conflict) return { ok: false, conflict };
    return { ok: true, version: result ? result.files[name] : version };
  }

  return {
    user,
    pushableRepos,
    repo,
    hasFile,
    headSha,
    listBranches,
    commit,
    treeFiles,
    branchFiles,
    blobBytes,
    blobText,
    fileAt,
    createBlob,
    createTextBlob,
    createBlobs,
    commitToBranch,
    replaceBranch,
    setBranch,
    compare,
    merge,
    deleteBranch,
    createTree,
    createCommit,
    moveBranch,
    listCommits,
    createTag,
    tagsStartingWith,
    openPull,
    createRepo,
    setDefaultBranch,
    startBranch,
    pages,
    enablePages,
    allowPagesBranch,
    dispatchWorkflow,
    workflowRuns,
    saveClips,
    readJson,
    writeJson,
  };
}

function encodePath(path) {
  return path.split("/").map(encodeURIComponent).join("/");
}

export function parseClips(text) {
  if (!text) return {};
  try {
    return JSON.parse(text) || {};
  } catch {
    return {};
  }
}

/** clips.json as the audio tools write it: ids sorted, one-space indent. */
export function clipsJson(clips) {
  const sorted = Object.fromEntries(Object.keys(clips).sort().map((id) => [id, clips[id]]));
  return `${JSON.stringify(sorted, null, 1)}\n`;
}

function today() {
  return new Date().toISOString().slice(0, 10);
}

export function base64FromBytes(bytes) {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let binary = "";
  for (let i = 0; i < view.length; i += 0x8000) {
    binary += String.fromCharCode.apply(null, view.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

export function bytesFromBase64(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}
