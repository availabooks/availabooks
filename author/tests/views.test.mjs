// Tests js/views.js: reading and writing the screen addresses.
//   node --test tests/

import test from "node:test";
import assert from "node:assert/strict";
import { parseRoute, routeHash } from "../js/views.js";

test("reads each screen's address", () => {
  assert.deepEqual(parseRoute("#/sign-in"), { view: "sign-in", repo: null, tab: null });
  assert.deepEqual(parseRoute("#/books"), { view: "books", repo: null, tab: null });
  assert.deepEqual(parseRoute("#/book/availabooks/sql"), { view: "book", repo: "availabooks/sql", tab: "overview" });
  // Chapters are edited from the overview now: an old Chapters address opens it.
  assert.deepEqual(parseRoute("#/book/availabooks/sql/chapters"), { view: "book", repo: "availabooks/sql", tab: "overview" });
  assert.deepEqual(parseRoute("#/book/availabooks/sql/preview"), { view: "book", repo: "availabooks/sql", tab: "preview" });
  assert.deepEqual(parseRoute("#/book/availabooks/sql/tools"), { view: "book", repo: "availabooks/sql", tab: "tools" });
  assert.deepEqual(parseRoute("#/book/availabooks/sql/nonsense"), { view: "book", repo: "availabooks/sql", tab: "overview" });
  assert.deepEqual(parseRoute("#/book/availabooks"), { view: null, repo: null, tab: null });
  assert.deepEqual(parseRoute(""), { view: null, repo: null, tab: null });
});

test("writes addresses that read back the same", () => {
  for (const route of [
    { view: "books", repo: null, tab: null },
    { view: "book", repo: "some-one/my.book", tab: "overview" },
    { view: "book", repo: "some-one/my.book", tab: "settings" },
    { view: "sign-in", repo: null, tab: null },
  ]) {
    assert.deepEqual(parseRoute(routeHash(route)), route);
  }
});

test("the overview is the book's own address", () => {
  assert.equal(routeHash({ view: "book", repo: "a/b", tab: "overview" }), "#/book/a/b");
  assert.equal(routeHash({ view: "book", repo: "a/b", tab: "narration" }), "#/book/a/b/narration");
});
