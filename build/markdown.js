import yaml from "js-yaml";

import { markdownToHtml } from "./remark/index.js";
import { runPreProcess, prefixFigureNumbers } from "./html.js";
import { chapterPath } from "./book.js";

// Fenced-div classes whose body is YAML, not markdown: each is rewritten to a
// code fence of the same name before conversion (see protectCircuitLabDivs).
const YAML_DIV_CLASSES = ["circuit-lab", "tutor", "act"];
const CODE_FENCE_OPEN = /^(```+|~~~+)/;
const DIV_OPEN = /^(:+)\s*\{\s*([^}]*)\}\s*$/;
const DIV_CLOSE = /^(:+)\s*$/;

/**
 * Which YAML-bodied class a fenced div carries, and its attribute list
 * leftover after stripping that class — or null when the div is not one of
 * YAML_DIV_CLASSES.
 * @param {string} inner - Content between `{` and `}`.
 * @returns {{ name: string, leftover: string } | null}
 */
function yamlDivAttrs(inner) {
  for (const name of YAML_DIV_CLASSES) {
    const pattern = new RegExp(`(?:^|\\s)\\.${name}(?=\\s|$)`);
    if (pattern.test(inner)) {
      return { name, leftover: inner.replace(pattern, " ").replace(/\s+/g, " ").trim() };
    }
  }
  return null;
}

/**
 * Rewrites `::: {.circuit-lab ...}`, `::: {.tutor ...}`, and `::: {.act ...}`
 * YAML divs into fenced code blocks of the same name so the YAML is kept
 * as a `pre.circuit-lab` / `pre.tutor` / `pre.act`. Divs collapse to one
 * `<p>`, which neither client can parse. Existing ` ```circuit-lab `
 * fences, and any `:::` nested inside a code fence, are left unchanged.
 * @param {string} markdown - Chapter markdown.
 */
function protectCircuitLabDivs(markdown) {
  const source = String(markdown);
  const newlineMatch = /\r\n|\n|\r/.exec(source);
  const newline = newlineMatch ? newlineMatch[0] : "\n";
  const lines = source.split(/\r\n|\n|\r/);
  const out = [];
  let i = 0;
  let codeFence = null;

  while (i < lines.length) {
    const line = lines[i];

    if (codeFence) {
      out.push(line);
      if (line.startsWith(codeFence) && /^(```+|~~~+)\s*$/.test(line)) {
        codeFence = null;
      }
      i += 1;
      continue;
    }

    const codeOpen = CODE_FENCE_OPEN.exec(line);
    if (codeOpen) {
      codeFence = codeOpen[1];
      out.push(line);
      i += 1;
      continue;
    }

    const divOpen = DIV_OPEN.exec(line);
    const yamlDiv = divOpen ? yamlDivAttrs(divOpen[2]) : null;
    if (!divOpen || yamlDiv === null) {
      out.push(line);
      i += 1;
      continue;
    }

    const fenceLen = divOpen[1].length;
    const body = [];
    i += 1;
    while (i < lines.length) {
      const closer = DIV_CLOSE.exec(lines[i]);
      if (closer && closer[1].length >= fenceLen) {
        i += 1;
        break;
      }
      body.push(lines[i]);
      i += 1;
    }
    const info = yamlDiv.leftover ? `${yamlDiv.name} {${yamlDiv.leftover}}` : yamlDiv.name;
    out.push("```" + info);
    out.push(...body);
    out.push("```");
  }

  return out.join(newline);
}

/**
 * Pulls "_$_"-prefixed pre-process params out of a chapter's YAML frontmatter.
 * Mirrors tools/utils.py's getPreProcessArgs, including its lenient split-on-"---".
 * @param {string} fileContents - Full markdown file contents.
 */
function getPreProcessArgs(fileContents) {
  if (fileContents.trim().slice(0, 3) !== "---") {
    return {};
  }
  const parts = fileContents.split("---");
  const parsed = yaml.load(parts[1] || "") || {};
  const preProcessArgs = {};
  for (const [key, value] of Object.entries(parsed)) {
    if (key.slice(0, 3) === "_$_") {
      preProcessArgs[key.slice(3)] = value;
    }
  }
  return preProcessArgs;
}

/**
 * Converts a chapter's markdown to HTML. Mirrors tools/utils.py's
 * processDocument, minus its "import" module divs — the static-site build
 * now reads those straight from frontmatter (see chapterModules) and turns
 * them into <script> tags in the page's <head> instead of markers for a
 * runtime loader to find (see tools/system-files/<version>/template.html).
 * Circuit-lab fenced divs are rewritten to code fences first
 * (see protectCircuitLabDivs) so the YAML is kept as pre.circuit-lab.
 * @param {string} fileContents - Full markdown file contents.
 * @param {string} chapterBase - Chapter id without extension, e.g. '1'.
 * @param {number | string} [chapterNumber] - Sections are numbered from it ("4.1", "4.2", ...); an
 *   appendix's letter leaves them unnumbered. Defaults to Number(chapterBase),
 *   which only works when chapterBase is itself a plain number (e.g. '1' for
 *   1.md) — books whose chapter files are named descriptively (e.g.
 *   '01-welcome.md') must pass this explicitly (see staticSite.js's
 *   versioned build, which uses the chapter's position within its version).
 */
function processDocument(fileContents, chapterBase, chapterNumber = Number(chapterBase)) {
  // Chapter markdown never has a level-1 heading (prependChapterHeading adds it afterwards), so the
  // chapter's number is the parent number of its H2s.
  const html = markdownToHtml(protectCircuitLabDivs(fileContents), {
    chapterNumber: Number.isInteger(chapterNumber) ? chapterNumber : undefined,
  });
  return html.replace(/\r\n?/g, "\n");
}

// Older module names that now load another file. `knowledge-check` became
// RECAP (recap.js).
const MODULE_ALIASES = { "knowledge-check": "recap" };

// Modules that are gone: AbilityBy embeds and orals, and the app's sign-in
// panel. Chapters that still import them load nothing for them; the build
// drops their blocks (html.js's removeRetiredBlocks) and `availabooks check`
// warns (check.js).
const REMOVED_MODULES = new Set(["abby", "abby-assignment", "auth"]);

/**
 * Module names declared in a chapter's frontmatter (`_$_import: a, b`), used
 * to generate that chapter's <script> tags for the static site's <head>.
 * @param {import("./book.js").BookFiles} book
 * @param {string} chapterBase - Chapter file name without .md.
 */
function chapterModules(book, chapterBase) {
  const fileContents = book.read(chapterPath(chapterBase));
  const { import: importValue } = getPreProcessArgs(fileContents);
  if (!importValue) {
    return [];
  }
  const names = String(importValue)
    .split(",")
    .map((name) => name.trim())
    .filter((name) => name && !REMOVED_MODULES.has(name))
    .map((name) => MODULE_ALIASES[name] || name);
  return [...new Set(names)];
}

/**
 * Converts a local markdown chapter to HTML the same way a published post
 * would render, including the ai-conversation preprocessing pass. Pure (no
 * vscode dependency) so it's usable from both the vscode-aware publish path
 * and the static-site build path.
 * @param {import("./book.js").BookFiles} book
 * @param {string} chapterBase - Chapter file name without .md.
 * @param {number | string} [chapterNumber] - See processDocument. Also used to prefix
 *   this chapter's formal figure numbers (see html.js's prefixFigureNumbers).
 */
function localChapterHtml(book, chapterBase, chapterNumber) {
  const fileContents = book.read(chapterPath(chapterBase));
  const resolvedChapterNumber = chapterNumber === undefined ? Number(chapterBase) : chapterNumber;
  const html = processDocument(fileContents, chapterBase, resolvedChapterNumber);
  return runPreProcess(prefixFigureNumbers(html, resolvedChapterNumber));
}

export {
  REMOVED_MODULES,
  getPreProcessArgs,
  processDocument,
  protectCircuitLabDivs,
  chapterModules,
  localChapterHtml,
};
