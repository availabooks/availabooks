// The Availabooks book build library: everything that turns a book's source
// files into its finished site. Runs unchanged in a browser (a Web Worker in
// the author tools) and in Node (tests, and any tool that wants the identical
// build).
//
//   const book = new BookFiles(filesByPath);
//   const config = readConfig(book);
//   const report = checkBook(book);
//   const site = await buildBook({ book, config, template, slug, target });

export { BookFiles, readConfig, listChapters, versionNames } from "./book.js";
export { buildBook, catalogEntryFor, templateUrlFor, systemVersionFor, clipIdsInHtml, SYSTEM_FILES_ORIGIN } from "./build.js";
export { checkBook } from "./check.js";
export { narrationProblems } from "./narration-config.js";
export { renderChapterHtml, htmlToText } from "./chapters.js";
export { BUILD_VERSION, CONVERTER } from "./version.js";
export { markdownToHtml } from "./remark/index.js";
export { htmlToMarkdown } from "./remark/to-markdown.js";
