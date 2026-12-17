// Markdown to HTML with remark, made to give the same HTML pandoc gives for
// the markdown Availabooks books use (docs/remark-plan.md). Above all, every
// block's text must come out the same, because narration clip ids and reader
// note anchors are hashes of it (html.js's paragraphHashId).
//
// createRemarkPandoc() returns an object shaped like the pandoc instance
// (convert(options, stdin) → { stdout }), so the build can take either.
//
// How a chapter is converted:
//   1. Front matter is blanked out, keeping line numbers.
//   2. Lines are adjusted where CommonMark and pandoc's markdown disagree:
//      lettered list markers become `1.`, `\(…\)` and `\[…\]` become `$…$` and
//      `$$…$$`. Every line keeps its number.
//   3. Fenced divs (`::: {.note}` … `:::`) are found line by line, and the text
//      between their fences is parsed with remark (GFM, math, definition
//      lists). Each node keeps its position in the chapter's source.
//   4. The syntax tree is changed to pandoc's meaning: blocks that can't
//      interrupt a paragraph in pandoc, attributes `{…}`, spans, sub- and
//      superscripts, figures and figure references, table captions,
//      lettered lists, GitHub alerts, section numbers and ids.
//   5. It becomes HTML the way pandoc writes it (footnotes, highlighted code,
//      tables, math as MathML).

import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import { remarkDefinitionList, defListHastHandlers } from "remark-definition-list";
import { toHast } from "mdast-util-to-hast";
import { toHtml } from "hast-util-to-html";
import { createLowlight } from "lowlight";
import sql from "highlight.js/lib/languages/sql";
import vbnet from "highlight.js/lib/languages/vbnet";
import javascript from "highlight.js/lib/languages/javascript";
import python from "highlight.js/lib/languages/python";
import xml from "highlight.js/lib/languages/xml";
import css from "highlight.js/lib/languages/css";
import json from "highlight.js/lib/languages/json";
import bash from "highlight.js/lib/languages/bash";
import typescript from "highlight.js/lib/languages/typescript";
import yaml from "highlight.js/lib/languages/yaml";
import ini from "highlight.js/lib/languages/ini";
import powershell from "highlight.js/lib/languages/powershell";
import diff from "highlight.js/lib/languages/diff";
import markdown from "highlight.js/lib/languages/markdown";
import java from "highlight.js/lib/languages/java";
import c from "highlight.js/lib/languages/c";
import cpp from "highlight.js/lib/languages/cpp";
import temml from "temml";
import { readAttributes, divAttributes, hastProperties } from "./attributes.js";

const parser = unified().use(remarkParse).use(remarkGfm, { singleTilde: false }).use(remarkMath, { singleDollarTextMath: false }).use(remarkDefinitionList);

const lowlight = createLowlight({ sql, vbnet, javascript, python, xml, css, json, bash, typescript, yaml, ini, powershell, diff, markdown, java, c, cpp });
// Language name in markdown → [highlight.js name, the name pandoc puts on <code>].
const LANGUAGES = {
  sql: ["sql", "sql"],
  vb: ["vbnet", "monobasic"],
  vbnet: ["vbnet", "vbnet"],
  js: ["javascript", "javascript"],
  javascript: ["javascript", "javascript"],
  python: ["python", "python"],
  py: ["python", "python"],
  html: ["xml", "html"],
  xml: ["xml", "xml"],
  css: ["css", "css"],
  json: ["json", "json"],
  bash: ["bash", "bash"],
  sh: ["bash", "bash"],
  typescript: ["typescript", "typescript"],
  ts: ["typescript", "typescript"],
  yaml: ["yaml", "yaml"],
  yml: ["yaml", "yaml"],
  toml: ["ini", "toml"],
  ini: ["ini", "ini"],
  powershell: ["powershell", "powershell"],
  diff: ["diff", "diff"],
  markdown: ["markdown", "markdown"],
  md: ["markdown", "markdown"],
  java: ["java", "java"],
  c: ["c", "c"],
  cpp: ["cpp", "cpp"],
  // Highlighted by pandoc, with no grammar here: the same markup, no token colours.
  csv: [null, "csv"],
};
// highlight.js token classes → pandoc's (skylighting) classes, which the book CSS styles.
const TOKEN_CLASSES = {
  keyword: "kw", built_in: "bu", type: "dt", literal: "cn", number: "dv", string: "st", comment: "co",
  title: "fu", "title.function": "fu", function: "fu", operator: "op", meta: "pp", attr: "at", attribute: "at",
  variable: "va", params: "va", regexp: "ss", symbol: "ss", tag: "kw", name: "kw", "selector-tag": "kw",
  property: "at", punctuation: "op", subst: "va", doctag: "do",
};

const INLINE_HTML = /^<(img|a|span|b|i|em|strong|code|kbd|sub|sup|br|small|abbr|mark|q|s|u|input|label|time|var|cite)[\s/>]/i;
const BOX_FOR_ALERT = { NOTE: "note", TIP: "tip", IMPORTANT: "note", WARNING: "caution", CAUTION: "caution" };

/** An object that converts the way the build's pandoc instance does. */
export function createRemarkPandoc() {
  const cache = new Map();
  return {
    convert(options, stdin) {
      if (options.from && !String(options.from).startsWith("markdown")) throw new Error(`remark converter reads markdown only, not ${options.from}`);
      const chapterNumber = options["number-sections"] ? options["number-offset"]?.[0] : undefined;
      const key = `${chapterNumber}\u0000${stdin}`;
      if (cache.has(key)) return cache.get(key);
      const result = { stdout: markdownToHtml(stdin, { chapterNumber }), stderr: "", warnings: [] };
      cache.set(key, result);
      if (cache.size > 400) cache.delete(cache.keys().next().value);
      return result;
    },
  };
}

/**
 * Converts one chapter.
 * @param {string} markdown
 * @param {{ chapterNumber?: number }} [options] - Sections are numbered from it, as pandoc's --number-offset does.
 */
export function markdownToHtml(markdown, { chapterNumber } = {}) {
  const tree = markdownToTree(markdown);
  return treeToHtml(tree, { chapterNumber });
}

// ---------------------------------------------------------------- parsing

/** The chapter's syntax tree, with pandoc's meaning. Exported for the preview's editing. */
export function markdownToTree(markdown) {
  const source = blankFrontMatter(markdown.replace(/\r\n?/g, "\n"));
  const lines = source.split("\n");
  const doc = { lines, letterLists: new Map(), definitions: definitionStubs(lines) };
  const children = parseLines(doc, lines, 0, lines.length);
  const root = { type: "root", children, position: { start: { line: 1, column: 1 }, end: { line: lines.length, column: 1 } } };
  pandocMeaning(root, doc);
  return root;
}

function blankFrontMatter(text) {
  const m = /^---[ \t]*\n(?![ \t]*\n)([\s\S]*?)\n(?:---|\.\.\.)[ \t]*(?:\n|$)/.exec(text);
  if (!m) return text;
  return m[0].replace(/[^\n]/g, "") + text.slice(m[0].length);
}

/**
 * Link and footnote definitions of the whole chapter, as lines to parse after each
 * piece, so a reference inside a div finds a definition outside it (and the
 * other way round). The stub nodes are dropped after parsing.
 */
function definitionStubs(lines) {
  const stubs = [];
  for (const line of lines) {
    const foot = /^ {0,3}\[\^([^\]\s]+)\]:/.exec(line);
    if (foot) stubs.push(`[^${foot[1]}]: x`);
    const link = /^ {0,3}\[((?:[^\]\\]|\\.)+)\]:\s*(\S+)/.exec(line);
    if (link && link[1][0] !== "^") stubs.push(`[${link[1]}]: ${link[2]}`);
  }
  return stubs.join("\n\n");
}

const FENCE = /^ {0,3}(`{3,}|~{3,})/;
// Stands for `\$` (two characters, so columns don't move) until the math is found.
const ESCAPED_DOLLAR = "\uE000\uE001";
const TEX = /\\[a-zA-Z]|[\^_=]/;
const DIV_FENCE = /^ {0,3}(:{3,})(.*)$/;

/** Changes to a line so CommonMark reads it as pandoc does; the line keeps its number. */
function adjustLines(doc, lines, from) {
  const out = [];
  let fence = null;
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i];
    const f = FENCE.exec(line);
    if (fence) {
      if (f && f[1][0] === fence[0] && f[1].length >= fence.length && /^\s*$/.test(line.slice(f[0].length))) fence = null;
      out.push(line);
      continue;
    }
    if (f) {
      fence = f[1];
      out.push(line);
      continue;
    }
    // Lettered list items: "a. ", "a) ", "(a) ", and "A.  " (pandoc wants two spaces after a capital and a period).
    const letter = /^( *)(\(([a-zA-Z])\)|([a-z])[.)]|([A-Z])\)|([A-Z])\.(?= ))( +)/.exec(line);
    if (letter && (letter[3] || letter[4] || letter[5] || (letter[6] && letter[7].length >= 2))) {
      const ch = letter[3] || letter[4] || letter[5] || letter[6];
      const marker = letter[2].endsWith(".") ? "1." : "1)";
      const pad = letter[2].length - 2;
      line = `${letter[1]}${marker}${" ".repeat(pad)}${letter[7]}${line.slice(letter[0].length)}`;
      doc.letterLists.set(from + i + 1, ch === ch.toLowerCase() ? "a" : "A");
    }
    // An escaped dollar is never math; it's kept apart until the math is found.
    line = line.replace(/\\\$/g, ESCAPED_DOLLAR);
    // \( … \) and \[ … \] math (AI assistants write these).
    // Books also write \[ and \] for a literal bracket ("Bob \[also\] informed me"), so only
    // TeX-looking contents (a \command, ^, _ or =) are taken for math.
    line = line
      .replace(/\\\((.+?)\\\)/g, (all, tex) => (TEX.test(tex) ? `$${tex}$` : all))
      .replace(/\\\[(.*?)\\\]/g, (all, tex) => (TEX.test(tex) ? `$$${tex}$$` : all));
    if (/^\s*\\\[\s*$/.test(line) || /^\s*\\\]\s*$/.test(line)) line = line.replace(/\\[[\]]/, "$$$$");
    out.push(line);
  }
  return out;
}

/**
 * Parses lines [start, end) of the chapter: fenced divs here, remark between them.
 * Returns mdast block nodes with positions in the chapter.
 */
function parseLines(doc, lines, start, end) {
  const nodes = [];
  let runStart = start;
  let fence = null;
  const flush = (upTo) => {
    if (upTo > runStart) nodes.push(...parseRun(doc, lines.slice(runStart, upTo), runStart));
  };
  for (let i = start; i < end; i++) {
    const line = lines[i];
    const f = FENCE.exec(line);
    if (fence) {
      if (f && f[1][0] === fence[0] && f[1].length >= fence.length && /^\s*$/.test(line.slice(f[0].length))) fence = null;
      continue;
    }
    if (f) {
      fence = f[1];
      continue;
    }
    const d = DIV_FENCE.exec(line);
    if (!d) continue;
    const attributes = divAttributes(d[2]);
    if (!attributes) continue;
    // Pandoc wants a blank line (or the start, or another fence) before a div.
    const close = closingFence(lines, i + 1, end);
    if (close < 0) continue;
    flush(i);
    nodes.push({
      type: "fencedDiv",
      attributes,
      children: parseLines(doc, lines, i + 1, close),
      position: { start: { line: i + 1, column: 1 }, end: { line: close + 1, column: lines[close].length + 1 } },
    });
    i = close;
    runStart = close + 1;
  }
  flush(end);
  return nodes;
}

/** The line of the `:::` that closes a div opened just before `from`, or -1. */
function closingFence(lines, from, end) {
  let depth = 1;
  let fence = null;
  for (let i = from; i < end; i++) {
    const line = lines[i];
    const f = FENCE.exec(line);
    if (fence) {
      if (f && f[1][0] === fence[0] && f[1].length >= fence.length && /^\s*$/.test(line.slice(f[0].length))) fence = null;
      continue;
    }
    if (f) {
      fence = f[1];
      continue;
    }
    const d = DIV_FENCE.exec(line);
    if (!d) continue;
    if (/^\s*$/.test(d[2])) {
      depth -= 1;
      if (depth === 0) return i;
    } else if (divAttributes(d[2])) depth += 1;
  }
  return -1;
}

/** Parses lines with remark; positions are moved to the chapter's lines. */
function parseRun(doc, runLines, offset) {
  const adjusted = adjustLines(doc, runLines, offset);
  const text = adjusted.join("\n");
  const tree = parser.parse(doc.definitions ? `${text}\n\n${doc.definitions}` : text);
  const lastLine = runLines.length;
  const kept = tree.children.filter((node) => node.position.start.line <= lastLine);
  for (const node of kept) shift(node, offset);
  return kept;
}

function shift(node, lines) {
  if (node.position) {
    node.position = {
      start: { ...node.position.start, line: node.position.start.line + lines, offset: undefined },
      end: { ...node.position.end, line: node.position.end.line + lines, offset: undefined },
    };
  }
  if (node.children) for (const child of node.children) shift(child, lines);
}

// ---------------------------------------------------------------- pandoc's meaning

function pandocMeaning(root, doc) {
  multiLineSetext(root, doc);
  unclosedFences(root, doc);
  blankBeforeBlocks(root, doc);
  markdownInHtmlBlocks(root, doc);
  inlineSyntax(root);
  alerts(root);
  figures(root, doc);
  tableCaptions(root, doc);
  listTypes(root, doc);
  restoreDollars(root);
  pandocDetails(root);
  paragraphKinds(root, doc, "root");
  angleLinks(root, doc);
}

/**
 * Whether each paragraph is a "Para" (<p>) or "Plain" (no <p>), as pandoc's reader
 * decides: Para when a blank line, a code fence, its div's closing fence or the
 * end of its container comes next; Plain when another block starts on the next
 * line (raw HTML, a sub-list). Then each list is "compactified" as pandoc does.
 */
function paragraphKinds(node, doc, container) {
  if (!node.children) return;
  const blankAfter = (line) => /^[\s>]*$/.test(doc.lines[line] ?? "");
  node.children.forEach((child, i) => {
    if (child.type !== "paragraph") return;
    const next = node.children[i + 1];
    let para;
    if (!child.position) para = true;
    else if (blankAfter(child.position.end.line)) para = true;
    else if (next?.type === "code" && FENCE.test(doc.lines[next.position.start.line - 1].replace(/^[\s>]*/, ""))) para = true;
    else if (!next) para = container !== "listItem" || (node.position && blankAfter(node.position.end.line));
    else para = false;
    child.plain = !para;
  });
  for (const child of node.children) paragraphKinds(child, doc, child.type);
  if (node.type === "list") compactify(node);
}

/**
 * Pandoc's compactify: a list's last item loses its <p> when it is the list's only
 * one; if any item has one elsewhere, every item's paragraphs get one.
 */
function compactify(list) {
  const top = (item) => item.children.filter((c) => c.type === "paragraph");
  const items = list.children;
  const others = items.slice(0, -1);
  const final = items[items.length - 1];
  const paraIn = (item) => top(item).some((p) => !p.plain);
  const lastBlock = final.children[final.children.length - 1];
  const finalOthers = top(final).filter((p) => p !== lastBlock);
  if (lastBlock?.type === "paragraph" && !lastBlock.plain && !others.some(paraIn) && finalOthers.every((p) => p.plain)) {
    lastBlock.plain = true;
    return;
  }
  if (!items.some(paraIn)) return;
  for (const item of items) for (const p of top(item)) p.plain = false;
}

/** `<https://…>` links: pandoc gives them class="uri" (and `<a@b.org>` class="email"). */
function angleLinks(node, doc) {
  if (node.type === "link" && node.position && node.children.length === 1 && node.children[0].type === "text") {
    const line = doc.lines[node.position.start.line - 1] || "";
    const shown = node.children[0].value;
    if (line.includes(`<${shown}>`)) node.attributes = { classes: [node.url.startsWith("mailto:") ? "email" : "uri"], attrs: [] };
  }
  if (node.children) for (const child of node.children) angleLinks(child, doc);
}

/**
 * Small differences in pandoc's HTML: `***x***` is <strong><em>, and a line of
 * inline HTML is a paragraph.
 */
function pandocDetails(node) {
  if (!node.children) return;
  if (node.type === "emphasis" && node.children.length === 1 && node.children[0].type === "strong") {
    const strong = node.children[0];
    node.type = "strong";
    strong.type = "emphasis";
  }
  // A line of inline HTML (`<img …>`) is a paragraph in pandoc; CommonMark leaves it raw.
  node.children = node.children.map((child) =>
    child.type === "html" && node.type !== "paragraph" && INLINE_HTML.test(child.value)
      ? { type: "paragraph", children: [child], position: child.position }
      : child,
  );
  node.children.forEach(pandocDetails);
}

/** `\$` back to what it stood for: a dollar in text, `\$` in code and raw HTML. */
function restoreDollars(node) {
  for (const key of ["value", "url", "alt", "title"]) {
    if (typeof node[key] === "string" && node[key].includes(ESCAPED_DOLLAR)) {
      const literal = key === "value" && (node.type === "code" || node.type === "inlineCode" || node.type === "html");
      node[key] = node[key].split(ESCAPED_DOLLAR).join(literal ? "\\$" : "$");
    }
  }
  if (node.children) node.children.forEach(restoreDollars);
}

/**
 * A `---` or `===` line under a paragraph of more than one line doesn't make a
 * heading in pandoc: it is more text of the paragraph.
 */
function multiLineSetext(parent, doc) {
  if (!parent.children) return;
  parent.children = parent.children.map((node) => {
    if (node.type !== "heading" || !node.position || node.position.end.line - node.position.start.line < 2 || !isSetext(doc, node)) return node;
    const underline = doc.lines[node.position.end.line - 1].trim();
    return { type: "paragraph", children: [...node.children, { type: "text", value: ` ${underline}` }], position: node.position };
  });
  for (const child of parent.children) multiLineSetext(child, doc);
}

const NEEDS_BLANK_BEFORE = new Set(["list", "blockquote", "heading", "table", "thematicBreak", "defList"]);

/**
 * In pandoc a list, quote, heading, table or rule can't start on the line right
 * after a paragraph: those lines go on the paragraph. CommonMark lets them
 * interrupt it. Such a paragraph is parsed again up to the next blank line,
 * with the lines' markers escaped, and the rest is parsed again on its own.
 */
function blankBeforeBlocks(parent, doc) {
  if (!parent.children) return;
  for (let i = 0; i < parent.children.length - 1; i++) {
    const p = parent.children[i];
    const next = parent.children[i + 1];
    if (p.type !== "paragraph" || !NEEDS_BLANK_BEFORE.has(next.type)) continue;
    if (next.type === "heading" && next.position.start.line === next.position.end.line && isSetext(doc, next)) continue;
    if (next.position.start.line !== p.position.end.line + 1) continue;
    if (parent.type !== "root" && parent.type !== "fencedDiv" && parent.type !== "blockquote") continue;
    // In a quote, its lines without their "> ".
    const lines = parent.type === "blockquote" ? doc.lines.map((line) => line.replace(/^ {0,3}> ?/, "")) : doc.lines;
    const limit = parent.type === "blockquote" ? parent.position.end.line : lines.length;
    // The paragraph runs to the first blank line; everything after it is parsed again.
    const from = p.position.start.line - 1;
    let blank = from;
    while (blank < limit && lines[blank].trim() !== "") blank++;
    const paragraphLines = lines.slice(from, blank).map((line, k) => (k === 0 ? line : escapeBlockMarker(line)));
    const replaced = parseRun(doc, paragraphLines, from).filter((n) => n.type === "paragraph");
    // Everything from the blank line to the end of the blocks this paragraph swallowed.
    let lastSwallowed = i + 1;
    while (lastSwallowed < parent.children.length && parent.children[lastSwallowed].position.start.line <= blank) lastSwallowed++;
    const restEnd = Math.max(blank, ...parent.children.slice(i + 1, lastSwallowed).map((n) => n.position.end.line));
    const rest = restEnd > blank ? parseLines(doc, lines, blank, restEnd) : [];
    parent.children.splice(i, lastSwallowed - i, ...replaced, ...rest);
  }
  for (const child of parent.children) blankBeforeBlocks(child, doc);
}

/**
 * A code fence with no closing fence isn't code in pandoc (CommonMark runs it to
 * the end of its container): its lines are a paragraph, backticks and all.
 */
function unclosedFences(parent, doc) {
  if (!parent.children) return;
  if (parent.type === "root" || parent.type === "fencedDiv" || parent.type === "blockquote") {
    const lines = parent.type === "blockquote" ? doc.lines.map((line) => line.replace(/^ {0,3}> ?/, "")) : doc.lines;
    for (let i = 0; i < parent.children.length; i++) {
      const node = parent.children[i];
      if (node.type !== "code" || !node.position) continue;
      const open = FENCE.exec(lines[node.position.start.line - 1] || "");
      if (!open) continue;
      const lastLine = lines[node.position.end.line - 1] || "";
      const close = FENCE.exec(lastLine);
      const closed = node.position.end.line > node.position.start.line && close && close[1][0] === open[1][0] && close[1].length >= open[1].length && !lastLine.slice(close[0].length).trim();
      if (closed) continue;
      const from = node.position.start.line - 1;
      const paragraph = lines
        .slice(from, node.position.end.line)
        .map((line, k) => (k === 0 ? line.replace(/[`~]/g, (c) => `\\${c}`) : escapeBlockMarker(line)));
      const replaced = parseRun(doc, paragraph, from);
      parent.children.splice(i, 1, ...replaced);
      i += replaced.length - 1;
    }
  }
  for (const child of parent.children) unclosedFences(child, doc);
}

function isSetext(doc, heading) {
  const line = doc.lines[heading.position.end.line - 1] || "";
  return /^ {0,3}(=+|-+)\s*$/.test(line);
}

function escapeBlockMarker(line) {
  return line.replace(/^( {0,3})(?:([-*+>#|:])|(\d+)([.)]))/, (m, sp, mark, digits, dot) => (mark ? `${sp}\\${mark}` : `${sp}${digits}\\${dot}`));
}

const HTML_BLOCK = /^<(div|section|aside|details|article|header|footer|nav|figure|blockquote|center)(\s[^>]*)?>\s*\n([\s\S]*)\n\s*<\/\1>\s*$/i;

/** Markdown inside an HTML block (`<div>` … `</div>`) is read as markdown, as pandoc does. */
function markdownInHtmlBlocks(parent, doc) {
  if (!parent.children) return;
  for (let i = 0; i < parent.children.length; i++) {
    const node = parent.children[i];
    if (node.type === "html" && node.position) {
      const m = HTML_BLOCK.exec(node.value);
      if (m) {
        const first = node.position.start.line; // 1-based line of the opening tag
        const last = node.position.end.line;
        const openLines = node.value.split("\n");
        const open = openLines[0];
        const inner = parseLines(doc, doc.lines, first, last - 1);
        markdownInHtmlBlocks({ children: inner }, doc);
        parent.children.splice(i, 1, { type: "html", value: open }, ...inner, { type: "html", value: openLines[openLines.length - 1] });
        i += inner.length + 1;
        continue;
      }
    }
    markdownInHtmlBlocks(node, doc);
  }
}

// ---- inline syntax

function inlineSyntax(node) {
  if (!node.children) return;
  if (node.type === "heading") headingAttributes(node);
  if (node.type === "code" || node.type === "inlineCode" || node.type === "html") return;
  attributesAfter(node);
  spans(node);
  for (const child of node.children) inlineSyntax(child);
  textSyntax(node);
}

function headingAttributes(heading) {
  const last = heading.children[heading.children.length - 1];
  if (!last || last.type !== "text") return;
  const m = /\s+(\{[^{}]*\})\s*$/.exec(last.value);
  if (!m) return;
  const attrs = readAttributes(m[1]);
  if (!attrs) return;
  heading.attributes = attrs;
  last.value = last.value.slice(0, m.index);
  if (!last.value) heading.children.pop();
}

/** `{…}` right after an image, link or inline code gives it attributes. */
function attributesAfter(parent) {
  const kids = parent.children;
  for (let i = 0; i < kids.length - 1; i++) {
    const node = kids[i];
    const next = kids[i + 1];
    if (!["image", "link", "inlineCode", "linkReference", "imageReference", "span"].includes(node.type) || next.type !== "text") continue;
    const attrs = readAttributes(next.value);
    if (!attrs) continue;
    node.attributes = attrs;
    next.value = next.value.slice(attrs.length);
    if (!next.value) kids.splice(i + 1, 1);
  }
}

/** `[text]{attrs}`: a span. The brackets and braces may be in different text nodes. */
function spans(parent) {
  const kids = parent.children;
  for (let i = 0; i < kids.length; i++) {
    const open = kids[i];
    if (open.type !== "text") continue;
    let from = 0;
    while (true) {
      const p = open.value.indexOf("[", from);
      if (p < 0) break;
      const close = findSpanClose(kids, i, p + 1);
      if (!close) {
        from = p + 1;
        continue;
      }
      const { j, q, attrs } = close;
      const before = open.value.slice(0, p);
      let inner;
      let after;
      if (j === i) {
        inner = [{ type: "text", value: open.value.slice(p + 1, q) }];
        after = open.value.slice(q + 1 + attrs.length);
      } else {
        const closer = kids[j];
        inner = [{ type: "text", value: open.value.slice(p + 1) }, ...kids.slice(i + 1, j), { type: "text", value: closer.value.slice(0, q) }];
        after = closer.value.slice(q + 1 + attrs.length);
      }
      inner = inner.filter((n) => n.type !== "text" || n.value);
      const span = { type: "span", attributes: attrs, children: inner };
      const replacement = [];
      if (before) replacement.push({ type: "text", value: before });
      replacement.push(span);
      if (after) replacement.push({ type: "text", value: after });
      kids.splice(i, j - i + 1, ...replacement);
      spans(span);
      i += before ? 1 : 0;
      break;
    }
  }
}

function findSpanClose(kids, i, from) {
  let depth = 0;
  for (let j = i; j < kids.length; j++) {
    const node = kids[j];
    if (node.type !== "text") continue;
    const start = j === i ? from : 0;
    for (let q = start; q < node.value.length; q++) {
      const c = node.value[q];
      if (c === "[") depth++;
      else if (c === "]") {
        if (depth > 0) {
          depth--;
          continue;
        }
        const attrs = readAttributes(node.value.slice(q + 1));
        if (!attrs) return null;
        if (j === i && node.value.slice(from, q).startsWith("@")) return null;
        return { j, q, attrs };
      }
    }
  }
  return null;
}

// Other citations, which pandoc wraps in <span class="citation"> with the text unchanged:
// [@key], [see @a; @b], and @key where no letter or digit comes before the @.
const OTHER_CITE = /\[[^\[\]@]*@[\w][^\[\]]*\](?!\()|(?<![\w@.])@\w(?:[\w:.#$%&+?<>~/-]*\w)?|(?<=@)@\w(?:[\w:.#$%&+?<>~/-]*\w)?/;
// Pandoc's $…$: no space after the opening dollar or before the closing one,
// and no digit right after the closing one ("$5 and $10" is not math).
const DOLLAR_MATH = /\$(?![\s$])(?<math>(?:[^$\\]|\\[\s\S])*?)(?<!\s)\$(?!\d)/;
const CITE =
  /\[(?<prefix>[^\[\]@;]*?)(?<dash>-?)@(?<id>[Ff]ig:[\w][\w:./-]*?)(?<suffix>,[^\[\]@;]*)?\]|(?<![\w@])@(?<bare>[Ff]ig:[\w][\w:./-]*\w|[Ff]ig:\w)|\[(?<several>(?:-?@[Ff]ig:[\w:./-]+\s*;\s*)+-?@[Ff]ig:[\w:./-]+)\]/;

/** Sub- and superscripts, figure references, `\ ` (a no-break space) in text nodes. */
function textSyntax(parent) {
  const kids = parent.children;
  for (let i = 0; i < kids.length; i++) {
    const node = kids[i];
    if (node.type !== "text") continue;
    const pieces = splitText(node.value);
    if (pieces.length === 1 && pieces[0].type === "text") {
      node.value = pieces[0].value;
      continue;
    }
    kids.splice(i, 1, ...pieces);
    i += pieces.length - 1;
  }
}

function splitText(value) {
  value = value.replace(/\\ /g, " ").replace(/\n/g, " ");
  const out = [];
  const pattern = new RegExp(`${CITE.source}|${OTHER_CITE.source}|~(?<sub>[^~\\s]+)~|\\^(?<sup>[^^\\s]+)\\^|${DOLLAR_MATH.source}`, "g");
  let at = 0;
  for (const m of value.matchAll(pattern)) {
    if (m.index > at) out.push({ type: "text", value: value.slice(at, m.index) });
    const g = m.groups;
    if (g.math !== undefined) out.push({ type: "inlineMath", value: g.math.split(ESCAPED_DOLLAR).join("\\$") });
    else if (g.sub !== undefined) out.push({ type: "sub", children: [{ type: "text", value: g.sub }] });
    else if (g.sup !== undefined) out.push({ type: "sup", children: [{ type: "text", value: g.sup }] });
    else if (g.several !== undefined) out.push({ type: "figRef", ids: g.several.split(";").map((s) => s.trim().replace(/^-?@/, "")), suppress: false });
    else if (g.id !== undefined) out.push({ type: "figRef", ids: [g.id], suppress: g.dash === "-", prefix: g.prefix.trim(), suffix: g.suffix || "" });
    else if (g.bare !== undefined) out.push({ type: "figRef", ids: [g.bare], suppress: false });
    else out.push({ type: "citation", keys: [...m[0].matchAll(/@([\w][\w:.#$%&+?<>~/-]*)/g)].map((k) => k[1].replace(/[:.#$%&+?<>~/-]+$/, "")), value: m[0] });
    at = m.index + m[0].length;
  }
  if (at < value.length) out.push({ type: "text", value: value.slice(at) });
  return out.length ? out : [{ type: "text", value: "" }];
}

// ---- blocks

/** GitHub alerts (`> [!NOTE]`) become the matching box, the same HTML as `::: {.note}` with a quote inside. */
function alerts(parent) {
  if (!parent.children) return;
  parent.children = parent.children.map((node) => {
    if (node.type !== "blockquote") return node;
    const first = node.children[0];
    const text = first?.type === "paragraph" && first.children[0]?.type === "text" ? first.children[0] : null;
    const m = text && /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*/.exec(text.value);
    if (!m) return node;
    text.value = text.value.slice(m[0].length);
    if (!text.value) first.children.shift();
    if (!first.children.length) node.children.shift();
    return { type: "fencedDiv", attributes: { classes: [BOX_FOR_ALERT[m[1]]], attrs: [] }, children: [node], position: node.position };
  });
  for (const child of parent.children) alerts(child);
}

/** An image alone in a paragraph, with a caption, is a figure (pandoc's implicit_figures). */
function figures(parent, doc) {
  if (!parent.children) return;
  parent.children = parent.children.map((node) => {
    if (node.type !== "paragraph") return node;
    const kids = node.children.filter((k) => !(k.type === "text" && !k.value.trim()));
    if (kids.length !== 1 || kids[0].type !== "image" || !kids[0].alt) return node;
    kids[0].caption = captionInlines(kids[0], doc);
    return { type: "figure", image: kids[0], position: node.position };
  });
  for (const child of parent.children) figures(child, doc);
}

/**
 * The caption's own markdown (`![Alpha *caption* here](a.png)`): mdast keeps only
 * the image's plain alt text, so the label is read from the source and parsed.
 */
function captionInlines(image, doc) {
  const line = image.position ? doc.lines[image.position.start.line - 1] || "" : "";
  const at = line.indexOf("![");
  const m = at >= 0 && /^!\[((?:\\.|\[(?:\\.|[^\]])*\]|[^\]\\])*)\]/.exec(line.slice(at));
  if (!m) return null;
  const parsed = parser.parse(m[1]).children[0];
  if (!parsed || parsed.type !== "paragraph") return null;
  const holder = { type: "paragraph", children: parsed.children };
  inlineSyntax(holder);
  return holder.children;
}

/** A paragraph `: caption` (or `Table: caption`) right after or before a table is its caption. */
function tableCaptions(parent, doc) {
  if (!parent.children) return;
  const kids = parent.children;
  for (let i = 0; i < kids.length; i++) {
    const node = kids[i];
    if (node.type === "table") {
      for (const at of [i + 1, i - 1]) {
        const cap = kids[at];
        if (!cap || (cap.type !== "paragraph" && cap.type !== "defList")) continue;
        const caption = captionOf(cap);
        if (!caption) continue;
        node.caption = caption;
        kids.splice(at, 1);
        if (at < i) i--;
        break;
      }
      node.widths = tableWidths(node, doc);
    }
  }
  for (const child of kids) tableCaptions(child, doc);
}

function captionOf(paragraph) {
  if (paragraph.type === "defList") return null;
  const first = paragraph.children[0];
  if (first?.type !== "text") return null;
  const m = /^(?::|Table:)\s+/.exec(first.value);
  if (!m) return null;
  const children = [{ ...first, value: first.value.slice(m[0].length) }, ...paragraph.children.slice(1)];
  return children.filter((k) => k.type !== "text" || k.value);
}

/** Relative column widths, when a line of the table is wider than 72 characters (pandoc's rule). */
function tableWidths(table, doc) {
  if (!table.position) return null;
  const lines = doc.lines.slice(table.position.start.line - 1, table.position.end.line).map((line) => line.replace(/^(?: {0,3}> ?)+/, ""));
  if (!lines.some((line) => line.length > 72)) return null;
  const separator = lines[1] || "";
  const cells = separator.trim().replace(/^\||\|$/g, "").split("|");
  // Pandoc counts a separator cell's dashes and its alignment colons.
  const dashes = cells.map((cell) => (cell.match(/[-:]/g) || []).length);
  const total = dashes.reduce((a, b) => a + b, 0);
  if (!total) return null;
  const widths = dashes.map((d) => d / total);
  // Pandoc scales the fractions down when they add up to more than 1 (in floating point).
  const sum = widths.reduce((a, b) => a + b, 0);
  return sum > 1 ? widths.map((w) => w / sum) : widths;
}

/**
 * Lettered lists get their type. CommonMark joins "1." items and lettered items
 * (which were made "1." to parse) into one list; pandoc starts a new list where
 * the style changes, so the list is split there.
 */
function listTypes(node, doc) {
  if (!node.children) return;
  for (let i = 0; i < node.children.length; i++) {
    const list = node.children[i];
    if (list.type !== "list" || !list.ordered || !list.position) continue;
    const style = (item) => doc.letterLists.get(item.position.start.line) || null;
    const parts = [];
    for (const item of list.children) {
      const last = parts[parts.length - 1];
      if (last && style(last.children[0]) === style(item)) last.children.push(item);
      else parts.push({ ...list, children: [item], start: parts.length ? 1 : list.start });
    }
    for (const part of parts) {
      part.letters = style(part.children[0]);
      part.spread = part.children.some((item, k) => item.spread || (k && item.position.start.line > part.children[k - 1].position.end.line + 1));
      const first = part.children[0].position;
      part.position = { start: first.start, end: part.children[part.children.length - 1].position.end };
    }
    if (parts.length > 1) {
      node.children.splice(i, 1, ...parts);
      i += parts.length - 1;
    } else list.letters = parts[0].letters;
  }
  for (const child of node.children) listTypes(child, doc);
}

// ---------------------------------------------------------------- HTML

function treeToHtml(root, { chapterNumber }) {
  const state = {
    numbered: Number.isInteger(chapterNumber),
    counters: [],
    chapterNumber,
    ids: new Set(),
    figures: new Map(),
    footnotes: [],
    definitions: new Map(),
    codeBlocks: 0,
  };
  collect(root, state);
  const hast = toHast(root, {
    allowDangerousHtml: true,
    handlers: handlers(state),
    unknownHandler: (h, node) => ({ type: "element", tagName: "div", properties: {}, children: h.all(node) }),
  });
  hast.children = hast.children.filter((n) => !(n.type === "element" && n.tagName === "section" && n.properties?.dataFootnotes));
  const footnotes = footnoteSection(state);
  if (footnotes) hast.children.push({ type: "text", value: "\n" }, footnotes);
  return `${toHtml(hast, { allowDangerousHtml: true, closeSelfClosing: true, characterReferences: { useNamedReferences: false } }).replace(/^\n+/, "")}\n`;
}

/** Ids, footnote definitions and figure numbers, before anything is written. */
function collect(root, state) {
  let figure = 0;
  const walk = (node, nested) => {
    // Pandoc numbers only headings that start sections: not those in a quote or a list.
    if (node.type === "heading") node.inBlock = nested;
    if (node.type === "footnoteDefinition") state.definitions.set(node.identifier, node);
    if (node.type === "heading" && node.attributes?.id) state.ids.add(node.attributes.id);
    if (node.type === "figure") {
      const id = node.image.attributes?.id;
      if (id && /^fig:/.test(id) && !state.figures.has(id)) state.figures.set(id, ++figure);
    }
    const inner = nested || node.type === "blockquote" || node.type === "listItem" || node.type === "footnoteDefinition";
    if (node.children) node.children.forEach((child) => walk(child, inner));
  };
  walk(root, false);
}

function el(tagName, properties, children) {
  return { type: "element", tagName, properties: properties || {}, children: children || [] };
}

function text(value) {
  return { type: "text", value };
}

/** Text of an mdast node, as pandoc's stringify gives it (for ids and alt text). */
function plain(node) {
  if (node.type === "text" || node.type === "inlineCode" || node.type === "inlineMath") return node.value;
  if (node.type === "break") return " ";
  // Pandoc's ids keep a footnote's label: "Hunter,[^1] Jr." is "hunter1-jr.".
  if (node.type === "footnoteReference") return node.label ?? node.identifier;
  if (node.type === "html") return "";
  if (node.type === "figRef") return node.ids.join(", ");
  return node.children ? node.children.map(plain).join("") : "";
}

/** Pandoc's automatic identifier for a heading. */
function pandocId(textValue, state) {
  let id = textValue
    .toLowerCase()
    .replace(/[^\p{L}\p{N}_\-.\s]/gu, "")
    .trim()
    .replace(/\s+/g, "-")
    .replace(/^[^\p{L}]+/u, "");
  if (!id) id = "section";
  let unique = id;
  for (let n = 1; state.ids.has(unique); n++) unique = `${id}-${n}`;
  state.ids.add(unique);
  return unique;
}

function sectionNumber(depth, state) {
  // Chapter markdown has no H1: the chapter number stands in for it.
  const level = depth - 2;
  while (state.counters.length < level + 1) state.counters.push(0);
  state.counters.length = level + 1;
  state.counters[level] += 1;
  return [state.chapterNumber, ...state.counters].join(".");
}

function handlers(state) {
  return {
    ...defListHastHandlers,
    heading(h, node) {
      const attrs = node.attributes || { classes: [], attrs: [] };
      const given = hastProperties(attrs);
      const unnumbered = attrs.classes.includes("unnumbered");
      const children = h.all(node);
      // Pandoc's order: class, data-number, id, then the rest.
      const props = {};
      if (given.className) props.className = given.className;
      if (state.numbered && !unnumbered && !node.inBlock && node.depth >= 2) {
        const number = sectionNumber(node.depth, state);
        props.dataNumber = number;
        children.unshift(el("span", { className: ["header-section-number"] }, [text(number)]), text(" "));
      }
      props.id = given.id || pandocId(plain(node), state);
      for (const [key, value] of Object.entries(given)) if (!(key in props)) props[key] = value;
      return el(`h${node.depth}`, props, children);
    },
    paragraph(h, node) {
      // A backslash that ends a paragraph is a line break in pandoc, with nothing after it.
      const last = node.children[node.children.length - 1];
      const children = h.all(node);
      if (last?.type === "text" && last.value.endsWith("\\")) {
        const end = children[children.length - 1];
        end.value = end.value.slice(0, -1).trimEnd();
        children.push(el("br"));
      }
      return node.plain ? children : el("p", {}, children);
    },
    text(h, node) {
      return text(node.value.replace(/\n/g, " "));
    },
    fencedDiv(h, node) {
      const props = hastProperties(node.attributes);
      const children = h.all(node);
      const firstHeading = node.children[0]?.type === "heading";
      if (firstHeading) {
        const heading = children.find((c) => c.type === "element");
        if (heading && !props.id) props.id = heading.properties.id;
        if (heading) {
          delete heading.properties.id;
          if (heading.properties.dataNumber) props.dataNumber = heading.properties.dataNumber;
        }
        return el("section", props, wrapLines(children));
      }
      return el("div", props, wrapLines(children));
    },
    span(h, node) {
      return el("span", hastProperties(node.attributes), h.all(node));
    },
    sub(h, node) {
      return el("sub", {}, h.all(node));
    },
    sup(h, node) {
      return el("sup", {}, h.all(node));
    },
    delete(h, node) {
      return el("del", {}, h.all(node));
    },
    inlineCode(h, node) {
      // Pandoc trims inline code; CommonMark strips one space each side only when both have one.
      node.value = node.value.trim();
      const props = hastProperties(node.attributes);
      const lang = node.attributes?.classes?.[0];
      if (lang && LANGUAGES[lang]) props.className = ["sourceCode", LANGUAGES[lang][1]];
      return el("code", props, [text(node.value)]);
    },
    link(h, node) {
      const props = { href: node.url, ...hastProperties(node.attributes) };
      if (node.title) props.title = node.title;
      return el("a", props, h.all(node));
    },
    image(h, node) {
      return image(node, node.alt, state);
    },
    figure(h, node) {
      const img = node.image;
      const id = img.attributes?.id;
      const n = id ? state.figures.get(id) : undefined;
      const prefix = n ? `Figure ${n}: ` : "";
      const caption = h.all({ type: "paragraph", children: img.caption || parseAlt(img) });
      const props = {};
      if (id) props.id = id;
      const picture = image(img, prefix + img.alt, state, true);
      return el("figure", props, [text("\n"), picture, text("\n"), el("figcaption", { ariaHidden: "true" }, [...(prefix ? [text(prefix)] : []), ...caption]), text("\n")]);
    },
    figRef(h, node) {
      return figRef(node, state);
    },
    citation(h, node) {
      return el("span", { className: ["citation"], dataCites: node.keys.join(" ") }, [text(node.value)]);
    },
    footnoteReference(h, node) {
      const definition = state.definitions.get(node.identifier);
      if (!definition) return text(`[^${node.label}]`);
      const n = state.footnotes.length + 1;
      state.footnotes.push({ n, children: h.all(definition), definition });
      return el("a", { href: `#fn${n}`, className: ["footnote-ref"], id: `fnref${n}`, role: "doc-noteref" }, [el("sup", {}, [text(String(n))])]);
    },
    footnoteDefinition() {
      return undefined;
    },
    definition() {
      return undefined;
    },
    code(h, node) {
      return codeBlock(node, state);
    },
    math(h, node) {
      return el("p", {}, [mathml(node.value, true)]);
    },
    inlineMath(h, node) {
      return mathml(node.value, false);
    },
    list(h, node) {
      const props = {};
      const children = [];
      const tasks = node.children.some((item) => typeof item.checked === "boolean");
      for (const item of node.children) {
        let content = item.children.flatMap((child) => {
          if (child.type === "paragraph" && child.plain) return h.all(child);
          const out = h.one(child, item);
          return Array.isArray(out) ? out : [out];
        });
        content = wrapLinesInItem(content);
        if (typeof item.checked === "boolean") {
          const box = el("input", { type: "checkbox", ...(item.checked ? { checked: true } : {}) });
          const firstP = content.find((c) => c.type === "element" && c.tagName === "p");
          if (firstP) firstP.children = [el("label", {}, [box, ...firstP.children])];
          else content = [el("label", {}, [box, ...content])];
        }
        children.push(text("\n"), el("li", {}, content));
      }
      children.push(text("\n"));
      if (node.ordered) {
        if (node.start != null && node.start !== 1) props.start = String(node.start);
        props.type = node.letters || "1";
        return el("ol", props, children);
      }
      if (tasks) props.className = ["task-list"];
      return el("ul", props, children);
    },
    table(h, node) {
      return table(h, node);
    },
    thematicBreak() {
      return el("hr");
    },
    break() {
      return [el("br"), text("\n")];
    },
    blockquote(h, node) {
      return el("blockquote", {}, wrapLines(h.all(node)));
    },
    html(h, node) {
      return { type: "raw", value: node.value };
    },
  };
}

const BLOCK_TAGS = /^(p|ul|ol|div|pre|blockquote|table|figure|h\d|dl|hr|section|details|summary|script|style)$/;
const isBlock = (c) => (c.type === "element" && BLOCK_TAGS.test(c.tagName)) || (c.type === "raw" && /^\s*<(?!img|a[\s>]|span|b[\s>]|i[\s>]|em|strong|code|kbd|sub|sup|br|math)/i.test(c.value));

/**
 * Children of a block element with each block on its own line, as pandoc writes
 * them. The inline pieces of a plain paragraph stay together: a newline between
 * them would be a space in the text.
 */
function wrapLines(children) {
  const out = [text("\n")];
  let inline = false;
  for (const child of children) {
    if (child.type === "text" && !child.value.trim() && child.value.includes("\n")) continue;
    if (isBlock(child)) {
      if (inline) out.push(text("\n"));
      out.push(child, text("\n"));
      inline = false;
    } else {
      out.push(child);
      inline = true;
    }
  }
  if (inline) out.push(text("\n"));
  return out;
}

function wrapLinesInItem(content) {
  const blocks = content.filter((c) => !(c.type === "text" && !c.value.trim() && c.value.includes("\n")));
  if (!blocks.some(isBlock) || blocks.some((c) => !isBlock(c))) {
    const out = [];
    blocks.forEach((c, k) => {
      if (isBlock(c)) out.push(text("\n"), c);
      else {
        if (k && isBlock(blocks[k - 1])) out.push(text("\n"));
        out.push(c);
      }
    });
    return out;
  }
  const out = [];
  blocks.forEach((c, k) => {
    if (k) out.push(text("\n"));
    out.push(c);
  });
  return out;
}

function parseAlt(img) {
  return [{ type: "text", value: img.alt }];
}

function image(node, alt, state, inFigure = false) {
  const props = { src: node.url };
  if (node.title) props.title = node.title;
  Object.assign(props, hastProperties(node.attributes && { ...node.attributes, id: inFigure ? undefined : node.attributes.id }, { image: true }));
  if (alt) props.alt = alt;
  return el("img", props);
}

const NBSP = " ";

function figRef(node, state) {
  const name = node.ids[0][0] === "F" ? "Fig." : "fig.";
  const target = (id) => `fig:${id.slice(4)}`;
  const missing = (id) => el("strong", {}, [text(`¿${id}?`)]);
  if (node.ids.length === 1) {
    const id = target(node.ids[0]);
    const n = state.figures.get(id);
    if (!n) return [text(name + NBSP), missing(id)];
    // As the Lua filter: "see 1" with a prefix, "1" when suppressed, else "fig. 1"; then the suffix.
    const label = node.prefix ? `${node.prefix} ${n}` : node.suppress ? String(n) : `${name}${NBSP}${n}`;
    return el("a", { href: `#${id}` }, [text(label + (node.suffix || ""))]);
  }
  const out = [text(`${name === "Fig." ? "Figs." : "figs."}${NBSP}`)];
  node.ids.forEach((raw, k) => {
    const id = target(raw);
    const n = state.figures.get(id);
    if (k) out.push(text(", "));
    out.push(n ? el("a", { href: `#${id}` }, [text(String(n))]) : missing(id));
  });
  return out;
}

function footnoteSection(state) {
  if (!state.footnotes.length) return null;
  const items = [];
  for (const { n, children } of state.footnotes) {
    const back = el("a", { href: `#fnref${n}`, className: ["footnote-back"], role: "doc-backlink" }, [text("↩︎")]);
    const blocks = children.filter((c) => !(c.type === "text" && !c.value.trim()));
    const last = blocks[blocks.length - 1];
    if (last?.type === "element" && last.tagName === "p") last.children.push(back);
    else blocks.push(el("p", {}, [back]));
    const content = [];
    blocks.forEach((b, k) => {
      if (k) content.push(text("\n"));
      content.push(b);
    });
    items.push(text("\n"), el("li", { id: `fn${n}` }, content));
  }
  items.push(text("\n"));
  return el("section", { id: "footnotes", className: ["footnotes", "footnotes-end-of-document"], role: "doc-endnotes" }, [
    text("\n"),
    el("hr"),
    text("\n"),
    el("ol", {}, items),
    text("\n"),
  ]);
}

function table(h, node) {
  const align = node.align || [];
  const cell = (tag, c, k) => {
    const props = align[k] ? { style: `text-align: ${align[k]};` } : {};
    return el(tag, props, h.all(c));
  };
  const rows = node.children;
  const row = (r, tag) => el("tr", {}, [text("\n"), ...r.children.flatMap((c, k) => [cell(tag, c, k), text("\n")])]);
  const parts = [text("\n")];
  if (node.caption) parts.push(el("caption", {}, h.all({ type: "paragraph", children: node.caption })), text("\n"));
  const props = {};
  if (node.widths) {
    const percent = (w) => `${Math.trunc(100 * w)}%`;
    parts.push(el("colgroup", {}, [text("\n"), ...node.widths.flatMap((w) => [el("col", { style: `width: ${percent(w)}` }), text("\n")])]), text("\n"));
    // Pandoc adds the fractions in floating point; six columns of 1/6 come to just under 1.
    const sum = node.widths.reduce((a, b) => a + b, 0);
    if (sum > 0 && sum < 1) props.style = `width:${percent(sum)};`;
  }
  // Pandoc leaves out a header row whose cells are all empty.
  const emptyHeader = rows[0].children.every((c) => !c.children.length);
  if (!emptyHeader) parts.push(el("thead", {}, [text("\n"), row(rows[0], "th"), text("\n")]), text("\n"));
  // Pandoc writes a <tbody> even when there are no rows.
  parts.push(el("tbody", {}, [text("\n"), ...rows.slice(1).flatMap((r) => [row(r, "td"), text("\n")])]), text("\n"));
  return el("table", props, parts);
}

/** Info string of a fence: `sql`, `{.code environment="x"}`, `{.sql #id}`. */
function codeAttributes(node) {
  const info = [node.lang, node.meta].filter(Boolean).join(" ").trim();
  if (!info) return { classes: [], attrs: [] };
  if (info[0] === "{") return readAttributes(info) || { classes: [], attrs: [] };
  // "sql {.websql .data-art}": the language, then attributes.
  const [word] = info.split(/\s+/);
  const braces = info.indexOf("{");
  const attrs = braces > 0 ? readAttributes(info.slice(braces)) : null;
  const lang = word.replace(/^\./, "");
  return attrs ? { ...attrs, classes: [lang, ...attrs.classes] } : { classes: [lang], attrs: [] };
}

function codeBlock(node, state) {
  state.codeBlocks += 1;
  const attributes = codeAttributes(node);
  const lang = attributes.classes[0];
  const known = lang && LANGUAGES[lang];
  const value = node.value;
  if (!known) {
    return el("pre", hastProperties(attributes), [el("code", {}, [text(value)])]);
  }
  const [hljsName, codeName] = known;
  const id = attributes.id || `cb${state.codeBlocks}`;
  const tokens = hljsName ? flatten(lowlight.highlight(hljsName, value).children, null) : [[null, value]];
  const lines = [[]];
  for (const [cls, chunk] of tokens) {
    chunk.split("\n").forEach((piece, k) => {
      if (k) lines.push([]);
      if (piece) lines[lines.length - 1].push(cls ? el("span", { className: [cls] }, [text(piece)]) : text(piece));
    });
  }
  const spans = lines.flatMap((parts, k) => [
    ...(k ? [text("\n")] : []),
    el("span", { id: `${id}-${k + 1}` }, [el("a", { href: `#${id}-${k + 1}`, ariaHidden: "true", tabIndex: -1 }), ...parts]),
  ]);
  const preProps = hastProperties({ ...attributes, id: undefined, classes: ["sourceCode", ...attributes.classes] });
  return el("div", { className: ["sourceCode"], id }, [el("pre", preProps, [el("code", { className: ["sourceCode", codeName] }, spans)])]);
}

/** highlight.js's tree as [class, text] runs, a run's class being its innermost token's. */
function flatten(nodes, cls) {
  const out = [];
  for (const node of nodes) {
    if (node.type === "text") out.push([cls, node.value]);
    else {
      const names = (node.properties?.className || []).map((c) => c.replace(/^hljs-/, ""));
      const mapped = names.map((n) => TOKEN_CLASSES[n]).find(Boolean) || cls;
      out.push(...flatten(node.children, mapped));
    }
  }
  return out;
}

function mathml(tex, display) {
  let html;
  try {
    html = temml.renderToString(tex, { displayMode: display, annotate: true, xml: true });
  } catch {
    return text(display ? `$$${tex}$$` : `$${tex}$`);
  }
  html = html.replace(/^<math[^>]*>/, `<math display="${display ? "block" : "inline"}" xmlns="http://www.w3.org/1998/Math/MathML">`);
  return { type: "raw", value: html };
}
