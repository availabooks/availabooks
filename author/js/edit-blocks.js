// Editing in the preview: which part of a chapter's markdown each part of the
// page came from. Pure functions, so tests run them in Node.
//
// A chapter is split into its top-level blocks: a paragraph, a heading, a
// whole list, a code block, a fenced div (a callout, a quiz, a tutor lesson)
// with everything inside it, a figure, a table. For a preview, each block gets
// a hidden comment before it, <!--ab-src:<path>:<n>-->, which the build passes
// through untouched, so on the page every block's element comes
// right after its comment. The editor in the page (preview-host/public/
// book-editor.js) finds them, and an edit comes back as block n of a file.
//
// A box of writing (learning objectives, a note, a callout) is a block, and so
// is each block inside it: block 0.1 is the second block in the box that's
// block 0. So the list in the objectives is edited like any list. Boxes whose
// insides are settings rather than writing (a tutor lesson, a circuit lab) or
// that the build rewrites stay whole.
//
// Putting an edit back finds the block's text in the chapter as it is on
// GitHub now, so an AI assistant's changes to other parts of the chapter
// meanwhile are kept. When the block itself changed, that's a conflict.

export const MARK = "ab-src";
const FENCE = /^(\s{0,3})(`{3,}|~{3,})/;
const DIV = /^:{3,}/;
const DIV_OPEN = /^:{3,}\s*(\{[^}]*\}|[A-Za-z][\w-]*)/;
const DIV_CLOSE = /^:{3,}\s*$/;
const BULLET = /^\s{0,3}[-*+]\s+\S/;
const ORDERED = /^\s{0,3}(\d+|#|[a-zA-Z])[.)]\s+\S/;
// Boxes that stay whole: YAML inside (build/markdown.js YAML_DIV_CLASSES), or rewritten by the build (build/html.js).
const WHOLE_BOXES = new Set(["tutor", "act", "circuit-lab", "ai-conversation", "abby-assignment", "source", "quiz", "knowledge-check"]);

/**
 * A chapter's top-level blocks.
 * @param {string} text - The chapter's markdown.
 * @returns {{ index: number, start: number, end: number, text: string }[]} start and end are line numbers
 *   (end is past the block's last line); text is the block's lines joined with \n.
 */
export function splitBlocks(text) {
  const lines = String(text).split(/\r\n|\n|\r/);
  return splitLines(lines, frontMatterEnd(lines), lines.length);
}

/**
 * A chapter's blocks, and the blocks inside its boxes of writing, in order. Each has an id: "3" for the fourth
 * block, "3.0" for the first block inside it.
 * @returns {{ id: string, start: number, end: number, text: string }[]}
 */
export function allBlocks(text) {
  const lines = String(text).split(/\r\n|\n|\r/);
  const out = [];
  const add = (blocks, prefix) => {
    for (const block of blocks) {
      const id = prefix + String(block.index);
      out.push({ ...block, id });
      if (isBoxOfWriting(lines, block)) add(splitLines(lines, block.start + 1, block.end - 1), `${id}.`);
    }
  };
  add(splitLines(lines, frontMatterEnd(lines), lines.length), "");
  return out;
}

/** Whether a block is a fenced div with writing inside: blocks inside it can be edited on their own. */
function isBoxOfWriting(lines, block) {
  const open = DIV_OPEN.exec(lines[block.start]);
  if (!open || block.end - block.start < 3 || !DIV_CLOSE.test(lines[block.end - 1])) return false;
  const classes = open[1].startsWith("{") ? [...open[1].matchAll(/\.([\w-]+)/g)].map((m) => m[1]) : [open[1]];
  return !classes.some((c) => WHOLE_BOXES.has(c));
}

/** The blocks in lines from (inclusive) to to (exclusive). */
function splitLines(all, from, to) {
  const lines = all.slice(0, to);
  const blocks = [];
  let i = from;

  while (i < lines.length) {
    if (!lines[i].trim()) {
      i++;
      continue;
    }
    const start = i;
    i = blockEnd(lines, i);
    // What follows a blank line can still belong to this block: a list's next item, an indented continuation
    // (a list item's next paragraph, a footnote's), a definition, or a table's caption.
    for (;;) {
      let j = i;
      while (j < lines.length && !lines[j].trim()) j++;
      if (j >= lines.length || j === i || !continues(lines[start], lines[j])) break;
      i = blockEnd(lines, j);
    }
    blocks.push({ index: blocks.length, id: String(blocks.length), start, end: i, text: lines.slice(start, i).join("\n") });
  }
  return blocks;
}

/** Where YAML front matter ends: the line after its closing ---, or 0 when there's none. */
function frontMatterEnd(lines) {
  if (lines[0]?.trim() !== "---") return 0;
  for (let i = 1; i < lines.length; i++) {
    if (/^(---|\.\.\.)\s*$/.test(lines[i])) return i + 1;
  }
  return 0;
}

/** The end of the run of lines starting at i: to the next blank line, or the end of a fence, div or comment. */
function blockEnd(lines, i) {
  const fence = FENCE.exec(lines[i]);
  if (fence) return fenceEnd(lines, i, fence[2]);
  if (DIV_OPEN.test(lines[i])) {
    let depth = 0;
    for (let j = i; j < lines.length; j++) {
      const inner = FENCE.exec(lines[j]);
      if (inner) {
        j = fenceEnd(lines, j, inner[2]) - 1;
        continue;
      }
      if (DIV_CLOSE.test(lines[j])) depth--;
      else if (DIV_OPEN.test(lines[j])) depth++;
      if (depth === 0) return j + 1;
    }
    return lines.length;
  }
  if (/^\s*<!--/.test(lines[i]) && !lines[i].includes("-->")) {
    for (let j = i + 1; j < lines.length; j++) if (lines[j].includes("-->")) return j + 1;
    return lines.length;
  }
  let j = i;
  while (j < lines.length && lines[j].trim()) {
    // A fence or a div starting straight after a line of text runs to its own end.
    if (j > i && (FENCE.test(lines[j]) || DIV.test(lines[j]))) return blockEnd(lines, j);
    j++;
  }
  return j;
}

function fenceEnd(lines, i, mark) {
  const close = new RegExp(`^\\s{0,3}${mark[0] === "`" ? "`" : "~"}{${mark.length},}\\s*$`);
  for (let j = i + 1; j < lines.length; j++) if (close.test(lines[j])) return j + 1;
  return lines.length;
}

/** Whether a line after a blank line still belongs to the block whose first line is first. */
function continues(first, line) {
  if (/^[ \t]/.test(line) && !FENCE.test(line)) return true;
  if (/^:\s/.test(line) || /^~\s/.test(line) || /^Table:\s/.test(line)) return true;
  if (BULLET.test(first) && BULLET.test(line)) return true;
  if (ORDERED.test(first) && ORDERED.test(line)) return true;
  return false;
}

/** The comment that marks block n of a file. */
export function markFor(path, n) {
  return `<!--${MARK}:${path}:${n}-->`;
}

/** Reads a mark's text (a comment's data): { path, id }, or null. */
export function readMark(data) {
  const m = new RegExp(`^${MARK}:(.+):(\\d+(?:\\.\\d+)*)$`).exec(String(data).trim());
  return m ? { path: m[1], id: m[2] } : null;
}

/**
 * A chapter's markdown with a mark before each block, for a preview.
 * @param {string} path - The chapter's path, such as chapters/03-joins.md.
 * @param {string} text
 */
export function markBlocks(path, text) {
  const newline = /\r\n/.test(text) ? "\r\n" : "\n";
  const lines = String(text).split(/\r\n|\n|\r/);
  const out = [];
  let at = 0;
  // Blocks inside a box start after the box does, so in order of their starts every mark goes in once.
  for (const block of allBlocks(text)) {
    out.push(...lines.slice(at, block.start), markFor(path, block.id), "");
    at = block.start;
  }
  out.push(...lines.slice(at));
  return out.join(newline);
}

/**
 * The chapter with one block's text replaced. The block is found by its text, as it was when the preview
 * was built: where it is now in latest (the nearest to where it was, if it's there more than once).
 * @param {string} latest - The chapter as it is on GitHub now.
 * @param {{ start: number, text: string }} block - The block as it was.
 * @param {string} replacement - Its new markdown; empty removes it.
 * @returns {{ text: string } | { conflict: true }}
 */
export function replaceBlock(latest, block, replacement) {
  const newline = /\r\n/.test(latest) ? "\r\n" : "\n";
  const lines = String(latest).split(/\r\n|\n|\r/);
  const want = block.text.split("\n");
  let found = -1;
  for (let i = 0; i + want.length <= lines.length; i++) {
    if (!want.every((line, k) => lines[i + k] === line)) continue;
    // It must be a whole block: a blank line, a box's ::: line (or the file's edge) on both sides.
    if (i > 0 && lines[i - 1].trim() && !isMark(lines[i - 1]) && !DIV.test(lines[i - 1])) continue;
    if (i + want.length < lines.length && lines[i + want.length].trim() && !DIV.test(lines[i + want.length])) continue;
    if (found < 0 || Math.abs(i - block.start) < Math.abs(found - block.start)) found = i;
  }
  if (found < 0) return { conflict: true };
  const next = replacement.replace(/\r\n/g, "\n").replace(/^\n+|\s+$/g, "");
  const before = lines.slice(0, found);
  let after = lines.slice(found + want.length);
  if (!next) {
    // Removing it takes one of the blank lines around it with it.
    if (after.length && !after[0].trim()) after = after.slice(1);
    else if (before.length && !before.at(-1).trim()) before.pop();
    return { text: [...before, ...after].join(newline) };
  }
  return { text: [...before, ...next.split("\n"), ...after].join(newline) };
}

/**
 * Adds a new block after a block (found as replaceBlock finds it). A block with top set stands for the chapter's
 * title: the new block goes before the chapter's first block.
 */
export function insertAfter(latest, block, addition) {
  const extra = addition.replace(/\r\n/g, "\n").replace(/^\n+|\s+$/g, "");
  if (!extra) return { text: latest };
  if (block.top) {
    const first = splitBlocks(latest)[0];
    if (first) return insertBefore(latest, first, extra);
    const newline = /\r\n/.test(latest) ? "\r\n" : "\n";
    return { text: `${String(latest).replace(/\s*$/, "")}${newline}${newline}${extra.replace(/\n/g, newline)}${newline}` };
  }
  return replaceBlock(latest, block, `${block.text}\n\n${extra}`);
}

/**
 * The chapter with modules named in its front matter's `_$_import` line (`_$_import: a, b`), which turns a tool on for the
 * chapter: ones already there stay, missing ones are added, and a chapter with no front matter (or no such line) gets it.
 * @param {string} latest
 * @param {string[]} modules
 */
export function withImports(latest, modules) {
  const wanted = modules.filter(Boolean);
  if (!wanted.length) return { text: latest };
  const newline = /\r\n/.test(latest) ? "\r\n" : "\n";
  const lines = String(latest).split(/\r\n|\n|\r/);
  const end = frontMatterEnd(lines);
  if (end) {
    const at = lines.findIndex((line, i) => i > 0 && i < end - 1 && /^_\$_import\s*:/.test(line));
    if (at >= 0) {
      const have = lines[at].replace(/^_\$_import\s*:\s*/, "").split(",").map((x) => x.trim()).filter(Boolean);
      const missing = wanted.filter((m) => !have.includes(m));
      if (!missing.length) return { text: latest };
      lines[at] = `_$_import: ${[...have, ...missing].join(", ")}`;
    } else lines.splice(end - 1, 0, `_$_import: ${wanted.join(", ")}`);
    return { text: lines.join(newline) };
  }
  return { text: `---${newline}_$_import: ${wanted.join(", ")}${newline}---${newline}${newline}${String(latest).replace(/^\s*\n/, "")}` };
}

function isMark(line) {
  return line.trim().startsWith(`<!--${MARK}:`);
}

// ----- Figures ---------------------------------------------------------------------------------------

/**
 * A block that's one figure, ![caption](src "title"){attrs}: its parts, or null when it's anything else.
 * @returns {{ caption: string, src: string, title: string, attrs: string } | null}
 */
export function parseFigure(text) {
  const line = String(text).trim();
  if (!line.startsWith("![") || line.includes("\n")) return null;
  let depth = 0;
  let close = -1;
  for (let i = 1; i < line.length; i++) {
    if (line[i] === "\\") {
      i++;
      continue;
    }
    if (line[i] === "[") depth++;
    else if (line[i] === "]" && --depth === 0) {
      close = i;
      break;
    }
  }
  if (close < 0) return null;
  const rest = /^\(\s*(<[^>]*>|[^\s)]+)(\s+"[^"]*")?\s*\)(\{[^}]*\})?$/.exec(line.slice(close + 1));
  if (!rest) return null;
  return { caption: line.slice(2, close), src: rest[1], title: rest[2] || "", attrs: rest[3] || "" };
}

/** A figure's markdown with a new caption or picture. */
export function withFigure(text, { caption, src }) {
  const figure = parseFigure(text);
  if (!figure) throw new Error("That isn't a figure.");
  const c = (caption ?? figure.caption).replace(/\s*\n\s*/g, " ").trim();
  return `![${c}](${src ?? figure.src}${figure.title})${figure.attrs}`;
}

// ----- Checking an edit can go back as markdown --------------------------------------------------------

/** HTML as compared for "does this round-trip": tags and text, without whitespace differences. */
export function comparableHtml(html) {
  return String(html)
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/\s+/g, " ")
    .replace(/>\s+</g, "><")
    .replace(/\s+(?=<\/)/g, "")
    .trim();
}

// ----- Pieces of a paragraph that can't be typed into ---------------------------------------------------
// A footnote's number and a link the build wrote (to a chapter, or to a figure by its number) show
// differently from how they're written. In an edit they're kept whole: the editor sends each as
// ⟦ab:n⟧, and n is put back as the source had it.

const ATOM = /\[\^[^\]\s]+\](?!:)|\[(?:[^\]\\]|\\.)*\]\([^)\s]*\)\{[^}]*\.(?:book-link|figure-link)\b[^}]*\}|\[-?@(?:fig|tbl|sec|eq):[\w:.-]+\]|(?<![\w@])-?@(?:fig|tbl|sec|eq):[\w:.-]*\w/g;
export const ATOM_SELECTOR = "a.footnote-ref, a.book-link, a.figure-link";
const ATOM_TOKEN = /⟦ab:(\d+)⟧/g;

/** The source of each such piece in a block, in order. */
export function atomSources(text) {
  return String(text).match(ATOM) || [];
}

/** Markdown with the editor's ⟦ab:n⟧ put back as the source had them; null when they don't line up. */
export function restoreAtoms(markdown, atoms) {
  const found = [...String(markdown).matchAll(ATOM_TOKEN)].map((m) => Number(m[1]));
  if (found.some((n) => n >= atoms.length) || new Set(found).size !== found.length) return null;
  return String(markdown).replace(ATOM_TOKEN, (_, n) => atoms[Number(n)]);
}

// ----- Moving and adding blocks ------------------------------------------------------------------------

/** Finds a block in latest as replaceBlock does: its first line, or -1. */
function findBlock(lines, block) {
  const want = block.text.split("\n");
  let found = -1;
  for (let i = 0; i + want.length <= lines.length; i++) {
    if (!want.every((line, k) => lines[i + k] === line)) continue;
    if (i > 0 && lines[i - 1].trim() && !isMark(lines[i - 1]) && !DIV.test(lines[i - 1])) continue;
    if (i + want.length < lines.length && lines[i + want.length].trim() && !DIV.test(lines[i + want.length])) continue;
    if (found < 0 || Math.abs(i - block.start) < Math.abs(found - block.start)) found = i;
  }
  return found;
}

/** Adds a new block before a block (found as replaceBlock finds it). */
export function insertBefore(latest, block, addition) {
  const extra = addition.replace(/\r\n/g, "\n").replace(/^\n+|\s+$/g, "");
  if (!extra) return { text: latest };
  return replaceBlock(latest, block, `${extra}\n\n${block.text}`);
}

/**
 * Moves blocks to just after (or before) another, in one change: all are found in the chapter as it is now, and
 * keep their order.
 * @param {string} latest
 * @param {{ start: number, text: string }[]} blocks - The blocks to move, in the order they go.
 * @param {{ start: number, text: string }} anchor - The block they go next to.
 * @param {"after" | "before"} where
 * @returns {{ text: string } | { conflict: true }}
 */
export function moveBlocks(latest, blocks, anchor, where = "after") {
  const lines = String(latest).split(/\r\n|\n|\r/);
  if (!blocks.length || findBlock(lines, anchor) < 0 || blocks.some((b) => findBlock(lines, b) < 0)) return { conflict: true };
  const out = removeBlocks(latest, blocks);
  if (out.conflict) return out;
  // Where the anchor is, once they're out: its start moves up by what was above it.
  const shift = blocks.reduce((n, b) => n + (findBlock(lines, b) < findBlock(lines, anchor) ? b.text.split("\n").length + 1 : 0), 0);
  const moved = { ...anchor, start: Math.max(0, anchor.start - shift) };
  const text = blocks.map((b) => b.text).join("\n\n");
  return where === "before" ? insertBefore(out.text, moved, text) : insertAfter(out.text, moved, text);
}

/** moveBlocks for one block. */
export function moveBlock(latest, block, anchor, where = "after") {
  return moveBlocks(latest, [block], anchor, where);
}

/** The chapter without these blocks (all found as it is now): bottom-up, so each one's place holds. */
export function removeBlocks(latest, blocks) {
  let text = latest;
  for (const block of [...blocks].sort((a, b) => b.start - a.start)) {
    const out = replaceBlock(text, block, "");
    if (out.conflict) return out;
    text = out.text;
  }
  return { text };
}

/**
 * A change that took a file's text from `from` to `to`, made again on the file as it is now: the part that
 * differs, found by the text around it. The file may have changed elsewhere (an AI's edits); if it changed
 * there, or the part isn't found just once, it's a conflict.
 * @returns {{ text: string } | { conflict: true }}
 */
export function retarget(latest, from, to) {
  if (latest === from) return { text: to };
  let p = 0;
  while (p < from.length && p < to.length && from[p] === to[p]) p++;
  let q = 0;
  while (q < from.length - p && q < to.length - p && from[from.length - 1 - q] === to[to.length - 1 - q]) q++;
  const was = from.slice(p, from.length - q);
  const now = to.slice(p, to.length - q);
  const around = 160;
  const before = from.slice(Math.max(0, p - around), p);
  const after = from.slice(from.length - q, from.length - q + around);
  const needle = before + was + after;
  if (!needle) return { conflict: true };
  const at = latest.indexOf(needle);
  if (at < 0 || latest.indexOf(needle, at + 1) >= 0) return { conflict: true };
  const start = at + before.length;
  return { text: latest.slice(0, start) + now + latest.slice(start + was.length) };
}

const ITEM = /^(\s*)([-*+]|\d+[.)])(\s+)/;

/**
 * A list's markdown with a picture (or any block) inside one of its items: after the item's own lines, indented to
 * its words, so it stays in that item and the numbering carries on. Blank lines around it make the list a loose
 * one (a little more space between items), which a picture inside an item needs.
 * @param {string} list - The list block's markdown.
 * @param {number} index - Which of the list's own items (0 first), not counting items of lists inside it.
 * @returns {string | null} null when the list doesn't have that item.
 */
export function withBlockInItem(list, index, addition) {
  const lines = String(list).split("\n");
  const first = ITEM.exec(lines[0]);
  if (!first) return null;
  const base = first[1].length;
  const starts = [];
  lines.forEach((line, i) => {
    const m = ITEM.exec(line);
    if (m && m[1].length === base) starts.push(i);
  });
  if (index < 0 || index >= starts.length) return null;
  const m = ITEM.exec(lines[starts[index]]);
  const pad = " ".repeat(m[1].length + m[2].length + m[3].length);
  let end = index + 1 < starts.length ? starts[index + 1] : lines.length;
  while (end > starts[index] + 1 && !lines[end - 1].trim()) end--;
  const inserted = String(addition).trim().split("\n").map((line) => (line ? pad + line : line));
  const after = lines.slice(end);
  while (after.length && !after[0].trim()) after.shift();
  return [...lines.slice(0, end), "", ...inserted, ...(after.length ? ["", ...after] : [])].join("\n");
}

/** Which of a list's own items an item is, counting from 0 (the page gives it; this checks it's there). */
export function itemCount(list) {
  const lines = String(list).split("\n");
  const first = ITEM.exec(lines[0]);
  if (!first) return 0;
  return lines.filter((line) => ITEM.exec(line)?.[1].length === first[1].length).length;
}

/** The kinds of callout box the page's styles know (`::: {.note}` around a blockquote). */
export const CALLOUT_KINDS = ["note", "tip", "caution", "term", "review"];

/**
 * A callout box's markdown with another kind, changing only its first line.
 * @param {string} text - The box, from its ::: line to its closing one.
 * @returns {string | null} null when it isn't a callout box.
 */
export function withCalloutKind(text, kind) {
  if (!CALLOUT_KINDS.includes(kind)) return null;
  const lines = String(text).split("\n");
  const kinds = CALLOUT_KINDS.join("|");
  const braces = new RegExp(`^(\\s*:{3,}\\s*\\{[^}]*?\\.)(${kinds})(?=[\\s}])`);
  const bare = new RegExp(`^(\\s*:{3,}\\s+)(${kinds})(\\s*)$`);
  if (braces.test(lines[0])) lines[0] = lines[0].replace(braces, `$1${kind}`);
  else if (bare.test(lines[0])) lines[0] = lines[0].replace(bare, `$1${kind}$3`);
  else return null;
  return lines.join("\n");
}
