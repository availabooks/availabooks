// The build, off the page's main thread. Bundled with the build library into
// gen/worker.js by scripts/bundle.mjs.
//
// Messages in:  { type: "build", id, texts, images, template, slug, target, clips, source }
//   texts: path -> text; images: image paths (the build only asks whether they exist).
// Messages out: { type: "progress", id, text }
//               { type: "done", id, site, report }
//               { type: "error", id, message }

import { BookFiles, buildBook, checkBook, loadPandoc, readConfig } from "../../build/index.js";

let pandocPromise = null;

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
  const engine = await pandoc(progress);

  progress("Checking the book…");
  const report = checkBook(book, { pandoc: engine, log: progress });

  let site = null;
  let buildError = null;
  try {
    const built = await buildBook({
      book,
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

self.addEventListener("message", async (event) => {
  const message = event.data;
  if (message?.type !== "build") return;
  try {
    const result = await build(message);
    self.postMessage({ type: "done", id: message.id, ...result });
  } catch (err) {
    self.postMessage({ type: "error", id: message.id, message: err.message });
  }
});
