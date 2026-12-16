// js/publish.js: naming blobs as git does, planning the site branch's tree so
// unchanged pages, images and clips aren't uploaded again, the files a book's
// website in the author's cloud gets, and publishing a saved build to
// availabooks.org once AvailaBooks authorized the book.

import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { byteSize, cloudPublishMessage, gitBlobSha, planSite, publishToAvailabooks, PublishError, tooBigFiles, tooBigMessage, websiteFiles, websiteName, withNarrationOn } from "../js/publish.js";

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

test("websiteFiles: the built pages, plus the pictures and clips the build reuses, downloaded once", async () => {
  const site = {
    files: [["index.html", "<p>hi</p>"]],
    copies: [["images/a.png", "images/a.png"], ["v2/images/a.png", "images/a.png"]],
    clips: [["audio/k3f9.mp3", "k3f9"]],
  };
  const asked = [];
  const files = await websiteFiles({
    site,
    source: { images: { "images/a.png": "imgsha" } },
    audio: { files: { "k3f9.mp3": { sha: "clipsha" } } },
    blobs: async (shas) => {
      asked.push(...shas);
      return new Map(shas.map((sha) => [sha, new TextEncoder().encode(sha)]));
    },
  });
  assert.deepEqual([...files.keys()], ["index.html", "images/a.png", "v2/images/a.png", "audio/k3f9.mp3"]);
  assert.equal(files.get("index.html"), "<p>hi</p>");
  assert.equal(new TextDecoder().decode(files.get("audio/k3f9.mp3")), "clipsha");
  assert.deepEqual(asked, ["imgsha", "imgsha", "clipsha"]);
  await assert.rejects(
    websiteFiles({ site, source: { images: {} }, audio: null, blobs: async () => new Map() }),
    (err) => err instanceof PublishError && /images\/a\.png.*audio\/k3f9\.mp3/.test(err.message),
  );
});

test("tooBigFiles finds the files the cloud won't take, biggest first", () => {
  const MB = 1024 * 1024;
  const files = new Map([
    ["index.html", "<p>é</p>"],
    ["audio/a.mp3", new Uint8Array(6 * MB)],
    ["images/b.png", new Uint8Array(9 * MB)],
    ["audio/c.mp3", new Uint8Array(5 * MB)],
  ]);
  assert.equal(byteSize("é"), 2);
  assert.deepEqual(tooBigFiles(files, 5 * MB), [
    { path: "images/b.png", bytes: 9 * MB },
    { path: "audio/a.mp3", bytes: 6 * MB },
  ]);
  assert.deepEqual(tooBigFiles(files, undefined), [], "no limit known: nothing is held back");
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

/** A GitHub stand-in with a site branch holding a build made as `slug`, recording setBranch calls. */
function stagedFake({ slug = "fithian", staged = true } = {}) {
  const moved = [];
  return {
    moved,
    async branchFiles(repo, branch) {
      if (branch !== "site" || !staged) return { files: {}, commitSha: null };
      return { files: { "build.json": { sha: "b1" } }, commitSha: "staged-sha" };
    },
    async blobText() {
      return JSON.stringify({ slug, target: "availabooks", commit: "src-sha", builtAt: "2026-12-07T20:00:00Z" });
    },
    async setBranch(repo, branch, sha) {
      moved.push([repo, branch, sha]);
    },
  };
}

test("publishToAvailabooks: the publisher approves the saved build, then published points at it", async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ books: [{ slug: "fithian", repository: "availabooks/fithian" }] }));
  try {
    const gh = stagedFake();
    const asked = [];
    const approve = async (...args) => {
      asked.push(args);
      return { status: "deploying" };
    };
    const result = await publishToAvailabooks({ gh, repo: "availabooks/fithian", approve });
    assert.deepEqual(asked, [["availabooks/fithian", "staged-sha"]]);
    assert.deepEqual(gh.moved, [["availabooks/fithian", "published", "staged-sha"]]);
    assert.equal(result.siteCommit, "staged-sha");
    assert.equal(result.slug, "fithian");
    assert.equal(result.deploy, "deploying");

    await assert.rejects(publishToAvailabooks({ gh: stagedFake({ staged: false }), repo: "availabooks/fithian", approve }), /Publish the book to your cloud first/);
    await assert.rejects(publishToAvailabooks({ gh: stagedFake({ slug: "other" }), repo: "availabooks/fithian", approve }), /made as 'other'/);
    const unlisted = stagedFake();
    await assert.rejects(publishToAvailabooks({ gh: unlisted, repo: "someone/book", approve }), /hasn't authorized this book/);
    assert.deepEqual(unlisted.moved, []);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("publishToAvailabooks: a refusal moves nothing and says why", async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ books: [{ slug: "fithian", repository: "availabooks/fithian" }] }));
  try {
    for (const [status, words] of [
      ["not-listed", /hasn't authorized this book/],
      ["not-staged", /couldn't find this build/],
      ["not-ready", /isn't taking books/],
      ["unreachable", /Couldn't reach/],
    ]) {
      const gh = stagedFake();
      await assert.rejects(
        publishToAvailabooks({ gh, repo: "availabooks/fithian", approve: async () => ({ status }) }),
        (err) => err instanceof PublishError && err.status === status && words.test(err.message),
      );
      assert.deepEqual(gh.moved, [], status);
    }
  } finally {
    globalThis.fetch = realFetch;
  }
});
