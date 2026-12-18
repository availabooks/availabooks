// Tests server/tools.js with a stand-in GitHub client and a stand-in env.CLOUD.
//   node --test tests/

import test from "node:test";
import assert from "node:assert/strict";
import { SAVED_KEY, cleanAiName, githubFetch, isBookConfig, makeTools, previewLink, readReply } from "../server/tools.js";
import { isBookConfig as authorIsBookConfig } from "../../author/js/book-config.js";
import { readDeepLink } from "../../author/js/deep-link.js";
import { answerPreviewRequests, PACKAGE_ID, sendKey } from "../../author/js/assistant-channel.js";
import { newBookFiles, slugify } from "../../author/js/instructions.js";
import * as realDrafts from "../../author/js/drafts.js";
import { instructionsBundle } from "../../author/scripts/bundle.mjs";
import { zip } from "../server/zip.js";

/** One repository, "alice/book", with branches of files: branch -> path -> { sha, text }. */
function fakeGitHub() {
  const branches = {
    manuscript: { "config.json": { sha: "c1", text: '{"availabooksVersion":1}' }, "chapters/01.md": { sha: "a1", text: "# One" } },
    "draft-alice": { "config.json": { sha: "c1", text: '{"availabooksVersion":1}' }, "chapters/01.md": { sha: "a1", text: "# One" } },
  };
  let n = 0;
  return {
    branches,
    async user() {
      return { login: "Alice" };
    },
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
function fakeGraphQL(repos, restPrivate = []) {
  const calls = [];
  async function fetch(url, init) {
    if (url.startsWith("https://api.github.com/user/repos?")) {
      assert.match(url, /visibility=private/);
      return Response.json(restPrivate);
    }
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

function setup({ token = "t", fetch, drafts = realDrafts } = {}) {
  const gh = fakeGitHub();
  const tools = makeTools({ createGitHub: () => gh, drafts, newBookFiles, slugify, fetch, sleep: async () => {} });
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

test("list_books finds private books GitHub's GraphQL leaves out for fine-grained tokens", async () => {
  const github = fakeGraphQL(
    [{ name: "alice/public-book", config: '{"availabooksVersion":1}' }],
    [
      { full_name: "alice/book", private: true, archived: false, permissions: { push: true }, default_branch: "manuscript", pushed_at: "2026-12-15T00:00:00Z", description: "Hidden" },
      { full_name: "alice/public-book", private: true, archived: false, permissions: { push: true }, default_branch: "manuscript", pushed_at: "2026-12-01T00:00:00Z" },
      { full_name: "alice/read-only", private: true, archived: false, permissions: { push: false }, default_branch: "main", pushed_at: "2026-12-01T00:00:00Z" },
    ],
  );
  const { call } = setup({ fetch: github.fetch });
  const { books } = await call("list_books");
  // alice/book is the stand-in GitHub's repository, whose manuscript config.json is a book's; newest first.
  assert.deepEqual(books.map((b) => [b.repo, b.private]), [["alice/book", true], ["alice/public-book", false]]);
  assert.equal(books[0].description, "Hidden");
});

test("list_books says when GitHub refuses the token", async () => {
  const { call } = setup({ fetch: async () => Response.json({ message: "Bad credentials" }, { status: 401 }) });
  await assert.rejects(call("list_books"), /didn't accept the app's token/);
});

test("list_branches marks the manuscript, each author's draft and the branches only Author Tools writes", async () => {
  const { call, gh } = setup();
  gh.branches["draft-bob"] = structuredClone(gh.branches.manuscript);
  gh.branches["claude/old"] = structuredClone(gh.branches.manuscript);
  const { draft, branches, note } = await call("list_branches", { repo: "alice/book" });
  assert.equal(draft, "draft-alice");
  assert.equal(note, undefined);
  assert.deepEqual(branches, [
    { name: "manuscript", manuscript: true, authorToolsOnly: true },
    { name: "draft-alice", draftOf: "alice", yours: true },
    { name: "draft-bob", draftOf: "bob" },
    { name: "claude/old" },
  ]);
  delete gh.branches["draft-alice"];
  assert.match((await call("list_branches", { repo: "alice/book" })).note, /no draft of this book yet; draft-alice is made from manuscript/);
});

test("read_file returns the text and sha, from the author's draft by default", async () => {
  const { call, gh } = setup();
  const file = await call("read_file", { repo: "alice/book", path: "chapters/01.md" });
  assert.equal(file.text, "# One");
  assert.equal(file.sha, "a1");
  assert.equal(file.branch, "draft-alice");
  await assert.rejects(call("read_file", { repo: "alice/book", path: "nope.md" }), /no file/);
  delete gh.branches["draft-alice"];
  assert.equal((await call("read_file", { repo: "alice/book", path: "chapters/01.md" })).branch, "manuscript", "no draft yet: the manuscript");
  assert.equal((await call("list_files", { repo: "alice/book" })).branch, "manuscript");
});

test("write_file writes only to the author's own draft", async () => {
  const { call, gh } = setup();
  gh.branches["draft-bob"] = structuredClone(gh.branches.manuscript);
  for (const branch of ["manuscript", "site", "published", "audio"]) {
    await assert.rejects(call("write_file", { repo: "alice/book", branch, path: "chapters/01.md", text: "x", sha: "a1" }), /only by Author Tools.*draft-alice/);
  }
  await assert.rejects(call("write_file", { repo: "alice/book", branch: "draft-bob", path: "chapters/01.md", text: "x", sha: "a1" }), /another author's draft/);
  await assert.rejects(call("write_file", { repo: "alice/book", branch: "claude/old", path: "chapters/01.md", text: "x", sha: "a1" }), /isn't your author's draft/);
  for (const path of [".github/workflows/pages.yml", ".claude/skills/availabooks/SKILL.md"]) {
    await assert.rejects(call("write_file", { repo: "alice/book", path, text: "x" }), /kept current by Author Tools/);
  }
  for (const path of ["../x.md", "/abs.md", "a//b.md", "a/./b.md"]) {
    await assert.rejects(call("write_file", { repo: "alice/book", path, text: "x" }), /isn't a path inside the book/);
  }
  assert.equal(gh.branches["draft-bob"]["chapters/01.md"].text, "# One");
});

test("write_file needs the sha it read, and refuses if the file changed", async () => {
  const { call, gh } = setup();
  const done = await call("write_file", { repo: "alice/book", branch: "draft-alice", path: "chapters/01.md", text: "# One, revised", sha: "a1" });
  assert.equal(gh.branches["draft-alice"]["chapters/01.md"].text, "# One, revised");
  assert.equal(readDeepLink(new URL(done.preview).search).branch, "draft-alice");

  await assert.rejects(
    call("write_file", { repo: "alice/book", path: "chapters/01.md", text: "stale", sha: "a1" }),
    /changed on draft-alice since you read it/,
  );
  await assert.rejects(call("write_file", { repo: "alice/book", path: "chapters/01.md", text: "no sha" }), /already exists/);
  await call("write_file", { repo: "alice/book", path: "chapters/02.md", text: "# Two" });
  assert.equal(gh.branches["draft-alice"]["chapters/02.md"].text, "# Two");
  assert.equal(gh.branches.manuscript["chapters/02.md"], undefined, "manuscript is untouched");
});

test("the first write makes the author's draft from the manuscript", async () => {
  const { call, gh } = setup();
  delete gh.branches["draft-alice"];
  const done = await call("write_file", { repo: "alice/book", path: "chapters/01.md", text: "# One, new", sha: "a1" });
  assert.equal(done.branch, "draft-alice");
  assert.equal(gh.branches["draft-alice"]["config.json"].text, '{"availabooksVersion":1}');
  assert.equal(gh.branches["draft-alice"]["chapters/01.md"].text, "# One, new");
  assert.equal(gh.branches.manuscript["chapters/01.md"].text, "# One");
});

test("delete_file removes a file from the author's draft", async () => {
  const { call, gh } = setup();
  await call("delete_file", { repo: "alice/book", path: "chapters/01.md", sha: "a1" });
  assert.equal(gh.branches["draft-alice"]["chapters/01.md"], undefined);
  await assert.rejects(call("delete_file", { repo: "alice/book", branch: "manuscript", path: "chapters/01.md", sha: "a1" }), /only by Author Tools/);
});

/** drafts.js with its GitHub work stood in for, recording what the tools asked. */
function stubDrafts(answers = {}) {
  const asked = [];
  const record = (name) => async (...args) => {
    asked.push([name, ...args.slice(1)]);
    const answer = answers[name];
    if (answer instanceof Error) throw answer;
    return typeof answer === "function" ? answer(...args) : answer;
  };
  return {
    asked,
    drafts: {
      ...realDrafts,
      draftStatus: record("draftStatus"),
      syncDraft: record("syncDraft"),
      versions: record("versions"),
      restoreVersion: record("restoreVersion"),
    },
  };
}

test("draft_status makes the draft when needed and says how it stands", async () => {
  const status = { draft: "draft-alice", ahead: 2, behind: 1, changed: ["chapters/01.md"], incoming: ["chapters/02.md"], conflicts: [] };
  const { drafts, asked } = stubDrafts({ draftStatus: status });
  const { call, gh, env } = setup({ drafts });
  delete gh.branches["draft-alice"];
  const result = await call("draft_status", { repo: "alice/book" });
  assert.equal(result.created, true);
  assert.equal(result.behind, 1);
  assert.equal(readDeepLink(new URL(result.preview).search).branch, "draft-alice");
  assert.deepEqual(asked, [["draftStatus", "alice/book", "draft-alice"]]);
  assert.ok(gh.branches["draft-alice"]);
  assert.equal([...env.CLOUD.store.keys()].filter((k) => k.startsWith("activity/")).length, 1);
  assert.equal((await call("draft_status", { repo: "alice/book" })).created, undefined);
});

test("sync_draft brings in the manuscript, returns conflicts, and passes the author's choices", async () => {
  let reply = { status: "conflict", conflicts: ["chapters/01.md"] };
  const { drafts, asked } = stubDrafts({ syncDraft: () => reply });
  const { call, env } = setup({ drafts });
  const stopped = await call("sync_draft", { repo: "alice/book" });
  assert.deepEqual(stopped.conflicts, ["chapters/01.md"]);
  assert.match(stopped.note, /changed in both/);
  assert.equal([...env.CLOUD.store.keys()].filter((k) => k.startsWith("activity/")).length, 0, "nothing written, nothing logged");

  reply = { status: "updated", commit: "m1", files: ["chapters/01.md", "chapters/02.md"] };
  const done = await call("sync_draft", { repo: "alice/book", choices: { "chapters/01.md": "theirs" } });
  assert.equal(done.status, "updated");
  assert.deepEqual(asked.at(-1), ["syncDraft", "alice/book", "draft-alice", { choices: { "chapters/01.md": "theirs" }, label: "draft-alice" }]);
  assert.equal([...env.CLOUD.store.keys()].filter((k) => k.startsWith("activity/")).length, 1);

  await assert.rejects(call("sync_draft", { repo: "alice/book", choices: { "chapters/01.md": "both" } }), /must be "mine" or "theirs"/);
  await assert.rejects(call("sync_draft", { repo: "alice/book", choices: ["mine"] }), /maps each conflicting file/);
});

test("draft_versions lists saved versions and restore_version puts one back in the author's draft only", async () => {
  const { drafts, asked } = stubDrafts({
    versions: [{ sha: "c2", message: "v2" }],
    restoreVersion: { status: "restored", commit: "c3" },
  });
  const { call } = setup({ drafts });
  assert.deepEqual((await call("draft_versions", { repo: "alice/book", count: 500 })).versions, [{ sha: "c2", message: "v2" }]);
  assert.deepEqual(asked.at(-1), ["versions", "alice/book", "draft-alice", 100]);
  const restored = await call("restore_version", { repo: "alice/book", version: "c1" });
  assert.equal(restored.status, "restored");
  assert.deepEqual(asked.at(-1), ["restoreVersion", "alice/book", "draft-alice", "c1", { label: "draft-alice" }]);
});

test("drafts' refusals come back as messages the AI can act on", async () => {
  const { drafts } = stubDrafts({ restoreVersion: new realDrafts.DraftError('"zz" isn\'t a version\'s id.') });
  const { call } = setup({ drafts });
  await assert.rejects(call("restore_version", { repo: "alice/book", version: "zz" }), (err) => err.constructor.name === "ToolError" && /isn't a version's id/.test(err.message));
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

test("list_components and get_component read the runtime's registry from main", async () => {
  const { call, gh } = setup();
  await assert.rejects(call("list_components"), /Couldn't read the list of tools/);
  const registry = {
    components: [
      { id: "a-quiz", status: "public", title: "Inline quiz", summary: "A quiz.", whenToUse: "To check.", import: "a-quiz", guide: "Quiz", usage: "u", example: "e", fields: [], block: {}, file: "a-quiz.js" },
      { id: "audio-player", status: "automatic", title: "Narration bar", summary: "s" },
    ],
  };
  gh.branches.main = {
    "runtime/components.json": { sha: "r", text: JSON.stringify(registry) },
    "runtime/authoring-chapters.md": { sha: "g", text: "## Intro\nhi\n## Quiz\nQuiz details\n## Other\nx\n" },
  };
  const list = await call("list_components");
  assert.deepEqual(list.components.map((c) => c.id), ["a-quiz"]); // only the public ones
  assert.equal(list.components[0].whenToUse, "To check.");
  const one = await call("get_component", { id: "a-quiz" });
  assert.equal(one.guideText, "## Quiz\nQuiz details");
  assert.match(one.turnOn, /a-quiz/);
  assert.equal(one.fields, undefined); // editor details stay out of the AI's way
  await assert.rejects(call("get_component", { id: "audio-player" }), /There is no tool "audio-player"/);
});

test("the preview link opens the branch in Author Tools and builds it", async () => {
  const { call } = setup();
  const { status, link } = await call("preview", { repo: "alice/book", branch: "draft-alice" });
  assert.equal(status, "link");
  assert.equal(link, previewLink("alice/book", "draft-alice"));
  const url = new URL(link);
  assert.equal(url.origin, "https://author.availabooks.org");
  assert.deepEqual(readDeepLink(url.search), { repo: "alice/book", branch: "draft-alice", step: "preview", build: true });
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

/**
 * A stand-in for the hub's channel between this app and Author Tools: env.CLOUD.channels for the app,
 * and the SDK's cloud.channel(PACKAGE_ID) for the page. wait() gives up after a few ticks instead of 25 seconds.
 */
function fakeChannelHub({ companions = ["https://author.availabooks.org"] } = {}) {
  const messages = [];
  let listener = null;
  const ticks = async (n = 20) => {
    for (let i = 0; i < n; i++) await new Promise((resolve) => setImmediate(resolve));
  };
  const post = (from) => async (type, body, options = {}) => {
    const msg = { id: messages.length + 1, from, type, body: structuredClone(body), replyTo: options.replyTo ?? null };
    messages.push(msg);
    if (from === "app" && listener && (!listener.types || listener.types.includes(type))) listener.handler(structuredClone(msg));
    return { id: msg.id };
  };
  const find = (from, after, types) => messages.filter((m) => m.from === from && m.id > after && (!types || types.includes(m.type)));
  return {
    messages,
    ticks,
    channels: {
      get(origin) {
        if (!companions.includes(origin)) throw Object.assign(new Error("not a companion"), { code: "not_companion" });
        return {
          presence: async () => ({ listening: Boolean(listener) }),
          post: post("app"),
          async list({ after = 0, types, limit = 50 } = {}) {
            const found = find("site", after, types).slice(0, limit);
            return { messages: found, next: found.length === limit ? found.at(-1).id : null };
          },
          async wait({ after = 0, types } = {}) {
            await ticks();
            return find("site", after, types)[0] || null;
          },
        };
      },
    },
    /** What Author Tools sees as cloud.channel(PACKAGE_ID). */
    page: {
      installed: async () => true,
      post: post("site"),
      listen(handler, { types } = {}) {
        listener = { handler, types };
        return () => (listener = null);
      },
    },
  };
}

function setupWithAuthorTools(build, options = {}) {
  const hub = fakeChannelHub(options);
  const { env, call } = setup(options.token === undefined ? {} : { token: options.token });
  env.CLOUD.channels = hub.channels;
  return {
    hub,
    env,
    call,
    open: () => answerPreviewRequests({ channel: hub.page, build, describe: options.describe, act: options.act, giveKey: options.giveKey }),
  };
}

const builtReport = (repo, branch) => ({
  repo,
  branch,
  commit: "abc1234",
  chapterCount: 4,
  missingClips: 0,
  report: { errors: 1, warnings: 0, problems: [{ severity: "error", file: "chapters/01.md", line: 12, message: "Figure images/a.png doesn't exist." }] },
});

test("Author Tools' package id is this package's id", async () => {
  const { readFile } = await import("node:fs/promises");
  const code = JSON.parse(await readFile(new URL("../code.json", import.meta.url), "utf8"));
  assert.equal(PACKAGE_ID, code.id);
  assert.deepEqual(code.usemycloud.companions.map((c) => c.origin), ["https://author.availabooks.org"]);
});

test("preview builds in an open Author Tools tab and returns what the check found", async () => {
  const asked = [];
  const { call, open, hub } = setupWithAuthorTools(async (repo, branch) => {
    asked.push([repo, branch]);
    return builtReport(repo, branch);
  });
  await open();
  const result = await call("preview", { repo: "alice/book", branch: "draft-alice" });
  assert.deepEqual(asked, [["alice/book", "draft-alice"]]);
  assert.equal(result.status, "built");
  assert.equal(result.errors, 1);
  assert.equal(result.chapters, 4);
  assert.deepEqual(result.problems, [{ severity: "error", file: "chapters/01.md", line: 12, message: "Figure images/a.png doesn't exist." }]);
  assert.equal(result.link, previewLink("alice/book", "draft-alice"));
  assert.equal(hub.messages[0].type, "preview.request");
  assert.equal(hub.messages[1].replyTo, hub.messages[0].id);
});

test("preview falls back to the link when no tab is open, or the hub has no channels", async () => {
  const { call } = setupWithAuthorTools(async () => assert.fail("no tab"));
  const closed = await call("preview", { repo: "alice/book", branch: "draft-alice" });
  assert.equal(closed.status, "link");
  assert.equal(closed.link, previewLink("alice/book", "draft-alice"));

  const { call: callOld } = setup(); // env.CLOUD has no channels (hub before 0.27.0)
  assert.equal((await callOld("preview", { repo: "alice/book", branch: "draft-alice" })).status, "link");

  const { call: callNoCompanion, open } = setupWithAuthorTools(async () => assert.fail("not named"), { companions: [] });
  await open();
  assert.equal((await callNoCompanion("preview", { repo: "alice/book", branch: "draft-alice" })).status, "link");
});

test("a slow build returns pending, and preview_result collects it", async () => {
  let finish;
  const done = new Promise((resolve) => (finish = resolve));
  const { call, open, hub } = setupWithAuthorTools(async (repo, branch) => {
    await done;
    return builtReport(repo, branch);
  });
  await open();
  const pending = await call("preview", { repo: "alice/book", branch: "draft-alice" });
  assert.equal(pending.status, "pending");
  assert.match(pending.jobId, /^[0-9a-f-]{36}$/);
  assert.equal((await call("preview_result", { jobId: pending.jobId })).status, "pending");
  finish();
  await hub.ticks();
  const result = await call("preview_result", { jobId: pending.jobId });
  assert.equal(result.status, "built");
  assert.equal(result.errors, 1);
});

test("a build Author Tools couldn't run comes back as failed", async () => {
  const { call, open } = setupWithAuthorTools(async () => {
    throw new Error("Author Tools is busy with another build or a publish. Ask again in a minute.");
  });
  await open();
  const result = await call("preview", { repo: "alice/book", branch: "draft-alice" });
  assert.equal(result.status, "failed");
  assert.match(result.error, /busy/);
});

test("readReply keeps only the fields Author Tools sends, and caps them", () => {
  const reply = readReply({
    type: "preview.result",
    body: {
      built: true,
      commit: "abc",
      errors: 1,
      warnings: "lots",
      extra: "ignored",
      problems: [{ severity: "error", file: "a.md", line: 3, message: "m".repeat(5000), note: "x" }, "junk"],
    },
  });
  assert.equal(reply.status, "built");
  assert.equal(reply.warnings, 0);
  assert.equal(reply.extra, undefined);
  assert.equal(reply.problems.length, 1);
  assert.equal(reply.problems[0].message.length, 400);
  assert.equal(reply.problems[0].note, undefined);
  assert.equal(readReply({ type: "preview.result", body: { built: false, buildError: "pandoc failed" } }).status, "build_failed");
});

test("preview_result needs the jobId preview gave", async () => {
  const { call, env } = setupWithAuthorTools(async () => {});
  await assert.rejects(call("preview_result", { jobId: "../x" }), /jobId/);
  delete env.CLOUD.channels;
  await assert.rejects(call("preview_result", { jobId: "abc" }), /0\.27\.0/);
});

// ----- create_book ---------------------------------------------------------------------------

/** A GitHub that makes repositories for alice (and org "press"), and Author Tools serving the bundle. */
function bookSetup({ existing = [], refuse = false, startFailures = 0, startStatus = 409, bundleOk = true } = {}) {
  const bundle = instructionsBundle();
  const made = [];
  const log = [];
  let startCalls = 0;
  const gh = {
    async user() {
      return { login: "alice" };
    },
    async createRepo({ name, description, isPrivate, org }) {
      log.push(["createRepo", { name, description, isPrivate, org }]);
      const owner = org || "alice";
      if (refuse) throw Object.assign(new Error("Resource not accessible by personal access token"), { status: 403 });
      if (existing.includes(`${owner}/${name}`)) throw Object.assign(new Error("name already exists"), { status: 422 });
      const repo = { full_name: `${owner}/${name}`, html_url: `https://github.com/${owner}/${name}`, private: isPrivate, default_branch: "main" };
      made.push(repo);
      return repo;
    },
    async startBranch(repo, branch, files, message) {
      startCalls++;
      if (startCalls <= startFailures) throw Object.assign(new Error("Git Repository is empty."), { status: startStatus });
      log.push(["startBranch", { repo, branch, files, message }]);
      return { commitSha: "c0" };
    },
    async setDefaultBranch(repo, branch) {
      log.push(["setDefaultBranch", { repo, branch }]);
    },
    async deleteBranch(repo, branch) {
      log.push(["deleteBranch", { repo, branch }]);
    },
    async enablePages(repo) {
      log.push(["enablePages", { repo }]);
    },
  };
  const fetch = async (url) => {
    assert.equal(url, "https://author.availabooks.org/gen/instructions.json");
    return bundleOk ? Response.json(bundle) : new Response("nope", { status: 503 });
  };
  const tools = makeTools({ createGitHub: () => gh, drafts: realDrafts, newBookFiles, slugify, fetch, sleep: async () => {} });
  const env = { GITHUB_TOKEN: "t", CLOUD: fakeCloud() };
  const call = (args) => tools.find((t) => t.name === "create_book").handler(args, { env });
  return { call, log, made, bundle, env };
}

test("create_book lays out a new book as Author Tools' New book does", async () => {
  const { call, log, bundle, env } = bookSetup();
  const result = await call({ title: "My First Book!", author: "Alice Ames" });
  assert.equal(result.repo, "alice/my-first-book");
  assert.equal(result.branch, "manuscript");
  assert.equal(result.pages, "on");
  assert.equal(result.instructionsVersion, bundle.version);
  const steps = log.map(([name]) => name);
  assert.deepEqual(steps, ["createRepo", "startBranch", "setDefaultBranch", "deleteBranch", "enablePages"]);
  assert.deepEqual(log[0][1], { name: "my-first-book", description: "My First Book!", isPrivate: false, org: null });
  const { branch, files } = log[1][1];
  assert.equal(branch, "manuscript");
  assert.deepEqual(files, newBookFiles(bundle, { title: "My First Book!", slug: "my-first-book", author: "Alice Ames" }));
  assert.ok(isBookConfig(files["config.json"]), "config.json marks it as a book");
  assert.deepEqual(log[2][1], { repo: "alice/my-first-book", branch: "manuscript" });
  assert.deepEqual(log[3][1], { repo: "alice/my-first-book", branch: "main" });
  assert.ok([...env.CLOUD.store.values()].some((e) => e.tool === "create_book" && e.repo === "alice/my-first-book"));
});

test("create_book makes it under an organization, privately, with the name given", async () => {
  const { call, log } = bookSetup();
  const result = await call({ title: "Ledger", name: "ledger-2027", owner: "press", private: true });
  assert.equal(result.repo, "press/ledger-2027");
  assert.equal(result.private, true);
  assert.deepEqual(log[0][1], { name: "ledger-2027", description: "Ledger", isPrivate: true, org: "press" });
  // The token's own account, named, isn't an organization.
  const own = bookSetup();
  await own.call({ title: "Mine", owner: "Alice" });
  assert.equal(own.log[0][1].org, null);
});

test("create_book retries while GitHub readies a new repository", async () => {
  const { call, log } = bookSetup({ startFailures: 2 });
  await call({ title: "Slow" });
  assert.equal(log.filter(([name]) => name === "startBranch").length, 1);
});

test("create_book says what went wrong", async () => {
  await assert.rejects(bookSetup().call({}), /title is required/);
  await assert.rejects(bookSetup().call({ title: "x", name: "bad name" }), /isn't a usable repository name/);
  await assert.rejects(bookSetup().call({ title: "x", owner: "-bad-" }), /isn't a GitHub account/);
  await assert.rejects(bookSetup({ existing: ["alice/taken"] }).call({ title: "Taken" }), /already has a repository named taken/);
  await assert.rejects(bookSetup({ refuse: true }).call({ title: "x" }), /Administration: Read and write/);
  await assert.rejects(bookSetup({ bundleOk: false }).call({ title: "x" }), /Couldn't load the starter book/);
  const late = bookSetup({ startFailures: 9 });
  await assert.rejects(late.call({ title: "Late" }), /Made the repository alice\/late, but couldn't finish/);
  const unseen = bookSetup({ startFailures: 9, startStatus: 404 });
  await assert.rejects(unseen.call({ title: "Unseen" }), /can't reach the repository it just made.*All repositories/);
});

test("focus shows the author which paragraph the AI is on, and done clears it", async () => {
  const { call, open, hub } = setupWithAuthorTools(async (repo, branch) => builtReport(repo, branch));
  await open();
  const shown = await call("focus", { repo: "alice/book", branch: "draft-alice", path: "chapters/03-joins.md", text: "  To keep every customer…  ", note: "adding an example" });
  assert.equal(shown.status, "shown");
  assert.deepEqual(hub.messages.at(-1).body, { repo: "alice/book", branch: "draft-alice", path: "chapters/03-joins.md", text: "To keep every customer…", note: "adding an example" });
  assert.equal(hub.messages.at(-1).type, "ai.focus");
  const cleared = await call("focus", { repo: "alice/book", branch: "draft-alice", path: "chapters/03-joins.md", done: true });
  assert.equal(cleared.status, "cleared");
  assert.equal(hub.messages.at(-1).body.done, true);
});

test("focus changes nothing and says so when no Author Tools tab is open", async () => {
  const { call, hub } = setupWithAuthorTools(async () => ({}));
  const result = await call("focus", { repo: "alice/book", branch: "draft-alice", path: "chapters/03-joins.md", note: "reading" });
  assert.equal(result.status, "no_tab");
  assert.equal(hub.messages.length, 0);
});

test("focus checks what it is given", async () => {
  const { call } = setupWithAuthorTools(async () => ({}));
  await assert.rejects(call("focus", { repo: "not a repo", branch: "draft-alice", path: "chapters/a.md" }));
  await assert.rejects(call("focus", { repo: "alice/book", branch: "draft-alice", path: "../secrets" }));
});

test("write_file and delete_file tell an open Author Tools tab what changed, and still succeed without one", async () => {
  const { call, open, hub } = setupWithAuthorTools(async (repo, branch) => builtReport(repo, branch));
  await call("write_file", { repo: "alice/book", branch: "draft-alice", path: "chapters/02.md", text: "# Two" });
  assert.equal(hub.messages.length, 0, "no tab, nothing sent");
  await open();
  const written = await call("write_file", { repo: "alice/book", branch: "draft-alice", path: "chapters/01.md", text: "# One, revised", sha: "a1" });
  const sent = hub.messages.at(-1);
  assert.equal(sent.type, "ai.edited");
  assert.deepEqual(sent.body, { repo: "alice/book", branch: "draft-alice", path: "chapters/01.md", commit: written.commit, action: "write" });
});

test("the AI can name itself, cleaned, and the name goes with what it shows", async () => {
  assert.equal(cleanAiName("  Claude "), "Claude");
  assert.equal(cleanAiName("Chat<script>GPT</script> 5"), "ChatscriptGPTscript 5");
  assert.equal(cleanAiName("x".repeat(80)).length, 40);
  assert.equal(cleanAiName("<>"), undefined);
  assert.equal(cleanAiName(42), undefined);
  const { call, open, hub } = setupWithAuthorTools(async (repo, branch) => builtReport(repo, branch));
  await open();
  await call("focus", { repo: "alice/book", branch: "draft-alice", path: "chapters/01.md", note: "reading", ai: "ChatGPT" });
  assert.equal(hub.messages.at(-1).body.ai, "ChatGPT");
  await call("write_file", { repo: "alice/book", branch: "draft-alice", path: "chapters/02.md", text: "# Two", ai: "Claude" });
  assert.equal(hub.messages.at(-1).body.ai, "Claude");
  await call("focus", { repo: "alice/book", branch: "draft-alice", path: "chapters/01.md" });
  assert.equal("ai" in hub.messages.at(-1).body, false, "no name, none sent");
});

test("the app notes when a tool last got through to an open Author Tools tab", async () => {
  const { call, open, env } = setupWithAuthorTools(async (repo, branch) => builtReport(repo, branch));
  const contact = () => env.CLOUD.store.get("status/author-tools-contact");
  await call("focus", { repo: "alice/book", branch: "draft-alice", path: "chapters/01.md", note: "reading" });
  assert.equal(contact(), undefined, "no tab was listening");
  await open();
  await call("focus", { repo: "alice/book", branch: "draft-alice", path: "chapters/01.md", note: "reading", ai: "Claude" });
  assert.equal(contact().tool, "ai.focus");
  assert.equal(contact().ai, "Claude");
  assert.ok(Date.parse(contact().at) > 0);
  await call("preview", { repo: "alice/book", branch: "draft-alice" });
  assert.equal(contact().tool, "preview");
  assert.equal(contact().repo, "alice/book");
});

test("current_view returns what the author is viewing in an open Author Tools tab", async () => {
  const view = {
    screen: "book",
    repo: "alice/book",
    branch: "draft-alice",
    tab: "preview",
    preview: {
      page: "full/3.html",
      branch: "draft-alice",
      editing: false,
      chapter: { path: "chapters/03-joins.md", title: "Joins" },
      visible: [
        { path: "chapters/03-joins.md", block: "4", text: "A join matches rows." },
        { path: "chapters/03-joins.md", block: "5.1", text: "Inside a box." },
      ],
      selection: { path: "chapters/03-joins.md", block: "4", text: "matches rows" },
    },
  };
  const { call, open, hub, env } = setupWithAuthorTools(async () => assert.fail("no build"), { describe: async () => view });
  await open();
  const result = await call("current_view");
  assert.deepEqual(result, { status: "ok", ...view });
  assert.equal(hub.messages[0].type, "view.request");
  assert.equal(hub.messages[1].type, "view.result");
  assert.equal(hub.messages[1].replyTo, hub.messages[0].id);
  assert.equal((await env.CLOUD.data.get("status", "author-tools-contact"))?.tool, "current_view");
});

test("current_view keeps only what a view may say, capped", async () => {
  const long = "x".repeat(5000);
  const { call, open } = setupWithAuthorTools(async () => {}, {
    describe: async () => ({
      screen: "book",
      repo: "not a repo",
      branch: "draft-alice",
      tab: "secrets",
      token: "ghp_should_not_pass",
      file: { path: "../etc/passwd", unsaved: true },
      preview: {
        page: "full/1.html",
        visible: [...Array(30)].map((_, i) => ({ path: "chapters/a.md", block: i % 2 ? "bad block" : String(i), text: long })),
        selection: { text: long, path: "chapters/a.md", block: "1", extra: "dropped" },
        script: "<script>",
      },
    }),
  });
  await open();
  const result = await call("current_view");
  assert.equal(result.repo, undefined);
  assert.equal(result.tab, undefined);
  assert.equal(result.token, undefined);
  assert.equal(result.file, undefined);
  assert.equal(result.preview.script, undefined);
  assert.equal(result.preview.visible.length <= 20, true);
  assert.equal(result.preview.visible[0].text.length, 600);
  assert.equal(result.preview.visible[1].block, undefined);
  assert.equal(result.preview.selection.text.length, 4000);
  assert.equal(result.preview.selection.extra, undefined);
});

test("current_view with html returns the page's HTML a part at a time, and asks for the part named", async () => {
  const page = "<body>" + "<p>clip</p>".repeat(5000) + "</body>";
  const asks = [];
  const { call, open, hub } = setupWithAuthorTools(async () => {}, {
    describe: async (_ai, ask) => {
      asks.push(ask);
      if (!ask.html) return { screen: "book", repo: "alice/book", branch: "manuscript", tab: "narration" };
      const html = page.slice(ask.htmlFrom, ask.htmlFrom + 30_000);
      const next = ask.htmlFrom + html.length;
      return { screen: "book", repo: "alice/book", branch: "manuscript", tab: "narration", html, htmlFrom: ask.htmlFrom, htmlTotal: page.length, ...(next < page.length ? { htmlNext: next } : {}) };
    },
  });
  await open();
  const first = await call("current_view", { html: true });
  assert.equal(first.tab, "narration");
  assert.equal(first.htmlFrom, 0);
  assert.equal(first.htmlTotal, page.length);
  assert.equal(first.html, page.slice(0, first.html.length));
  assert.ok(first.htmlNext > 0 && first.htmlNext === first.html.length);
  assert.equal(hub.messages[0].body.html, true);
  const second = await call("current_view", { html: true, htmlFrom: first.htmlNext });
  assert.equal(second.html, page.slice(first.htmlNext, first.htmlNext + second.html.length));
  assert.equal(asks[1].htmlFrom, first.htmlNext);
  // Without html, none is asked for or passed on.
  const plain = await call("current_view");
  assert.equal(plain.html, undefined);
  assert.equal(asks[2].html, undefined);
  await assert.rejects(call("current_view", { html: true, htmlFrom: -1 }), /htmlFrom/);
});

test("current_view passes a selector on with html, and says when it matched nothing", async () => {
  const asks = [];
  const { call, open } = setupWithAuthorTools(async () => {}, {
    describe: async (_ai, ask) => {
      asks.push(ask);
      return { screen: "book", html: "", htmlFrom: 0, htmlTotal: 0, htmlError: `Nothing on the page matches "${ask.selector}".` };
    },
  });
  await open();
  const result = await call("current_view", { html: true, selector: "#narration-helper-card" });
  assert.equal(asks[0].selector, "#narration-helper-card");
  assert.equal(result.htmlError, 'Nothing on the page matches "#narration-helper-card".');
  await call("current_view", { selector: "#ignored-without-html" });
  assert.equal(asks[1].selector, undefined);
  await assert.rejects(call("current_view", { html: true, selector: "x".repeat(201) }), /selector/);
});

test("current_view says no_tab with no tab listening, and no_answer from a tab that doesn't answer views", async () => {
  const closed = setupWithAuthorTools(async () => {}, { describe: async () => ({ screen: "books" }) });
  assert.equal((await closed.call("current_view")).status, "no_tab");
  const old = setupWithAuthorTools(async () => {}); // an Author Tools from before current_view
  await old.open();
  assert.equal((await old.call("current_view")).status, "no_answer");
  const { call } = setup(); // a hub without channels
  assert.equal((await call("current_view")).status, "no_tab");
});

test("current_view and preview pass the AI's name to Author Tools, so it can show that AI's picture", async () => {
  const seen = [];
  const { call, open, hub, env } = setupWithAuthorTools(async (repo, branch, ai) => (seen.push(["build", ai]), { problems: [] }), {
    describe: async (ai) => (seen.push(["view", ai]), { screen: "books" }),
  });
  await open();
  await call("current_view", { ai: "Claude<script>" });
  assert.equal(hub.messages[0].body.ai, "Claudescript");
  assert.equal((await env.CLOUD.data.get("status", "author-tools-contact"))?.ai, "Claudescript");
  await call("preview", { repo: "alice/book", branch: "draft-alice", ai: "Claude" });
  assert.equal(hub.messages.find((m) => m.type === "preview.request").body.ai, "Claude");
  assert.deepEqual(seen, [["view", "Claudescript"], ["build", "Claude"]]);
  await call("current_view");
  assert.equal(hub.messages.filter((m) => m.type === "view.request").at(-1).body.ai, undefined);
});

test("current_view with controls asks Author Tools for the controls on screen, and keeps only what a control may say", async () => {
  const asks = [];
  const { call, open, hub } = setupWithAuthorTools(async () => {}, {
    describe: async (ai, ask) => (
      asks.push(ask),
      {
        screen: "book",
        repo: "alice/book",
        tab: "history",
        controls: [
          { id: "c1", kind: "tab", label: "Narration", current: false, where: "Book tabs" },
          { id: "c2", kind: "button", label: "Publish", asks: true, disabled: true },
          { id: "c3", kind: "field", label: "GitHub token", private: true, value: "ghp_leak" },
          { id: "c4", kind: "choice", label: "Voice", value: "Ava", options: ["Ava", "Ben", 7], script: "<x>" },
          { id: "nope", kind: "button", label: "Bad id" },
          { id: "c5", kind: "spaceship", label: "Bad kind" },
        ],
      }
    ),
  });
  await open();
  const result = await call("current_view", { controls: true });
  assert.equal(hub.messages[0].body.controls, true);
  assert.deepEqual(asks, [{ controls: true }]);
  assert.equal(result.tab, "history");
  assert.deepEqual(result.controls, [
    { id: "c1", kind: "tab", label: "Narration", where: "Book tabs" },
    { id: "c2", kind: "button", label: "Publish", disabled: true },
    { id: "c3", kind: "field", label: "GitHub token", private: true },
    { id: "c4", kind: "choice", label: "Voice", value: "Ava", options: ["Ava", "Ben"] },
  ].map((c) => JSON.parse(JSON.stringify(c))));
  await call("current_view");
  assert.equal(hub.messages.filter((m) => m.type === "view.request").at(-1).body.controls, undefined, "controls only when asked");
  assert.deepEqual(asks.at(-1), { controls: false });
});

test("use_page asks the open Author Tools tab to use a control, and returns what happened and the view after", async () => {
  const done = [];
  const { call, open, hub, env } = setupWithAuthorTools(async () => {}, {
    act: async (ask, ai) => (
      done.push([ask, ai]),
      { status: "done", control: { id: ask.control, kind: "tab", label: "Narration" }, view: { screen: "book", repo: "alice/book", tab: "narration" }, secret: "x" }
    ),
  });
  await open();
  const result = await call("use_page", { control: "c7", action: "click", ai: "Claude" });
  assert.deepEqual(done, [[{ jobId: hub.messages[0].body.jobId, control: "c7", action: "click" }, "Claude"]]);
  assert.deepEqual(result, { status: "done", control: { id: "c7", kind: "tab", label: "Narration" }, view: { screen: "book", repo: "alice/book", tab: "narration" } });
  assert.equal(hub.messages[0].type, "page.action");
  assert.equal(hub.messages[1].type, "page.result");
  assert.equal((await env.CLOUD.data.get("status", "author-tools-contact"))?.tool, "use_page");
  await call("use_page", { control: "c8", action: "type", text: "Joins" });
  assert.equal(done.at(-1)[0].text, "Joins");
});

test("use_page passes on refused, and checks its arguments", async () => {
  const { call, open } = setupWithAuthorTools(async () => {}, {
    act: async (ask) => (ask.control === "c1" ? { status: "refused", note: "That control is turned off right now." } : { status: "weird", note: "x".repeat(900) }),
  });
  await open();
  assert.deepEqual(await call("use_page", { control: "c1", action: "click" }), { status: "refused", note: "That control is turned off right now." });
  const odd = await call("use_page", { control: "c2", action: "click" });
  assert.equal(odd.status, "refused");
  assert.equal(odd.note.length, 400);
  await assert.rejects(call("use_page", { control: "button-1", action: "click" }), /control is an id/);
  await assert.rejects(call("use_page", { control: "c1", action: "hover" }), /action is one of/);
  await assert.rejects(call("use_page", { control: "c1", action: "type" }), /needs text/);
});

test("use_page says no_tab with no tab listening, and no_answer from an Author Tools that can't use the page", async () => {
  const closed = setupWithAuthorTools(async () => {}, { act: async () => ({ status: "done" }) });
  assert.equal((await closed.call("use_page", { control: "c1", action: "click" })).status, "no_tab");
  const old = setupWithAuthorTools(async () => {});
  await old.open();
  assert.equal((await old.call("use_page", { control: "c1", action: "click" })).status, "no_answer");
});

/** The package with no token in its settings, a GitHub that accepts only `good`, and Author Tools' channel. */
function setupKeyless({ good = "k1", giveKey } = {}) {
  const hub = fakeChannelHub();
  const gh = fakeGitHub();
  const used = [];
  const tools = makeTools({
    createGitHub: (token) => {
      used.push(token);
      return {
        ...gh,
        async listBranches(...args) {
          if (token !== good) throw Object.assign(new Error("Bad credentials"), { status: 401 });
          return gh.listBranches(...args);
        },
      };
    },
    drafts: realDrafts,
    newBookFiles,
    slugify,
    sleep: async () => {},
  });
  const env = { GITHUB_TOKEN: "", CLOUD: { ...fakeCloud(), channels: hub.channels } };
  const call = (name, args = {}) => tools.find((t) => t.name === name).handler(args, { env });
  const open = () => answerPreviewRequests({ channel: hub.page, build: async () => {}, giveKey });
  return { hub, env, call, open, used };
}

test("with no token of its own, the app asks the open Author Tools tab for the author's and keeps it", async () => {
  const { hub, env, call, open, used } = setupKeyless({ giveKey: () => ({ token: "k1", login: "Alice" }) });
  await open();
  const branches = await call("list_branches", { repo: "alice/book" });
  assert.ok(branches.branches.length);
  assert.deepEqual(used, ["k1"]);
  assert.equal(hub.messages[0].type, "github.key.request");
  assert.equal(hub.messages[1].type, "github.key");
  assert.equal(hub.messages[1].replyTo, hub.messages[0].id);
  assert.equal((await env.CLOUD.data.get(...SAVED_KEY)).token, "k1");
  // The next call uses the kept token without asking.
  await call("list_branches", { repo: "alice/book" });
  assert.equal(hub.messages.length, 2);
});

test("a token in the app's settings comes first, and nothing is asked of Author Tools", async () => {
  const { env, call, hub, used } = setupKeyless({ good: "set" });
  env.GITHUB_TOKEN = "set";
  await call("list_branches", { repo: "alice/book" });
  assert.deepEqual(used, ["set"]);
  assert.equal(hub.messages.length, 0);
});

test("with no tab open, the app leaves a request and says to open Author Tools; the next call takes the answer", async () => {
  const { hub, env, call } = setupKeyless();
  await assert.rejects(call("list_branches", { repo: "alice/book" }), /opens Author Tools/);
  assert.equal(hub.messages[0].type, "github.key.request");
  // The author opens Author Tools, which answers the waiting request.
  await sendKey(hub.page, { token: "k1", login: "Alice" }, { replyTo: hub.messages[0].id });
  assert.ok((await call("list_branches", { repo: "alice/book" })).branches.length);
  assert.equal((await env.CLOUD.data.get(...SAVED_KEY)).token, "k1");
});

test("when GitHub turns down the kept token, the app takes the new one Author Tools left, once", async () => {
  const { hub, env, call, used } = setupKeyless({ good: "k2" });
  await env.CLOUD.data.put(...SAVED_KEY, { token: "k1" });
  await sendKey(hub.page, { token: "k2" }); // the author pasted a new token in Author Tools
  assert.ok((await call("list_branches", { repo: "alice/book" })).branches.length);
  assert.deepEqual(used, ["k1", "k2"]);
  assert.equal((await env.CLOUD.data.get(...SAVED_KEY)).token, "k2");

  // A token GitHub turns down with nothing newer: no loop, a message saying what to do.
  const stuck = setupKeyless({ good: "none" });
  await stuck.env.CLOUD.data.put(...SAVED_KEY, { token: "k1" });
  await assert.rejects(stuck.call("list_branches", { repo: "alice/book" }), /didn't accept the token this app has/);
  assert.deepEqual(stuck.used, ["k1"]);
});

test("Author Tools gives its token only when the app asks, and only when it has one", async () => {
  let key = null;
  const { hub, call, open } = setupKeyless({ giveKey: () => key });
  await open();
  await assert.rejects(call("list_branches", { repo: "alice/book" }), /opens Author Tools/);
  assert.deepEqual(hub.messages.map((m) => m.type), ["github.key.request"]);
  key = { token: "k1", login: null };
  // A key request the page itself posted (from: "site") is not answered.
  await hub.page.post("github.key.request", {});
  assert.deepEqual(hub.messages.map((m) => m.type), ["github.key.request", "github.key.request"]);
});
