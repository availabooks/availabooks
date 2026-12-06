// The build library's version, stamped into every published book's build.json
// so a site can tell which build made it. Bump it when a change alters the
// HTML a book builds to.
export const BUILD_VERSION = "1.0.0";

// The pandoc release whose WebAssembly build the library runs
// (scripts/fetch-pandoc.mjs). The figure filter (pandoc/figures.lua) was
// checked against pandoc-crossref v0.3.26 built with this pandoc.
export const PANDOC_VERSION = "3.14";
