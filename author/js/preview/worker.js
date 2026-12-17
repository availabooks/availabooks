// The build, off the page's main thread. Bundled with the build library into
// gen/worker.js by scripts/bundle.mjs.
//
// Messages in:  { type: "build", id, texts, images, template, slug, target, clips, source, buildTexts }
//   texts: path -> text; images: image paths (the build only asks whether they exist).
//   buildTexts: path -> text to build from in place of texts' (a preview's chapters, each block marked
//   for editing, js/edit-blocks.js); the check reads texts, so its line numbers are the files' own.
//                { type: "convert", id, to, text }: one conversion (editing in the preview), edited HTML to
//   markdown (to: "markdown") or markdown to HTML (to: "html").
// Messages out: { type: "progress", id, text }
//               { type: "done", id, site, report } or, for convert, { type: "done", id, text }
//               { type: "error", id, message }

import { BookFiles, buildBook, checkBook, htmlToMarkdown, markdownToHtml, readConfig } from "availabooks-build";

async function build(message) {
  const progress = (text) => self.postMessage({ type: "progress", id: message.id, text });
  const files = new Map(Object.entries(message.texts));
  // The build only asks whether an image exists, so an empty stand-in will do.
  const empty = new Uint8Array(0);
  for (const path of message.images) files.set(path, empty);
  const book = new BookFiles(files);
  const config = readConfig(book);

  progress("Checking the book…");
  const report = checkBook(book, { log: progress });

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
 * One conversion, for an edit in the preview: the edited HTML to markdown, or markdown to HTML. Raw HTML is
 * left out of markdown, so an edit can only ever be text and its formatting. Tables come back as pipe tables
 * (| a | b |), the kind books are written with.
 */
function convert({ to, text }) {
  return { text: to === "markdown" ? htmlToMarkdown(text) : markdownToHtml(text) };
}

self.addEventListener("message", async (event) => {
  const message = event.data;
  if (message?.type === "convert") {
    try {
      self.postMessage({ type: "done", id: message.id, ...convert(message) });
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
