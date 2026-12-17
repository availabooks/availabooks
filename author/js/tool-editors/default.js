// The standard editor for a tool's block: one input for each attribute the tool's registry entry lists (its `fields`),
// a box for what's inside the block, and the block's exact text under "Show the text". Every editor module
// (this one, or a tool's own named by its registry entry's `editor`) exports the same thing:
//   mount(container, { tool, text, onChange(text) }) -> { setText(text), destroy() }
// and calls onChange with the whole block's text whenever the author changes something.

import { createCodeEditor } from "../code-editor.js";
import { getField, parseBlock, setBody, setField, writeBlock } from "../tools.js";

// What a block's inside is written in, for the code editor's coloring.
const BODY_LANGUAGE = { spreadsheet: "json", "circuit-lab": "yaml", tutor: "yaml", conversation: "markdown" };

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

export function mount(container, { tool, text, onChange }) {
  let current = String(text);
  let block = parseBlock(current);
  const root = el("div", "tool-editor");
  container.replaceChildren(root);
  let raw = null;
  let body = null; // the code editor for what's inside the block
  const inputs = new Map();

  function change(nextBlock) {
    block = nextBlock;
    current = writeBlock(block);
    if (raw) raw.value = current;
    onChange(current);
  }

  function fieldRow(field) {
    const row = el("label", field.type === "boolean" ? "check tool-check" : "field");
    const id = `tool-field-${tool.id}-${field.name.replace(/\W/g, "")}`;
    let input;
    if (field.type === "choice") {
      input = el("select", "text-field");
      const none = el("option", null, field.required ? "Choose…" : "(not set)");
      none.value = "";
      input.append(none, ...(field.options || []).map((o) => Object.assign(el("option", null, o), { value: o })));
    } else if (field.type === "boolean") {
      input = el("input");
      input.type = "checkbox";
    } else {
      input = el("input", "text-field");
      input.type = field.type === "number" ? "number" : "text";
      if (field.type === "number") input.min = "0";
    }
    input.id = id;
    const value = getField(block, field.name);
    if (field.type === "boolean") input.checked = value === "true";
    else input.value = value;
    input.addEventListener(field.type === "text" || field.type === "number" ? "input" : "change", () => {
      change(setField(block, field, field.type === "boolean" ? input.checked : input.value));
    });
    inputs.set(field.name, input);
    const label = el("span", null, field.label + (field.required ? " *" : ""));
    if (field.type === "boolean") {
      row.append(input, label);
      if (!field.help) return row;
      const wrap = el("div", "field");
      wrap.append(row, el("span", "muted small field-help", field.help));
      return wrap;
    }
    row.append(label, input);
    if (field.help) row.append(el("span", "muted small field-help", field.help));
    return row;
  }

  function render() {
    body?.destroy();
    body = null;
    root.replaceChildren();
    if (!block) {
      root.append(el("p", "muted", "This block's text isn't in the usual shape, so it can only be edited as text."));
    } else {
      for (const field of tool.fields || []) root.append(fieldRow(field));
      const bodyRow = el("div", "field");
      bodyRow.append(el("span", null, "What's inside the block"));
      const holder = el("div");
      bodyRow.append(holder);
      body = createCodeEditor(holder, {
        value: block.body,
        language: BODY_LANGUAGE[tool.block?.name] || "markdown",
        label: "What's inside the block",
        onChange: (text) => change(setBody(block, text)),
      });
      root.append(bodyRow);
    }
    if (!block) {
      // Not in the usual shape: the text is all there is to edit.
      raw = el("textarea", "text-field mono");
      raw.rows = 8;
      raw.spellcheck = false;
      raw.value = current;
      raw.setAttribute("aria-label", "The block's text");
      raw.addEventListener("input", () => {
        current = raw.value;
        block = parseBlock(current);
        onChange(current);
      });
      root.append(raw);
    } else raw = null;
  }
  render();

  return {
    setText(next) {
      current = String(next);
      block = parseBlock(current);
      render();
    },
    destroy() {
      body?.destroy();
      root.remove();
    },
  };
}
