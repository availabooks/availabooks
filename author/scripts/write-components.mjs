// Writes instructions/skill/references/components.md from book-tools'
// components.json (the public components only).
//
//   node scripts/write-components.mjs [path/to/components.json]
// Defaults to ../tools/author/shared/components.json.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const source = process.argv[2] || join(root, "..", "tools", "author", "shared", "components.json");
const refs = join(root, "instructions", "skill", "references");
const { components } = JSON.parse(readFileSync(source, "utf8"));

const fence = (text) => {
  const longest = Math.max(2, ...(text.match(/`+/g) || []).map((m) => m.length));
  return "`".repeat(longest + 1);
};

const lines = [
  "## Components",
  "",
  "The interactive pieces a chapter can use. Each says how to turn it on and gives an",
  "example; where another reference file has the full format, it's named.",
  "",
];
for (const c of components.filter((c) => c.status === "public")) {
  lines.push(`### ${c.title} (\`${c.id}\`)`, "", c.summary, "");
  if (c.import) lines.push(`Turn it on: add \`${c.import}\` to the chapter's \`_$_import\` front matter line.`, "");
  if (c.usage) lines.push(c.usage, "");
  if (c.example) {
    const f = fence(c.example);
    lines.push(`${f}markdown`, c.example, f, "");
  }
  const attributes = Object.entries(c.attributes || {});
  if (attributes.length) {
    for (const [name, text] of attributes) lines.push(`- \`${name}\`: ${text}`);
    lines.push("");
  }
  for (const note of c.notes || []) lines.push(`Note: ${note}`, "");
  if (c.requires?.length) lines.push(`Needs: ${c.requires.join(" ")}`, "");
  if (c.guide) {
    const file = `${c.guide.replace(/\s*\(.*\)\s*$/, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}.md`;
    lines.push(`Full format: references/${file}${existsSync(join(refs, file)) ? "" : " (missing!)"}.`, "");
  }
}

const out = join(refs, "components.md");
// components.json speaks of "the guide" (one long file); here it's split into references.
const text = lines
  .join("\n")
  .replace(/\bThe guide section\b/g, "Its reference file")
  .replace(/\bits guide section\b/g, "its reference file")
  .replace(/\bThe guide says\b/g, "Its reference file says")
  .replace(/\(see the guide\)/g, "(see its reference file)");
writeFileSync(out, `${text.trimEnd()}\n`);
console.log(`Wrote ${out}`);
