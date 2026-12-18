// js/views/draft-preview-card.js: the Edit and Preview tab's Share a draft preview button and card, on
// Author Tools' own page (index.html, scripts not run).

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { createDraftPreviewCard } from "../js/views/draft-preview-card.js";

const PAGE = readFileSync(new URL("../index.html", import.meta.url), "utf8");

function setup({ branch = "draft-alice", saved = null, support = { state: "ready" }, heads = {} } = {}) {
  const dom = new JSDOM(PAGE);
  globalThis.document = dom.window.document;
  dom.window.HTMLElement.prototype.scrollIntoView = () => {};
  const $ = (id) => dom.window.document.getElementById(id);
  const shared = [];
  const logged = [];
  let record = saved;
  const vault = {
    connected: true,
    hubName: "alice",
    websiteSupport: async () => support,
    loadDraftPreview: async () => record,
  };
  const card = createDraftPreviewCard({
    gh: () => ({ headSha: async (_repo, name) => heads[name] ?? null }),
    vault: () => vault,
    log: (text, kind) => logged.push([text, kind]),
    repo: () => "alice/demo",
    branch: () => branch,
    named: (name) => (name === "draft-alice" ? "your draft" : name),
    allowWebsites: async () => {},
    hubUrl: () => "https://cloud-hub.alice.workers.dev",
    isBusy: () => false,
    busy: () => {},
    shareDraftPreview: async (options) => {
      shared.push(options);
      record = { name: "demo-draft-alice", url: "https://site-demo-draft-alice.alice.workers.dev", branch, commit: "d2", sharedAt: new Date().toISOString() };
      heads[branch] = "d2";
      return { ...record, missing: [] };
    },
  });
  return { $, card, shared, logged, heads };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

test("a draft with nothing shared offers the button; the card opens on asking, and sharing shows the link", async () => {
  const { $, card, shared } = setup({ heads: { "draft-alice": "d1", manuscript: "m1" } });
  await card.refresh();
  assert.equal($("preview-share").hidden, false);
  assert.equal($("preview-share").textContent, "Share a draft preview");
  assert.equal($("share-card").hidden, true, "nothing to show until the author asks");
  card.open();
  assert.equal($("share-card").hidden, false);
  assert.match($("share-text").textContent, /Put your draft online at its own address in your cloud/);
  $("share-go").click();
  await settle();
  await settle();
  assert.equal(shared.length, 1);
  assert.equal(shared[0].branch, "draft-alice");
  assert.equal($("share-link").hidden, false);
  assert.equal($("share-url").href, "https://site-demo-draft-alice.alice.workers.dev/");
  assert.match($("share-text").textContent, /Anyone with this link can read your draft/);
  assert.equal($("share-copy").hidden, false);
  assert.equal($("share-stop").hidden, false);
  assert.equal($("preview-share").textContent, "Draft preview shared");
});

test("a draft saved since it was shared offers to update the draft preview", async () => {
  const saved = { name: "demo-draft-alice", url: "https://x.workers.dev", commit: "d1", sharedAt: "2026-12-17T10:00:00Z" };
  const { $, card } = setup({ saved, heads: { "draft-alice": "d3", manuscript: "m1" } });
  await card.refresh();
  assert.equal($("share-card").hidden, false);
  assert.equal($("preview-share").textContent, "Update the draft preview");
  assert.match($("share-text").textContent, /has new saves since you shared it/);
  assert.equal($("share-go").hidden, false);
  assert.equal($("share-go").textContent, "Update the draft preview");
});

test("a draft now in the manuscript says so, and offers to stop sharing", async () => {
  const saved = { name: "demo-draft-alice", url: "https://x.workers.dev", commit: "d1", sharedAt: "2026-12-17T10:00:00Z" };
  const { $, card } = setup({ saved, heads: { "draft-alice": "d1", manuscript: "d1" } });
  await card.refresh();
  assert.match($("share-text").textContent, /is in the manuscript now/);
  assert.equal($("share-go").hidden, true);
  assert.equal($("share-stop").hidden, false);
});

test("the manuscript has no draft preview; a cloud without websites says why", async () => {
  const manuscript = setup({ branch: "manuscript" });
  await manuscript.card.refresh();
  assert.equal(manuscript.$("preview-share").hidden, true);
  assert.equal(manuscript.$("share-card").hidden, true);

  const allow = setup({ support: { state: "allow" } });
  await allow.card.refresh();
  allow.card.open();
  assert.match(allow.$("share-text").textContent, /First let Author Tools put websites there/);
  assert.equal(allow.$("share-go").textContent, "Let Author Tools publish to your cloud");

  const hosting = setup({ support: { state: "hosting" } });
  await hosting.card.refresh();
  hosting.card.open();
  assert.match(hosting.$("share-text").textContent, /Turn on app hosting/);
  assert.equal(hosting.$("share-go").hidden, true);
  assert.equal(hosting.$("share-dashboard").hidden, false);
});
