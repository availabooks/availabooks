import { chapterPath, listChapters, versionNames } from "./book.js";
import { localChapterHtml } from "./markdown.js";
import { chapterNumberFromFilename, chapterDisplayNumber, rewriteBookLinks, loadFragment } from "./html.js";

/**
 * Whether config.json's chapter `id` refers to the chapter file `base` — the
 * same rule as book.js's sourceBaseForChapterId: an exact match, or `id` as a
 * suffix of the file's basename ("introduction" matches "01-introduction").
 * @param {string} id
 * @param {string} base
 */
function idMatchesBase(id, base) {
  return base === id || base.endsWith(id);
}

/**
 * The chapter file a config.json chapter id resolves to, or undefined — an
 * exact match wins over a suffix match, as in sourceBaseForChapterId.
 * @param {string[]} bases - From listChapters.
 * @param {string} id
 */
function baseForId(bases, id) {
  return bases.find((base) => base === id) || bases.find((base) => base.endsWith(id));
}

/**
 * Every place a chapter file appears in config.json's versions: one entry per
 * version that lists it.
 * @param {object} config
 * @param {string} base - Chapter file basename, e.g. "01-introduction".
 * @param {string[]} bases - All chapter bases (from listChapters), so a suffix
 *   id only counts for the file it actually resolves to.
 * @returns {{ version: string, entry: object, versionChapters: object[] }[]}
 */
function versionEntriesFor(config, base, bases) {
  const found = [];
  for (const version of versionNames(config)) {
    const versionChapters = config.versions[version].chapters || [];
    const entry = versionChapters.find((chapter) => chapter.id && baseForId(bases, chapter.id) === base);
    if (entry) {
      found.push({ version, entry, versionChapters });
    }
  }
  return found;
}

/**
 * The number the build gives a chapter: its published filename's number
 * ("4.html" → 4), or a letter for an appendix. Mirrors build.js.
 * @param {object} entry - config.json chapter entry.
 * @param {object[]} versionChapters
 */
function chapterNumberFor(entry, versionChapters) {
  return entry.appendix
    ? chapterDisplayNumber(entry, versionChapters)
    : Number(chapterNumberFromFilename(entry.filename));
}

/**
 * A chapter's body HTML as the build produces it (pandoc + the figure filter +
 * the pre-process pass + figure numbering + book-link rewriting), without the
 * page template around it. Uses the first version that lists the chapter for
 * numbering and link targets.
 * @param {import("./book.js").BookFiles} book
 * @param {object} config
 * @param {string} base - Chapter file basename.
 * @param {import("./pandoc.js").Pandoc} pandoc
 * @param {{ rewriteLinks?: boolean }} [options] - rewriteLinks: false leaves
 *   `.book-link` hrefs as the bare chapter ids written in the markdown.
 */
function renderChapterHtml(book, config, base, pandoc, options = {}) {
  const [first] = versionEntriesFor(config, base, listChapters(book));
  if (!first) {
    return localChapterHtml(book, base, undefined, pandoc);
  }
  const html = localChapterHtml(book, base, chapterNumberFor(first.entry, first.versionChapters), pandoc);
  if (options.rewriteLinks === false) {
    return html;
  }
  return rewriteBookLinks(html, config.chapterLabel || "Chapter", first.versionChapters);
}

const BLOCK_ELEMENTS = "p, h1, h2, h3, h4, h5, h6, li, blockquote, pre, figcaption, tr, div, dt, dd, br";

/**
 * Readable plain text of rendered chapter HTML: one block per paragraph,
 * heading, list item, etc., with figure numbers and resolved links as the
 * reader sees them.
 * @param {string} html
 */
function htmlToText(html) {
  const $ = loadFragment(html);
  $("script, style, button").remove();
  $("li").each((_, el) => {
    $(el).prepend("- ");
  });
  $(BLOCK_ELEMENTS).each((_, el) => {
    $(el).append("\n");
  });
  return $.root()
    .text()
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/\n\n(?=- )/g, "\n")
    .trim();
}

/**
 * A chapter's markdown, or null when there is no such file.
 * @param {import("./book.js").BookFiles} book
 * @param {string} base
 */
function readChapter(book, base) {
  return book.text(chapterPath(base));
}

export { idMatchesBase, baseForId, versionEntriesFor, chapterNumberFor, renderChapterHtml, htmlToText, readChapter };
