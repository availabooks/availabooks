// Tests js/github.js against an in-memory stand-in for GitHub's Git Data API.
//   node --test tests/

import test from "node:test";
import assert from "node:assert/strict";
import { branchRuleMatches, createGitHub } from "../js/github.js";

/** Just enough of api.github.com for one repository. */
function fakeGitHub() {
  let n = 0;
  const sha = () => `sha${++n}`.padEnd(40, "0");
  const blobs = new Map(); // sha -> Uint8Array
  const trees = new Map(); // sha -> Map(path -> blob sha)
  const commits = new Map(); // sha -> { tree, parents }
  const refs = new Map(); // "heads/audio" -> commit sha
  const hooks = { beforeRefUpdate: null };

  const json = (status, body) => new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

  async function handle(method, fullPath, body) {
    const path = fullPath.replace(/\?.*$/, "");
    let m;
    if ((m = /^\/repos\/o\/r\/git\/ref\/heads\/(.+)$/.exec(path)) && method === "GET") {
      const target = refs.get(`heads/${m[1]}`);
      return target ? json(200, { object: { sha: target } }) : json(404, { message: "Not Found" });
    }
    if ((m = /^\/repos\/o\/r\/git\/refs\/heads\/(.+)$/.exec(path)) && method === "PATCH") {
      if (hooks.beforeRefUpdate) {
        const hook = hooks.beforeRefUpdate;
        hooks.beforeRefUpdate = null;
        await hook();
      }
      const current = refs.get(`heads/${m[1]}`);
      if (!body.force && !commits.get(body.sha).parents.includes(current)) return json(422, { message: "Update is not a fast forward" });
      refs.set(`heads/${m[1]}`, body.sha);
      return json(200, {});
    }
    if (path === "/repos/o/r/git/refs" && method === "POST") {
      const name = body.ref.replace("refs/", "");
      if (refs.has(name)) return json(422, { message: "Reference already exists" });
      refs.set(name, body.sha);
      return json(201, {});
    }
    if ((m = /^\/repos\/o\/r\/git\/commits\/(\w+)$/.exec(path))) {
      const c = commits.get(m[1]);
      return json(200, { tree: { sha: c.tree }, parents: c.parents.map((sha) => ({ sha })), message: c.message });
    }
    if (path === "/repos/o/r/git/commits" && method === "POST") {
      const s = sha();
      commits.set(s, { tree: body.tree, parents: body.parents, message: body.message });
      return json(201, { sha: s });
    }
    if ((m = /^\/repos\/o\/r\/git\/trees\/(\w+)$/.exec(path))) {
      const tree = trees.get(m[1]);
      return json(200, {
        truncated: false,
        tree: [...tree].map(([p, s]) => ({ path: p, type: "blob", sha: s, size: blobs.get(s).length })),
      });
    }
    if (path === "/repos/o/r/git/trees" && method === "POST") {
      const tree = new Map(body.base_tree ? trees.get(body.base_tree) : []);
      for (const entry of body.tree) {
        if (entry.sha === null) tree.delete(entry.path);
        else tree.set(entry.path, entry.sha);
      }
      const s = sha();
      trees.set(s, tree);
      return json(201, { sha: s });
    }
    if (path === "/repos/o/r/git/blobs" && method === "POST") {
      const bytes = body.encoding === "base64" ? Uint8Array.from(atob(body.content), (c) => c.charCodeAt(0)) : new TextEncoder().encode(body.content);
      const s = sha();
      blobs.set(s, bytes);
      return json(201, { sha: s });
    }
    if ((m = /^\/repos\/o\/r\/contents\/(.+)$/.exec(path)) && method === "GET") {
      const ref = new URLSearchParams(fullPath.split("?")[1] || "").get("ref") || "manuscript";
      const head = refs.get(`heads/${ref}`);
      const file = head && trees.get(commits.get(head).tree).get(decodeURIComponent(m[1]));
      if (!file) return json(404, { message: "Not Found" });
      const content = Buffer.from(blobs.get(file)).toString("base64").replace(/(.{60})/g, "$1\n");
      return json(200, { type: "file", encoding: "base64", content, sha: file });
    }
    if ((m = /^\/repos\/o\/r\/git\/blobs\/(\w+)$/.exec(path))) {
      return new Response(blobs.get(m[1]), { status: 200 });
    }
    return json(404, { message: `fake: no route ${method} ${path}` });
  }

  const fetch = async (url, init = {}) => handle(init.method || "GET", url.replace("https://api.github.com", ""), init.body ? JSON.parse(init.body) : undefined);

  /** The audio branch's files as text (clips as byte counts). */
  function branch(name = "audio") {
    const head = refs.get(`heads/${name}`);
    if (!head) return null;
    const out = {};
    for (const [p, s] of trees.get(commits.get(head).tree)) {
      out[p] = p.endsWith(".mp3") ? blobs.get(s).length : new TextDecoder().decode(blobs.get(s));
    }
    return out;
  }

  return { fetch, branch, hooks, refs, commits, commitCount: () => commits.size };
}

const clip = (id, size) => ({ id, bytes: new Uint8Array(size).buffer, ms: 1234.4 });

test("the first save creates the audio branch with the clips and clips.json", async () => {
  const fake = fakeGitHub();
  const gh = createGitHub("token", { fetch: fake.fetch });
  await gh.saveClips("o/r", [clip("abcd12", 10), clip("efgh34", 20)]);
  const files = fake.branch();
  assert.equal(files["abcd12.mp3"], 10);
  assert.equal(files["efgh34.mp3"], 20);
  const clips = JSON.parse(files["clips.json"]);
  assert.deepEqual(Object.keys(clips), ["abcd12", "efgh34"]);
  assert.equal(clips.abcd12.bytes, 10);
  assert.equal(clips.abcd12.ms, 1234);
  assert.match(clips.abcd12.added, /^\d{4}-\d{2}-\d{2}$/);
});

test("a clip records the voice, role and speed that made it; an upload records none", async () => {
  const fake = fakeGitHub();
  const gh = createGitHub("token", { fetch: fake.fetch });
  await gh.saveClips("o/r", [
    { ...clip("aaaa11", 5), voice: "Ava", role: "heading", speed: 1.1 },
    clip("bbbb22", 6),
  ]);
  const clips = JSON.parse(fake.branch()["clips.json"]);
  assert.equal(clips.aaaa11.voice, "Ava");
  assert.equal(clips.aaaa11.role, "heading");
  assert.equal(clips.aaaa11.speed, 1.1);
  assert.deepEqual(Object.keys(clips.bbbb22).sort(), ["added", "bytes", "ms"]);
});

test("later saves keep earlier clips, and removals drop the file and its entry", async () => {
  const fake = fakeGitHub();
  const gh = createGitHub("token", { fetch: fake.fetch });
  await gh.saveClips("o/r", [clip("aaaa11", 5)]);
  await gh.saveClips("o/r", [clip("bbbb22", 6)]);
  await gh.saveClips("o/r", [], ["aaaa11"]);
  const files = fake.branch();
  assert.equal(files["aaaa11.mp3"], undefined);
  assert.equal(files["bbbb22.mp3"], 6);
  assert.deepEqual(Object.keys(JSON.parse(files["clips.json"])), ["bbbb22"]);
});

test("a push by someone else in between is kept, not overwritten", async () => {
  const fake = fakeGitHub();
  const gh = createGitHub("token", { fetch: fake.fetch });
  const other = createGitHub("token", { fetch: fake.fetch });
  await gh.saveClips("o/r", [clip("aaaa11", 5)]);
  // Just before our ref update, another narrator commits a clip.
  fake.hooks.beforeRefUpdate = () => other.saveClips("o/r", [clip("cccc33", 7)]);
  await gh.saveClips("o/r", [clip("bbbb22", 6)]);
  const files = fake.branch();
  assert.equal(files["cccc33.mp3"], 7);
  assert.equal(files["bbbb22.mp3"], 6);
  assert.deepEqual(Object.keys(JSON.parse(files["clips.json"])), ["aaaa11", "bbbb22", "cccc33"]);
});

test("writeJson refuses a stale version and returns the newer file", async () => {
  const fake = fakeGitHub();
  const gh = createGitHub("token", { fetch: fake.fetch });
  const first = await gh.writeJson("o/r", "narration.json", { notes: "one" }, null);
  assert.equal(first.ok, true);
  const read = await gh.readJson("o/r", "narration.json");
  assert.deepEqual(read, { data: { notes: "one" }, version: first.version });

  const second = await gh.writeJson("o/r", "narration.json", { notes: "two" }, first.version);
  assert.equal(second.ok, true);
  const stale = await gh.writeJson("o/r", "narration.json", { notes: "three" }, first.version);
  assert.equal(stale.ok, false);
  assert.deepEqual(stale.conflict, { data: { notes: "two" }, version: second.version });
  assert.deepEqual(JSON.parse(fake.branch()["narration.json"]), { notes: "two" });
});

test("reading a file from a book with no audio branch gives nothing, not an error", async () => {
  const fake = fakeGitHub();
  const gh = createGitHub("token", { fetch: fake.fetch });
  assert.deepEqual(await gh.readJson("o/r", "pronunciations.json"), { data: null, version: null });
  assert.equal(fake.branch(), null);
});

test("commitToBranch writes nested paths onto any branch and skips unchanged text", async () => {
  const fake = fakeGitHub();
  const gh = createGitHub("token", { fetch: fake.fetch });
  const first = await gh.commitToBranch("o/r", "manuscript", async () => ({
    message: "Add the AI instructions",
    putText: { "AGENTS.md": "# Hi\n", ".claude/skills/availabooks/SKILL.md": "skill\n" },
  }));
  assert.ok(first);
  assert.deepEqual(fake.branch("manuscript"), { "AGENTS.md": "# Hi\n", ".claude/skills/availabooks/SKILL.md": "skill\n" });
  const again = await gh.commitToBranch("o/r", "manuscript", async () => ({ message: "No change", putText: { "AGENTS.md": "# Hi\n" } }));
  assert.equal(again, null, "nothing to commit when the text is the same");
});

test("replaceBranch makes the site branch hold exactly the new build, with no history", async () => {
  const fake = fakeGitHub();
  const gh = createGitHub("token", { fetch: fake.fetch });
  const a = await gh.createTextBlob("o/r", "<p>one</p>");
  const b = await gh.createTextBlob("o/r", "<p>two</p>");
  await gh.replaceBranch("o/r", "site", { "index.html": a, "old.html": a }, "Build 1");
  await gh.replaceBranch("o/r", "site", { "index.html": b }, "Build 2");
  assert.deepEqual(fake.branch("site"), { "index.html": "<p>two</p>" });
  const head = fake.refs.get("heads/site");
  assert.deepEqual(fake.commits.get(head).parents, []);
  assert.equal(fake.commits.get(head).message, "Build 2");
});

test("setBranch makes a branch at a commit, then moves it", async () => {
  const fake = fakeGitHub();
  const gh = createGitHub("token", { fetch: fake.fetch });
  const a = await gh.createTextBlob("o/r", "<p>one</p>");
  const b = await gh.createTextBlob("o/r", "<p>two</p>");
  const first = await gh.replaceBranch("o/r", "site", { "index.html": a }, "Build 1");
  await gh.setBranch("o/r", "published", first.commitSha);
  assert.equal(fake.refs.get("heads/published"), first.commitSha);
  const second = await gh.replaceBranch("o/r", "site", { "index.html": b }, "Build 2");
  await gh.setBranch("o/r", "published", second.commitSha);
  assert.equal(fake.refs.get("heads/published"), second.commitSha);
});

test("replaceBranch sends a { tree } entry as a folder", async () => {
  let sent;
  const fetch = async (url, init = {}) => {
    if (url.endsWith("/git/trees")) {
      sent = JSON.parse(init.body);
      return new Response(JSON.stringify({ sha: "t" }), { status: 201 });
    }
    if (url.endsWith("/git/commits")) return new Response(JSON.stringify({ sha: "c" }), { status: 201 });
    if (url.includes("/git/ref/")) return new Response(JSON.stringify({ message: "Not Found" }), { status: 404 });
    return new Response(JSON.stringify({ ref: "refs/heads/site" }), { status: 201 });
  };
  const gh = createGitHub("token", { fetch });
  await gh.replaceBranch("o/r", "site", { "index.html": "b1", audio: { tree: "audiotree" } }, "Build");
  assert.deepEqual(sent.tree, [
    { path: "index.html", mode: "100644", type: "blob", sha: "b1" },
    { path: "audio", mode: "040000", type: "tree", sha: "audiotree" },
  ]);
});

test("fileAt reads a file's text and blob sha on a branch, and null for a missing one", async () => {
  const fake = fakeGitHub();
  const gh = createGitHub("token", { fetch: fake.fetch });
  const text = `{
  "availabooksVersion": 1,
  "title": "Café ${"x".repeat(80)}"
}
`;
  const made = await gh.commitToBranch("o/r", "draft", async () => ({ message: "m", putText: { "config.json": text } }));
  const found = await gh.fileAt("o/r", "config.json", "draft");
  assert.equal(found.text, text);
  assert.equal(found.sha, made.files["config.json"]);
  assert.equal(await gh.fileAt("o/r", "missing.json", "draft"), null);
});

test("branchRuleMatches follows GitHub's branch patterns", () => {
  assert.ok(branchRuleMatches("manuscript", "manuscript"));
  assert.ok(!branchRuleMatches("beta", "manuscript"));
  assert.ok(branchRuleMatches("*", "manuscript"));
  assert.ok(branchRuleMatches("release/*", "release/a"));
  assert.ok(!branchRuleMatches("release/*", "release/a/b"));
  assert.ok(branchRuleMatches("**", "release/a/b"));
  assert.ok(!branchRuleMatches("a.b", "axb"));
});

/** A github-pages environment with these branch rules (null: no environment; "all": no rule). */
function pagesEnvironment(rules) {
  const posted = [];
  const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const fetch = async (url, { method, body }) => {
    const path = new URL(url).pathname;
    if (path === "/repos/o/r/environments/github-pages" && method === "GET") {
      if (rules === null) return json(404, { message: "Not Found" });
      return json(200, { deployment_branch_policy: rules === "all" ? null : { protected_branches: false, custom_branch_policies: true } });
    }
    if (path === "/repos/o/r/environments/github-pages/deployment-branch-policies") {
      if (method === "GET") return json(200, { branch_policies: rules.map((name) => ({ name, type: "branch" })) });
      posted.push(JSON.parse(body));
      return json(200, { name: JSON.parse(body).name });
    }
    return json(404, { message: "Not Found" });
  };
  return { gh: createGitHub("t", { fetch }), posted };
}

test("allowPagesBranch adds the branch only when the environment's rules leave it out", async () => {
  const stale = pagesEnvironment(["beta", "draft-gove-allen"]);
  assert.equal(await stale.gh.allowPagesBranch("o/r", "manuscript"), true);
  assert.deepEqual(stale.posted, [{ name: "manuscript", type: "branch" }]);

  for (const rules of [["manuscript"], ["*"], "all", null]) {
    const env = pagesEnvironment(rules);
    assert.equal(await env.gh.allowPagesBranch("o/r", "manuscript"), false, JSON.stringify(rules));
    assert.deepEqual(env.posted, []);
  }
});

test("a refused request names the permission the token needs", async () => {
  const { createGitHub, permissionFor } = await import("../js/github.js");
  assert.equal(permissionFor("/repos/o/r/pages").permission, "Pages: Read and write");
  assert.equal(permissionFor("/repos/o/r/actions/workflows/pages.yml/dispatches").permission, "Actions: Read and write");
  assert.equal(permissionFor("/repos/o/r/git/refs/heads/site").permission, "Contents: Read and write");
  assert.equal(permissionFor("/user"), null);
  const gh = createGitHub("t", {
    fetch: async () => new Response(JSON.stringify({ message: "Resource not accessible by personal access token" }), { status: 403 }),
  });
  await assert.rejects(() => gh.pages("o/r"), /can't turn on or read GitHub Pages in this repository \(Resource not accessible by personal access token\)\. It needs Pages: Read and write/);
});

test("draft helpers: fast-forward moves, tags and pull requests say when GitHub refuses", async () => {
  const calls = [];
  const answers = [];
  const fetch = async (url, init) => {
    calls.push({ url: url.replace("https://api.github.com", ""), method: init.method, body: init.body ? JSON.parse(init.body) : null });
    const [status, body] = answers.shift();
    return new Response(body === undefined ? null : JSON.stringify(body), { status });
  };
  const gh = createGitHub("t", { fetch });

  answers.push([200, { object: { sha: "x" } }], [422, { message: "Update is not a fast forward" }]);
  assert.equal(await gh.moveBranch("o/r", "draft-alice", "c1"), true);
  assert.equal(await gh.moveBranch("o/r", "manuscript", "c2"), false);
  assert.deepEqual(calls[1], { url: "/repos/o/r/git/refs/heads/manuscript", method: "PATCH", body: { sha: "c2", force: false } });

  answers.push([201, { ref: "refs/tags/edition-2026-12-16" }], [422, { message: "Reference already exists" }]);
  assert.equal(await gh.createTag("o/r", "edition-2026-12-16", "c1"), true);
  assert.equal(await gh.createTag("o/r", "edition-2026-12-16", "c1"), false);

  answers.push([200, [{ ref: "refs/tags/edition-2026-12-16", object: { sha: "c1" } }]]);
  assert.deepEqual(await gh.tagsStartingWith("o/r", "edition-"), [{ name: "edition-2026-12-16", sha: "c1" }]);

  answers.push([200, [{ number: 4, html_url: "https://github.com/o/r/pull/4" }]]);
  assert.deepEqual(await gh.openPull("o/r", { head: "draft-bob", base: "manuscript", title: "t" }), { number: 4, url: "https://github.com/o/r/pull/4", created: false });
  assert.match(calls.at(-1).url, /pulls\?state=open&head=o%3Adraft-bob&base=manuscript$/);
  answers.push([200, []], [201, { number: 5, html_url: "https://github.com/o/r/pull/5" }]);
  assert.equal((await gh.openPull("o/r", { head: "draft-bob", base: "manuscript", title: "t" })).created, true);

  answers.push([200, [{ sha: "c2", commit: { message: "m", committer: { date: "2026-12-16T00:00:00Z" }, author: { name: "Bob" } }, author: null, parents: [{ sha: "c1" }, { sha: "c0" }] }]]);
  assert.deepEqual(await gh.listCommits("o/r", "draft-bob", 5), [{ sha: "c2", message: "m", date: "2026-12-16T00:00:00Z", author: "Bob", parents: ["c1", "c0"] }]);

  answers.push([201, { sha: "tree2" }]);
  assert.equal(await gh.createTree("o/r", "tree1", { "a.md": { sha: "b1" }, "gone.md": null }), "tree2");
  assert.deepEqual(calls.at(-1).body, {
    base_tree: "tree1",
    tree: [
      { path: "a.md", mode: "100644", type: "blob", sha: "b1" },
      { path: "gone.md", mode: "100644", type: "blob", sha: null },
    ],
  });
  assert.equal(await gh.createTree("o/r", "tree1", {}), "tree1", "no changes, no request");
});
