import { test } from "node:test";
import assert from "node:assert/strict";
import { cloudPart, publishTimeline, stagePart, whereItIs } from "../js/publish-plan.js";

const states = (t) => Object.fromEntries(t.steps.map((s) => [s.id, s.state]));
const review = "https://alice.github.io/demo/";
const listed = { listed: true, manuscript: "m1", stagedUrl: review };
const own = { listed: false, manuscript: "m1", stagedUrl: review };
const forSite = { sha: "s1", commit: "m1", target: "availabooks" };
const forCloud = { sha: "s1", commit: "m1", target: "pages" };

test("new writing: staging is next (it adds the writing), and publishing waits for it", () => {
  const t = publishTimeline({ ...listed, branch: "draft", aheadBy: 2, files: ["chapters/01-a.md", "chapters/02-b.md"], staged: forSite, published: { sha: "s1" } });
  assert.deepEqual(states(t), { merge: "todo", stage: "current", publish: "locked" });
  assert.equal(t.next, "stage");
  assert.equal(t.title, "Publish the new writing");
  assert.match(t.steps[0].text, /^2 chapters changed\. When you press Stage, this draft goes into the manuscript first/);
  const yours = publishTimeline({ ...listed, branch: "draft-alice", label: "your draft", aheadBy: 1, files: ["chapters/01-a.md"], staged: forSite });
  assert.equal(yours.steps[0].title, "Add your draft to the manuscript");
  assert.match(t.steps[2].text, /Stage it first/);
  assert.equal(t.finished, false);
});

test("a co-author's draft: staging goes ahead without it, and says so", () => {
  const facts = { ...listed, branch: "draft-bob", label: "bob’s draft", theirs: true, aheadBy: 2, files: ["chapters/01-a.md"] };
  const t = publishTimeline({ ...facts, staged: null });
  assert.deepEqual(states(t), { merge: "theirs", stage: "current", publish: "locked" });
  assert.match(t.steps[0].text, /only they can add it.*without this writing/);
  assert.equal(t.title, "Publish your book");
  assert.deepEqual(states(publishTimeline({ ...facts, staged: forSite })), { merge: "theirs", stage: "done", publish: "current" });
});

test("never staged: stage a review copy on GitHub Pages first", () => {
  const t = publishTimeline({ ...own, branch: "manuscript", aheadBy: 0, staged: null });
  assert.deepEqual(states(t), { stage: "current", publish: "locked" });
  assert.match(t.steps[0].text, /review copy on GitHub Pages/);
  assert.equal(t.steps[1].title, "Publish to your cloud");
});

test("an authorized book, staged: publishing to availabooks.org is next, then done", () => {
  const t = publishTimeline({ ...listed, branch: "manuscript", aheadBy: 0, staged: forSite, published: { sha: "s0" } });
  assert.deepEqual(states(t), { stage: "done", publish: "current" });
  assert.equal(t.steps[1].title, "Publish to availabooks.org");
  assert.match(t.steps[0].text, /the manuscript as it is now.*Readers don't get it until you publish/);
  assert.equal(t.finished, false);
  const live = publishTimeline({ ...listed, branch: "manuscript", aheadBy: 0, staged: forSite, published: { sha: "s1" } });
  assert.deepEqual(states(live), { stage: "done", publish: "done" });
  assert.equal(live.finished, true);
  assert.equal(live.title, "Your book is published");
});

test("any other book, staged: publishing to the author's cloud is next, then done", () => {
  const t = publishTimeline({ ...own, branch: "manuscript", aheadBy: 0, staged: forCloud, cloud: null });
  assert.deepEqual(states(t), { stage: "done", publish: "current" });
  assert.match(t.steps[1].text, /own address in your cloud/);
  const older = publishTimeline({ ...own, branch: "manuscript", aheadBy: 0, staged: forCloud, cloud: { url: "u", siteCommit: "s0" } });
  assert.match(older.steps[1].text, /older version/);
  const online = publishTimeline({ ...own, branch: "manuscript", aheadBy: 0, staged: forCloud, cloud: { url: "u", siteCommit: "s1" } });
  assert.deepEqual(states(online), { stage: "done", publish: "done" });
  assert.equal(online.finished, true);
});

test("manuscript changed since staging, or the build was made for the other place: stage again", () => {
  const changed = publishTimeline({ ...own, manuscript: "m2", branch: "manuscript", aheadBy: 0, staged: forCloud, cloud: { url: "u", siteCommit: "s1" } });
  assert.deepEqual(states(changed), { stage: "current", publish: "locked" });
  assert.match(changed.steps[0].text, /changed since you staged it/);
  // Authorized after it was staged for the author's cloud.
  const authorized = publishTimeline({ ...listed, branch: "manuscript", aheadBy: 0, staged: forCloud, published: null });
  assert.deepEqual(states(authorized), { stage: "current", publish: "locked" });
});

test("no GitHub Pages: staged all the same, and publishing goes ahead", () => {
  const t = publishTimeline({ ...own, stagedUrl: null, branch: "manuscript", aheadBy: 0, staged: forCloud, cloud: null });
  assert.deepEqual(states(t), { stage: "done", publish: "current" });
  assert.match(t.steps[0].text, /no review copy on GitHub Pages/);
});

test("a cloud that can't take the book yet says what to do", () => {
  for (const [cloudReady, words] of [
    ["allow", /let Author Tools publish/],
    ["update", /needs an update/],
    ["hosting", /app hosting/],
    ["unsupported", /useMyCloud runs for you/],
  ]) {
    const t = publishTimeline({ ...own, branch: "manuscript", aheadBy: 0, staged: forCloud, cloud: null, cloudReady });
    assert.equal(t.steps[1].state, "current");
    assert.match(t.steps[1].text, words, cloudReady);
  }
});

test("staged but not published says so; published but not up yet is going live", () => {
  const base = { ...listed, branch: "draft-x", label: "the draft “x”", aheadBy: 0, staged: forSite };
  const now = new Date("2026-12-30T16:21:00Z");
  const staged = { ...forSite, builtAt: "2026-12-30T16:18:00Z" };
  const old = { sha: "s0", builtAt: "2026-12-29T16:00:00Z" };
  const not = { ...base, staged, published: old, live: "s0" };
  assert.equal(publishTimeline(not).title, "Staged, not published yet");
  assert.equal(publishTimeline(not).steps[0].text, "Everything in the draft “x” is in the manuscript.");
  assert.deepEqual(whereItIs(not, now).map((r) => r.text), [
    "Has everything in the draft “x”.",
    "A copy of the manuscript as it is now, made 3 minutes ago.",
    "An older version, made yesterday. The staged copy isn't published.",
  ]);
  const going = { ...not, published: staged };
  assert.equal(states(publishTimeline(going)).publish, "waiting");
  assert.equal(publishTimeline(going).finished, false);
  assert.match(whereItIs(going, now)[2].text, /on its way.*older version/);
  const live = { ...going, live: "s1" };
  assert.equal(publishTimeline(live).title, "Your book is published");
  assert.match(whereItIs(live, now)[2].text, /It's published/);
  assert.equal(publishTimeline({ ...going, live: undefined }).finished, true, "availabooks.org couldn't be asked");
});

test("which version is where: unstaged writing, an older staged copy, and never published", () => {
  const texts = (facts) => whereItIs(facts).map((r) => r.text);
  const [m, s, r] = texts({ ...own, branch: "draft-alice", label: "your draft", aheadBy: 1, manuscript: "m2", staged: forCloud });
  assert.match(m, /Doesn't have the new writing in your draft yet/);
  assert.match(s, /older manuscript/);
  assert.match(r, /isn't published/);
  assert.equal(texts({ ...own, branch: "manuscript", aheadBy: 0 })[1], "None yet.");
});

test("stagePart: building, then saving, then GitHub Pages; counts stay where they are", () => {
  assert.equal(stagePart("Checking the GitHub Pages workflow…"), "build");
  assert.equal(stagePart("Reading manuscript…"), "build");
  assert.equal(stagePart("Building and checking the book…"), "build");
  assert.equal(stagePart("Comparing with the last staged build…"), "save");
  assert.equal(stagePart("Saving the build to the site branch (4 changed)…"), "save");
  assert.equal(stagePart("Turning on GitHub Pages…"), "pages");
  assert.equal(stagePart("Let manuscript deploy to GitHub Pages (the github-pages environment's branch rules)."), "pages");
  assert.equal(stagePart("Starting the GitHub Pages workflow…"), "pages");
  assert.equal(stagePart("3 of 4"), null);
});

test("cloudPart: gathering the staged files, then sending them", () => {
  assert.equal(cloudPart("Reading the staged build…"), "gather");
  assert.equal(cloudPart("Gathering the staged files…"), "gather");
  assert.equal(cloudPart("Sending to your cloud: 3 of 9 changed files"), "cloud");
  assert.equal(cloudPart("Putting it online…"), "cloud");
  assert.equal(cloudPart("12 of 40"), null);
});
