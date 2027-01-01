// Builds the package into dist/: exactly the files deploy_app and CODE get.
//   node scripts/build.mjs
//
// - server/github.js is author/js/github.js, copied so the package and Author Tools share one
//   GitHub client; server/drafts.js is author/js/drafts.js, so drafts work the same in both; server/instructions.js is author/js/instructions.js, so create_book lays out a
//   new book exactly as Author Tools' New book does.
// - server/skill/SKILL.md is skill/availabooks-author/SKILL.md; the server zips it on request
//   (/availabooks-author-skill.zip), so the package holds no binary files.
// - dist/files.json lists every file as { path, content }, the shape deploy_app takes.
//
// A copy for trying a pull request's changes without touching the real app (.github/workflows/preview-author.yml):
//   node scripts/build.mjs --id thegove/availabooks-author-pr-29 --version 0.3.41 \
//        --author-tools https://pr-29-availabooks-author.availabooks.workers.dev --dist <folder>
// It changes the package's id and version, the Author Tools address the app talks to (its companion in code.json,
// and the address its previews and links use), and writes <name>-<version>.bundle.json: a bundle the owner installs
// from a direct link (with its fingerprint after #sha256=). The real app is a different package, so installing the
// copy leaves it alone.

import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { hashBundle, makeBundle } from "./bundle.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

const COPY = ["code.json", "GUIDE.md", "index.html", "app.js", "style.css", "server/index.js", "server/tools.js", "server/zip.js"];
const SHARED = { "server/github.js": "../author/js/github.js", "server/drafts.js": "../author/js/drafts.js", "server/instructions.js": "../author/js/instructions.js" };
const SKILL = { "server/skill/SKILL.md": "skill/availabooks-author/SKILL.md" };

const REAL_ORIGIN = "https://author.availabooks.org";

/** What differs in a copy for a pull request: code.json, and the addresses in server/tools.js, server/index.js and GUIDE.md. */
export function forCopy(path, text, { id, version, origin }) {
  const once = (source, from, to) => {
    if (!source.includes(from)) throw new Error(`${path}: expected to find ${from} to change for the copy.`);
    return source.replace(from, () => to);
  };
  if (path === "code.json") {
    const manifest = JSON.parse(text);
    manifest.id = id;
    manifest.name = `${manifest.name} (${id.split("/")[1].replace(/^availabooks-author-/, "")})`;
    manifest.version = version;
    manifest.description = `A copy of the Availabooks authoring package for trying a pull request. ${manifest.description}`;
    const companion = manifest.usemycloud.companions.find((c) => c.origin === REAL_ORIGIN);
    if (!companion) throw new Error("code.json: no companion for Author Tools to change for the copy.");
    companion.origin = origin;
    // create_book reads the starter bundle from the Author Tools it talks to.
    const network = manifest.permissions?.network || [];
    if (network.includes(REAL_ORIGIN)) manifest.permissions.network = network.map((o) => (o === REAL_ORIGIN ? origin : o));
    return `${JSON.stringify(manifest, null, 2)}\n`;
  }
  if (path === "server/tools.js") {
    text = once(text, `export const AUTHOR_TOOLS = "${REAL_ORIGIN}/";`, `export const AUTHOR_TOOLS = "${origin}/";`);
    return once(text, `export const AUTHOR_TOOLS_ORIGIN = "${REAL_ORIGIN}";`, `export const AUTHOR_TOOLS_ORIGIN = "${origin}";`);
  }
  // The guide names Author Tools; the copy's guide names the PR's preview it talks to.
  if (path === "GUIDE.md") return text.split(REAL_ORIGIN).join(origin);
  if (path === "server/index.js") {
    const named = /^const NAME = "availabooks-author";$/m;
    if (!named.test(text)) throw new Error("server/index.js: expected NAME to change for the copy.");
    return text
      .replace(named, `const NAME = "${id.split("/")[1]}";`)
      .replace(/^const VERSION = ".*";$/m, `const VERSION = "${version}";`);
  }
  return text;
}

/**
 * Writes the package to `dist` and returns its files. With `copy` ({ id, version, origin }), a copy for a pull request
 * (see above) and its bundle's file name and fingerprint too.
 */
export async function build({ dist = join(root, "dist"), copy = null } = {}) {
  await rm(dist, { recursive: true, force: true });
  const files = [];
  const put = async (path, content) => {
    if (copy) content = forCopy(path, content, copy);
    await mkdir(dirname(join(dist, path)), { recursive: true });
    await writeFile(join(dist, path), content);
    files.push({ path, content });
  };

  for (const path of COPY) await put(path, await readFile(join(root, path), "utf8"));
  for (const [path, from] of Object.entries(SHARED)) {
    const text = await readFile(join(root, from), "utf8");
    await put(path, `// Copied from availabooks/availabooks ${from.replace("../", "")} by author-hub/scripts/build.mjs. Edit it there.\n\n${text}`);
  }
  for (const [path, from] of Object.entries(SKILL)) await put(path, await readFile(join(root, from), "utf8"));

  await writeFile(join(dist, "files.json"), JSON.stringify(files, null, 2));
  const bytes = files.reduce((n, f) => n + Buffer.byteLength(f.content), 0);
  console.log(`dist/: ${files.length} files, ${(bytes / 1024).toFixed(1)} KB (limit 3 MB)`);
  if (!copy) return { files };

  const bundle = makeBundle({ id: copy.id, version: copy.version, files: Object.fromEntries(files.map((f) => [f.path, f.content])) });
  const sha256 = await hashBundle(bundle);
  const bundleName = `${copy.id.split("/")[1]}-${copy.version}.bundle.json`;
  await writeFile(join(dist, bundleName), `${JSON.stringify(bundle)}\n`);
  console.log(`${bundleName}: fingerprint ${sha256}`);
  return { files, bundleName, sha256 };
}

function option(name) {
  const at = process.argv.indexOf(`--${name}`);
  return at >= 0 ? process.argv[at + 1] : undefined;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const id = option("id");
  const dist = option("dist") ? resolve(option("dist")) : undefined;
  const run = id
    ? build({
        dist,
        copy: {
          id,
          version: option("version") || "0.0.0",
          origin: (option("author-tools") || "").replace(/\/+$/, ""),
        },
      })
    : build({ dist });
  run.catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
