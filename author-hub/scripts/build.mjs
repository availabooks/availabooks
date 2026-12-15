// Builds the package into dist/: exactly the files deploy_app and CODE get.
//   node scripts/build.mjs
//
// - server/github.js is author/js/github.js, copied so the package and Author Tools share one
//   GitHub client; server/instructions.js is author/js/instructions.js, so create_book lays out a
//   new book exactly as Author Tools' New book does.
// - server/skill/SKILL.md is skill/availabooks-author/SKILL.md; the server zips it on request
//   (/availabooks-author-skill.zip), so the package holds no binary files.
// - dist/files.json lists every file as { path, content }, the shape deploy_app takes.

import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(root, "dist");

const COPY = ["code.json", "index.html", "app.js", "style.css", "server/index.js", "server/tools.js", "server/zip.js"];
const SHARED = { "server/github.js": "../author/js/github.js", "server/instructions.js": "../author/js/instructions.js" };
const SKILL = { "server/skill/SKILL.md": "skill/availabooks-author/SKILL.md" };

async function build() {
  await rm(dist, { recursive: true, force: true });
  const files = [];
  const put = async (path, content) => {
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
}

build().catch((err) => {
  console.error(err);
  process.exit(1);
});
