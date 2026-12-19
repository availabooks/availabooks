import yaml from "js-yaml";

import { listChapters, listAssessments, listFormalFigures, versionNames } from "./book.js";
import { loadFragment } from "./html.js";
import { protectCircuitLabDivs, REMOVED_MODULES } from "./markdown.js";
import { baseForId, versionEntriesFor, renderChapterHtml, readChapter } from "./chapters.js";
import { narrationProblems } from "./narration-config.js";

// Lints a book for the mistakes authoring-chapters.md warns fail *silently* —
// the build succeeds, the page is just wrong — plus anything that would make
// the build itself fail. Each problem points at a file and, when it can be
// found, a line, so an agent (or a person) can go straight to it.

/**
 * @typedef {object} Problem
 * @property {"error" | "warning"} severity
 * @property {string} rule - Short id, e.g. "book-link".
 * @property {string} file - Path relative to the book folder.
 * @property {number} [line] - 1-based.
 * @property {string} message
 */

/**
 * The chapter's lines with everything that isn't prose blanked out —
 * fenced code blocks (including the YAML bodies of circuit-lab/tutor/act
 * divs, which the build turns into code blocks too), inline code spans,
 * YAML front matter, HTML comments —
 * keeping each line's length and the line count, so regexes only match
 * real markdown and still report the right line.
 * @param {string} markdown
 */
function proseLines(markdown) {
  const lines = protectCircuitLabDivs(markdown).split(/\r?\n/);
  const blank = (line) => line.replace(/[^\s]/g, " ");
  let fence = null;
  let inFrontMatter = lines[0] !== undefined && lines[0].trim() === "---";
  let inComment = false;
  return lines.map((line, index) => {
    if (inFrontMatter) {
      if (index > 0 && /^(---|\.\.\.)\s*$/.test(line)) {
        inFrontMatter = false;
      }
      return blank(line);
    }
    const fenceMatch = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
    if (fence) {
      if (fenceMatch && fenceMatch[1][0] === fence[0] && fenceMatch[1].length >= fence.length) {
        fence = null;
      }
      return blank(line);
    }
    if (fenceMatch) {
      fence = fenceMatch[1];
      return blank(line);
    }
    let out = line;
    if (inComment) {
      const end = out.indexOf("-->");
      if (end === -1) {
        return blank(out);
      }
      out = blank(out.slice(0, end + 3)) + out.slice(end + 3);
      inComment = false;
    }
    out = out.replace(/<!--.*?-->/g, (m) => blank(m));
    const open = out.indexOf("<!--");
    if (open !== -1) {
      inComment = true;
      out = out.slice(0, open) + blank(out.slice(open));
    }
    return out.replace(/(`+)(?:(?!\1).)+?\1/g, (m) => blank(m));
  });
}

/** 1-based number of the first line containing `needle`, or undefined. */
function lineOf(lines, needle) {
  const index = lines.findIndex((line) => line.includes(needle));
  return index === -1 ? undefined : index + 1;
}

/** 1-based line number of a character offset in `text`. */
function lineAtOffset(text, offset) {
  return text.slice(0, offset).split("\n").length;
}

function isExternal(src) {
  return /^([a-z][a-z0-9+.-]*:|\/\/)/i.test(src);
}

/**
 * Checks that need only the markdown: front matter, stray H1s, footnotes,
 * images, duplicate figure ids.
 * @param {import("./book.js").BookFiles} book
 * @param {string} rel - Chapter path relative to the book's root.
 * @param {string} markdown
 * @param {(p: Problem) => void} report
 */
function checkMarkdown(book, rel, markdown, report) {
  const rawLines = markdown.split(/\r?\n/);
  const lines = proseLines(markdown);

  if (rawLines[0] !== undefined && rawLines[0].trim() === "---") {
    const end = rawLines.findIndex((line, i) => i > 0 && /^(---|\.\.\.)\s*$/.test(line));
    if (end === -1) {
      report({ severity: "error", rule: "front-matter", file: rel, line: 1, message: "Front matter opened with --- but never closed." });
    } else {
      try {
        yaml.load(rawLines.slice(1, end).join("\n"));
      } catch (error) {
        const line = error.mark ? error.mark.line + 2 : 1;
        report({ severity: "error", rule: "front-matter", file: rel, line, message: `Front matter isn't valid YAML: ${error.reason || error.message}` });
      }
    }
  }

  lines.forEach((line, i) => {
    if (/^\s{0,3}#(\s|$)/.test(line)) {
      report({
        severity: "error", rule: "no-h1", file: rel, line: i + 1,
        message: "Chapters never contain a # H1 — the build adds the chapter title. Use ## for sections.",
      });
    } else if (/^\s{0,3}=+\s*$/.test(line) && i > 0 && lines[i - 1].trim() && !/^\s{0,3}[-*_|:]/.test(lines[i - 1])) {
      report({
        severity: "error", rule: "no-h1", file: rel, line: i,
        message: "This line is underlined with ===, which makes it an H1. Use ## for sections.",
      });
    }
  });

  // Footnotes: every [^x] needs exactly one [^x]: in the same file.
  const defs = new Map();
  const refs = new Map();
  lines.forEach((line, i) => {
    const def = /^\s{0,3}\[\^([^\]\s]+)\]:/.exec(line);
    if (def) {
      if (defs.has(def[1])) {
        report({ severity: "error", rule: "footnote", file: rel, line: i + 1, message: `Footnote [^${def[1]}] is defined more than once (first on line ${defs.get(def[1])}).` });
      } else {
        defs.set(def[1], i + 1);
      }
    }
    const body = def ? line.slice(def[0].length) : line;
    for (const ref of body.matchAll(/\[\^([^\]\s]+)\](?!:)/g)) {
      if (!refs.has(ref[1])) {
        refs.set(ref[1], i + 1);
      }
    }
  });
  for (const [id, line] of refs) {
    if (!defs.has(id)) {
      report({ severity: "error", rule: "footnote", file: rel, line, message: `Footnote [^${id}] has no [^${id}]: definition in this chapter.` });
    }
  }
  for (const [id, line] of defs) {
    if (!refs.has(id)) {
      report({ severity: "warning", rule: "footnote", file: rel, line, message: `Footnote [^${id}]: is defined but never referenced.` });
    }
  }

  // Retired modules (markdown.js's REMOVED_MODULES): the build leaves their blocks out.
  const RETIRED = {
    abby: "AbilityBy embeds are no longer supported, so this block is left out of the page. Remove it.",
    "abby-assignment": "Graded AbilityBy orals are no longer supported, so this block is left out of the page. Remove it.",
    auth: "The sign-in panel is gone (readers sign in from the page header), so this block is left out of the page. Remove it.",
  };
  rawLines.forEach((line, i) => {
    const imports = /^\s*_\$_import:\s*(.*)$/.exec(line);
    if (imports) {
      for (const name of imports[1].split(",").map((n) => n.trim())) {
        if (REMOVED_MODULES.has(name)) {
          report({ severity: "warning", rule: "retired-module", file: rel, line: i + 1, message: `_$_import: ${name} loads nothing now. ${RETIRED[name]}` });
        }
      }
      return;
    }
    const fence = /^\s{0,3}(`{3,}|~{3,})\s*\{?\s*\.?(abby|auth)\b/.exec(line);
    const div = /^\s{0,3}:{3,}\s*\{?[^}\n]*\.?\babby-assignment\b/.exec(line);
    const name = fence ? fence[2] : div ? "abby-assignment" : null;
    if (name) {
      report({ severity: "warning", rule: "retired-module", file: rel, line: i + 1, message: RETIRED[name] });
    }
    // a-quiz's graded mode sent scores to the app; the build makes every quiz practice
    const quiz = /^\s{0,3}(`{3,}|~{3,})\s*\{?\s*\.?a-quiz\b(.*)$/.exec(line);
    if (quiz && /(^|[\s{])(submit|assessment-id|origin)\b/.test(quiz[2])) {
      report({
        severity: "warning", rule: "retired-module", file: rel, line: i + 1,
        message: "Quizzes are practice only now: submit, assessment-id and origin are ignored. Remove them.",
      });
    }
  });

  // Images: local ones must exist, and live under images/ written relatively.
  lines.forEach((line, i) => {
    const sources = [
      ...[...line.matchAll(/!\[[^\]]*\]\(\s*<?([^)\s>]+)/g)].map((m) => m[1]),
      ...[...line.matchAll(/<img\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/gi)].map((m) => m[1]),
    ];
    for (const src of sources) {
      if (isExternal(src)) {
        continue;
      }
      const clean = src.split(/[?#]/)[0];
      let decoded = clean;
      try {
        decoded = decodeURI(clean);
      } catch {
        // Keep the raw path; the existence check below reports it.
      }
      if (/^(\/|\.\/)/.test(clean)) {
        report({ severity: "warning", rule: "image-path", file: rel, line: i + 1, message: `Write image paths as images/<file> (no leading / or ./): ${src}` });
      }
      if (!book.has(decoded.replace(/^\/+/, "").replace(/^\.\//, ""))) {
        report({ severity: "error", rule: "image-missing", file: rel, line: i + 1, message: `Image not found: ${src}` });
      }
    }
  });

  const seen = new Map();
  for (const { figureId } of listFormalFigures(lines.join("\n"))) {
    const needle = `#fig:${figureId}`;
    if (seen.has(figureId)) {
      const second = lines.findIndex((line, i) => i + 1 > seen.get(figureId) && line.includes(needle));
      report({ severity: "error", rule: "figure-id", file: rel, line: second === -1 ? undefined : second + 1, message: `Figure id fig:${figureId} is used more than once in this chapter.` });
    } else {
      seen.set(figureId, lineOf(lines, needle));
    }
  }
}

/**
 * Checks that need the chapter built — unresolved figure refs, malformed
 * figure attributes, book-links and figure-links to nowhere, and chapters that
 * couldn't be converted — mapping each back to a markdown line.
 * @param {import("./book.js").BookFiles} book
 * @param {object} config
 * @param {string} base
 * @param {string} rel
 * @param {string} markdown
 * @param {string[]} bases
 * @param {(p: Problem) => void} report
 */
function checkRendered(book, config, base, rel, markdown, bases, report) {
  const lines = proseLines(markdown);
  let html;
  try {
    html = renderChapterHtml(book, config, base, { rewriteLinks: false });
  } catch (error) {
    const message = String(error.message || error);
    const lineMatch = /line (\d+)/i.exec(message);
    report({
      severity: "error", rule: "convert", file: rel, line: lineMatch ? Number(lineMatch[1]) : undefined,
      message: message.split("\n").slice(0, 6).join("\n"),
    });
    return;
  }
  const $ = loadFragment(html);
  const text = $.root().text();

  for (const match of text.matchAll(/¿((?:fig|tbl|eq|sec|lst):[^?\s]+)\?/g)) {
    report({
      severity: "error", rule: "figure-ref", file: rel, line: lineOf(lines, `@${match[1]}`),
      message: `[@${match[1]}] doesn't match any {#${match[1]}} in this chapter (renders as "¿${match[1]}?"). For a figure in another chapter, use a {.figure-link}.`,
    });
  }

  for (const match of text.matchAll(/\{[^{}]*#fig:[^{}]*\}/g)) {
    report({
      severity: "error", rule: "figure-id", file: rel, line: lineOf(lines, match[0]),
      message: `Malformed figure attribute ${match[0]} shows up as literal text. Figure ids must be one token: lowercase letters, digits, and hyphens.`,
    });
  }

  // Which version(s) this chapter is built in decides which ids its links can
  // reach. A chapter in no version can link to any declared chapter.
  const entries = versionEntriesFor(config, base, bases);
  const scopes = entries.length
    ? entries.map(({ version, versionChapters }) => ({ version, ids: new Set(versionChapters.map((c) => c.id)) }))
    : [{ version: null, ids: new Set(versionNames(config).flatMap((v) => (config.versions[v].chapters || []).map((c) => c.id))) }];
  const missingFrom = (id) => scopes.filter((scope) => !scope.ids.has(id)).map((scope) => scope.version);
  const where = (versions) => (versions.length && versions[0] !== null && versionNames(config).length > 1 ? ` (in version ${versions.join(", ")})` : "");

  $("a.book-link").each((_, el) => {
    const href = ($(el).attr("href") || "").trim();
    const missing = missingFrom(href);
    if (missing.length) {
      report({
        severity: "error", rule: "book-link", file: rel, line: lineOf(lines, `](${href})`),
        message: `.book-link to '${href}' doesn't match any chapter id in config.json${where(missing)}, so it stays a broken link.`,
      });
    }
  });

  $("a.figure-link").each((_, el) => {
    const href = ($(el).attr("href") || "").trim();
    const [targetId, anchor = ""] = href.split("#");
    const line = lineOf(lines, `](${href})`);
    const missing = missingFrom(targetId);
    if (missing.length) {
      report({ severity: "error", rule: "figure-link", file: rel, line, message: `.figure-link to chapter '${targetId}' doesn't match any chapter id in config.json${where(missing)}.` });
      return;
    }
    const figureId = anchor.replace(/^fig:/, "");
    const targetBase = baseForId(bases, targetId);
    const targetMarkdown = targetBase && readChapter(book, targetBase);
    if (!anchor.startsWith("fig:") || !targetMarkdown || !listFormalFigures(targetMarkdown).some((f) => f.figureId === figureId)) {
      report({ severity: "error", rule: "figure-link", file: rel, line, message: `.figure-link to '${href}': chapter '${targetId}' has no figure {#${anchor || "fig:?"}}.` });
    }
  });
}

/**
 * Finds `"id": "<id>"` in config.json's text for a line number.
 * @param {string} configText
 * @param {string} id
 */
function configLineOfId(configText, id) {
  const re = new RegExp(`"id"\\s*:\\s*${JSON.stringify(id).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`);
  const match = re.exec(configText);
  return match ? lineAtOffset(configText, match.index) : undefined;
}

/**
 * Checks config.json's chapter lists against the chapter files.
 * @returns {object | null} The parsed config, or null when it can't be read.
 */
function checkConfig(book, bases, report) {
  const file = "config.json";
  const text = book.text(file);
  if (text === null) {
    report({ severity: "error", rule: "config", file, message: "No config.json in the book's repository." });
    return null;
  }
  let config;
  try {
    config = JSON.parse(text);
  } catch (error) {
    const pos = /position (\d+)/.exec(error.message);
    report({ severity: "error", rule: "config", file, line: pos ? lineAtOffset(text, Number(pos[1])) : undefined, message: `config.json isn't valid JSON: ${error.message}` });
    return null;
  }

  if (!config.title) {
    report({ severity: "warning", rule: "config", file, message: "config.json has no \"title\"." });
  }
  if (!config.appSlug) {
    report({ severity: "warning", rule: "config", file, message: "config.json has no \"appSlug\" — publishing needs it." });
  }
  if (typeof config.availabooksVersion !== "number") {
    report({ severity: "warning", rule: "config", file, message: "config.json has no \"availabooksVersion\": 1, so Author Tools won't list this book." });
  }
  if (config.authorBios !== undefined) {
    const bios = config.authorBios;
    if (!bios || typeof bios !== "object" || Array.isArray(bios)) {
      report({ severity: "warning", rule: "config", file, message: "config.json's \"authorBios\" must be an object keyed by author name, such as { \"Ada Lovelace\": { \"photo\": \"ada.jpg\", \"bio\": \"...\" } }." });
    } else {
      const authors = Array.isArray(config.authors) ? config.authors : [];
      for (const [name, entry] of Object.entries(bios)) {
        if (!authors.includes(name)) {
          report({ severity: "warning", rule: "config", file, message: `config.json's authorBios has '${name}', who isn't in "authors", so readers don't see it.` });
        }
        if (entry?.photo && !book.has(`images/${entry.photo}`)) {
          report({ severity: "warning", rule: "config", file, message: `config.json's photo for ${name}, '${entry.photo}', is not in images/.` });
        }
      }
    }
  }
  for (const message of narrationProblems(config)) {
    report({ severity: "warning", rule: "config", file, message: `config.json: ${message}` });
  }
  const versions = versionNames(config);
  if (!versions.length) {
    report({ severity: "error", rule: "config", file, message: "config.json has no \"versions\", so the build has no chapters to publish." });
  }

  const used = new Set();
  for (const version of versions) {
    const chapters = config.versions[version].chapters;
    if (!Array.isArray(chapters)) {
      report({ severity: "error", rule: "config", file, message: `versions.${version}.chapters must be an array.` });
      continue;
    }
    const ids = new Map();
    const filenames = new Map();
    chapters.forEach((chapter, index) => {
      const label = `versions.${version}.chapters[${index}]`;
      const line = chapter.id ? configLineOfId(text, chapter.id) : undefined;
      for (const key of ["id", "title", "filename"]) {
        if (!chapter[key]) {
          report({ severity: "error", rule: "config", file, line, message: `${label} has no "${key}".` });
        }
      }
      if (!chapter.id) {
        return;
      }
      if (ids.has(chapter.id)) {
        report({ severity: "error", rule: "config", file, line, message: `Chapter id '${chapter.id}' appears twice in version ${version}.` });
      }
      ids.set(chapter.id, true);
      if (chapter.filename) {
        if (filenames.has(chapter.filename)) {
          report({ severity: "error", rule: "config", file, line, message: `Filename '${chapter.filename}' is used by two chapters in version ${version}.` });
        }
        filenames.set(chapter.filename, true);
      }
      const base = baseForId(bases, chapter.id);
      if (!base) {
        report({
          severity: "error", rule: "chapter-id", file, line,
          message: `Chapter id '${chapter.id}' (${label}) matches no file in chapters/ — an id must equal, or be the end of, a chapter file's name.`,
        });
        return;
      }
      used.add(base);
      const others = bases.filter((b) => b !== base && b.endsWith(chapter.id));
      if (base !== chapter.id && others.length) {
        report({ severity: "warning", rule: "chapter-id", file, line, message: `Chapter id '${chapter.id}' is the end of several files (${[base, ...others].join(", ")}); it resolves to ${base}.` });
      }
    });
  }

  for (const base of bases) {
    if (versions.length && !used.has(base)) {
      report({ severity: "warning", rule: "unlisted-chapter", file: `chapters/${base}.md`, message: "This chapter isn't listed in any config.json version, so it isn't built or published." });
    }
  }
  return config;
}

/** Each assessments/*.json must parse. */
function checkAssessments(book, report) {
  for (const name of listAssessments(book)) {
    if (!name.endsWith(".json")) {
      continue;
    }
    const rel = `assessments/${name}`;
    const text = book.read(rel);
    try {
      const data = JSON.parse(text);
      if (!data || typeof data !== "object" || !data.title) {
        report({ severity: "warning", rule: "assessment", file: rel, message: "Assessment has no \"title\"." });
      }
    } catch (error) {
      const pos = /position (\d+)/.exec(error.message);
      report({ severity: "error", rule: "assessment", file: rel, line: pos ? lineAtOffset(text, Number(pos[1])) : undefined, message: `Not valid JSON: ${error.message}` });
    }
  }
}

/**
 * Lints a book.
 * @param {import("./book.js").BookFiles} book
 * @param {{ chapters?: string[], render?: boolean, log?: (text: string) => void }} [options]
 *   chapters: only these chapter bases (config and assessments are still checked).
 *   render: also build each chapter (the default), the only way to catch broken
 *   figure refs and links. With false, only the markdown-level checks run.
 * @returns {Promise<{ problems: Problem[], chaptersChecked: number, errors: number, warnings: number }>}
 */
function checkBook(book, options = {}) {
  const { render = true, log = () => {} } = options;
  const problems = [];
  const report = (problem) => problems.push(problem);
  const bases = listChapters(book);

  const config = checkConfig(book, bases, report);
  checkAssessments(book, report);
  const targets = options.chapters ? bases.filter((base) => options.chapters.includes(base)) : bases;

  for (const base of targets) {
    const rel = `chapters/${base}.md`;
    const markdown = readChapter(book, base);
    if (markdown === null) {
      report({ severity: "error", rule: "read", file: rel, message: "Couldn't read this chapter file." });
      continue;
    }
    checkMarkdown(book, rel, markdown, report);
    if (render && config) {
      log(`Checking ${rel}...`);
      checkRendered(book, config, base, rel, markdown, bases, report);
    }
  }

  problems.sort((a, b) => a.file.localeCompare(b.file, undefined, { numeric: true }) || (a.line || 0) - (b.line || 0));
  // One problem per (file, line, rule, message): a chapter in several
  // versions can otherwise report the same broken link once per version.
  const unique = problems.filter((p, i) => {
    const key = `${p.file}|${p.line}|${p.rule}|${p.message}`;
    return problems.findIndex((q) => `${q.file}|${q.line}|${q.rule}|${q.message}` === key) === i;
  });
  return {
    problems: unique,
    chaptersChecked: targets.length,
    errors: unique.filter((p) => p.severity === "error").length,
    warnings: unique.filter((p) => p.severity === "warning").length,
  };
}

export { checkBook, proseLines };
