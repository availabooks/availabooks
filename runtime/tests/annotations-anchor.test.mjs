import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { loadSystemFiles } from "./harness.mjs";

const { annotationAnchor } = loadSystemFiles(["annotations-anchor.js"]).window;

const ORIGINAL = [
  { id: "h1", text: "Chapter 3: Designing Tables", headingId: null },
  { id: "h2a", text: "Keys", headingId: "keys" },
  { id: "p1", text: "A table holds facts about one kind of thing, such as customers or orders.", headingId: "keys" },
  { id: "p2", text: "Every table needs a primary key that uniquely identifies each row in the table.", headingId: "keys" },
  { id: "h2b", text: "Relationships", headingId: "relationships" },
  { id: "p3", text: "A foreign key in one table refers to the primary key of another table.", headingId: "relationships" },
  { id: "p4", text: "Normalization removes redundancy by splitting wide tables into narrower related tables.", headingId: "relationships" },
];

/** Annotates `quote` (its first occurrence inside block `blockId`) in the original chapter. */
function annotate(quote, blockId = null) {
  const model = annotationAnchor.buildModel(ORIGINAL);
  const block = blockId ? model.blocks.find((b) => b.id === blockId) : null;
  const start = model.text.indexOf(quote, block ? block.start : 0);
  assert.notEqual(start, -1, `fixture is missing "${quote}"`);
  const { quote: q, anchor } = annotationAnchor.describe(model, start, start + quote.length);
  return { quote: q, anchor: { ...anchor, chapterHash: "v1" } };
}

function revise(edit) {
  return annotationAnchor.buildModel(edit(ORIGINAL.map((block) => ({ ...block }))));
}

function textAt(model, found) {
  return model.text.slice(found.start, found.end);
}

describe("annotationAnchor.describe", () => {
  it("records the paragraph, heading, context, and offsets", () => {
    const { quote, anchor } = annotate("primary key", "p2");
    assert.equal(quote, "primary key");
    assert.equal(anchor.blockId, "p2");
    assert.equal(anchor.headingId, "keys");
    assert.ok(anchor.prefix.endsWith("Every table needs a "));
    assert.ok(anchor.suffix.startsWith(" that uniquely"));
    assert.equal(anchor.blockText, ORIGINAL[3].text);
    assert.equal(anchor.end - anchor.start, quote.length);
  });
});

describe("annotationAnchor.locate", () => {
  it("uses the stored offsets when the chapter is unchanged", () => {
    const note = annotate("primary key", "p2");
    const model = annotationAnchor.buildModel(ORIGINAL);
    const found = annotationAnchor.locate(model, note, "v1");
    // Spread: objects from the vm context have that realm's Object prototype.
    assert.deepEqual({ ...found }, { start: note.anchor.start, end: note.anchor.end, status: "anchored" });
  });

  it("finds an unchanged paragraph that moved within the chapter", () => {
    const note = annotate("uniquely identifies each row", "p2");
    const model = revise((blocks) => {
      const [p2] = blocks.splice(3, 1);
      blocks.push(p2);
      return blocks;
    });
    const found = annotationAnchor.locate(model, note, "v2");
    assert.equal(found.status, "anchored");
    assert.equal(textAt(model, found), "uniquely identifies each row");
    assert.equal(found.start > note.anchor.start, true);
  });

  it("finds text after new paragraphs were inserted before it", () => {
    const note = annotate("Normalization removes redundancy", "p4");
    const model = revise((blocks) => {
      blocks.splice(2, 0, { id: "new", text: "A brand new introductory paragraph about tables and keys.", headingId: "keys" });
      return blocks;
    });
    const found = annotationAnchor.locate(model, note, "v2");
    assert.equal(found.status, "anchored");
    assert.equal(textAt(model, found), "Normalization removes redundancy");
  });

  it("picks the right one of repeated words by its surroundings", () => {
    // "primary key" appears in p2 and p3; annotate the one in p3.
    const note = annotate("primary key", "p3");
    const model = revise((blocks) => {
      blocks[2].text = "A table, sometimes called a relation, holds facts about one kind of thing.";
      blocks[2].id = "p1-edited";
      return blocks;
    });
    const found = annotationAnchor.locate(model, note, "v2");
    const p3 = model.blocks.find((b) => b.id === "p3");
    assert.ok(found.start >= p3.start && found.end <= p3.end);
  });

  it("re-anchors a lightly edited paragraph and reports it changed", () => {
    const note = annotate("Every table needs a primary key that uniquely identifies each row", "p2");
    const model = revise((blocks) => {
      blocks[3] = { id: "p2-edited", text: "Each table needs one primary key that uniquely identifies every row in the table.", headingId: "keys" };
      return blocks;
    });
    const found = annotationAnchor.locate(model, note, "v2");
    assert.equal(found.status, "reanchored");
    assert.equal(textAt(model, found), "Each table needs one primary key that uniquely identifies every row");
  });

  it("re-anchors through surviving context when a short quote was reworded", () => {
    const note = annotate("refers to", "p3");
    const model = revise((blocks) => {
      blocks[5] = { id: "p3-edited", text: "A foreign key in one table points at the primary key of another table.", headingId: "relationships" };
      return blocks;
    });
    const found = annotationAnchor.locate(model, note, "v2");
    assert.equal(found.status, "reanchored");
    assert.equal(textAt(model, found), "points at");
  });

  it("orphans a note whose paragraph was heavily rewritten", () => {
    const note = annotate("Normalization removes redundancy by splitting wide tables", "p4");
    const model = revise((blocks) => {
      blocks[6] = { id: "p4-rewritten", text: "Good designs store each fact once, which the next chapter explores in depth.", headingId: "relationships" };
      return blocks;
    });
    assert.equal(annotationAnchor.locate(model, note, "v2"), null);
  });

  it("orphans a note whose paragraph was deleted, keeping the original text in the anchor", () => {
    const note = annotate("foreign key in one table refers to", "p3");
    const model = revise((blocks) => blocks.filter((b) => b.id !== "p3"));
    assert.equal(annotationAnchor.locate(model, note, "v2"), null);
    assert.equal(note.anchor.blockText, ORIGINAL[5].text);
  });

  it("does not latch onto a common short word elsewhere once its paragraph is gone", () => {
    const note = annotate("facts", "p1");
    const model = revise((blocks) => {
      blocks.splice(2, 1);
      blocks.push({ id: "other", text: "Some facts appear later in a different context entirely.", headingId: "x" });
      return blocks;
    });
    assert.equal(annotationAnchor.locate(model, note, "v2"), null);
  });

  it("finds a paragraph that moved to another chapter", () => {
    const note = annotate("splitting wide tables into narrower related tables", "p4");
    const otherChapter = annotationAnchor.buildModel([
      { id: "x1", text: "Chapter 4: Normal Forms", headingId: null },
      ORIGINAL[6],
    ]);
    const found = annotationAnchor.locate(otherChapter, note, "other-hash");
    assert.equal(found.status, "anchored");
    assert.equal(textAt(otherChapter, found), "splitting wide tables into narrower related tables");
  });
});

describe("annotationAnchor.locate on a note from another copy of the book", () => {
  it("finds a quote across two paragraphs that has a space where this copy has a line break", () => {
    const model = annotationAnchor.buildModel([{ id: "a", text: "One ends here." }, { id: "b", text: "Two starts here." }]);
    const found = annotationAnchor.locate(model, { quote: "ends here. Two starts", anchor: { prefix: "One ", suffix: " here.", start: 0, end: 0 } }, "v1");
    assert.equal(textAt(model, found), "ends here.\nTwo starts");
    assert.equal(found.status, "anchored");
  });
});

describe("annotationAnchor.words", () => {
  it("splits on punctuation and keeps apostrophes inside words", () => {
    assert.deepEqual(
      [...annotationAnchor.words("Don't stop—it's fine.").map((w) => w.word)],
      ["don't", "stop", "it's", "fine"],
    );
  });
});
