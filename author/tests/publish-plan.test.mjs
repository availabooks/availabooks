import { test } from "node:test";
import assert from "node:assert/strict";
import { publishPart, publishTimeline } from "../js/publish-plan.js";

const states = (t) => Object.fromEntries(t.steps.map((s) => [s.id, s.state]));
const onCloud = { url: "https://site-demo.alice.workers.dev", commit: "m1", siteCommit: "s1" };
const listed = { listed: true, manuscript: "m1" };
const own = { listed: false, manuscript: "m1" };

test("new writing on a listed book: publishing to the cloud is next, availabooks.org is locked until then", () => {
  const t = publishTimeline({ ...listed, branch: "draft", aheadBy: 2, files: ["chapters/01-a.md", "chapters/02-b.md"], cloud: onCloud, staged: { sha: "s1" }, published: { sha: "s1" } });
  assert.deepEqual(states(t), { merge: "todo", cloud: "current", publish: "locked" });
  assert.equal(t.next, "cloud");
  assert.equal(t.title, "Publish the new writing");
  assert.match(t.steps[0].text, /^2 chapters changed on draft\. Publishing adds them/);
  assert.match(t.steps[2].text, /Publish to your cloud first/);
  assert.equal(t.finished, false);
});

test("on the cloud and saved: the book is published, and availabooks.org is an option", () => {
  const t = publishTimeline({ ...listed, branch: "manuscript", aheadBy: 0, cloud: onCloud, staged: { sha: "s1" }, published: { sha: "s0" } });
  assert.deepEqual(states(t), { cloud: "done", publish: "option" });
  assert.equal(t.next, null);
  assert.equal(t.finished, true, "availabooks.org is optional");
  assert.equal(t.title, "Your book is published");
  assert.match(t.steps[1].text, /authorized this book/);
});

test("availabooks.org has this version: done", () => {
  const t = publishTimeline({ ...listed, branch: "manuscript", aheadBy: 0, cloud: onCloud, staged: { sha: "s1" }, published: { sha: "s1" } });
  assert.deepEqual(states(t), { cloud: "done", publish: "done" });
});

test("the saved build isn't the one on the cloud (someone else saved another): availabooks.org waits for a new publish", () => {
  const t = publishTimeline({ ...listed, branch: "manuscript", aheadBy: 0, cloud: onCloud, staged: { sha: "s9" }, published: null });
  assert.deepEqual(states(t), { cloud: "done", publish: "locked" });
});

test("manuscript changed since the cloud's copy: publish again", () => {
  const t = publishTimeline({ ...listed, manuscript: "m2", branch: "manuscript", aheadBy: 0, cloud: onCloud, staged: { sha: "s1" }, published: { sha: "s1" } });
  assert.deepEqual(states(t), { cloud: "current", publish: "locked" });
  assert.match(t.steps[0].text, /changed since you last published it/);
});

test("never published: the cloud step says nothing is online yet", () => {
  const t = publishTimeline({ ...own, branch: "manuscript", aheadBy: 0, cloud: null });
  assert.deepEqual(states(t), { cloud: "current", publish: "locked" });
  assert.match(t.steps[0].text, /Nothing is online until you do/);
});

test("a book availabooks.org doesn't list: publishing there is locked and says why", () => {
  const t = publishTimeline({ ...own, branch: "draft", aheadBy: 1, files: ["images/x.png"], cloud: null });
  assert.deepEqual(states(t), { merge: "todo", cloud: "current", publish: "locked" });
  assert.match(t.steps[0].text, /^1 file changed on draft\. Publishing adds it/);
  assert.match(t.steps[2].text, /once AvailaBooks has authorized it/);
  const done = publishTimeline({ ...own, branch: "manuscript", aheadBy: 0, cloud: { url: "u", commit: "m1", siteCommit: null } });
  assert.deepEqual(states(done), { cloud: "done", publish: "locked" });
  assert.equal(done.finished, true);
});

test("a cloud that can't take the book yet says what to do", () => {
  for (const [cloudReady, words] of [
    ["allow", /let Author Tools publish/],
    ["update", /needs an update/],
    ["hosting", /app hosting/],
    ["unsupported", /useMyCloud runs for you/],
  ]) {
    const t = publishTimeline({ ...own, branch: "manuscript", aheadBy: 0, cloud: null, cloudReady });
    assert.equal(t.steps[0].state, "current");
    assert.match(t.steps[0].text, words, cloudReady);
  }
});

test("publishPart: building, then sending to the cloud, then saving; counts stay where they are", () => {
  assert.equal(publishPart("Reading manuscript…"), "build");
  assert.equal(publishPart("Building and checking the book…"), "build");
  assert.equal(publishPart("Gathering the book's pictures and narration…"), "cloud");
  assert.equal(publishPart("Sending to your cloud: 3 of 9 changed files"), "cloud");
  assert.equal(publishPart("Putting it online…"), "cloud");
  assert.equal(publishPart("Comparing with the last saved build…"), "save");
  assert.equal(publishPart("Saving the build to the site branch (4 changed)…"), "save");
  assert.equal(publishPart("3 of 4"), null);
});
