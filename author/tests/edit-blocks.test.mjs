// Tests js/edit-blocks.js: a chapter's top-level blocks, marking them for a preview, and putting an edit back.
//   node --test tests/

import test from "node:test";
import assert from "node:assert/strict";
import {
  comparableHtml,
  insertAfter,
  markBlocks,
  parseFigure,
  readMark,
  replaceBlock,
  splitBlocks,
  withFigure,
} from "../js/edit-blocks.js";

const chapter = `---
_$_import: monaco
---

::: {.objectives}
- Read a chapter

- Follow a link
:::

## Getting started

This paragraph has a footnote.[^1]
It goes on a second line.

- one
- two

  more of two

- three

1. first
2. second

\`\`\`js
:::
not a div
\`\`\`

::: {.note}
Outer.

::: {.inner}
Inner.
:::
:::

![A *figure*](images/a.png){#fig:a}

| a | b |
|---|---|
| 1 | 2 |

Table: A caption.

Term
: Its definition.

[^1]: The note.

    More of the note.
`;

test("a chapter's top-level blocks", () => {
  const blocks = splitBlocks(chapter);
  assert.deepEqual(
    blocks.map((b) => b.text.split("\n")[0]),
    [
      "::: {.objectives}",
      "## Getting started",
      "This paragraph has a footnote.[^1]",
      "- one",
      "1. first",
      "```js",
      "::: {.note}",
      "![A *figure*](images/a.png){#fig:a}",
      "| a | b |",
      "Term",
      "[^1]: The note.",
    ],
  );
  assert.equal(blocks[3].text, "- one\n- two\n\n  more of two\n\n- three", "a loose list is one block");
  assert.match(blocks[6].text, /Inner\.\n:::\n:::$/, "a div with a div inside is one block");
  assert.match(blocks[8].text, /Table: A caption\.$/, "a table keeps its caption");
  assert.match(blocks[10].text, /More of the note\.$/, "a footnote keeps its indented paragraph");
  assert.equal(blocks[0].start, 4, "front matter isn't a block");
});

test("marks go before each block and read back", () => {
  const marked = markBlocks("chapters/01-a.md", chapter);
  assert.match(marked, /^---\n_\$_import: monaco\n---\n\n<!--ab-src:chapters\/01-a\.md:0-->\n\n::: \{\.objectives\}/);
  assert.match(marked, /<!--ab-src:chapters\/01-a\.md:2-->\n\nThis paragraph/);
  assert.equal((marked.match(/<!--ab-src:/g) || []).length, 15, "11 blocks, and 4 inside boxes");
  // Marking adds the marks and nothing else.
  assert.equal(marked.replace(/<!--ab-src:[^>]*-->\n\n/g, ""), chapter);
  assert.deepEqual(readMark(" ab-src:chapters/01-a.md:12 "), { path: "chapters/01-a.md", id: "12" });
  assert.deepEqual(readMark("ab-src:chapters/01-a.md:0.1"), { path: "chapters/01-a.md", id: "0.1" });
  assert.equal(readMark("something else"), null);
});

test("an edit goes back where its block is now, keeping an AI's edits elsewhere", () => {
  const [, , paragraph] = splitBlocks(chapter);
  // Meanwhile the AI added a paragraph above it and changed the heading.
  const latest = chapter.replace("## Getting started", "## Starting out\n\nA new paragraph from the AI.");
  const out = replaceBlock(latest, paragraph, "This paragraph is *shorter*.[^1]");
  assert.ok(!out.conflict);
  assert.match(out.text, /## Starting out\n\nA new paragraph from the AI\.\n\nThis paragraph is \*shorter\*\.\[\^1\]\n\n- one/);
  // The block itself changed: a conflict.
  assert.deepEqual(replaceBlock(chapter.replace("It goes on", "It runs on"), paragraph, "x"), { conflict: true });
  // Part of a block isn't the block.
  assert.deepEqual(replaceBlock(chapter, { start: 0, text: "- two" }, "x"), { conflict: true });
});

test("removing, adding after, the nearest copy, and CRLF", () => {
  const text = "A.\n\nSame.\n\nB.\n\nSame.\n";
  assert.equal(replaceBlock(text, { start: 6, text: "Same." }, "Changed.").text, "A.\n\nSame.\n\nB.\n\nChanged.\n");
  assert.equal(replaceBlock(text, { start: 2, text: "Same." }, "").text, "A.\n\nB.\n\nSame.\n");
  assert.equal(insertAfter(text, { start: 0, text: "A." }, "New.").text, "A.\n\nNew.\n\nSame.\n\nB.\n\nSame.\n");
  assert.equal(replaceBlock("A.\r\n\r\nB.\r\n", { start: 2, text: "B." }, "C.\nD.").text, "A.\r\n\r\nC.\r\nD.\r\n");
});

test("figures: their parts, and a new caption or picture", () => {
  assert.deepEqual(parseFigure("![A *figure* [x]](images/a.png){#fig:a}"), {
    caption: "A *figure* [x]",
    src: "images/a.png",
    title: "",
    attrs: "{#fig:a}",
  });
  assert.equal(parseFigure("Text ![a](b.png)"), null);
  assert.equal(parseFigure("![a](b.png)\nmore"), null);
  assert.equal(withFigure('![Old](images/a.png "T"){#fig:a}', { caption: "New\ncaption" }), '![New caption](images/a.png "T"){#fig:a}');
  assert.equal(withFigure("![Old](images/a.png)", { src: "images/b.jpg" }), "![Old](images/b.jpg)");
});

test("HTML compared without whitespace differences", () => {
  assert.equal(comparableHtml("<p>A  <em>b</em>\n</p>\n<!-- x -->"), comparableHtml("<p>A <em>b</em></p>"));
  assert.notEqual(comparableHtml("<p>A <em>b</em></p>"), comparableHtml("<p>A <strong>b</strong></p>"));
});

test("footnotes and the build's links are kept whole through an edit", async () => {
  const { atomSources, restoreAtoms } = await import("../js/edit-blocks.js");
  const text = "See [the coat](figures#fig:coat){.figure-link} and [ch. 2](figures){.book-link}.[^1] Also [@fig:a].\n\n[^1]: Def.";
  const atoms = atomSources(text);
  assert.deepEqual(atoms, ["[the coat](figures#fig:coat){.figure-link}", "[ch. 2](figures){.book-link}", "[^1]", "[@fig:a]"]);
  assert.equal(restoreAtoms("Look at ⟦ab:0⟧ and *more*.⟦ab:2⟧", atoms), "Look at [the coat](figures#fig:coat){.figure-link} and *more*.[^1]");
  assert.equal(restoreAtoms("⟦ab:9⟧", atoms), null);
  assert.equal(restoreAtoms("⟦ab:0⟧⟦ab:0⟧", atoms), null);
});

test("boxes of writing: the blocks inside are blocks too, and go back in place", async () => {
  const { allBlocks } = await import("../js/edit-blocks.js");
  const text = `::: {.objectives}
- Read a chapter
- Follow a link
:::

::: {.note}
First.

::: {.inner}
Inner.
:::
:::

::: {.tutor}
- say: "Hi"
:::
`;
  const blocks = allBlocks(text);
  assert.deepEqual(
    blocks.map((b) => `${b.id}:${b.text.split("\n")[0]}`),
    ["0:::: {.objectives}", "0.0:- Read a chapter", "1:::: {.note}", "1.0:First.", "1.1:::: {.inner}", "1.1.0:Inner.", "2:::: {.tutor}"],
  );
  const marked = markBlocks("c.md", text);
  assert.match(marked, /<!--ab-src:c\.md:0-->\n\n::: \{\.objectives\}\n<!--ab-src:c\.md:0\.0-->\n\n- Read a chapter/);
  assert.match(marked, /::: \{\.tutor\}\n- say/, "a tutor lesson's YAML is left alone");
  const list = blocks.find((b) => b.id === "0.0");
  assert.equal(
    replaceBlock(text, list, "- Read a chapter\n- Follow a link\n- Ask a question").text.split(":::\n\n")[0],
    "::: {.objectives}\n- Read a chapter\n- Follow a link\n- Ask a question\n",
  );
});

test("the preview site's QR code maker is the reader's", async () => {
  const { readFileSync } = await import("node:fs");
  const here = new URL("../", import.meta.url);
  assert.equal(
    readFileSync(new URL("preview-host/public/qrcode.js", here), "utf8"),
    readFileSync(new URL("../runtime/system/qrcode.js", here), "utf8"),
    "copy runtime/system/qrcode.js to preview-host/public/ again",
  );
});
