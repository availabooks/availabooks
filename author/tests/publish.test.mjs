// js/publish.js: naming blobs as git does, planning the site branch's tree so
// unchanged pages, images and clips aren't uploaded again, starting pages.yml,
// and publishing a staged build.

import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { gitBlobSha, planSite, publishStaged, PublishError, startPagesWorkflow, withNarrationOn } from "../js/publish.js";
import { GitHubError } from "../js/github.js";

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

function dispatchFake({ status = null, defaultBranch = "manuscript" } = {}) {
  return {
    async dispatchWorkflow() {
      if (status) throw new GitHubError("GitHub: Not Found", status);
    },
    async repo() {
      return { default_branch: defaultBranch };
    },
  };
}

test("startPagesWorkflow: started is no warning", async () => {
  assert.equal(await startPagesWorkflow(dispatchFake(), "a/b"), null);
});

test("startPagesWorkflow: for a book only on GitHub Pages, a workflow GitHub can't find is an error saying what to do", async () => {
  await assert.rejects(
    startPagesWorkflow(dispatchFake({ status: 404, defaultBranch: "draft" }), "a/b"),
    (err) => err instanceof PublishError && /saved in the site branch/.test(err.message) && /Make manuscript the default branch/.test(err.message),
  );
  await assert.rejects(startPagesWorkflow(dispatchFake({ status: 404 }), "a/b"), /hasn.t noticed pages.yml yet/);
});

test("startPagesWorkflow: for a listed book it only warns, since the book can still be published", async () => {
  const warning = await startPagesWorkflow(dispatchFake({ status: 404, defaultBranch: "draft" }), "a/b", { listed: true });
  assert.match(warning, /default branch, which is draft, not manuscript/);
  assert.match(warning, /still publish it/);
});

test("startPagesWorkflow: other errors still stop staging", async () => {
  await assert.rejects(startPagesWorkflow(dispatchFake({ status: 403 }), "a/b", { listed: true }), /Not Found/);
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
      return JSON.stringify({ slug, target: "pages", commit: "src-sha", builtAt: "2026-12-07T20:00:00Z" });
    },
    async setBranch(repo, branch, sha) {
      moved.push([repo, branch, sha]);
    },
  };
}

test("publishStaged points the published branch at the staged build, and only for a listed book", async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ books: [{ slug: "fithian", repository: "availabooks/fithian" }] }));
  try {
    const gh = stagedFake();
    const result = await publishStaged({ gh, repo: "availabooks/fithian" });
    assert.deepEqual(gh.moved, [["availabooks/fithian", "published", "staged-sha"]]);
    assert.equal(result.siteCommit, "staged-sha");
    assert.equal(result.slug, "fithian");
    assert.equal(result.commit, "src-sha");

    await assert.rejects(publishStaged({ gh: stagedFake({ staged: false }), repo: "availabooks/fithian" }), /Nothing is staged yet/);
    await assert.rejects(publishStaged({ gh: stagedFake({ slug: "other" }), repo: "availabooks/fithian" }), /made as 'other'.*Stage it again/);
    const unlisted = stagedFake();
    await assert.rejects(publishStaged({ gh: unlisted, repo: "someone/book" }), /doesn't list someone\/book/);
    assert.deepEqual(unlisted.moved, []);
  } finally {
    globalThis.fetch = realFetch;
  }
});
