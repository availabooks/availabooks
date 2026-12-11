// The tools the Availabooks authoring package gives the owner's AI assistant, through their hub's
// MCP server (listed there as availabooks-author__<tool>). They read the owner's book repositories
// on GitHub and write to working branches, with the GitHub token the owner gave in the app's
// settings (env.GITHUB_TOKEN). They never write to manuscript, site, published or audio, and never
// merge: the author merges, stages and publishes in Author Tools (author.availabooks.org).
//
// makeTools takes createGitHub (author/js/github.js, copied in by scripts/build.mjs) so tests can
// hand it a stand-in fetch.

export const AUTHOR_TOOLS = "https://author.availabooks.org/";
export const MANUSCRIPT = "manuscript";
/** Branches only Author Tools writes: the book's source, its builds and its narration. */
export const PROTECTED_BRANCHES = new Set([MANUSCRIPT, "site", "published", "audio", "gh-pages"]);
/** Folders Author Tools keeps current; a change here would be overwritten. */
export const PROTECTED_FOLDERS = [".github/", ".claude/skills/availabooks/"];
const SKILL_DIR = ".claude/skills/availabooks/";

const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const BRANCH = /^[A-Za-z0-9._/-]{1,200}$/;
const MAX_TEXT = 400_000; // characters returned by read_file
const MAX_LIST = 1000; // paths returned by list_files
const BOOK_CHECKS_PER_CALL = 30; // config.json reads per list_books call (Workers allow 50 subrequests)
const BOOK_CACHE = ["cache", "books"]; // env.CLOUD.data collection and key

/** Whether config.json's text marks its repository as a book (the rule in author/js/book-config.js). */
export function isBookConfig(text) {
  try {
    const config = JSON.parse(text);
    return Boolean(config) && typeof config === "object" && typeof config.availabooksVersion === "number";
  } catch {
    return false;
  }
}

/** The Author Tools link that opens a book on a branch and builds its preview. */
export function previewLink(repo, branch) {
  const url = new URL(AUTHOR_TOOLS);
  url.searchParams.set("repo", repo);
  url.searchParams.set("branch", branch);
  url.searchParams.set("step", "preview");
  url.searchParams.set("build", "1");
  return url.toString();
}

/** A friendly error the assistant can act on. */
export class ToolError extends Error {}

function checkRepo(repo) {
  if (typeof repo !== "string" || !REPO.test(repo)) throw new ToolError('repo must be "owner/name", such as "alice/my-book".');
  return repo;
}

function checkBranchName(branch) {
  if (typeof branch !== "string" || !BRANCH.test(branch) || branch.includes("..") || branch.endsWith("/") || branch.startsWith("/")) {
    throw new ToolError(`"${branch}" isn't a usable branch name: use letters, numbers, dashes, dots and slashes.`);
  }
  return branch;
}

/** A branch the assistant may write to. */
export function checkWorkingBranch(branch) {
  checkBranchName(branch);
  if (PROTECTED_BRANCHES.has(branch)) {
    throw new ToolError(
      `${branch} is written only by Author Tools. Work on your own branch (create_branch), and the author merges it into ${MANUSCRIPT} there.`,
    );
  }
  return branch;
}

/** A file path the assistant may write: relative, no "..", not in a folder Author Tools manages. */
export function checkWritablePath(path) {
  if (typeof path !== "string" || !path || path.length > 300) throw new ToolError("path is required, such as chapters/03-loops.md.");
  if (path.startsWith("/") || path.includes("\\") || path.split("/").some((part) => part === "" || part === "." || part === "..")) {
    throw new ToolError(`"${path}" isn't a path inside the book: use a relative path such as chapters/03-loops.md.`);
  }
  const folder = PROTECTED_FOLDERS.find((prefix) => path.startsWith(prefix));
  if (folder) throw new ToolError(`Files under ${folder} are kept current by Author Tools; put book-specific rules in AGENTS.md instead.`);
  return path;
}

/** fetch for GitHub from a Worker: GitHub requires a User-Agent, and Workers don't take fetch's cache option. */
export function githubFetch(fetchImpl = (...args) => fetch(...args)) {
  return (url, init = {}) => {
    const { cache, ...rest } = init;
    return fetchImpl(url, { ...rest, headers: { ...(rest.headers || {}), "User-Agent": "availabooks-author-package" } });
  };
}

/**
 * @param {{ createGitHub: Function, fetch?: typeof fetch }} deps
 * @returns {object[]} Tools for env.CLOUD.mcp.serve.
 */
export function makeTools({ createGitHub, fetch: fetchImpl }) {
  const http = githubFetch(fetchImpl);

  function github(env) {
    if (!env.GITHUB_TOKEN) {
      throw new ToolError(
        "This app has no GitHub token yet. The owner's cloud asks for it (GitHub token) on the screen where they approve installing the app.",
      );
    }
    return createGitHub(env.GITHUB_TOKEN, { fetch: http });
  }

  async function logActivity(env, entry) {
    try {
      // Keys sort newest first, so a list's first page is the latest activity.
      const key = `${String(1e13 - Date.now()).padStart(13, "0")}-${crypto.randomUUID().slice(0, 8)}`;
      await env.CLOUD.data.put("activity", key, { ...entry, at: new Date().toISOString() });
    } catch (err) {
      console.error("activity log:", err?.message || err);
    }
  }

  async function requireBranch(gh, repo, branch) {
    const head = await gh.headSha(repo, branch);
    if (!head) throw new ToolError(`${repo} has no branch ${branch}. list_branches shows its branches; create_branch makes one.`);
    return head;
  }

  const repoArg = { type: "string", description: 'The book\'s repository, "owner/name".' };
  const branchArg = (what) => ({ type: "string", description: `${what} Defaults to ${MANUSCRIPT}.` });

  return [
    {
      name: "list_books",
      title: "List books",
      description:
        "Lists the Availabooks books the GitHub token can write to (repositories whose config.json has availabooksVersion), most recently changed first.",
      inputSchema: { type: "object", properties: {} },
      annotations: { readOnlyHint: true },
      async handler(_args, { env }) {
        const gh = github(env);
        const repos = await gh.pushableRepos();
        const cache = (await env.CLOUD.data.get(...BOOK_CACHE)) || {};
        const unchecked = repos.filter((repo) => cache[repo.fullName]?.pushedAt !== repo.pushedAt);
        const now = unchecked.slice(0, BOOK_CHECKS_PER_CALL);
        let next = 0;
        async function worker() {
          while (next < now.length) {
            const repo = now[next++];
            try {
              const config = await gh.fileAt(repo.fullName, "config.json");
              cache[repo.fullName] = { pushedAt: repo.pushedAt, isBook: Boolean(config && isBookConfig(config.text)) };
            } catch {
              // Unknown for now; checked again next time.
            }
          }
        }
        await Promise.all(Array.from({ length: 6 }, worker));
        for (const name of Object.keys(cache)) if (!repos.some((repo) => repo.fullName === name)) delete cache[name];
        await env.CLOUD.data.put(...BOOK_CACHE, cache);
        const books = repos
          .filter((repo) => cache[repo.fullName]?.isBook)
          .map((repo) => ({ repo: repo.fullName, description: repo.description, private: repo.private, changed: repo.pushedAt }));
        const left = unchecked.length - now.length;
        return left > 0 ? { books, note: `${left} more repositories still to check: call list_books again to see the rest.` } : { books };
      },
    },
    {
      name: "list_branches",
      title: "List branches",
      description: `Lists a book's branches. Branches marked authorToolsOnly (${[...PROTECTED_BRANCHES].join(", ")}) can be read but not written.`,
      inputSchema: { type: "object", properties: { repo: repoArg }, required: ["repo"] },
      annotations: { readOnlyHint: true },
      async handler({ repo }, { env }) {
        const branches = await github(env).listBranches(checkRepo(repo));
        return {
          branches: branches.map((b) => ({ name: b.name, ...(PROTECTED_BRANCHES.has(b.name) ? { authorToolsOnly: true } : {}) })),
        };
      },
    },
    {
      name: "list_files",
      title: "List files",
      description: "Lists the files on a branch of a book, with their sizes in bytes, optionally only those under one folder.",
      inputSchema: {
        type: "object",
        properties: {
          repo: repoArg,
          branch: branchArg("The branch."),
          folder: { type: "string", description: 'Only files under this folder, such as "chapters".' },
        },
        required: ["repo"],
      },
      annotations: { readOnlyHint: true },
      async handler({ repo, branch = MANUSCRIPT, folder = "" }, { env }) {
        const gh = github(env);
        checkRepo(repo);
        checkBranchName(branch);
        await requireBranch(gh, repo, branch);
        const { files } = await gh.branchFiles(repo, branch);
        const prefix = folder ? `${String(folder).replace(/^\/+|\/+$/g, "")}/` : "";
        const paths = Object.entries(files)
          .filter(([path]) => path.startsWith(prefix))
          .map(([path, info]) => ({ path, size: info.size }));
        return paths.length > MAX_LIST
          ? { files: paths.slice(0, MAX_LIST), note: `Showing ${MAX_LIST} of ${paths.length} files; pass a folder to narrow it.` }
          : { files: paths };
      },
    },
    {
      name: "read_file",
      title: "Read a file",
      description: "Reads one text file from a branch of a book. Returns its text and its sha, which write_file needs to change it.",
      inputSchema: {
        type: "object",
        properties: { repo: repoArg, path: { type: "string", description: "The file's path, such as chapters/03-loops.md." }, branch: branchArg("The branch.") },
        required: ["repo", "path"],
      },
      annotations: { readOnlyHint: true },
      async handler({ repo, path, branch = MANUSCRIPT }, { env }) {
        checkRepo(repo);
        checkBranchName(branch);
        const file = await github(env).fileAt(repo, String(path || ""), branch);
        if (!file) throw new ToolError(`${repo} has no file ${path} on ${branch}.`);
        if (file.text.length > MAX_TEXT) {
          return { path, branch, sha: file.sha, truncated: true, text: file.text.slice(0, MAX_TEXT) };
        }
        return { path, branch, sha: file.sha, text: file.text };
      },
    },
    {
      name: "writing_guide",
      title: "Read the book's writing guide",
      description:
        "Returns the book's own writing guide (.claude/skills/availabooks/SKILL.md, or one of its references) and the book's AGENTS.md: the house rules for writing and formatting this book.",
      inputSchema: {
        type: "object",
        properties: {
          repo: repoArg,
          reference: { type: "string", description: 'A reference file the guide names, such as "footnotes" or "references/footnotes.md".' },
          branch: branchArg("The branch to read from."),
        },
        required: ["repo"],
      },
      annotations: { readOnlyHint: true },
      async handler({ repo, reference, branch = MANUSCRIPT }, { env }) {
        const gh = github(env);
        checkRepo(repo);
        checkBranchName(branch);
        if (reference) {
          const name = String(reference).replace(/^references\//, "").replace(/\.md$/, "");
          if (!/^[a-z0-9-]{1,80}$/.test(name)) throw new ToolError(`"${reference}" isn't a reference name, such as "footnotes".`);
          const file = await gh.fileAt(repo, `${SKILL_DIR}references/${name}.md`, branch);
          if (!file) throw new ToolError(`The guide in ${repo} has no reference ${name}.`);
          return { reference: name, text: file.text };
        }
        const [skill, agents] = await Promise.all([gh.fileAt(repo, `${SKILL_DIR}SKILL.md`, branch), gh.fileAt(repo, "AGENTS.md", branch)]);
        if (!skill) {
          throw new ToolError(`${repo} has no writing guide yet. The author can install it in Author Tools: open the book, then Configure.`);
        }
        return { guide: skill.text, agents: agents?.text || null };
      },
    },
    {
      name: "create_branch",
      title: "Create a working branch",
      description: `Creates a branch for new work, starting from ${MANUSCRIPT} (or another branch).`,
      inputSchema: {
        type: "object",
        properties: {
          repo: repoArg,
          branch: { type: "string", description: 'The new branch\'s name, such as "draft/chapter-3".' },
          from: branchArg("The branch to start from."),
        },
        required: ["repo", "branch"],
      },
      async handler({ repo, branch, from = MANUSCRIPT }, { env }) {
        const gh = github(env);
        checkRepo(repo);
        checkWorkingBranch(branch);
        checkBranchName(from);
        if (await gh.headSha(repo, branch)) throw new ToolError(`${repo} already has a branch ${branch}; write to it, or choose another name.`);
        const head = await requireBranch(gh, repo, from);
        await gh.setBranch(repo, branch, head);
        await logActivity(env, { tool: "create_branch", repo, branch, from });
        return { repo, branch, from, commit: head };
      },
    },
    {
      name: "write_file",
      title: "Write a file",
      description:
        `Creates or replaces one text file on a working branch, as one commit. To change a file, pass the sha read_file returned; ` +
        `the write is refused if the file changed since. To create a file, leave sha out. Not allowed on ${MANUSCRIPT}, site, published or audio, ` +
        `or under ${PROTECTED_FOLDERS.join(" or ")}.`,
      inputSchema: {
        type: "object",
        properties: {
          repo: repoArg,
          branch: { type: "string", description: "The working branch." },
          path: { type: "string", description: "The file's path, such as chapters/03-loops.md." },
          text: { type: "string", description: "The file's whole new text." },
          sha: { type: "string", description: "The sha read_file returned. Leave out to create a new file." },
          message: { type: "string", description: "The commit message." },
        },
        required: ["repo", "branch", "path", "text"],
      },
      async handler({ repo, branch, path, text, sha, message }, { env }) {
        const gh = github(env);
        checkRepo(repo);
        checkWorkingBranch(branch);
        checkWritablePath(path);
        if (typeof text !== "string") throw new ToolError("text is required: the file's whole new text.");
        await requireBranch(gh, repo, branch);
        const result = await gh.commitToBranch(repo, branch, async ({ files }) => {
          const current = files[path]?.sha || null;
          if ((sha || null) !== current) {
            throw new ToolError(
              current
                ? sha
                  ? `${path} changed on ${branch} since you read it. Read it again, then make your change to the new text.`
                  : `${path} already exists on ${branch}. Read it first and pass its sha to replace it.`
                : `${path} doesn't exist on ${branch}. Leave sha out to create it.`,
            );
          }
          return { message: message || `${current ? "Update" : "Add"} ${path}`, putText: { [path]: text } };
        });
        if (!result) return { repo, branch, path, unchanged: true, sha: sha || null };
        await logActivity(env, { tool: "write_file", repo, branch, path, commit: result.commitSha });
        return { repo, branch, path, commit: result.commitSha, sha: result.files[path], preview: previewLink(repo, branch) };
      },
    },
    {
      name: "delete_file",
      title: "Delete a file",
      description: `Deletes one file from a working branch, as one commit. Pass the sha read_file returned. The same branches and folders as write_file are off limits.`,
      inputSchema: {
        type: "object",
        properties: {
          repo: repoArg,
          branch: { type: "string", description: "The working branch." },
          path: { type: "string", description: "The file's path." },
          sha: { type: "string", description: "The sha read_file returned." },
          message: { type: "string", description: "The commit message." },
        },
        required: ["repo", "branch", "path", "sha"],
      },
      async handler({ repo, branch, path, sha, message }, { env }) {
        const gh = github(env);
        checkRepo(repo);
        checkWorkingBranch(branch);
        checkWritablePath(path);
        await requireBranch(gh, repo, branch);
        const result = await gh.commitToBranch(repo, branch, async ({ files }) => {
          const current = files[path]?.sha || null;
          if (!current) throw new ToolError(`${path} doesn't exist on ${branch}.`);
          if (sha !== current) throw new ToolError(`${path} changed on ${branch} since you read it. Read it again first.`);
          return { message: message || `Delete ${path}`, remove: [path] };
        });
        await logActivity(env, { tool: "delete_file", repo, branch, path, commit: result?.commitSha || null });
        return { repo, branch, path, deleted: true, commit: result?.commitSha || null };
      },
    },
    {
      name: "preview",
      title: "Preview a branch",
      description:
        "Returns a link to give the author: it opens the book on that branch in Author Tools (author.availabooks.org) and builds the preview, whose check panel lists any problems.",
      inputSchema: { type: "object", properties: { repo: repoArg, branch: { type: "string", description: "The branch to preview." } }, required: ["repo", "branch"] },
      annotations: { readOnlyHint: true },
      async handler({ repo, branch }) {
        checkRepo(repo);
        checkBranchName(branch);
        return { link: previewLink(repo, branch) };
      },
    },
  ];
}
