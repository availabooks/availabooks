// Tests js/tool-editors/default.js, the standard editor for a tool's block, in jsdom.
//   node --test tests/

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { JSDOM } from "jsdom";

const dom = new JSDOM("<!doctype html><body><div id='box'></div></body>");
globalThis.document = dom.window.document;
const { mount } = await import("../js/tool-editors/default.js");
const registry = JSON.parse(fs.readFileSync(new URL("../../runtime/components.json", import.meta.url), "utf8"));
const recap = registry.components.find((c) => c.id === "recap");

function setup(tool, text) {
  const box = document.getElementById("box");
  const changes = [];
  const editor = mount(box, { tool, text, onChange: (t) => changes.push(t) });
  return { box, changes, editor };
}

test("shows an input for each field, filled from the block", () => {
  const { box } = setup(recap, recap.example);
  const inputs = [...box.querySelectorAll("input, select")];
  assert.equal(inputs.length, recap.fields.length);
  assert.equal(box.querySelector('input[type="number"]').value, "5");
  assert.equal(box.querySelector("select").value, "section");
  assert.match(box.querySelector("textarea.tool-body").value, /Make sure they can tell an offer/);
});

test("changing a field hands back the whole block", () => {
  const { box, changes } = setup(recap, recap.example);
  const number = box.querySelector('input[type="number"]');
  number.value = "9";
  number.dispatchEvent(new dom.window.Event("input"));
  assert.match(changes.at(-1), /questions="9"/);
  assert.match(changes.at(-1), /^::: \{\.recap/);
});

test("editing the body or the raw text hands the block back", () => {
  const { box, changes, editor } = setup(recap, recap.example);
  const body = box.querySelector("textarea.tool-body");
  body.value = "Only this.";
  body.dispatchEvent(new dom.window.Event("input"));
  assert.match(changes.at(-1), /\nOnly this\.\n:::\n$/);
  editor.setText('::: {.recap #x questions="2"}\n:::');
  assert.equal(box.querySelector('input[type="number"]').value, "2");
});

test("text that isn't a block can still be edited as text", () => {
  const { box } = setup(recap, "just words");
  assert.match(box.textContent, /only be edited as text/);
  assert.equal(box.querySelector("textarea").value, "just words");
});
