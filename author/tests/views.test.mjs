// Tests js/views.js: reading and writing the screen addresses.
//   node --test tests/

import test from "node:test";
import assert from "node:assert/strict";
import { parseRoute, routeHash } from "../js/views.js";

test("reads each screen's address", () => {
  assert.deepEqual(parseRoute("#/sign-in"), { view: "sign-in", repo: null });
  assert.deepEqual(parseRoute("#/books"), { view: "books", repo: null });
  assert.deepEqual(parseRoute("#/book/availabooks/sql"), { view: "book", repo: "availabooks/sql" });
  assert.deepEqual(parseRoute("#/book/availabooks"), { view: null, repo: null });
  assert.deepEqual(parseRoute(""), { view: null, repo: null });
});

test("writes addresses that read back the same", () => {
  for (const route of [{ view: "books", repo: null }, { view: "book", repo: "some-one/my.book" }, { view: "sign-in", repo: null }]) {
    assert.deepEqual(parseRoute(routeHash(route)), route);
  }
});
