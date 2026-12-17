// The toolbar popup's question: is the active tab a book's Narration tab, and if not, where should it go?

import test from "node:test";
import assert from "node:assert/strict";
import { whereIs } from "../popup/where.js";

test("a book's Narration tab in Author Tools, real or local", () => {
  assert.deepEqual(whereIs("https://author.availabooks.org/#/book/alice/sql/narration"), { kind: "narration", repo: "alice/sql" });
  assert.deepEqual(whereIs("http://localhost:8097/#/book/alice/sql/narration"), { kind: "narration", repo: "alice/sql" });
});

test("elsewhere in Author Tools: the open book's Narration tab, else the book list", () => {
  assert.deepEqual(whereIs("https://author.availabooks.org/#/book/alice/sql/preview"), {
    kind: "author",
    repo: "alice/sql",
    link: "https://author.availabooks.org/#/book/alice/sql/narration",
  });
  assert.deepEqual(whereIs("http://localhost:8097/index.html#/book/alice/sql"), {
    kind: "author",
    repo: "alice/sql",
    link: "http://localhost:8097/index.html#/book/alice/sql/narration",
  });
  assert.deepEqual(whereIs("https://author.availabooks.org/#/books"), {
    kind: "author",
    repo: null,
    link: "https://author.availabooks.org/#/books",
  });
});

test("any other site, or no address, links to Author Tools", () => {
  for (const href of ["https://space.voicewave.ai/", "https://alice.github.io/sql/#/book/a/b/narration", "chrome://extensions", "", undefined]) {
    assert.deepEqual(whereIs(href), { kind: "other", link: "https://author.availabooks.org/#/books" });
  }
});
