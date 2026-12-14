import test from "node:test";
import assert from "node:assert/strict";
import { readDeepLink, withoutDeepLink } from "../js/deep-link.js";

test("reads a book, branch, step and build", () => {
  assert.deepEqual(readDeepLink("?repo=alice/my-book&branch=claude/ch-3&step=preview&build=1"), {
    repo: "alice/my-book",
    branch: "claude/ch-3",
    step: "preview",
    build: true,
  });
});

test("no valid repo means no link", () => {
  assert.equal(readDeepLink(""), null);
  assert.equal(readDeepLink("?repo=not-a-repo"), null);
  assert.equal(readDeepLink("?repo=a/b/c"), null);
});

test("drops a bad branch or step but keeps the book", () => {
  assert.deepEqual(readDeepLink("?repo=a/b&branch=../x&step=nope&build=1"), { repo: "a/b", branch: null, step: null, build: false });
  assert.deepEqual(readDeepLink("?repo=a/b&branch=has space"), { repo: "a/b", branch: null, step: null, build: false });
});

test("takes the link out of the address and keeps the rest", () => {
  assert.equal(withoutDeepLink("https://author.availabooks.org/?repo=a/b&branch=x&step=preview&build=1"), "/");
  assert.equal(withoutDeepLink("https://author.availabooks.org/?repo=a/b&debug=1#log"), "/?debug=1#log");
});
