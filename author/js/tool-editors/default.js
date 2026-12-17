// The standard editor for a tool's block: one input for each attribute the tool's registry entry lists (its `fields`),
// a box for what's inside the block, and the block's exact text under "Show the text". Every editor module
// (this one, or a tool's own named by its registry entry's `editor`) exports the same thing:
//   mount(container, { tool, text, onChange(text) }) -> { setText(text), destroy() }
// and calls onChange with the whole block's text whenever the author changes something.

import { getField, parseBlock, setBody, setField, writeBlock } from "../tools.js";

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
  let body = null;
  const inputs = new Map();

  function change(nextBlock) {
    block = nextBlock;
    current = writeBlock(block);
    if (raw) raw.value = current;
    onChange(current);
  }

  function fieldRow(field) {
    const row = el("label", "tool-field");
    const id = `tool-field-${tool.id}-${field.name.replace(/\W/g, "")}`;
    let input;
    if (field.type === "choice") {
      input = el("select");
      const none = el("option", null, field.required ? "Choose…" : "(not set)");
      none.value = "";
      input.append(none, ...(field.options || []).map((o) => Object.assign(el("option", null, o), { value: o })));
    } else if (field.type === "boolean") {
      input = el("input");
      input.type = "checkbox";
    } else {
      input = el("input");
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
    const label = el("span", "tool-field-label", field.label + (field.required ? " *" : ""));
    if (field.type === "boolean") row.append(input, label);
    else row.append(label, input);
    if (field.help) row.append(el("span", "muted small", field.help));
    return row;
  }

  function render() {
    root.replaceChildren();
    if (!block) {
      root.append(el("p", "muted", "This block's text isn't in the usual shape, so it can only be edited as text."));
    } else {
      for (const field of tool.fields || []) root.append(fieldRow(field));
      const bodyRow = el("label", "tool-field");
      bodyRow.append(el("span", "tool-field-label", "What's inside the block"));
      body = el("textarea", "tool-body");
      body.rows = Math.min(16, Math.max(4, block.body.split("\n").length + 1));
      body.spellcheck = false;
      body.value = block.body;
      body.addEventListener("input", () => change(setBody(block, body.value)));
      bodyRow.append(body);
      root.append(bodyRow);
    }
    const details = el("details", "tool-raw");
    details.append(el("summary", null, "Show the text"));
    raw = el("textarea", "tool-body");
    raw.rows = 8;
    raw.spellcheck = false;
    raw.value = current;
    raw.setAttribute("aria-label", "The block's text");
    raw.addEventListener("input", () => {
      current = raw.value;
      block = parseBlock(current);
      onChange(current);
    });
    details.append(raw);
    root.append(details);
  }
  render();

  return {
    setText(next) {
      current = String(next);
      block = parseBlock(current);
      render();
    },
    destroy() {
      root.remove();
    },
  };
}
