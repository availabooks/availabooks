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

test("moving a block, and adding one before another", async () => {
  const { moveBlock, insertBefore, allBlocks } = await import("../js/edit-blocks.js");
  const text = "# T\n\nA.\n\nB.\n\n::: {.note}\nN.\n:::\n\nC.\n";
  const [, a, b, note, , c] = allBlocks(text);
  assert.equal(moveBlock(text, a, c).text, "# T\n\nB.\n\n::: {.note}\nN.\n:::\n\nC.\n\nA.\n");
  assert.equal(moveBlock(text, c, a, "before").text, "# T\n\nC.\n\nA.\n\nB.\n\n::: {.note}\nN.\n:::\n");
  assert.equal(moveBlock(text, note, a, "before").text, "# T\n\n::: {.note}\nN.\n:::\n\nA.\n\nB.\n\nC.\n");
  assert.equal(insertBefore(text, b, "New.").text, "# T\n\nA.\n\nNew.\n\nB.\n\n::: {.note}\nN.\n:::\n\nC.\n");
  // A block that changed meanwhile can't be moved.
  assert.deepEqual(moveBlock(text.replace("B.", "B!"), b, c), { conflict: true });
  // Into a box, after the block inside it.
  const inner = allBlocks(text).find((x) => x.id === "3.0");
  assert.equal(moveBlock(text, c, inner).text, "# T\n\nA.\n\nB.\n\n::: {.note}\nN.\n\nC.\n:::\n");
});

test("a picture inside a list's item", async () => {
  const { withBlockInItem, itemCount } = await import("../js/edit-blocks.js");
  const steps = "1. Open the app.\n2. Click **Settings**.\n   - a sub point\n3. Save.";
  assert.equal(itemCount(steps), 3);
  assert.equal(
    withBlockInItem(steps, 1, "![The settings screen](images/s.png)"),
    "1. Open the app.\n2. Click **Settings**.\n   - a sub point\n\n   ![The settings screen](images/s.png)\n\n3. Save.",
  );
  assert.equal(withBlockInItem(steps, 2, "![x](images/x.png)"), "1. Open the app.\n2. Click **Settings**.\n   - a sub point\n3. Save.\n\n   ![x](images/x.png)");
  assert.equal(withBlockInItem("- a\n- b", 0, "![x](y.png)"), "- a\n\n  ![x](y.png)\n\n- b");
  assert.equal(withBlockInItem("- a", 3, "x"), null);
  assert.equal(withBlockInItem("Not a list.", 0, "x"), null);
});

test("several blocks move together, a block goes under the title, and a past change can be made again", async () => {
  const { moveBlocks, removeBlocks, insertAfter, retarget, allBlocks } = await import("../js/edit-blocks.js");
  const text = "---\nx: 1\n---\n\nA.\n\nB.\n\nC.\n\nD.\n\nE.\n";
  const [a, b, c, d, e] = allBlocks(text);
  assert.equal(moveBlocks(text, [a, c], e).text, "---\nx: 1\n---\n\nB.\n\nD.\n\nE.\n\nA.\n\nC.\n");
  assert.equal(moveBlocks(text, [d, e], a, "before").text, "---\nx: 1\n---\n\nD.\n\nE.\n\nA.\n\nB.\n\nC.\n");
  assert.equal(moveBlocks(text, [b, c], d).text, "---\nx: 1\n---\n\nA.\n\nD.\n\nB.\n\nC.\n\nE.\n");
  assert.equal(removeBlocks(text, [b, d]).text, "---\nx: 1\n---\n\nA.\n\nC.\n\nE.\n");
  assert.deepEqual(moveBlocks(text.replace("C.", "C!"), [a, c], e), { conflict: true });
  // Under the chapter's title: before the first block, after any front matter.
  const top = { id: "top", text: "", start: -1, top: true };
  assert.equal(insertAfter(text, top, "New.").text, "---\nx: 1\n---\n\nNew.\n\nA.\n\nB.\n\nC.\n\nD.\n\nE.\n");
  assert.equal(insertAfter("---\nx: 1\n---\n", top, "New.").text, "---\nx: 1\n---\n\nNew.\n");
  // Undo: the change from `from` to `to`, made again on a file an AI has changed elsewhere.
  const from = "One.\n\nTwo.\n\nThree.\n";
  const to = "One.\n\nThree.\n";
  assert.equal(retarget(from, from, to).text, to);
  assert.equal(retarget("Intro.\n\nOne.\n\nTwo.\n\nThree.\n\nMore.\n", from, to).text, "Intro.\n\nOne.\n\nThree.\n\nMore.\n");
  assert.equal(retarget("One.\n\nTwo!\n\nThree.\n", from, to).conflict, true);
  assert.equal(retarget("Intro.\n\nOne.\n\nThree.\n", to, from).text, "Intro.\n\nOne.\n\nTwo.\n\nThree.\n");
});

test("a callout's kind changes on its first line only", async () => {
  const { withCalloutKind } = await import("../js/edit-blocks.js");
  assert.equal(withCalloutKind("::: {.caution}\n> Careful.\n:::", "tip"), "::: {.tip}\n> Careful.\n:::");
  assert.equal(withCalloutKind("::: {#x .note}\n> Words.\n:::", "term"), "::: {#x .term}\n> Words.\n:::");
  assert.equal(withCalloutKind("::: review\n> Words.\n:::", "note"), "::: note\n> Words.\n:::");
  assert.equal(withCalloutKind("::: {.tutor}\n- say: x\n:::", "tip"), null);
  assert.equal(withCalloutKind("::: {.note}\n> a\n:::", "banner"), null);
});
