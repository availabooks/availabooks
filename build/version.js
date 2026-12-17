// The build library's version, stamped into every published book's build.json
// so a site can tell which build made it. Bump it when a change alters the
// HTML a book builds to.
export const BUILD_VERSION = "2.0.0";

// What converts markdown, recorded in build.json. Until 2.0.0 it was pandoc
// 3.14 (pandoc.wasm, with a figure filter standing in for pandoc-crossref);
// remark writes the same HTML, paragraph for paragraph (docs/remark-plan.md).
export const CONVERTER = "remark";
