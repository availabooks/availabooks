// js/draft-preview.js: a draft, as saved now, on a website in the author's own cloud for co-authors to read
// before it's added to the manuscript.

import test from "node:test";
import assert from "node:assert/strict";
import {
  DRAFT_PREVIEW_ROBOTS,
  draftPreviewFiles,
  draftPreviewName,
  draftPreviewState,
  shareDraftPreview,
  stopDraftPreview,
  withoutNarration,
} from "../js/draft-preview.js";
import { PublishError } from "../js/publish.js";
import { draftPreviewKey } from "../js/vault.js";

test("draftPreviewName: the book, then the branch, in the hub's 40 characters", () => {
  assert.equal(draftPreviewName("demo", "draft-alice"), "demo-draft-alice");
  assert.equal(draftPreviewName("My Novel", "draft/Chapter 3"), "my-novel-draft-chapter-3");
  assert.equal(draftPreviewName("demo", "draft-alice", "-2"), "demo-draft-alice-2");
  const long = draftPreviewName("a-very-long-book-name-that-goes-on-and-on", "draft-somebodywithalonglogin");
  assert.ok(long.length <= 40, long);
  assert.match(long, /^a-very-.*-draft-somebodywithalonglogin$/, "the branch is kept whole, the book shortened");
  assert.notEqual(draftPreviewName("demo", "draft-alice"), draftPreviewName("demo", "draft-bob"));
});

test("draftPreviewKey: one record per book and branch, in the characters a key can hold", () => {
  assert.equal(draftPreviewKey("alice/demo", "draft-alice"), "draft-preview.alice~demo~draft-alice");
  assert.equal(draftPreviewKey("alice/demo", "draft/ch 3"), "draft-preview.alice~demo~draft_ch_3");
});

test("draftPreviewFiles: the build's files, images by blob, a robots.txt, and never narration", () => {
  const site = {
    files: [["index.html", "<p>hi</p>"], ["chapter-1.html", "<p>one</p>"]],
    copies: [["images/a.png", "images/a.png"], ["images/gone.png", "images/gone.png"]],
    clips: [["audio/k3f9.mp3", "k3f9"], ["audio/zzzz.mp3", "zzzz"]],
  };
  const source = { images: { "images/a.png": "imgsha" }, files: { "images/a.png": { size: 100 } } };
  const { data, blobs, missing } = draftPreviewFiles(site, source);
  assert.deepEqual([...data.keys()], ["index.html", "chapter-1.html", "robots.txt"]);
  assert.equal(data.get("robots.txt"), DRAFT_PREVIEW_ROBOTS);
  assert.deepEqual([...blobs], [["images/a.png", { sha: "imgsha", size: 100 }]]);
  assert.deepEqual(missing, ["images/gone.png"]);
});

test("withoutNarration turns narration off and keeps the rest of config.json", () => {
  const config = JSON.parse(withoutNarration(JSON.stringify({ title: "Demo", audioEnabled: true, narration: { speed: 1 } })));
  assert.deepEqual(config, { title: "Demo", audioEnabled: false, narration: { speed: 1 } });
});

function fakeBuild({ buildError = null } = {}) {
  return async ({ branch }) => ({
    source: {
      commitSha: `${branch}-head`,
      savedAt: "2026-12-17T18:00:00Z",
      images: { "images/a.png": "imgsha" },
      files: { "images/a.png": { size: 100 } },
    },
    config: { title: "A Demo Book" },
    slug: "demo",
    result: {
      buildError,
      site: { files: [["index.html", "<p>hi</p>"]], copies: [["images/a.png", "images/a.png"]], clips: [] },
    },
  });
}

function fakeVault({ limits = { storage: "r2", maxFileBytes: 25 * 1024 * 1024 }, saved = null, publish } = {}) {
  const calls = { published: [], saved: [], deleted: [], cleared: [] };
  return {
    calls,
    websiteLimits: async () => limits,
    loadDraftPreview: async () => saved,
    saveDraftPreview: async (repo, branch, record) => calls.saved.push([repo, branch, record]),
    clearDraftPreview: async (repo, branch) => calls.cleared.push([repo, branch]),
    deleteWebsite: async (name) => calls.deleted.push(name),
    publishWebsite:
      publish ||
      (async (name, files, options) => {
        calls.published.push({ name, files, options });
        return { url: `https://site-${name}.alice.workers.dev` };
      }),
  };
}

const blobs = async (shas) => new Map(shas.map((sha) => [sha, new TextEncoder().encode(sha)]));

test("shareDraftPreview puts the draft on a public website in the author's cloud, and remembers it", async () => {
  const vault = fakeVault();
  const record = await shareDraftPreview({ gh: {}, vault, repo: "alice/demo", branch: "draft-alice", blobs, build: fakeBuild() });
  const [call] = vault.calls.published;
  assert.equal(call.name, "demo-draft-alice");
  assert.equal(call.options.access, "public");
  assert.equal(call.options.title, "A Demo Book (draft preview)");
  assert.deepEqual([...call.files.keys()].sort(), ["images/a.png", "index.html", "robots.txt"]);
  assert.equal(new TextDecoder().decode(call.files.get("images/a.png")), "imgsha");
  assert.equal(record.url, "https://site-demo-draft-alice.alice.workers.dev");
  assert.equal(record.commit, "draft-alice-head");
  assert.equal(vault.calls.saved.length, 1);
  assert.deepEqual(vault.calls.saved[0].slice(0, 2), ["alice/demo", "draft-alice"]);
  assert.equal(vault.calls.saved[0][2].url, record.url);
});

test("shareDraftPreview updates the same website when shared again, so the link stays the same", async () => {
  const vault = fakeVault({ saved: { name: "demo-draft-alice-2", url: "https://site-demo-draft-alice-2.alice.workers.dev" } });
  await shareDraftPreview({ gh: {}, vault, repo: "alice/demo", branch: "draft-alice", blobs, build: fakeBuild() });
  assert.equal(vault.calls.published[0].name, "demo-draft-alice-2");
});

test("shareDraftPreview: a name taken by something else gets the next free one, the first time only", async () => {
  const tried = [];
  const publish = async (name) => {
    tried.push(name);
    if (name === "demo-draft-alice") throw Object.assign(new Error("taken"), { code: "name_taken" });
    return { url: `https://site-${name}.alice.workers.dev` };
  };
  const record = await shareDraftPreview({ gh: {}, vault: fakeVault({ publish }), repo: "alice/demo", branch: "draft-alice", blobs, build: fakeBuild() });
  assert.deepEqual(tried, ["demo-draft-alice", "demo-draft-alice-2"]);
  assert.equal(record.name, "demo-draft-alice-2");
});

test("shareDraftPreview: the manuscript, a failed build or a file too big stops it before sending", async () => {
  const vault = fakeVault({ limits: { storage: "d1", maxFileBytes: 10 } });
  await assert.rejects(shareDraftPreview({ gh: {}, vault, repo: "alice/demo", branch: "manuscript", blobs, build: fakeBuild() }), /stage it/);
  await assert.rejects(
    shareDraftPreview({ gh: {}, vault: fakeVault(), repo: "alice/demo", branch: "draft-alice", blobs, build: fakeBuild({ buildError: "boom" }) }),
    /didn't build: boom/,
  );
  await assert.rejects(
    shareDraftPreview({ gh: {}, vault, repo: "alice/demo", branch: "draft-alice", blobs, build: fakeBuild() }),
    (err) => err instanceof PublishError && err.cloud === "file_too_large" && /images\/a\.png/.test(err.message),
  );
  assert.deepEqual(vault.calls.published, []);
});

test("stopDraftPreview deletes the website and forgets it; one already gone is fine", async () => {
  const vault = fakeVault({ saved: { name: "demo-draft-alice", url: "u" } });
  await stopDraftPreview({ vault, repo: "alice/demo", branch: "draft-alice" });
  assert.deepEqual(vault.calls.deleted, ["demo-draft-alice"]);
  assert.deepEqual(vault.calls.cleared, [["alice/demo", "draft-alice"]]);
  const gone = fakeVault({ saved: { name: "x", url: "u" } });
  gone.deleteWebsite = async () => {
    throw Object.assign(new Error("gone"), { code: "not_found" });
  };
  await stopDraftPreview({ vault: gone, repo: "alice/demo", branch: "draft-alice" });
  assert.equal(gone.calls.cleared.length, 1);
});

test("draftPreviewState: current, behind by saves, or already in the manuscript", () => {
  assert.deepEqual(draftPreviewState(null, { head: "a" }), { state: "none" });
  assert.deepEqual(draftPreviewState({ commit: "a" }, { head: "a" }), { state: "current" });
  assert.deepEqual(draftPreviewState({ commit: "a" }, { head: "b", aheadBy: 2 }), { state: "behind", saves: 2 });
  assert.deepEqual(draftPreviewState({ commit: "a" }, { head: "b", inManuscript: true }), { state: "added" });
});
