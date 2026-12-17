// HTML back to markdown, for editing in the preview (author/js/views/preview-edit.js): a paragraph,
// heading, list, quote or table the author typed into becomes the markdown that's saved. It writes the
// markdown books are written in: *emphasis*, **strong**, - bullets, pipe tables, $math$, ~sub~ and
// ^sup^. Raw HTML, divs, spans and attributes are left out, so an edit can only ever be text and its
// formatting. Before anything is saved, the editor checks that this markdown builds back into the
// same HTML (markdownToHtml), and opens the block as text when it doesn't.

import { fromHtml } from "hast-util-from-html";
import { defaultHandlers as hastHandlers, toMdast } from "hast-util-to-mdast";
import { defaultHandlers as markdownHandlers, toMarkdown } from "mdast-util-to-markdown";
import { gfmToMarkdown } from "mdast-util-gfm";
import { mathToMarkdown } from "mdast-util-math";
import { toString as hastText } from "hast-util-to-string";

/** The TeX a MathML element was made from (temml writes it in an annotation). */
function texOf(node) {
  let tex = null;
  const walk = (n) => {
    if (tex !== null) return;
    if (n.type === "element" && n.tagName === "annotation" && n.properties?.encoding === "application/x-tex") tex = hastText(n);
    else n.children?.forEach(walk);
  };
  walk(node);
  return tex;
}

// How each HTML element the build writes becomes markdown, where hast-util-to-mdast's own way differs.
const handlers = {
  math(state, node) {
    const tex = texOf(node);
    if (tex === null) return undefined;
    const block = node.properties?.display === "block";
    const result = { type: block ? "math" : "inlineMath", value: tex.trim() };
    state.patch(node, result);
    return result;
  },
  sub(state, node) {
    return { type: "pandocScript", marker: "~", children: state.all(node) };
  },
  sup(state, node) {
    return { type: "pandocScript", marker: "^", children: state.all(node) };
  },
  // A span with attributes is written as pandoc's bracketed span, [words]{#id .class key=value}, as pandoc
  // wrote it (fithian's {lang=la}, lowth's page anchors []{#Page_40} and {.smcap}). One without attributes is
  // just its words.
  span(state, node) {
    const attributes = spanAttributes(node.properties || {});
    if (!attributes) return state.all(node);
    return { type: "bracketedSpan", attributes, children: state.all(node) };
  },
  // A list item is loose (blank lines between its blocks) only when its words are in <p>s, as pandoc writes it.
  li(state, node) {
    const item = hastHandlers.li(state, node);
    if (item) item.spread = node.children.some((child) => child.type === "element" && child.tagName === "p");
    return item;
  },
  ul(state, node) {
    return tightness(hastHandlers.ul(state, node));
  },
  // A lettered list (<ol type="a">) keeps its letters: see listItem below.
  ol(state, node) {
    const list = tightness(hastHandlers.ol(state, node));
    const type = node.properties?.type;
    if (list && (type === "a" || type === "A")) list.data = { ...list.data, letters: type };
    return list;
  },
  // A line break that ends a paragraph, or starts one: pandoc's markdown writes it as a "\" at the end of the
  // line, and markdown would drop a break at either edge of a paragraph otherwise.
  "ab-end-break"() {
    return { type: "edgeBreak", value: "\\" };
  },
  "ab-start-break"() {
    return { type: "edgeBreak", value: "\\\n" };
  },
};

/** A list is loose when any of its items is. */
function tightness(list) {
  if (list && list.type === "list") list.spread = list.children.some((item) => item.spread);
  return list;
}

/** A span's attributes as pandoc writes them, {#id .class key=value}, or null when it has none. */
function spanAttributes(properties) {
  const parts = [];
  if (properties.id) parts.push(`#${properties.id}`);
  for (const name of [].concat(properties.className || [])) parts.push(`.${name}`);
  for (const [key, value] of Object.entries(properties)) {
    if (key === "id" || key === "className") continue;
    // hast names data-foo-bar dataFooBar; pandoc writes unknown attributes back without the data- prefix.
    const name = /^data[A-Z]/.test(key) ? key.slice(4).replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`).slice(1) : key;
    const text = String(value);
    parts.push(/^[\w.:/-]+$/.test(text) ? `${name}=${text}` : `${name}="${text.replace(/["\\]/g, "\\$&")}"`);
  }
  return parts.length ? `{${parts.join(" ")}}` : null;
}

const scriptToMarkdown = {
  handlers: {
    edgeBreak(node) {
      return node.value;
    },
    bracketedSpan(node, _, state, info) {
      const inner = state.containerPhrasing(node, { ...info, before: "[", after: "]" });
      return `[${inner}]${node.attributes}`;
    },
    listItem(node, parent, state, info) {
      const out = markdownHandlers.listItem(node, parent, state, info);
      const letters = parent?.data?.letters;
      if (!letters) return out;
      const n = (parent.start ?? 1) + parent.children.indexOf(node);
      const letter = String.fromCharCode((letters === "A" ? 65 : 97) + ((n - 1) % 26));
      // Pandoc wants two spaces after a capital letter and a period, so "A. Smith" isn't a list.
      return out.replace(/^\d+\. /, letters === "A" ? `${letter}.  ` : `${letter}. `);
    },
    pandocScript(node, _, state, info) {
      const inner = state.containerPhrasing(node, { ...info, before: node.marker, after: node.marker });
      // Pandoc's ~sub~ and ^sup^ can't hold a space unless it's escaped.
      return node.marker + inner.replace(/ /g, "\\ ") + node.marker;
    },
  },
};

/**
 * One piece of HTML (as the preview's editor sends it) as markdown.
 * @param {string} html
 * @returns {string}
 */
export function htmlToMarkdown(html) {
  const tree = fromHtml(String(html), { fragment: true });
  const widths = [];
  const prepare = (node, parent) => {
    if (node.type !== "element") return;
    // A task list's checkbox comes inside a label (<li><label><input …>words</label></li>): the label goes, so
    // hast-util-to-mdast finds the checkbox leading the item.
    if (node.tagName === "li") {
      node.children = node.children.flatMap((child) => (child.type === "element" && child.tagName === "label" ? child.children : [child]));
    }
    if (node.tagName === "table") {
      const cols = [];
      const walk = (n) => {
        if (n.type !== "element") return;
        if (n.tagName === "col") cols.push(Number(/width:\s*(\d+)%/.exec(String(n.properties?.style || ""))?.[1] || 0));
        else n.children?.forEach(walk);
      };
      node.children.forEach(walk);
      widths.push(cols.length && cols.every((w) => w > 0) ? cols : null);
    }
    if (node.tagName === "br" && parent?.type === "element" && /^(p|li|h[1-6]|td|th)$/.test(parent.tagName)) {
      const at = parent.children.indexOf(node);
      const blank = (k) => k.type === "text" && !k.value.trim();
      if (parent.children.slice(at + 1).every(blank)) node.tagName = "ab-end-break";
      else if (parent.children.slice(0, at).every(blank)) node.tagName = "ab-start-break";
    }
    node.children?.forEach((child) => prepare(child, node));
  };
  tree.children.forEach((child) => prepare(child, tree));
  // A cell's alignment comes as style="text-align: …" (the book's HTML and the editor both write it so):
  // hast-util-to-mdast reads align.
  const align = (node) => {
    if (node.type === "element" && /^(th|td)$/.test(node.tagName)) {
      const m = /text-align:\s*(left|right|center)/.exec(String(node.properties?.style || ""));
      if (m) node.properties.align = m[1];
    }
    node.children?.forEach(align);
  };
  align(tree);
  const mdast = toMdast(tree, { handlers });
  const markdown = toMarkdown(mdast, {
    bullet: "-",
    emphasis: "*",
    strong: "*",
    fence: "`",
    fences: true,
    rule: "-",
    listItemIndent: "one",
    incrementListMarker: true,
    extensions: [gfmToMarkdown({ tablePipeAlign: false }), mathToMarkdown({ singleDollarTextMath: true }), scriptToMarkdown],
  });
  return withTableWidths(markdown, widths);
}

/**
 * Each table's separator line, with dashes that give its columns their widths again. Pandoc sizes a table's
 * columns from the separator's dashes when a line of it is wider than 72 characters, and leaves them to the
 * browser otherwise (remark/index.js tableWidths): a table that had widths gets a separator long enough, and
 * one that didn't gets short one.
 */
function withTableWidths(markdown, widths) {
  let k = 0;
  return markdown.replace(/^\|(?: *:?-+:? *\|)+$/gm, (line) => {
    const cells = line.slice(1, -1).split("|").map((cell) => cell.trim());
    const want = widths[k++];
    const dashes = want && want.length === cells.length ? dashesFor(want) : cells.map(() => 3);
    return `|${cells.map((cell, i) => {
      const left = cell.startsWith(":") ? ":" : "";
      const right = cell.endsWith(":") && cell.length > 1 ? ":" : "";
      return left + "-".repeat(Math.max(1, dashes[i] - left.length - right.length)) + right;
    }).join("|")}|`;
  });
}

/** Dash counts whose shares of their total, truncated to whole percents, are the widths; the line wider than 72. */
function dashesFor(percents) {
  for (let total = 80; total <= 2000; total++) {
    const dashes = percents.map((p) => Math.max(1, Math.round((p * total) / 100)));
    const sum = dashes.reduce((a, b) => a + b, 0);
    let shares = dashes.map((d) => d / sum);
    const all = shares.reduce((a, b) => a + b, 0);
    if (all > 1) shares = shares.map((w) => w / all);
    if (shares.every((w, i) => Math.trunc(100 * w) === percents[i])) return dashes;
  }
  return percents.map((p) => Math.max(3, p));
}
