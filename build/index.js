// The Availabooks book build library: everything that turns a book's source
// files into its finished site. Runs unchanged in a browser (a Web Worker in
// the author tools) and in Node (tests, and any tool that wants the identical
// build).
//
//   const pandoc = await loadPandoc(wasmBytes);
//   const book = new BookFiles(filesByPath);
//   const config = readConfig(book);
//   const report = checkBook(book, { pandoc });
//   const site = await buildBook({ book, config, pandoc, template, slug, target });

import { createPandoc } from "./pandoc/wasm.js";

export { BookFiles, readConfig, listChapters, versionNames } from "./book.js";
export { buildBook, catalogEntryFor, templateUrlFor, systemVersionFor, clipIdsInHtml, SYSTEM_FILES_ORIGIN } from "./build.js";
export { checkBook } from "./check.js";
export { narrationProblems } from "./narration-config.js";
export { renderChapterHtml, htmlToText } from "./chapters.js";
export { BUILD_VERSION, PANDOC_VERSION } from "./version.js";

/**
 * Starts pandoc.wasm. Conversions are remembered, so checking a book and then
 * building it converts each chapter once.
 * @param {ArrayBuffer | Uint8Array | WebAssembly.Module} wasm - vendor/pandoc/pandoc.wasm.
 * @returns {Promise<import("./pandoc.js").Pandoc>}
 */
export async function loadPandoc(wasm) {
  const pandoc = await createPandoc(wasm);
  const cache = new Map();
  const MAX = 400;
  return {
    convert(options, stdin, files) {
      const key = `${JSON.stringify(options)}\u0000${stdin}`;
      if (cache.has(key)) return cache.get(key);
      const result = pandoc.convert(options, stdin, files);
      cache.set(key, result);
      if (cache.size > MAX) cache.delete(cache.keys().next().value);
      return result;
    },
  };
}
