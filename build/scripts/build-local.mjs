// Builds a book folder on this computer with the build library, the same
// build the author tools run in the browser. For working on the library and
// for comparing its output with another build.
//
//   node build/scripts/build-local.mjs <book folder> <out folder> [--target pages|availabooks] [--template <file>] [--check]
//
// Needs build/vendor/pandoc/pandoc.wasm (npm run fetch-pandoc -w build). The page
// template is --template's file if given; else runtime/system/template.html for a
// book on dev system files, or the live one from availabooks.org for stable.

import { mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync, copyFileSync } from "node:fs";
import { dirname, join, resolve, basename } from "node:path";
import { fileURLToPath } from "node:url";
import { BookFiles, buildBook, checkBook, loadPandoc, readConfig, systemVersionFor, templateUrlFor } from "../index.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
// runtime/system: the dev system files, so a dev book builds with this checkout's template.
const runtimeSystem = join(root, "..", "runtime", "system");

/** Every file under a book folder (not .git or node_modules), keyed by its path in the book. */
export function readBookFolder(dir) {
  const files = new Map();
  const walk = (folder, prefix) => {
    for (const name of readdirSync(folder)) {
      if (name === ".git" || name === "node_modules") continue;
      const full = join(folder, name);
      if (statSync(full).isDirectory()) walk(full, `${prefix}${name}/`);
      else files.set(`${prefix}${name}`, new Uint8Array(readFileSync(full)));
    }
  };
  walk(dir, "");
  return new BookFiles(files);
}

export async function loadLocalPandoc() {
  return loadPandoc(readFileSync(join(root, "vendor", "pandoc", "pandoc.wasm")));
}

async function main() {
  const args = process.argv.slice(2);
  const flag = (name) => {
    const i = args.indexOf(name);
    return i === -1 ? null : args.splice(i, 2)[1];
  };
  const target = flag("--target") || "pages";
  const templateFile = flag("--template");
  const check = args.includes("--check");
  const [bookDir, outDir] = args.filter((arg) => !arg.startsWith("--"));
  if (!bookDir || !outDir) {
    console.error("Usage: node build/scripts/build-local.mjs <book folder> <out folder> [--target pages|availabooks] [--template <file>] [--check]");
    process.exit(2);
  }

  const book = readBookFolder(resolve(bookDir));
  const config = readConfig(book);
  const pandoc = await loadLocalPandoc();

  if (check) {
    const report = checkBook(book, { pandoc });
    for (const p of report.problems) console.log(`${p.file}${p.line ? `:${p.line}` : ""}: ${p.severity} [${p.rule}] ${p.message}`);
    console.log(`${report.errors} error(s), ${report.warnings} warning(s).`);
  }

  let template;
  if (templateFile) {
    template = readFileSync(templateFile, "utf8");
  } else if (systemVersionFor(config) === "dev") {
    template = readFileSync(join(runtimeSystem, "template.html"), "utf8");
  } else {
    const response = await fetch(templateUrlFor(config));
    if (!response.ok) throw new Error(`Couldn't fetch ${templateUrlFor(config)}: HTTP ${response.status}`);
    template = await response.text();
  }

  // Clips on this computer's checkout of the audio branch, if there is one.
  let clips = {};
  try {
    clips = JSON.parse(readFileSync(join(resolve(bookDir), "..", "..", "local", "audio-cache", basename(resolve(bookDir)), "clips.json"), "utf8"));
  } catch {
    // none
  }

  const started = Date.now();
  const site = await buildBook({
    book, config, pandoc, template, target, clips,
    slug: config.appSlug || basename(resolve(bookDir)),
    log: (text) => console.log(text),
  });

  rmSync(outDir, { recursive: true, force: true });
  const write = (path, data) => {
    const full = join(outDir, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, data);
  };
  for (const [path, data] of site.files) write(path, data);
  for (const [path, sourcePath] of site.copies) write(path, book.bytes(sourcePath));
  console.log(
    `Built ${site.chapterCount} chapter(s), ${site.files.size + site.copies.size} file(s) in ${((Date.now() - started) / 1000).toFixed(1)} s` +
      (site.clips.size ? `; ${site.clips.size} clip(s) would be served from audio/` : "") +
      (site.missingClips.length ? `; ${site.missingClips.length} clip(s) not recorded yet` : ""),
  );
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error.stack || error.message);
    process.exit(1);
  });
}
