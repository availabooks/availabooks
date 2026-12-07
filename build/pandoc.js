// Markdown to HTML with pandoc, the way every Availabooks chapter is
// converted: markdown without smart quotes, sections numbered from the
// chapter's number, no line wrapping, and figures numbered by
// pandoc/figures.lua (in place of pandoc-crossref).
//
// The pandoc instance is passed in (see pandoc/wasm.js and loadPandoc in
// index.js), so the same code runs in a browser worker and in Node.

import FIGURES_LUA from "./pandoc/figures-lua.js";

/**
 * @typedef {{ convert: (options: object, stdin: string, files?: Record<string, string>) =>
 *   { stdout: string, stderr: string, warnings: object[] } }} Pandoc
 */

/**
 * @param {Pandoc} pandoc
 * @param {string} markdownText - Chapter markdown (may start with YAML front matter).
 * @param {number | string} chapterNumber - A number for a chapter; an appendix's
 *   letter, which leaves its sections unnumbered (pandoc offsets by integers only).
 * @returns {string} The HTML fragment, with \n line endings.
 */
export function convertMarkdownToHtml(pandoc, markdownText, chapterNumber) {
  // Chapter markdown never has a level-1 heading (prependChapterHeading adds
  // it after this), so the offset itself is the parent number of the H2s:
  // --number-offset=4 numbers them "4.1", "4.2", ...
  const numbered = Number.isInteger(chapterNumber);
  const options = {
    from: "markdown-smart",
    to: "html",
    filters: ["figures.lua"],
    wrap: "none",
    ...(numbered ? { "number-sections": true, "number-offset": [chapterNumber] } : {}),
  };
  const result = pandoc.convert(options, markdownText, { "figures.lua": FIGURES_LUA });
  if (!result.stdout && result.stderr) {
    throw new Error(`pandoc failed: ${result.stderr.trim()}`);
  }
  return result.stdout.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
}
