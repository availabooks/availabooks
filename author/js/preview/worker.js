// The build, off the page's main thread. Bundled with the build library into
// gen/worker.js by scripts/bundle.mjs.
//
// Messages in:  { type: "build", id, texts, images, template, slug, target, clips, source, buildTexts }
//   texts: path -> text; images: image paths (the build only asks whether they exist).
//   buildTexts: path -> text to build from in place of texts' (a preview's chapters, each block marked
//   for editing, js/edit-blocks.js); the check reads texts, so its line numbers are the files' own.
//                { type: "convert", id, from, to, text }: one pandoc conversion (editing in the preview).
//   converter: "pandoc" (the default) or "remark", a trial of the remark converter (docs/remark-plan.md,
//   Phase 3): chapters are converted with gen/remark.js, loaded only then. Editing's HTML-to-markdown
//   conversions stay with pandoc, loaded on the first edit, until Phase 4 replaces them.
// Messages out: { type: "progress", id, text }
//               { type: "done", id, site, report } or, for convert, { type: "done", id, text }
//               { type: "error", id, message }

import { BookFiles, buildBook, checkBook, loadPandoc, readConfig } from "availabooks-build";

let pandocPromise = null;
let remarkPromise = null;

/** The remark converter, shaped like the pandoc instance (build/remark/index.js). */
function remark(progress) {
  if (!remarkPromise) {
    progress("Loading the remark converter (trial)…");
    // gen/worker.js -> gen/remark.js, bundled on its own so pandoc's preview doesn't grow.
    remarkPromise = import(new URL("./remark.js", import.meta.url).href).then((m) => m.createRemarkPandoc());
    remarkPromise.catch(() => {
      remarkPromise = null;
    });
  }
  return remarkPromise;
}

/** The engine chapters are converted with. */
function converter(name, progress) {
  return name === "remark" ? remark(progress) : pandoc(progress);
}

async function loadWasm() {
  // gen/worker.js -> vendor/pandoc/pandoc.wasm
  const url = new URL("../vendor/pandoc/pandoc.wasm", import.meta.url);
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Couldn't load pandoc (HTTP ${response.status}).`);
  if (WebAssembly.compileStreaming && /wasm/.test(response.headers.get("content-type") || "")) {
    return WebAssembly.compileStreaming(response);
  }
  return WebAssembly.compile(await response.arrayBuffer());
}

function pandoc(progress) {
  if (!pandocPromise) {
    progress("Starting pandoc (the first time takes a few seconds)…");
    pandocPromise = loadWasm().then(loadPandoc);
    pandocPromise.catch(() => {
      pandocPromise = null;
    });
  }
  return pandocPromise;
}

async function build(message) {
  const progress = (text) => self.postMessage({ type: "progress", id: message.id, text });
  const files = new Map(Object.entries(message.texts));
  // The build only asks whether an image exists, so an empty stand-in will do.
  const empty = new Uint8Array(0);
  for (const path of message.images) files.set(path, empty);
  const book = new BookFiles(files);
  const config = readConfig(book);
  const engine = await converter(message.converter, progress);

  progress("Checking the book…");
  const report = checkBook(book, { pandoc: engine, log: progress });

  let site = null;
  let buildError = null;
  try {
    let source = book;
    if (message.buildTexts) {
      const marked = new Map(files);
      for (const [path, text] of Object.entries(message.buildTexts)) marked.set(path, text);
      source = new BookFiles(marked);
    }
    const built = await buildBook({
      book: source,
      config,
      pandoc: engine,
      template: message.template,
      slug: message.slug,
      target: message.target,
      clips: message.clips || {},
      source: message.source || {},
      log: progress,
    });
    site = {
      files: [...built.files],
      copies: [...built.copies],
      clips: [...built.clips],
      missingClips: built.missingClips,
      warnings: built.warnings,
      chapterCount: built.chapterCount,
    };
  } catch (err) {
    buildError = err.message;
  }
  return { site, report, buildError };
}

/**
 * One pandoc conversion, for an edit in the preview: the edited HTML to markdown, or markdown to HTML.
 * Raw HTML is left out of markdown, so an edit can only ever be text and its formatting. Tables come back as
 * pipe tables (| a | b |), the kind books are written with.
 */
async function convert({ from, to, text, converter: name }) {
  // HTML to markdown is pandoc's job until Phase 4; markdown to HTML goes with the build's converter.
  const engine = await (to === "markdown" ? pandoc(() => {}) : converter(name, () => {}));
  const options =
    to === "markdown"
      ? { from: "html", to: "markdown-smart-raw_html-native_divs-native_spans-header_attributes-link_attributes-simple_tables-multiline_tables-grid_tables", wrap: "none" }
      : { from: "markdown-smart", to: "html", wrap: "none" };
  const result = engine.convert(options, text, {});
  if (!result.stdout && result.stderr) throw new Error(`pandoc: ${result.stderr.trim()}`);
  return { text: result.stdout.replace(/\r\n/g, "\n") };
}

self.addEventListener("message", async (event) => {
  const message = event.data;
  if (message?.type === "convert") {
    try {
      self.postMessage({ type: "done", id: message.id, ...(await convert(message)) });
    } catch (err) {
      self.postMessage({ type: "error", id: message.id, message: err.message });
    }
    return;
  }
  if (message?.type !== "build") return;
  try {
    const result = await build(message);
    self.postMessage({ type: "done", id: message.id, ...result });
  } catch (err) {
    self.postMessage({ type: "error", id: message.id, message: err.message });
  }
});
