// Tests server/tools.js with a stand-in GitHub client and a stand-in env.CLOUD.
//   node --test tests/

import test from "node:test";
import assert from "node:assert/strict";
import { githubFetch, isBookConfig, makeTools, previewLink } from "../server/tools.js";
import { isBookConfig as authorIsBookConfig } from "../../author/js/book-config.js";
import { readDeepLink } from "../../author/js/deep-link.js";
import { zip } from "../server/zip.js";

/** One repository, "alice/book", with branches of files: branch -> path -> { sha, text }. */
function fakeGitHub() {
  const branches = {
    manuscript: { "config.json": { sha: "c1", text: '{"availabooksVersion":1}' }, "chapters/01.md": { sha: "a1", text: "# One" } },
    "draft/x": { "config.json": { sha: "c1", text: '{"availabooksVersion":1}' }, "chapters/01.md": { sha: "a1", text: "# One" } },
  };
  let n = 0;
  return {
    branches,
    async fileAt(_repo, path, ref = "manuscript") {
      const file = branches[ref]?.[path];
      return file ? { text: file.text, sha: file.sha } : null;
    },
    async headSha(_repo, branch) {
      return branches[branch] ? `head-${branch}` : null;
    },
    async listBranches() {
      return Object.keys(branches).map((name) => ({ name, sha: `head-${name}` }));
    },
    async branchFiles(_repo, branch) {
      const files = {};
      for (const [path, f] of Object.entries(branches[branch] || {})) files[path] = { sha: f.sha, size: f.text.length };
      return { files };
    },
    async setBranch(_repo, branch, sha) {
      const from = sha.replace("head-", "");
      branches[branch] = structuredClone(branches[from]);
    },
    async commitToBranch(_repo, branch, plan) {
      const files = {};
      for (const [path, f] of Object.entries(branches[branch])) files[path] = { sha: f.sha };
      const changes = await plan({ files });
      if (!changes) return null;
      const shas = {};
      for (const [path, text] of Object.entries(changes.putText || {})) {
        if (branches[branch][path]?.text === text) continue;
        branches[branch][path] = { sha: `s${++n}`, text };
        shas[path] = `s${n}`;
      }
      for (const path of changes.remove || []) delete branches[branch][path];
      if (!Object.keys(shas).length && !(changes.remove || []).length) return null;
      return { commitSha: `commit${n}`, files: shas };
    },
  };
}

function fakeCloud() {
  const store = new Map();
  return {
    store,
    data: {
      async get(collection, key) {
        return store.get(`${collection}/${key}`) ?? null;
      },
      async put(collection, key, value) {
        store.set(`${collection}/${key}`, structuredClone(value));
      },
    },
  };
}

/**
 * GitHub's GraphQL endpoint for list_books: `repos` served 100 a page.
 * Each repo: { name, config?: string | null, permission?, archived? }.
 */
function fakeGraphQL(repos) {
  const calls = [];
  async function fetch(url, init) {
    assert.equal(url, "https://api.github.com/graphql");
    const { variables } = JSON.parse(init.body);
    calls.push({ variables, headers: init.headers });
    const start = variables.after ? Number(variables.after) : 0;
    const page = repos.slice(start, start + 100);
    const nodes = page.map((r) => ({
      nameWithOwner: r.name,
      description: null,
      isPrivate: false,
      isArchived: Boolean(r.archived),
      pushedAt: "2026-12-10T00:00:00Z",
      viewerPermission: r.permission || "WRITE",
      config: r.config === undefined || r.config === null ? null : { text: r.config },
    }));
    const end = start + page.length;
    return Response.json({ data: { viewer: { repositories: { nodes, pageInfo: { hasNextPage: end < repos.length, endCursor: String(end) } } } } });
  }
  return { fetch, calls };
}

function setup({ token = "t", fetch } = {}) {
  const gh = fakeGitHub();
  const tools = makeTools({ createGitHub: () => gh, fetch });
  const env = { GITHUB_TOKEN: token, CLOUD: fakeCloud() };
  const call = (name, args = {}) => tools.find((t) => t.name === name).handler(args, { env });
  return { gh, env, call, tools };
}

test("book detection matches Author Tools", () => {
  for (const text of ['{"availabooksVersion":1}', '{"availabooksVersion":"1"}', "{}", "[]", "not json", "null"]) {
    assert.equal(isBookConfig(text), authorIsBookConfig(text), text);
  }
});

test("every tool has a description and an object schema", () => {
  const { tools } = setup();
  for (const tool of tools) {
    assert.ok(tool.description.length > 20, tool.name);
    assert.equal(tool.inputSchema.type, "object", tool.name);
  }
});

test("without a token, tools say where to add one", async () => {
  const { call } = setup({ token: "" });
  await assert.rejects(call("list_books"), /no GitHub token yet.*dashboard/);
});

test("list_books checks 100 repositories a request and lists only books", async () => {
  const repos = Array.from({ length: 250 }, (_, i) => ({ name: `alice/repo-${i}`, config: "{}" }));
  repos[3] = { name: "alice/book-a", config: '{"availabooksVersion":1}' };
  repos[180] = { name: "alice/book-b", config: '{"availabooksVersion":1}' };
  repos[5] = { name: "alice/archived-book", config: '{"availabooksVersion":1}', archived: true };
  repos[6] = { name: "bob/read-only-book", config: '{"availabooksVersion":1}', permission: "READ" };
  repos[7] = { name: "alice/no-config", config: null };
  const github = fakeGraphQL(repos);
  const { call } = setup({ fetch: github.fetch });
  const result = await call("list_books");
  assert.deepEqual(result.books.map((b) => b.repo), ["alice/book-a", "alice/book-b"]);
  assert.match(result.note, /can read.*GitHub refuses the write/);
  assert.equal(github.calls.length, 3, "250 repositories take three requests");
  assert.equal(github.calls[0].headers.Authorization, "Bearer t");
  assert.equal(github.calls[0].headers["User-Agent"], "availabooks-author-package");
});

test("list_books says when GitHub refuses the token", async () => {
  const { call } = setup({ fetch: async () => Response.json({ message: "Bad credentials" }, { status: 401 }) });
  await assert.rejects(call("list_books"), /didn't accept the app's token/);
});

test("list_branches marks the branches only Author Tools writes", async () => {
  const { call } = setup();
  const { branches } = await call("list_branches", { repo: "alice/book" });
  assert.deepEqual(branches, [{ name: "manuscript", authorToolsOnly: true }, { name: "draft/x" }]);
});

test("read_file returns the text and sha", async () => {
  const { call } = setup();
  const file = await call("read_file", { repo: "alice/book", path: "chapters/01.md" });
  assert.equal(file.text, "# One");
  assert.equal(file.sha, "a1");
  await assert.rejects(call("read_file", { repo: "alice/book", path: "nope.md" }), /no file/);
});

test("write_file refuses Author Tools' branches and folders", async () => {
  const { call } = setup();
  for (const branch of ["manuscript", "site", "published", "audio"]) {
    await assert.rejects(call("write_file", { repo: "alice/book", branch, path: "chapters/01.md", text: "x", sha: "a1" }), /only by Author Tools/);
  }
  for (const path of [".github/workflows/pages.yml", ".claude/skills/availabooks/SKILL.md"]) {
    await assert.rejects(call("write_file", { repo: "alice/book", branch: "draft/x", path, text: "x" }), /kept current by Author Tools/);
  }
  for (const path of ["../x.md", "/abs.md", "a//b.md", "a/./b.md"]) {
    await assert.rejects(call("write_file", { repo: "alice/book", branch: "draft/x", path, text: "x" }), /isn't a path inside the book/);
  }
});

test("write_file needs the sha it read, and refuses if the file changed", async () => {
  const { call, gh } = setup();
  const done = await call("write_file", { repo: "alice/book", branch: "draft/x", path: "chapters/01.md", text: "# One, revised", sha: "a1" });
  assert.equal(gh.branches["draft/x"]["chapters/01.md"].text, "# One, revised");
  assert.equal(readDeepLink(new URL(done.preview).search).branch, "draft/x");

  await assert.rejects(
    call("write_file", { repo: "alice/book", branch: "draft/x", path: "chapters/01.md", text: "stale", sha: "a1" }),
    /changed on draft\/x since you read it/,
  );
  await assert.rejects(call("write_file", { repo: "alice/book", branch: "draft/x", path: "chapters/01.md", text: "no sha" }), /already exists/);
  await call("write_file", { repo: "alice/book", branch: "draft/x", path: "chapters/02.md", text: "# Two" });
  assert.equal(gh.branches["draft/x"]["chapters/02.md"].text, "# Two");
  assert.equal(gh.branches.manuscript["chapters/02.md"], undefined, "manuscript is untouched");
});

test("write_file needs the branch to exist", async () => {
  const { call } = setup();
  await assert.rejects(call("write_file", { repo: "alice/book", branch: "draft/new", path: "a.md", text: "x" }), /create_branch/);
});

test("create_branch starts from manuscript and won't reuse a name", async () => {
  const { call, gh, env } = setup();
  await call("create_branch", { repo: "alice/book", branch: "draft/ch-2" });
  assert.equal(gh.branches["draft/ch-2"]["chapters/01.md"].text, "# One");
  await assert.rejects(call("create_branch", { repo: "alice/book", branch: "draft/ch-2" }), /already has a branch/);
  await assert.rejects(call("create_branch", { repo: "alice/book", branch: "manuscript" }), /only by Author Tools/);
  const logged = [...env.CLOUD.store.keys()].filter((key) => key.startsWith("activity/"));
  assert.equal(logged.length, 1);
});

test("delete_file removes a file from a working branch", async () => {
  const { call, gh } = setup();
  await call("delete_file", { repo: "alice/book", branch: "draft/x", path: "chapters/01.md", sha: "a1" });
  assert.equal(gh.branches["draft/x"]["chapters/01.md"], undefined);
  await assert.rejects(call("delete_file", { repo: "alice/book", branch: "manuscript", path: "chapters/01.md", sha: "a1" }), /only by Author Tools/);
});

test("writing_guide returns the guide and AGENTS.md, or says how to install it", async () => {
  const { call, gh } = setup();
  await assert.rejects(call("writing_guide", { repo: "alice/book" }), /Configure/);
  gh.branches.manuscript[".claude/skills/availabooks/SKILL.md"] = { sha: "g", text: "guide" };
  gh.branches.manuscript[".claude/skills/availabooks/references/footnotes.md"] = { sha: "f", text: "notes" };
  gh.branches.manuscript["AGENTS.md"] = { sha: "ag", text: "agents" };
  assert.deepEqual(await call("writing_guide", { repo: "alice/book" }), { guide: "guide", agents: "agents" });
  assert.equal((await call("writing_guide", { repo: "alice/book", reference: "references/footnotes.md" })).text, "notes");
  await assert.rejects(call("writing_guide", { repo: "alice/book", reference: "../../secret" }), /isn't a reference name/);
});

test("the preview link opens the branch in Author Tools and builds it", async () => {
  const { call } = setup();
  const { link } = await call("preview", { repo: "alice/book", branch: "draft/x" });
  assert.equal(link, previewLink("alice/book", "draft/x"));
  const url = new URL(link);
  assert.equal(url.origin, "https://author.availabooks.org");
  assert.deepEqual(readDeepLink(url.search), { repo: "alice/book", branch: "draft/x", step: "preview", build: true });
});

test("the skill zip holds SKILL.md, stored as written", () => {
  const text = "---\nname: x\n---\nhé";
  const bytes = zip([["availabooks-author/SKILL.md", text]]);
  const view = new DataView(bytes.buffer);
  assert.equal(view.getUint32(0, true), 0x04034b50);
  const nameLength = view.getUint16(26, true);
  assert.equal(new TextDecoder().decode(bytes.subarray(30, 30 + nameLength)), "availabooks-author/SKILL.md");
  const size = view.getUint32(18, true);
  assert.equal(new TextDecoder().decode(bytes.subarray(30 + nameLength, 30 + nameLength + size)), text);
  assert.equal(view.getUint32(bytes.length - 22, true), 0x06054b50);
});

test("GitHub calls from a Worker carry a User-Agent and no cache option", async () => {
  let seen;
  const f = githubFetch(async (url, init) => {
    seen = init;
    return new Response("{}");
  });
  await f("https://api.github.com/user", { cache: "no-store", headers: { Authorization: "Bearer t" } });
  assert.equal(seen.cache, undefined);
  assert.equal(seen.headers["User-Agent"], "availabooks-author-package");
  assert.equal(seen.headers.Authorization, "Bearer t");
});
