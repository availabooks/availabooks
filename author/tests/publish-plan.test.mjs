import { test } from "node:test";
import assert from "node:assert/strict";
import { publishTimeline, stageStep } from "../js/publish-plan.js";

const states = (t) => Object.fromEntries(t.steps.map((s) => [s.id, s.state]));
const current = { sha: "s1", commit: "m1", builtAt: "2026-12-11T22:00:00Z" };
const up = { status: "completed", conclusion: "success", createdAt: "2026-12-11T22:00:05Z" };
const listed = { listed: true, manuscript: "m1" };

test("new writing on a listed book: the review copy is next, publishing is locked until it's made", () => {
  const t = publishTimeline({ ...listed, branch: "draft", aheadBy: 2, files: ["chapters/01-a.md", "chapters/02-b.md"], staged: current, published: { sha: "s1" } });
  assert.deepEqual(states(t), { merge: "todo", stage: "current", publish: "locked" });
  assert.equal(t.next, "stage");
  assert.equal(t.title, "Publish the new writing");
  assert.match(t.steps[0].text, /^2 chapters changed on draft\. Making the review copy adds them/);
  assert.match(t.steps[2].text, /^Make the review copy first/);
});

test("a review copy that's current unlocks publishing", () => {
  const t = publishTimeline({ ...listed, branch: "manuscript", aheadBy: 0, staged: current, published: { sha: "s0" }, pagesRun: up });
  assert.deepEqual(states(t), { stage: "done", publish: "current" });
  assert.equal(t.next, "publish");
  assert.equal(t.title, "Publish your book");
});

test("while GitHub Pages is putting the copy up, publishing waits", () => {
  const t = publishTimeline({ ...listed, branch: "manuscript", aheadBy: 0, staged: current, published: null, pagesRun: { status: "in_progress", conclusion: null, createdAt: "2026-12-11T22:00:05Z" } });
  assert.deepEqual(states(t), { stage: "waiting", publish: "locked" });
  assert.equal(t.next, "stage");
});

test("a failed GitHub Pages run still lets a listed book publish its copy", () => {
  const t = publishTimeline({ ...listed, branch: "manuscript", aheadBy: 0, staged: current, published: null, pagesRun: { ...up, conclusion: "failure" } });
  assert.deepEqual(states(t), { stage: "warn", publish: "current" });
});

test("manuscript changed since the last copy: make it again, publishing locked", () => {
  const t = publishTimeline({ ...listed, manuscript: "m2", branch: "manuscript", aheadBy: 0, staged: current, published: { sha: "s1" } });
  assert.deepEqual(states(t), { stage: "current", publish: "locked" });
  assert.match(t.steps[0].text, /changed since its last review copy/);
});

test("everything out: finished", () => {
  const t = publishTimeline({ ...listed, branch: "draft", aheadBy: 0, staged: current, published: { sha: "s1" }, pagesRun: up });
  assert.deepEqual(states(t), { merge: "done", stage: "done", publish: "done" });
  assert.equal(t.next, null);
  assert.equal(t.finished, true);
  assert.equal(t.title, "Your book is published");
});

test("a book at its own address: the web address is the last step", () => {
  const own = { listed: false, manuscript: "m1", published: null };
  const t = publishTimeline({ ...own, branch: "draft", aheadBy: 1, files: ["images/x.png"], staged: null });
  assert.deepEqual(states(t), { merge: "todo", stage: "current" });
  assert.equal(t.steps[1].title, "Put it on its web address");
  assert.match(t.steps[0].text, /^1 file changed on draft\. Publishing adds it/);
  assert.equal(publishTimeline({ ...own, branch: "manuscript", aheadBy: 0, staged: current, pagesRun: up }).finished, true);
  const failed = publishTimeline({ ...own, branch: "manuscript", aheadBy: 0, staged: current, pagesRun: { ...up, conclusion: "failure" } });
  assert.deepEqual(states(failed), { stage: "current" });
});

test("stageStep: building until the check is done, then saving", () => {
  assert.equal(stageStep("Checking the GitHub Pages workflow…"), "build");
  assert.equal(stageStep("Reading manuscript…"), "build");
  assert.equal(stageStep("Building and checking the book…"), "build");
  assert.equal(stageStep("Comparing with the last staged build…"), "save");
  assert.equal(stageStep("Uploading changed pages (4)…"), "save");
  assert.equal(stageStep("3 of 4"), "save");
  assert.equal(stageStep("Starting the GitHub Pages workflow…"), "save");
});

test("a saved copy GitHub Pages never put up isn't done", () => {
  // No run since it was saved: the workflow couldn't start (say, the token can't start it).
  const before = { ...up, createdAt: "2026-12-10T09:00:00Z" };
  const own = publishTimeline({ listed: false, manuscript: "m1", published: null, branch: "manuscript", aheadBy: 0, staged: current, pagesRun: before });
  assert.deepEqual(states(own), { stage: "current" });
  assert.match(own.steps[0].text, /hasn't put it up yet/);
  assert.deepEqual(states(publishTimeline({ listed: false, manuscript: "m1", published: null, branch: "manuscript", aheadBy: 0, staged: current, pagesRun: null })), { stage: "current" });
  const listedBook = publishTimeline({ ...listed, branch: "manuscript", aheadBy: 0, staged: current, published: null, pagesRun: null });
  assert.deepEqual(states(listedBook), { stage: "warn", publish: "current" });
});
