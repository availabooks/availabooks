// Makes the files the app loads that aren't hand-written, into gen/ (not
// committed; the deploy workflow runs this):
//   gen/worker.js         the build worker with the build library and its npm
//                         dependencies bundled in (workers can't use import maps);
//   gen/remark.js         the remark converter (build/remark/), which the worker
//                         loads only when ?converter=remark asks for it;
//   gen/instructions.json ../instructions/ (skill, new book, workflows) as one
//                         file, the "bundle" js/instructions.js works from;
//   gen/templates/{dev,stable}.html  the page templates, used when the live ones
//                         can't be fetched from the browser: dev is this
//                         checkout's runtime/system/template.html, stable is
//                         fetched from availabooks.org.
//
//   node scripts/bundle.mjs [--no-templates]

import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const repo = join(root, "..");
const gen = join(root, "gen");
mkdirSync(join(gen, "templates"), { recursive: true });

function walk(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else out.push(full);
  }
  return out;
}

const posix = (path) => path.split("\\").join("/");
const read = (path) => readFileSync(path, "utf8").replace(/\r\n/g, "\n");

/** ../instructions/ as the bundle js/instructions.js reads. */
export function instructionsBundle() {
  const skillDir = join(repo, "instructions", "skill");
  const skill = {};
  for (const file of walk(skillDir).sort()) skill[posix(relative(skillDir, file))] = read(file);
  const newBookDir = join(repo, "instructions", "new-book");
  const newBook = {};
  for (const file of walk(newBookDir).sort()) newBook[posix(relative(newBookDir, file))] = read(file);
  const workflowDir = join(repo, "instructions", "workflows");
  const workflows = {};
  for (const name of readdirSync(workflowDir).sort()) workflows[name] = read(join(workflowDir, name));
  return {
    version: skill.VERSION.trim(),
    skill,
    agentsBlock: read(join(repo, "instructions", "agents-block.md")),
    newBook,
    workflows,
  };
}

async function main() {
  const skipTemplates = process.argv.includes("--no-templates");

  await build({
    entryPoints: [join(root, "js", "preview", "worker.js")],
    bundle: true,
    format: "esm",
    platform: "browser",
    target: "es2022",
    outfile: join(gen, "worker.js"),
    sourcemap: true,
    minify: true,
    logLevel: "warning",
  });
  console.log("Wrote gen/worker.js");

  await build({
    entryPoints: [join(repo, "build", "remark", "index.js")],
    bundle: true,
    format: "esm",
    platform: "browser",
    target: "es2022",
    outfile: join(gen, "remark.js"),
    // It runs in the worker, which has no DOM: packages' "worker" builds, not their "browser" ones
    // (micromark's entity decoding uses document in its browser build).
    conditions: ["worker"],
    sourcemap: true,
    minify: true,
    logLevel: "warning",
  });
  console.log("Wrote gen/remark.js");

  writeFileSync(join(gen, "instructions.json"), `${JSON.stringify(instructionsBundle())}\n`);
  console.log("Wrote gen/instructions.json");

  writeFileSync(join(gen, "templates", "dev.html"), read(join(repo, "runtime", "system", "template.html")));
  console.log("Wrote gen/templates/dev.html");

  if (!skipTemplates) {
    for (const version of ["stable"]) {
      try {
        const response = await fetch(`https://availabooks.org/${version}/template.html`, { redirect: "follow" });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        writeFileSync(join(gen, "templates", `${version}.html`), await response.text());
        console.log(`Wrote gen/templates/${version}.html`);
      } catch (err) {
        console.warn(`Couldn't fetch the ${version} template (${err.message}); the app will need the live one.`);
      }
    }
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
