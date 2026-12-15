// Tests js/ai-presence.js: reading the AI's announcements, finding the paragraph it names, and working out what it changed.
import test from "node:test";
import assert from "node:assert/strict";
import { changesBetween, chapterAt, cleanAiName, connectPrompt, diffBlocks, findPassage, pageFor, readEdited, readFocus } from "../js/ai-presence.js";

const chapter = (...blocks) => `---\ntitle: Joins\n---\n\n${blocks.join("\n\n")}\n`;

test("readFocus keeps the fields the package sends, trimmed and capped, and refuses the rest", () => {
  const body = { repo: "alice/book", branch: "draft/x", path: "chapters/03-joins.md", text: "  To keep every customer  ", note: "x".repeat(500) };
  const got = readFocus(body);
  assert.equal(got.text, "To keep every customer");
  assert.equal(got.note.length, 160);
  assert.equal(got.done, false);
  assert.equal(readFocus({ ...body, done: true }).done, true);
  assert.equal(readFocus({ ...body, path: "../x" }), null);
  assert.equal(readFocus({ ...body, repo: "not a repo" }), null);
  assert.equal(readFocus(null), null);
});

test("readEdited reads a save or a delete", () => {
  const body = { repo: "alice/book", branch: "draft/x", path: "chapters/01.md", commit: "abc123", action: "delete" };
  assert.deepEqual(readEdited(body), { ...body, ai: undefined });
  assert.equal(readEdited({ ...body, action: "nonsense" }).action, "write");
  assert.equal(readEdited({ ...body, branch: "a..b" }), null);
});

test("findPassage finds the paragraph by its opening words, and the innermost block in a box", () => {
  const text = chapter("First paragraph here.", "To keep every customer,\neven those without orders, use a left join.", "::: {.note}\nA note about joins.\n:::");
  assert.equal(findPassage(text, "To keep every  customer, even"), "1");
  assert.equal(findPassage(text, "A note about joins"), "2.0");
  assert.equal(findPassage(text, "nothing like this"), null);
  assert.equal(findPassage(text, ""), null);
});

test("diffBlocks names rewritten, added and removed blocks, by the new chapter's ids", () => {
  const before = chapter("One.", "Two.", "Three.");
  const after = chapter("One.", "Two, rewritten.", "Three.", "Four, new.");
  const { changes, removed } = diffBlocks(before, after);
  assert.deepEqual(changes, [
    { id: "1", kind: "changed", text: "Two, rewritten.", before: "Two." },
    { id: "3", kind: "added", text: "Four, new." },
  ]);
  assert.equal(removed, 0);
  // The other way round: "Two." replaces the rewrite, and "Four, new." is gone.
  assert.deepEqual(diffBlocks(after, before).changes.map((c) => `${c.id}:${c.kind}`), ["1:changed"]);
  assert.equal(diffBlocks(after, before).removed, 1);
  assert.deepEqual(diffBlocks(before, before), { changes: [], removed: 0 });
});

test("diffBlocks sees a block inserted in the middle as an addition, not a pile of changes", () => {
  const { changes } = diffBlocks(chapter("A.", "B.", "C."), chapter("A.", "New.", "B.", "C."));
  assert.deepEqual(changes, [{ id: "1", kind: "added", text: "New." }]);
});

test("changesBetween looks only at chapters whose text differs", () => {
  const old = { "chapters/01.md": chapter("A."), "chapters/02.md": chapter("B."), "config.json": "{}" };
  const next = { "chapters/01.md": chapter("A."), "chapters/02.md": chapter("B, better."), "config.json": '{"a":1}' };
  const got = changesBetween(old, next);
  assert.equal(got.length, 1);
  assert.equal(got[0].path, "chapters/02.md");
  assert.equal(got[0].changes[0].kind, "changed");
});

test("pageFor finds the page a chapter is built into, in the version the author is reading first", () => {
  const texts = {
    "config.json": JSON.stringify({
      versions: {
        full: { chapters: [{ id: "welcome", filename: "1.html" }, { id: "joins", filename: "4.html" }] },
        short: { chapters: [{ id: "joins", filename: "2.html" }] },
      },
    }),
    "chapters/01-welcome.md": "",
    "chapters/04-joins.md": "",
    "chapters/05-other.md": "",
  };
  assert.equal(pageFor(texts, "chapters/04-joins.md"), "full/4.html");
  assert.equal(pageFor(texts, "chapters/04-joins.md", "short/1.html"), "short/2.html");
  assert.equal(pageFor(texts, "chapters/01-welcome.md", "short/1.html"), "full/1.html");
  assert.equal(pageFor(texts, "chapters/05-other.md"), null);
  assert.equal(pageFor(texts, "config.json"), null);
  assert.equal(pageFor({ "config.json": "not json" }, "chapters/04-joins.md"), null);
});

test("the name an AI gives itself is cleaned, and absent when it gives none", () => {
  const body = { repo: "alice/book", branch: "draft/x", path: "chapters/01.md" };
  assert.equal(readFocus({ ...body, ai: " Claude " }).ai, "Claude");
  assert.equal(readEdited({ ...body, ai: "Chat<b>GPT</b>" }).ai, "ChatbGPTb");
  assert.equal(readFocus(body).ai, undefined);
  assert.equal(cleanAiName("<<>>"), undefined);
  assert.equal(cleanAiName("a".repeat(100)).length, 40);
});

test("pageFor gives a one-version book's pages without a version folder, as the build lays them out", () => {
  const texts = {
    "config.json": JSON.stringify({ versions: { full: { chapters: [{ id: "welcome", filename: "1.html" }, { id: "joins", filename: "2.html" }] } } }),
    "chapters/01-welcome.md": "# Welcome",
    "chapters/02-joins.md": "# Joins",
  };
  assert.equal(pageFor(texts, "chapters/02-joins.md", "1.html"), "2.html");
  assert.equal(pageFor(texts, "chapters/01-welcome.md"), "1.html");
});

test("chapterAt finds the chapter in view, or the first one from the contents", () => {
  const texts = {
    "config.json": JSON.stringify({ versions: { full: { chapters: [
      { id: "welcome", title: "Welcome", filename: "1.html" },
      { id: "joins", title: "Joining tables", filename: "2.html" },
      { id: "extras", title: "Extras", filename: "Appendix C.html", appendix: true },
    ] } } }),
    "chapters/01-welcome.md": "## Welcome {#welcome}\n\nHi.",
    "chapters/02-joins.md": "## Joining *tables*\n\nText.",
    "chapters/03-extras.md": "No heading here",
  };
  assert.deepEqual(chapterAt(texts, "2.html"), { path: "chapters/02-joins.md", title: "Joining tables", heading: "Joining tables" });
  assert.equal(chapterAt(texts, "index.html").path, "chapters/01-welcome.md");
  assert.equal(chapterAt(texts, "").heading, "Welcome");
  assert.deepEqual(chapterAt(texts, "Appendix%20C.html"), { path: "chapters/03-extras.md", title: "Extras", heading: "Extras" });
  assert.equal(chapterAt({ "config.json": "nope" }, "1.html"), null);
});

test("connectPrompt names the book, the draft and the chapter, and asks for a focus", () => {
  const chapter = { path: "chapters/02-joins.md", title: "Joining tables", heading: "Joining tables" };
  const text = connectPrompt({ repo: "me/sql", branch: "claude/x", chapter });
  for (const part of ['"me/sql"', '"claude/x"', 'viewing the chapter "Joining tables"', "focus tool", "- path: chapters/02-joins.md", "- text: Joining tables", "- ai: your own name", "Don't change anything"]) {
    assert.ok(text.includes(part), part);
  }
  assert.ok(!connectPrompt({ repo: "me/sql", branch: "b", chapter: null }).includes("- path:"), "no chapter, no path");
});
