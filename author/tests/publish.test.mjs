// js/publish.js: naming blobs as git does, and planning the site branch's
// tree so unchanged pages, images and clips aren't uploaded again.

import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { gitBlobSha, planSite, withNarrationOn } from "../js/publish.js";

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
