// js/publish.js: naming blobs as git does, planning the site branch's tree so
// unchanged pages, images and clips aren't uploaded again, the files a book's
// website in the author's cloud gets, and publishing a saved build to
// availabooks.org once AvailaBooks authorized the book.

import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cloudPublishMessage, gitBlobSha, planSite, publishStagedToCloud, publishToAvailabooks, PublishError, startPagesWorkflow, tooBigFiles, tooBigMessage, websiteName, withNarrationOn } from "../js/publish.js";

test("gitBlobSha matches git hash-object", () => {
  for (const text of ["", "hello\n", "<p>héllo — wörld</p>\n".repeat(50)]) {
    const expected = execFileSync("git", ["hash-object", "--stdin"], { input: Buffer.from(text, "utf8") }).toString().trim();
    assert.equal(gitBlobSha(text), expected);
    assert.equal(gitBlobSha(new TextEncoder().encode(text)), expected);
  }
});

test("planSite reuses image and clip blobs and uploads only changed pages", () => {
  const site = {
    files: [
      ["index.html", "<p>same</p>"],
      ["1.html", "<p>changed</p>"],
    ],
    copies: [["images/a.png", "images/a.png"]],
    clips: [["audio/k3f9.mp3", "k3f9"]],
  };
  const source = { images: { "images/a.png": "imgsha" }, files: { "images/a.png": { size: 100 } } };
  const audio = { files: { "k3f9.mp3": { sha: "clipsha", size: 50 } } };
  const existing = new Set([gitBlobSha("<p>same</p>")]);
  const plan = planSite(site, source, audio, existing);
  assert.deepEqual(plan.upload.map(([path]) => path), ["1.html"]);
  assert.equal(plan.tree["index.html"], gitBlobSha("<p>same</p>"));
  assert.equal(plan.tree["images/a.png"], "imgsha");
  assert.equal(plan.tree["audio/k3f9.mp3"], "clipsha");
  assert.deepEqual(plan.missing, []);
  assert.equal(plan.bytes, "<p>same</p>".length + "<p>changed</p>".length + 150);
});

test("planSite uses the audio branch's whole tree as audio/ when it has one, so GitHub needn't build that folder", () => {
  const site = { files: [["1.html", "<p>one</p>"]], copies: [], clips: [["audio/k3f9.mp3", "k3f9"], ["audio/m2p4.mp3", "m2p4"]] };
  const audio = {
    treeSha: "audiotree",
    files: { "k3f9.mp3": { sha: "c1", size: 50 }, "m2p4.mp3": { sha: "c2", size: 70 }, "clips.json": { sha: "cj", size: 5 } },
  };
  const plan = planSite(site, { images: {}, files: {} }, audio, new Set());
  assert.deepEqual(plan.tree.audio, { tree: "audiotree" });
  assert.equal(plan.tree["audio/k3f9.mp3"], undefined);
  assert.equal(plan.bytes, "<p>one</p>".length + 125, "counts the whole folder, since it's all served");
  assert.deepEqual(plan.missing, []);

  const gone = planSite({ ...site, clips: [["audio/zzzz.mp3", "zzzz"]] }, { images: {}, files: {} }, audio, new Set());
  assert.deepEqual(gone.missing, ["audio/zzzz.mp3"], "a clip the branch lacks is still reported");
  const nested = planSite(site, { images: {}, files: {} }, { ...audio, files: { ...audio.files, "old/x.mp3": { sha: "c3", size: 1 } } }, new Set());
  assert.equal(nested.tree["audio/k3f9.mp3"], "c1", "a branch with folders falls back to clip by clip");
  assert.equal(nested.tree.audio, undefined);
});

test("planSite reports a copy or clip whose blob is gone", () => {
  const site = { files: [], copies: [["images/b.png", "images/b.png"]], clips: [["audio/zzzz.mp3", "zzzz"]] };
  const plan = planSite(site, { images: {}, files: {} }, { files: {} }, new Set());
  assert.deepEqual(plan.missing, ["images/b.png", "audio/zzzz.mp3"]);
});

test("withNarrationOn adds audioEnabled and keeps the rest; null when it's already on", () => {
  const text = '{\n  "title": "T",\n  "versions": { "default": { "chapters": [] } }\n}\n';
  const on = withNarrationOn(text);
  assert.deepEqual(JSON.parse(on), { title: "T", versions: { default: { chapters: [] } }, audioEnabled: true });
  assert.ok(on.endsWith("}\n"));
  assert.equal(withNarrationOn(on), null);
  assert.ok(withNarrationOn('{"audioEnabled": false}'));
});

test("websiteName makes a hub name from the slug, at most 40 characters", () => {
  assert.equal(websiteName("fithian"), "fithian");
  assert.equal(websiteName("Intro_to SQL!"), "intro-to-sql");
  assert.equal(websiteName(""), "book");
  const long = websiteName("a".repeat(30) + "-" + "b".repeat(30));
  assert.ok(long.length <= 40 && !long.endsWith("-"));
  assert.equal(websiteName("a".repeat(50), "-2").length, 40);
  assert.ok(websiteName("a".repeat(50), "-2").endsWith("-2"));
});

test("tooBigFiles finds the files the cloud won't take, biggest first", () => {
  const MB = 1024 * 1024;
  const sizes = [
    ["index.html", 300],
    ["audio/a.mp3", 6 * MB],
    ["images/b.png", 9 * MB],
    ["audio/c.mp3", 5 * MB],
  ];
  assert.deepEqual(tooBigFiles(sizes, 5 * MB), [
    { path: "images/b.png", bytes: 9 * MB },
    { path: "audio/a.mp3", bytes: 6 * MB },
  ]);
  assert.deepEqual(tooBigFiles(sizes, undefined), [], "no limit known: nothing is held back");
});

test("startPagesWorkflow: a workflow GitHub can't start is a warning that says why", async () => {
  const started = [];
  const ok = { dispatchWorkflow: async (...args) => started.push(args) };
  assert.equal(await startPagesWorkflow(ok, "alice/demo"), null);
  assert.deepEqual(started, [["alice/demo", "pages.yml", "manuscript"]]);
  const missing = {
    dispatchWorkflow: async () => { throw Object.assign(new Error("Not Found"), { status: 404 }); },
    repo: async () => ({ default_branch: "main" }),
  };
  assert.match(await startPagesWorkflow(missing, "alice/demo"), /default branch, which is main/);
  const broken = { dispatchWorkflow: async () => { throw Object.assign(new Error("boom"), { status: 500 }); } };
  await assert.rejects(startPagesWorkflow(broken, "alice/demo"), /boom/);
});

/** A GitHub stand-in whose site branch holds a staged build for the author's cloud. */
function cloudStaged({ target = "pages", staged = true, sizes = {} } = {}) {
  const files = {
    "index.html": { sha: "h1", size: sizes["index.html"] ?? 20 },
    "audio/k3f9.mp3": { sha: "c1", size: sizes["audio/k3f9.mp3"] ?? 1000 },
    "build.json": { sha: "b1", size: 100 },
  };
  return {
    async branchFiles(repo, branch) {
      if (branch !== "site" || !staged) return { files: {}, commitSha: null };
      return { files, commitSha: "staged-sha" };
    },
    async blobText() {
      return JSON.stringify({ slug: "demo", target, commit: "src-sha", builtAt: "2026-12-16T20:00:00Z", catalog: { title: "A Demo Book" } });
    },
  };
}

function fakeVault({ limits = { storage: "r2", maxFileBytes: 25 * 1024 * 1024 }, saved = null, publish } = {}) {
  const calls = { published: [], saved: [] };
  return {
    calls,
    websiteLimits: async () => limits,
    loadBookSite: async () => saved,
    saveBookSite: async (repo, record) => calls.saved.push([repo, record]),
    publishWebsite:
      publish ||
      (async (name, files, options) => {
        calls.published.push({ name, files, options });
        return { url: `https://site-${name}.alice.workers.dev` };
      }),
  };
}

test("publishStagedToCloud puts exactly the staged files on the author's website, and remembers it", async () => {
  const vault = fakeVault();
  const asked = [];
  const blobs = async (shas) => (asked.push(...shas), new Map(shas.map((sha) => [sha, new TextEncoder().encode(sha)])));
  const gh = cloudStaged();
  const tags = [];
  gh.tagsStartingWith = async () => [];
  gh.createTag = async (_repo, name, sha) => (tags.push([name, sha]), true);
  const record = await publishStagedToCloud({ gh, vault, repo: "alice/demo", blobs });
  assert.deepEqual(asked, ["h1", "c1", "b1"]);
  const [call] = vault.calls.published;
  assert.equal(call.name, "demo");
  assert.equal(call.options.title, "A Demo Book");
  assert.deepEqual([...call.files.keys()], ["index.html", "audio/k3f9.mp3", "build.json"]);
  assert.equal(new TextDecoder().decode(call.files.get("audio/k3f9.mp3")), "c1");
  assert.equal(record.url, "https://site-demo.alice.workers.dev");
  assert.equal(record.siteCommit, "staged-sha");
  assert.equal(record.commit, "src-sha");
  const { edition, ...saved } = record;
  assert.deepEqual(vault.calls.saved, [["alice/demo", saved]]);
  assert.match(edition, /^edition-\d{4}-\d\d-\d\d$/, "the manuscript commit it came from is tagged as an edition");
  assert.deepEqual(tags, [[edition, "src-sha"]]);
});

test("an edition that can't be tagged doesn't stop a publish", async () => {
  const warn = console.warn;
  console.warn = () => {};
  try {
    const record = await publishStagedToCloud({ gh: cloudStaged(), vault: fakeVault(), repo: "alice/demo", blobs: async (shas) => new Map(shas.map((sha) => [sha, new Uint8Array()])) });
    assert.equal(record.edition, null);
    assert.equal(record.url, "https://site-demo.alice.workers.dev");
  } finally {
    console.warn = warn;
  }
});

test("publishStagedToCloud: nothing staged, a build for availabooks.org, or a file too big stops it before sending", async () => {
  const blobs = async () => new Map();
  await assert.rejects(publishStagedToCloud({ gh: cloudStaged({ staged: false }), vault: fakeVault(), repo: "alice/demo", blobs }), /Nothing is staged yet/);
  await assert.rejects(publishStagedToCloud({ gh: cloudStaged({ target: "availabooks" }), vault: fakeVault(), repo: "alice/demo", blobs }), /made for availabooks\.org/);
  const vault = fakeVault({ limits: { storage: "d1", maxFileBytes: 5 * 1024 * 1024 } });
  await assert.rejects(
    publishStagedToCloud({ gh: cloudStaged({ sizes: { "audio/k3f9.mp3": 7 * 1024 * 1024 } }), vault, repo: "alice/demo", blobs }),
    (err) => err instanceof PublishError && err.cloud === "file_too_large" && /audio\/k3f9\.mp3 \(7\.0 MB\)/.test(err.message) && /File Vault/.test(err.message),
  );
  assert.deepEqual(vault.calls.published, []);
});

test("publishStagedToCloud: a name taken by something else gets the next free one, the first time only", async () => {
  const tried = [];
  const publish = async (name) => {
    tried.push(name);
    if (name === "demo") throw Object.assign(new Error("taken"), { code: "name_taken" });
    return { url: `https://site-${name}.alice.workers.dev` };
  };
  const blobs = async (shas) => new Map(shas.map((sha) => [sha, new Uint8Array()]));
  const record = await publishStagedToCloud({ gh: cloudStaged(), vault: fakeVault({ publish }), repo: "alice/demo", blobs });
  assert.deepEqual(tried, ["demo", "demo-2"]);
  assert.equal(record.name, "demo-2");
  await assert.rejects(
    publishStagedToCloud({ gh: cloudStaged(), vault: fakeVault({ publish, saved: { name: "demo", url: "u" } }), repo: "alice/demo", blobs }),
    (err) => err instanceof PublishError && err.cloud === "name_taken",
  );
});

test("tooBigMessage points a cloud without a File Vault to one, and names the files", () => {
  const MB = 1024 * 1024;
  const big = [{ path: "images/b.png", bytes: 9 * MB }, { path: "audio/a.mp3", bytes: 6 * MB }];
  const d1 = tooBigMessage(big, { storage: "d1", maxFileBytes: 5 * MB });
  assert.match(d1, /database, which takes files up to 5\.0 MB each\. 2 files are bigger: images\/b\.png \(9\.0 MB\), audio\/a\.mp3 \(6\.0 MB\)\./);
  assert.match(d1, /Add a File Vault/);
  const r2 = tooBigMessage(big.slice(0, 1), { storage: "r2", maxFileBytes: 25 * MB });
  assert.match(r2, /up to 25 MB each\. One file is bigger: images\/b\.png/);
  assert.match(r2, /Make it smaller/);
  const many = Array.from({ length: 5 }, (_, i) => ({ path: `audio/${i}.mp3`, bytes: 6 * MB }));
  assert.match(tooBigMessage(many, { storage: "d1", maxFileBytes: 5 * MB }), /and 2 more\./);
});

test("cloudPublishMessage says what to do in the author's cloud", () => {
  assert.match(cloudPublishMessage({ code: "hosting_not_connected" }), /app hosting/);
  assert.match(cloudPublishMessage({ code: "scope_required" }), /Let Author Tools publish/);
  assert.equal(cloudPublishMessage({ code: "quota_exceeded", message: "This site can keep 50 MB" }), "This site can keep 50 MB");
  assert.equal(cloudPublishMessage({ code: "files_full", message: "Your cloud's database is full. A File Vault lifts this." }), "Your cloud's database is full. A File Vault lifts this.");
  assert.match(cloudPublishMessage({ code: "not_supported" }), /useMyCloud runs for you/);
});

/** A GitHub stand-in with a site branch holding a build made as `slug`, recording where its published branch
 * (at `published` to start with) is moved; null when it's deleted. */
function stagedFake({ slug = "fithian", staged = true, target = "availabooks", published = "old-sha" } = {}) {
  const moved = [];
  return {
    moved,
    async branchFiles(repo, branch) {
      if (branch !== "site" || !staged) return { files: {}, commitSha: null };
      return { files: { "build.json": { sha: "b1" } }, commitSha: "staged-sha" };
    },
    async blobText() {
      return JSON.stringify({ slug, target, commit: "src-sha", builtAt: "2026-12-07T20:00:00Z" });
    },
    async headSha(repo, branch) {
      return branch === "published" ? published : null;
    },
    async setBranch(repo, branch, sha) {
      moved.push([repo, branch, sha]);
    },
    async deleteBranch(repo, branch) {
      moved.push([repo, branch, null]);
    },
  };
}

test("publishToAvailabooks: published points at the staged build, then the publisher approves it", async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ books: [{ slug: "fithian", repository: "availabooks/fithian" }] }));
  try {
    const gh = stagedFake();
    const asked = [];
    const approve = async (...args) => {
      asked.push(args);
      assert.equal(gh.moved.length, 1, "published moves before the publisher is asked");
      return { status: "deploying" };
    };
    const result = await publishToAvailabooks({ gh, repo: "availabooks/fithian", approve });
    assert.deepEqual(asked, [["availabooks/fithian", "staged-sha"]]);
    assert.deepEqual(gh.moved, [["availabooks/fithian", "published", "staged-sha"]]);
    assert.equal(result.siteCommit, "staged-sha");
    assert.equal(result.slug, "fithian");
    assert.equal(result.deploy, "deploying");

    await assert.rejects(publishToAvailabooks({ gh: stagedFake({ staged: false }), repo: "availabooks/fithian", approve }), /Nothing is staged yet/);
    await assert.rejects(publishToAvailabooks({ gh: stagedFake({ slug: "other" }), repo: "availabooks/fithian", approve }), /Stage it again/);
    await assert.rejects(publishToAvailabooks({ gh: stagedFake({ target: "pages" }), repo: "availabooks/fithian", approve }), /Stage it again/);
    const unlisted = stagedFake();
    await assert.rejects(publishToAvailabooks({ gh: unlisted, repo: "someone/book", approve }), /hasn't authorized this book/);
    assert.deepEqual(unlisted.moved, []);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("publishToAvailabooks: a refusal puts published back and says why", async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ books: [{ slug: "fithian", repository: "availabooks/fithian" }] }));
  try {
    for (const [status, words] of [
      ["not-listed", /hasn't authorized this book/],
      ["not-published", /couldn't see this version/],
      ["not-ready", /isn't taking books/],
      ["unreachable", /Couldn't reach/],
    ]) {
      for (const [published, back] of [["old-sha", "old-sha"], [null, null], ["staged-sha", undefined]]) {
        const gh = stagedFake({ published });
        await assert.rejects(
          publishToAvailabooks({ gh, repo: "availabooks/fithian", approve: async () => ({ status }), wait: async () => {} }),
          (err) => err instanceof PublishError && err.status === status && words.test(err.message),
        );
        const moves = back === undefined ? [] : ["staged-sha", back];
        assert.deepEqual(gh.moved.map(([, , sha]) => sha), moves, `${status} from ${published}`);
      }
    }
    // GitHub hasn't shown the publisher the branch's move yet: it's asked again.
    const gh = stagedFake();
    const answers = ["not-published", "not-published", "deploying"];
    const result = await publishToAvailabooks({ gh, repo: "availabooks/fithian", approve: async () => ({ status: answers.shift() }), wait: async () => {} });
    assert.equal(result.deploy, "deploying");
    assert.deepEqual(gh.moved, [["availabooks/fithian", "published", "staged-sha"]]);
  } finally {
    globalThis.fetch = realFetch;
  }
});
