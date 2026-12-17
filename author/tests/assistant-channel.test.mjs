// Tests js/assistant-channel.js against a stand-in channel.
//   node --test tests/

import test from "node:test";
import assert from "node:assert/strict";
import { answerPreviewRequests, channelNamesFor, APP_NAME, packageIdFor, PACKAGE_ID, readRequest, resultBody, viewBody, ERROR, REQUEST, RESULT, VIEW_REQUEST, VIEW_RESULT, KEY, KEY_REQUEST } from "../js/assistant-channel.js";

function fakeChannel({ installed = true } = {}) {
  const posts = [];
  let handler = null;
  let listenOptions = null;
  let stopped = false;
  return {
    posts,
    get options() {
      return listenOptions;
    },
    get stopped() {
      return stopped;
    },
    /** Delivers a message as the hub would, and waits for the answer. */
    async deliver(msg) {
      handler(msg);
      for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
    },
    installed: async () => installed,
    post: async (type, body, options) => {
      posts.push({ type, body, options });
      return { id: 100 + posts.length };
    },
    listen: (fn, options) => {
      handler = fn;
      listenOptions = options;
      return () => {
        stopped = true;
      };
    },
  };
}

const report = (problems) => ({
  errors: problems.filter((p) => p.severity === "error").length,
  warnings: problems.filter((p) => p.severity !== "error").length,
  problems,
});

test("readRequest takes a job, book and branch", () => {
  assert.deepEqual(readRequest({ jobId: "j-1", repo: "alice/book", branch: "draft/ch-3" }), {
    jobId: "j-1",
    repo: "alice/book",
    branch: "draft/ch-3",
  });
});

test("readRequest refuses anything else", () => {
  for (const body of [
    null,
    "preview",
    { repo: "alice/book", branch: "x" },
    { jobId: "j", repo: "not a repo", branch: "x" },
    { jobId: "j", repo: "alice/book", branch: "../main" },
    { jobId: "j", repo: "alice/book", branch: "has space" },
    { jobId: "<script>", repo: "alice/book", branch: "x" },
  ]) {
    assert.equal(readRequest(body), null, JSON.stringify(body));
  }
});

test("resultBody lists errors first and caps the list", () => {
  const problems = [
    ...Array.from({ length: 150 }, (_, i) => ({ severity: "warning", file: "chapters/01.md", line: i + 1, message: "w" })),
    { severity: "error", file: "chapters/02.md", line: 4, message: "x".repeat(1000) },
  ];
  const body = resultBody("j-1", { repo: "alice/book", branch: "b", commit: "abc", report: report(problems), chapterCount: 3, missingClips: 0 });
  assert.equal(body.built, true);
  assert.equal(body.errors, 1);
  assert.equal(body.warnings, 150);
  assert.equal(body.chapters, 3);
  assert.equal(body.problems.length, 100);
  assert.equal(body.problems[0].severity, "error");
  assert.equal(body.problems[0].message.length, 400);
  assert.equal(body.problemsTotal, 151);
  assert.ok(JSON.stringify(body).length < 64 * 1024);
});

test("resultBody says when the book didn't build", () => {
  const body = resultBody("j-1", { repo: "alice/book", branch: "b", commit: "abc", report: report([]), buildError: "pandoc failed" });
  assert.equal(body.built, false);
  assert.equal(body.buildError, "pandoc failed");
});

test("nothing listens when the package isn't installed", async () => {
  const channel = fakeChannel({ installed: false });
  assert.equal(await answerPreviewRequests({ channel, build: async () => assert.fail("no build") }), null);
  assert.equal(channel.options, null);
});

test("a request builds the branch and posts the result as a reply", async () => {
  const channel = fakeChannel();
  const built = [];
  const stop = await answerPreviewRequests({
    channel,
    build: async (repo, branch) => {
      built.push([repo, branch]);
      return { repo, branch, commit: "abc1234", report: report([{ severity: "error", file: "a.md", line: 2, message: "Unclosed div" }]), chapterCount: 2 };
    },
  });
  assert.deepEqual(channel.options.types, [REQUEST]);
  await channel.deliver({ id: 7, type: REQUEST, body: { jobId: "j-1", repo: "alice/book", branch: "draft" } });
  assert.deepEqual(built, [["alice/book", "draft"]]);
  assert.equal(channel.posts.length, 1);
  const [post] = channel.posts;
  assert.equal(post.type, RESULT);
  assert.equal(post.options.replyTo, 7);
  assert.equal(post.body.jobId, "j-1");
  assert.equal(post.body.errors, 1);
  assert.deepEqual(post.body.problems, [{ severity: "error", file: "a.md", line: 2, message: "Unclosed div" }]);
  stop();
  assert.equal(channel.stopped, true);
});

test("a failed build posts an error the assistant can pass on", async () => {
  const channel = fakeChannel();
  const logged = [];
  await answerPreviewRequests({
    channel,
    build: async () => {
      throw new Error("Author Tools is busy with another build or a publish. Ask again in a minute.");
    },
    log: (text, kind) => logged.push(kind),
  });
  await channel.deliver({ id: 8, type: REQUEST, body: { jobId: "j-2", repo: "alice/book", branch: "draft" } });
  const [post] = channel.posts;
  assert.equal(post.type, ERROR);
  assert.equal(post.options.replyTo, 8);
  assert.equal(post.body.jobId, "j-2");
  assert.match(post.body.error, /busy/);
  assert.ok(logged.includes("err"));
});

test("a request that names no book is answered without building", async () => {
  const channel = fakeChannel();
  await answerPreviewRequests({ channel, build: async () => assert.fail("no build") });
  await channel.deliver({ id: 9, type: REQUEST, body: { jobId: "j-3", repo: "../../etc", branch: "x" } });
  assert.equal(channel.posts[0].type, ERROR);
  assert.equal(channel.posts[0].body.jobId, "j-3");
});

test("requests build one at a time, in order", async () => {
  const channel = fakeChannel();
  const events = [];
  let release;
  const first = new Promise((resolve) => (release = resolve));
  await answerPreviewRequests({
    channel,
    build: async (repo, branch) => {
      events.push(`start ${branch}`);
      if (branch === "one") await first;
      events.push(`end ${branch}`);
      return { repo, branch, commit: "c", report: report([]) };
    },
  });
  const a = channel.deliver({ id: 1, type: REQUEST, body: { jobId: "a", repo: "alice/book", branch: "one" } });
  const b = channel.deliver({ id: 2, type: REQUEST, body: { jobId: "b", repo: "alice/book", branch: "two" } });
  await Promise.all([a, b]);
  assert.deepEqual(events, ["start one"]);
  release();
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(events, ["start one", "end one", "start two", "end two"]);
  assert.deepEqual(channel.posts.map((p) => p.body.jobId), ["a", "b"]);
});

test("one listener serves the AI's announcements too, without waiting for a build", async () => {
  const channel = fakeChannel();
  const others = [];
  let release;
  await answerPreviewRequests({
    channel,
    build: () => new Promise((resolve) => (release = () => resolve({ repo: "alice/book", branch: "draft", commit: "abc", report: { errors: 0, warnings: 0, problems: [] } }))),
    otherTypes: ["ai.focus", "ai.edited"],
    onOther: (msg) => others.push(msg.type),
  });
  assert.deepEqual(channel.options.types, [REQUEST, "ai.focus", "ai.edited"]);
  channel.deliver({ id: 1, type: REQUEST, body: { jobId: "j-9", repo: "alice/book", branch: "draft" } });
  await channel.deliver({ id: 2, type: "ai.focus", body: {} });
  await channel.deliver({ id: 3, type: "ai.edited", body: {} });
  assert.deepEqual(others, ["ai.focus", "ai.edited"], "shown while the build is still running");
  release();
  await channel.deliver({ id: 4, type: "ai.focus", body: {} });
  assert.equal(channel.posts[0].type, RESULT);
});

test("an announcement that can't be handled is logged and doesn't stop the listener", async () => {
  const channel = fakeChannel();
  const logged = [];
  await answerPreviewRequests({
    channel,
    build: async () => assert.fail("no build"),
    otherTypes: ["ai.focus"],
    onOther: () => {
      throw new Error("boom");
    },
    log: (text, kind) => logged.push([text, kind]),
  });
  await channel.deliver({ id: 5, type: "ai.focus", body: {} });
  assert.match(logged[0][0], /boom/);
  assert.equal(logged[0][1], "err");
});

test("the real site and a PR's preview talk to different packages", () => {
  assert.equal(packageIdFor({ hostname: "author.availabooks.org" }), PACKAGE_ID);
  assert.equal(packageIdFor({ hostname: "localhost" }), PACKAGE_ID);
  assert.equal(packageIdFor({ hostname: "pr-29-availabooks-author.availabooks.workers.dev" }), `${PACKAGE_ID}-pr-29`);
  // Not a preview of this app: the real package.
  assert.equal(packageIdFor({ hostname: "pr-29-availabooks-previews.availabooks.workers.dev" }), PACKAGE_ID);
  assert.equal(packageIdFor({ hostname: "evil.example.com" }), PACKAGE_ID);
  assert.equal(packageIdFor({ hostname: "pr-29-availabooks-author.evil.com" }), PACKAGE_ID);
});

test("view requests are answered at once with what the tab shows, as a reply", async () => {
  const channel = fakeChannel();
  let finishBuild;
  const view = { screen: "book", repo: "alice/book", branch: "draft/x", tab: "preview", preview: { page: "full/2.html", visible: [] } };
  await answerPreviewRequests({ channel, build: () => new Promise((resolve) => (finishBuild = resolve)), describe: async () => view });
  assert.ok(channel.options.types.includes(VIEW_REQUEST));
  // A build is under way: the view doesn't wait for it.
  await channel.deliver({ id: 1, type: REQUEST, body: { jobId: "b-1", repo: "alice/book", branch: "draft/x" } });
  await channel.deliver({ id: 2, type: VIEW_REQUEST, body: { jobId: "v-1" } });
  assert.equal(channel.posts.length, 1);
  assert.equal(channel.posts[0].type, VIEW_RESULT);
  assert.deepEqual(channel.posts[0].body, { jobId: "v-1", ...view });
  assert.equal(channel.posts[0].options.replyTo, 2);
  finishBuild({ repo: "alice/book", branch: "draft/x", commit: "c", report: { errors: 0, warnings: 0, problems: [] } });
});

test("view requests without a usable jobId, or without describe, go unanswered", async () => {
  const channel = fakeChannel();
  await answerPreviewRequests({ channel, build: async () => assert.fail("no build"), describe: async () => ({ screen: "books" }) });
  await channel.deliver({ id: 1, type: VIEW_REQUEST, body: { jobId: "not a job id!" } });
  assert.equal(channel.posts.length, 0);
  const plain = fakeChannel();
  await answerPreviewRequests({ channel: plain, build: async () => {} });
  assert.ok(!plain.options.types.includes(VIEW_REQUEST));
});

test("viewBody drops paragraphs on screen until the message fits", () => {
  const visible = [...Array(20)].map((_, i) => ({ path: "chapters/a.md", block: String(i), text: "w".repeat(3000) }));
  const body = viewBody("v-1", { screen: "book", preview: { visible, selection: { text: "s".repeat(10000) } } });
  assert.ok(JSON.stringify(body).length <= 48_000);
  assert.ok(body.preview.visible.length < 20 && body.preview.visible.length > 0);
  assert.equal(visible.length, 20); // what describe() gave is left as it was
});

test("the page asks for the package by id, then the owner's own build by app name; a PR's preview only its copy", () => {
  assert.deepEqual(channelNamesFor({ hostname: "author.availabooks.org" }), [PACKAGE_ID, APP_NAME]);
  assert.deepEqual(channelNamesFor({ hostname: "pr-7-availabooks-author.acct.workers.dev" }), [`${PACKAGE_ID}-pr-7`]);
});

test("Author Tools answers the AI's view requests and page actions (app.js passes describe and act)", async () => {
  const { readFile } = await import("node:fs/promises");
  const app = await readFile(new URL("../js/app.js", import.meta.url), "utf8");
  const call = app.slice(app.indexOf("answerPreviewRequests({"), app.indexOf("answerPreviewRequests({") + 1500);
  assert.match(call, /describe: (async )?\(\w*[^)]*\) =>/);
  assert.match(call, /describeView\(\)/);
  assert.match(call, /act: actForAssistant/);
});

test("the package's request for the GitHub key is answered with the saved one, only from the app and only when there is one", async () => {
  const channel = fakeChannel();
  let key = null;
  const logged = [];
  await answerPreviewRequests({ channel, build: async () => assert.fail("no build"), giveKey: () => key, log: (text) => logged.push(text) });
  assert.ok(channel.options.types.includes(KEY_REQUEST));

  await channel.deliver({ id: 3, from: "app", type: KEY_REQUEST, body: {} });
  assert.equal(channel.posts.length, 0, "no key in this tab: no answer");

  key = { token: "github_pat_1", login: "alice" };
  await channel.deliver({ id: 4, from: "site", type: KEY_REQUEST, body: {} });
  assert.equal(channel.posts.length, 0, "only the app's requests are answered");

  await channel.deliver({ id: 5, from: "app", type: KEY_REQUEST, body: {} });
  assert.deepEqual(channel.posts, [{ type: KEY, body: { token: "github_pat_1", login: "alice" }, options: { ttlSeconds: 300, replyTo: 5 } }]);
  assert.match(logged.at(-1), /Gave your GitHub key/);
});

test("without giveKey, key requests aren't listened for", async () => {
  const channel = fakeChannel();
  await answerPreviewRequests({ channel, build: async () => {} });
  assert.ok(!channel.options.types.includes(KEY_REQUEST));
});
