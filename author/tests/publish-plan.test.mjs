import { test } from "node:test";
import assert from "node:assert/strict";
import { publishPlan, stageStep } from "../js/publish-plan.js";

const ids = (plan) => plan.steps.map((s) => s.id);
const current = { sha: "s1", commit: "m1" };

test("new writing on a listed book: merge, build, make the review copy, put it on availabooks.org", () => {
  const plan = publishPlan({ branch: "draft", aheadBy: 2, manuscript: "m1", staged: current, published: { sha: "s1" }, listed: true, choice: "publish" });
  assert.deepEqual(ids(plan), ["merge", "build", "save", "publish"]);
  assert.equal(plan.title, "Publish the new writing");
  assert.equal(plan.nothing, null);
});

test("a review copy first: no availabooks.org step, but waits for GitHub Pages", () => {
  const plan = publishPlan({ branch: "draft", aheadBy: 1, manuscript: "m1", staged: current, published: { sha: "s1" }, listed: true, choice: "review" });
  assert.deepEqual(ids(plan), ["merge", "build", "save", "pages"]);
  assert.equal(plan.steps.at(-1).done, "The review copy is ready");
});

test("a listed book whose review copy is current only needs publishing", () => {
  const plan = publishPlan({ branch: "manuscript", aheadBy: 0, manuscript: "m1", staged: current, published: { sha: "s0" }, listed: true, choice: "publish" });
  assert.deepEqual(ids(plan), ["publish"]);
  assert.equal(plan.title, "Publish your book");
  assert.deepEqual(ids(publishPlan({ branch: "manuscript", aheadBy: 0, manuscript: "m1", staged: current, published: null, listed: true, choice: "publish" })), ["publish"]);
});

test("manuscript changed since staging: build again", () => {
  const plan = publishPlan({ branch: "manuscript", aheadBy: 0, manuscript: "m2", staged: current, published: { sha: "s1" }, listed: true, choice: "publish" });
  assert.deepEqual(ids(plan), ["build", "save", "publish"]);
});

test("a book at its own address: merge, build, save, wait for GitHub Pages", () => {
  const plan = publishPlan({ branch: "draft", aheadBy: 1, manuscript: "m1", staged: null, published: null, listed: false, choice: "publish" });
  assert.deepEqual(ids(plan), ["merge", "build", "save", "pages"]);
  assert.equal(plan.steps[2].doing, "Saving the book");
  assert.equal(plan.steps[3].done, "It's at its web address");
});

test("nothing to do says why", () => {
  const up = { branch: "manuscript", aheadBy: 0, manuscript: "m1", staged: current, published: { sha: "s1" } };
  assert.equal(publishPlan({ ...up, listed: true, choice: "publish" }).nothing, "availabooks.org already has everything in your book.");
  assert.equal(publishPlan({ ...up, listed: true, choice: "review" }).nothing, "Your review copy already has everything in your book.");
  assert.equal(publishPlan({ ...up, listed: false, choice: "publish" }).nothing, "Your book's web address already has everything in it.");
  // A draft with nothing new publishes nothing new either.
  assert.equal(publishPlan({ ...up, branch: "draft", listed: false, choice: "publish" }).steps.length, 0);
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
