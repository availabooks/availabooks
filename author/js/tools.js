// The Tools tab's logic: the registry of components an author can put in a chapter (runtime/components.json, bundled
// as gen/components.json), reading and writing one block's text (a fenced code block or a Pandoc div), and the
// one-chapter book that previews a block. Plain functions, so they run the same in the browser and in Node tests.

/**
 * @typedef {{ name: string, label: string, type: "text" | "number" | "boolean" | "choice", help?: string,
 *   options?: string[], required?: boolean }} ToolField
 * @typedef {{ id: string, status: string, title: string, summary: string, whenToUse?: string, example?: string,
 *   usage?: string, import?: string | null, demoImports?: string[], demoBefore?: string,
 *   block?: { kind: "fence" | "div", name: string }, fields?: ToolField[], editor?: string,
 *   requires?: string[], notes?: string[], attributes?: Record<string, string> }} Tool
 */

/** The tools the gallery shows: the public ones, in the registry's order. */
export function publicTools(registry) {
  return (registry?.components || []).filter((c) => c.status === "public");
}

// ----- One block's text ------------------------------------------------------------------------

/**
 * Splits an attribute list's inside, `.code #id key="a b" flag`, into tokens: { raw, kind, key, value }.
 * kind: "class" (.x), "id" (#x), "attr" (key=value, or a bare key with value null).
 */
export function parseAttributes(text) {
  const tokens = [];
  const re = /\s*(?:(\.[^\s="]+)|(#[^\s="]+)|([^\s="]+)=(?:"((?:[^"\\]|\\.)*)"|'([^']*)'|(\S+))|([^\s="]+))/gy;
  let m;
  while ((m = re.exec(text)) && m[0].trim()) {
    if (m[1]) tokens.push({ kind: "class", key: m[1], value: null });
    else if (m[2]) tokens.push({ kind: "id", key: "#id", value: m[2].slice(1) });
    else if (m[3]) tokens.push({ kind: "attr", key: m[3], value: m[4] != null ? m[4].replace(/\\(.)/g, "$1") : (m[5] ?? m[6]) });
    else tokens.push({ kind: "attr", key: m[7], value: null });
  }
  return tokens;
}

function writeToken(t) {
  if (t.kind === "class") return t.key;
  if (t.kind === "id") return `#${t.value}`;
  if (t.value == null) return t.key;
  return `${t.key}="${String(t.value).replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

/**
 * Reads a block: ```info {attrs} ... ``` or ::: {attrs} ... :::.
 * @returns {{ kind: "fence" | "div", fence: string, word: string, tokens: object[], body: string } | null}
 */
export function parseBlock(text) {
  const lines = String(text).replace(/\r\n?/g, "\n").replace(/\n+$/, "").split("\n");
  const open = /^(`{3,}|:{3,})[ \t]*([^\s{`]*)[ \t]*(?:\{(.*)\})?[ \t]*$/.exec(lines[0] || "");
  if (!open) return null;
  const fence = open[1];
  const kind = fence[0] === "`" ? "fence" : "div";
  const last = lines.length > 1 && lines[lines.length - 1].trim() === fence ? lines.length - 1 : lines.length;
  let word = open[2] || "";
  let attrs = open[3] ?? "";
  if (kind === "div" && word) {
    // ::: name  is the same as  ::: {.name}
    attrs = `.${word} ${attrs}`;
    word = "";
  }
  return { kind, fence, word, tokens: parseAttributes(attrs), body: lines.slice(1, last).join("\n") };
}

/** The text of a parsed block. */
export function writeBlock(block) {
  const attrs = block.tokens.map(writeToken).join(" ");
  const gap = block.kind === "div" || block.word ? " " : "";
  const head = `${block.fence}${block.word}${attrs ? `${gap}{${attrs}}` : ""}`;
  const closed = [block.fence];
  return [head, ...(block.body === "" ? [] : block.body.split("\n")), ...closed].join("\n") + "\n";
}

/** A field's current value in a block: "" when it isn't set (a boolean is "true" or ""). */
export function getField(block, name) {
  const t = block.tokens.find((token) => token.key === name && token.kind !== "class");
  return t ? (t.value ?? "") : "";
}

/** The block with one field set; an empty value takes the attribute out. */
export function setField(block, field, value) {
  const name = field.name;
  const tokens = block.tokens.filter((t) => !(t.key === name && t.kind !== "class"));
  const text = field.type === "boolean" ? (value === true || value === "true" ? "true" : "") : String(value ?? "").trim();
  if (text) {
    const token = name === "#id" ? { kind: "id", key: "#id", value: text.replace(/^#/, "").replace(/\s+/g, "-") } : { kind: "attr", key: name, value: text };
    const at = block.tokens.findIndex((t) => t.key === name && t.kind !== "class");
    if (at >= 0) tokens.splice(Math.min(at, tokens.length), 0, token);
    else tokens.push(token);
  }
  return { ...block, tokens };
}

/**
 * The tool a block's text is one of (a quiz, a circuit lab...), judged by how it opens: its info word or class for a fenced
 * code block, its class for a div. Null for anything else, such as a callout or an ordinary code block.
 * @param {Tool[]} tools
 */
export function toolForBlock(tools, text) {
  const block = parseBlock(text);
  if (!block) return null;
  const names = new Set(block.tokens.filter((t) => t.kind === "class").map((t) => t.key.slice(1)));
  if (block.kind === "fence" && block.word) names.add(block.word);
  return tools.find((tool) => tool.block?.kind === block.kind && names.has(tool.block.name)) || null;
}

/** The block with a new body. */
export function setBody(block, body) {
  return { ...block, body: String(body).replace(/\r\n?/g, "\n").replace(/\n+$/, "") };
}

// ----- Previewing a block ----------------------------------------------------------------------

/** Every module a tool's demo chapter imports: its own, then what it needs. */
export function demoModules(tool) {
  const list = tool.demoImports?.length ? tool.demoImports : tool.import ? [tool.import] : [];
  return [...new Set(list)];
}

/** What a chapter's `_$_import` line needs for a tool: nothing for a tool the build turns on itself (tutor). */
export function importModules(tool) {
  return tool.import == null ? [] : demoModules(tool);
}

/** One chapter that shows a block: the front matter that turns the tool on, then the block. */
export function demoChapter(tool, blockText) {
  const modules = demoModules(tool);
  const front = modules.length ? `---\n_$_import: ${modules.join(", ")}\n---\n\n` : "";
  const before = tool.demoBefore ? `${tool.demoBefore.trim()}\n\n` : "";
  return `${front}## ${tool.title}\n\n${before}${String(blockText).trim()}\n`;
}

/** A one-chapter book's files, in the shape the build worker reads (a BookSource). */
export function demoBook(tool, blockText) {
  const config = {
    availabooksVersion: 1,
    title: `${tool.title} demo`,
    authors: ["Author Tools"],
    appSlug: "tool-demo",
    versions: { default: { chapters: [{ id: "demo", title: tool.title, filename: "1.html" }] } },
  };
  return {
    repo: "availabooks/tool-demo",
    branch: "demo",
    commitSha: "0000000",
    savedAt: null,
    texts: { "config.json": JSON.stringify(config, null, 2), "chapters/01-demo.md": demoChapter(tool, blockText) },
    images: {},
    files: {},
  };
}

/** Plain-words problems with a block that would make the demo useless: [] when it looks fine. */
export function blockProblems(tool, blockText) {
  const block = parseBlock(blockText);
  if (!block) return ["This doesn't start like a block yet (it should begin with ``` or :::)."];
  const out = [];
  for (const field of tool.fields || []) {
    if (field.required && !getField(block, field.name)) out.push(`Fill in "${field.label}".`);
  }
  return out;
}

// ----- Editors ---------------------------------------------------------------------------------

/**
 * The module that edits a tool's blocks: the tool's own (its registry entry's `editor`, a file in
 * tool-editors/) when it has one that loads, else the default. Every editor exports
 *   mount(container, { tool, text, onChange(text) }) -> { setText(text), destroy() }
 * @param {Tool} tool
 * @param {(name: string) => Promise<any>} importer - Loads tool-editors/<name>; import() in the browser.
 */
export async function loadEditor(tool, importer) {
  if (tool.editor) {
    try {
      const own = await importer(tool.editor);
      if (typeof own?.mount === "function") return own;
    } catch (err) {
      console.warn(`The ${tool.id} editor didn't load, using the standard one:`, err);
    }
  }
  return importer("default.js");
}
