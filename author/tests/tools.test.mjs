// Tests js/tools.js: the Tools tab's registry, block reading and writing, and demo book.
//   node --test tests/

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { blockProblems, demoBook, demoChapter, getField, loadEditor, parseAttributes, parseBlock, publicTools, setBody, setField, writeBlock } from "../js/tools.js";

const registry = JSON.parse(fs.readFileSync(new URL("../../runtime/components.json", import.meta.url), "utf8"));
const byId = (id) => registry.components.find((c) => c.id === id);

test("the gallery shows only the public tools", () => {
  const tools = publicTools(registry);
  assert.equal(tools.length, 11);
  assert.ok(tools.every((t) => t.status === "public"));
  assert.ok(!tools.some((t) => t.id === "audio-player"));
});

test("every public tool's example reads and writes back unchanged", () => {
  for (const tool of publicTools(registry)) {
    const block = parseBlock(tool.example);
    assert.ok(block, `${tool.id}: example isn't a block`);
    assert.equal(writeBlock(block).trimEnd(), tool.example.trimEnd(), tool.id);
  }
});

test("reads attribute lists with classes, ids, quoted and bare values", () => {
  assert.deepEqual(parseAttributes('.code #first environment="nodejs" fit flag=true'), [
    { kind: "class", key: ".code", value: null },
    { kind: "id", key: "#id", value: "first" },
    { kind: "attr", key: "environment", value: "nodejs" },
    { kind: "attr", key: "fit", value: null },
    { kind: "attr", key: "flag", value: "true" },
  ]);
});

test("setting a field changes only that attribute", () => {
  const field = byId("recap").fields.find((f) => f.name === "questions");
  let block = parseBlock(byId("recap").example);
  assert.equal(getField(block, "questions"), "5");
  block = setField(block, field, "8");
  assert.match(writeBlock(block), /questions="8"/);
  assert.match(writeBlock(block), /scope="section"/);
  assert.match(writeBlock(block), /#offer-and-acceptance-recap/);
  assert.doesNotMatch(writeBlock(setField(block, field, "")), /questions/);
});

test("the id field writes a #id, a boolean writes true or nothing", () => {
  const id = byId("recap").fields.find((f) => f.name === "#id");
  assert.match(writeBlock(setField(parseBlock(byId("recap").example), id, "my recap")), /#my-recap/);
  const random = byId("a-quiz").fields[0];
  const on = setField(parseBlock("```a-quiz\n1. Q?\n```"), random, true);
  assert.match(writeBlock(on), /^```a-quiz \{randomize="true"\}/);
  assert.equal(writeBlock(setField(on, random, false)), "```a-quiz\n1. Q?\n```\n");
});

test("the body is edited apart from the block's head", () => {
  const block = setBody(parseBlock(byId("andy").example), "title: New\nwires: []");
  assert.equal(writeBlock(block), '::: {.circuit-lab height="800"}\ntitle: New\nwires: []\n:::\n');
});

test("text that isn't a block is refused in plain words, and required fields are asked for", () => {
  assert.equal(parseBlock("just words"), null);
  assert.match(blockProblems(byId("recap"), "just words")[0], /doesn't start like a block/);
  assert.deepEqual(blockProblems(byId("recap"), "::: {.recap}\n:::"), ['Fill in "Name (id)".']);
  assert.deepEqual(blockProblems(byId("recap"), byId("recap").example), []);
});

test("the demo chapter turns the tool on and holds the block", () => {
  const chapter = demoChapter(byId("appsscript"), byId("appsscript").example);
  assert.match(chapter, /^---\n_\$_import: monaco, appsscript\n---/);
  assert.ok(chapter.includes(byId("appsscript").example.trim()));
  // A tutor lesson needs a tool before it to drive.
  const tutor = demoChapter(byId("tutor"), byId("tutor").example);
  assert.ok(tutor.indexOf("first-editor") < tutor.indexOf("::: {.tutor}"));
  const book = demoBook(byId("a-quiz"), byId("a-quiz").example);
  assert.equal(JSON.parse(book.texts["config.json"]).versions.default.chapters.length, 1);
  assert.ok(book.texts["chapters/01-demo.md"].includes("```a-quiz"));
});

test("a tool's own editor loads instead of the standard one, and the standard one covers a broken one", async () => {
  const standard = { mount() {} };
  const own = { mount() {} };
  const importer = async (name) => {
    if (name === "default.js") return standard;
    if (name === "mine.js") return own;
    throw new Error("missing");
  };
  assert.equal(await loadEditor({ id: "x" }, importer), standard);
  assert.equal(await loadEditor({ id: "x", editor: "mine.js" }, importer), own);
  const warn = console.warn;
  console.warn = () => {};
  try {
    assert.equal(await loadEditor({ id: "x", editor: "gone.js" }, importer), standard);
  } finally {
    console.warn = warn;
  }
});

test("every editor a registry entry names exists in tool-editors/", () => {
  for (const tool of registry.components) {
    if (tool.editor) assert.ok(fs.existsSync(new URL(`../js/tool-editors/${tool.editor}`, import.meta.url)), `${tool.id}: ${tool.editor}`);
  }
});

test("the code editor follows the page's colors: its own choice first, then the device's", async () => {
  const { pageIsDark } = await import("../js/code-editor.js");
  const doc = (attrs = {}, classes = []) => ({ documentElement: { dataset: attrs, classList: { contains: (c) => classes.includes(c) } } });
  const device = (dark) => ({ matchMedia: () => ({ matches: dark }) });
  assert.equal(pageIsDark(doc(), device(true)), true);
  assert.equal(pageIsDark(doc(), device(false)), false);
  assert.equal(pageIsDark(doc({ theme: "light" }), device(true)), false);
  assert.equal(pageIsDark(doc({ theme: "dark" }), device(false)), true);
  assert.equal(pageIsDark(doc({}, ["dark"]), device(false)), true);
  assert.equal(pageIsDark(doc(), {}), false); // no matchMedia: light
});

test("inserting a tool turns it on in the chapter's front matter", async () => {
  const { withImports } = await import("../js/edit-blocks.js");
  const { importModules } = await import("../js/tools.js");
  assert.equal(withImports("Text.\n", ["a-quiz"]).text, "---\n_$_import: a-quiz\n---\n\nText.\n");
  assert.equal(withImports("---\ntitle: X\n---\nText\n", ["a-quiz"]).text, "---\ntitle: X\n_$_import: a-quiz\n---\nText\n");
  assert.equal(withImports("---\n_$_import: monaco\n---\nText\n", ["monaco", "appsscript"]).text, "---\n_$_import: monaco, appsscript\n---\nText\n");
  assert.equal(withImports("---\n_$_import: a-quiz\n---\nText\n", ["a-quiz"]).text, "---\n_$_import: a-quiz\n---\nText\n");
  assert.equal(withImports("A\r\nB", ["x"]).text, "---\r\n_$_import: x\r\n---\r\n\r\nA\r\nB");
  assert.equal(withImports("Text", []).text, "Text");
  assert.deepEqual(importModules(byId("appsscript")), ["monaco", "appsscript"]);
  assert.deepEqual(importModules(byId("tutor")), []); // the build adds tutor itself
  assert.deepEqual(importModules(byId("recap")), ["recap"]);
});

test("a tool inserted after a block is its own block, and the chapter still splits the same", async () => {
  const { allBlocks, insertAfter, withImports } = await import("../js/edit-blocks.js");
  const chapter = "---\ntitle: One\n---\n\nFirst paragraph.\n\nSecond paragraph.\n";
  const before = allBlocks(chapter);
  const first = before[0];
  const inserted = insertAfter(chapter, first, byId("a-quiz").example.trim());
  const out = withImports(inserted.text, ["a-quiz"]);
  const blocks = allBlocks(out.text);
  assert.deepEqual(blocks.map((b) => b.text), ["First paragraph.", byId("a-quiz").example.trim(), "Second paragraph."]);
  assert.match(out.text, /^---\ntitle: One\n_\$_import: a-quiz\n---\n/);
});

test("a block is recognised as a tool by how it opens", async () => {
  const { toolForBlock } = await import("../js/tools.js");
  const tools = publicTools(registry);
  for (const tool of tools) assert.equal(toolForBlock(tools, tool.example)?.id, tool.id, tool.id);
  assert.equal(toolForBlock(tools, "```js\nconsole.log(1)\n```"), null); // an ordinary code block
  assert.equal(toolForBlock(tools, "```sql\nSELECT 1;\n```"), null); // ordinary SQL, not a query box
  assert.equal(toolForBlock(tools, "::: {.note}\n> A note.\n:::"), null);
  assert.equal(toolForBlock(tools, "Just words."), null);
});
