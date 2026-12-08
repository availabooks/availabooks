// js/instructions.js (installing and updating the AI instructions and
// workflows) and the bundle scripts/bundle.mjs makes for it.

import test from "node:test";
import assert from "node:assert/strict";
import {
  SKILL_DIR,
  applyAgentsBlock,
  installedVersion,
  instructionsChanges,
  managedBlock,
  newBookFiles,
  slugify,
  workflowChanges,
  workflowMarker,
  workflowState,
} from "../js/instructions.js";
import { instructionsBundle } from "../scripts/bundle.mjs";

const bundle = instructionsBundle();

/** A branch's files as instructionsChanges sees them. */
function branch(texts) {
  const files = Object.fromEntries(Object.keys(texts).map((path) => [path, { sha: path, size: texts[path].length }]));
  return { files, readText: async (path) => texts[path] ?? null };
}

test("the bundle has the skill, its references, the block, the starter book and both workflows", () => {
  assert.match(bundle.version, /^\d+$/);
  assert.ok(bundle.skill["SKILL.md"].startsWith("---\nname: availabooks\n"));
  assert.ok(bundle.skill["references/components.md"]);
  assert.ok(bundle.skill["references/images-and-figures.md"]);
  for (const name of ["pages.yml"]) assert.ok(workflowMarker(bundle.workflows[name]), name);
  assert.match(bundle.agentsBlock, /^<!-- availabooks:start/);
  assert.deepEqual(Object.keys(bundle.newBook).sort(), ["AGENTS.md", "CLAUDE.md", "chapters/01-coming-soon.md", "config.json"]);
});

test("SKILL.md names every reference file, and every one it names exists", () => {
  const references = Object.keys(bundle.skill).filter((path) => path.startsWith("references/"));
  const named = [...bundle.skill["SKILL.md"].matchAll(/`(references\/[^`]+\.md)`/g)].map((m) => m[1]);
  for (const path of references) assert.ok(named.includes(path), `SKILL.md doesn't mention ${path}`);
  for (const path of named) assert.ok(references.includes(path), `SKILL.md names ${path}, which doesn't exist`);
});

test("no reference still points at the retired tools", () => {
  for (const [path, text] of Object.entries(bundle.skill)) {
    assert.doesNotMatch(text, /chapter editor|VS Code|pandoc-crossref|tools\/modules|books\/<slug>|availabooks (check|build|serve)/, path);
  }
});

test("the AGENTS.md block goes after the title, replaces itself, and keeps the author's text", () => {
  const mine = "# My book\n\nAlways say learners.\n";
  const once = applyAgentsBlock(mine, bundle.agentsBlock);
  assert.ok(once.startsWith("# My book\n\n<!-- availabooks:start"));
  assert.ok(once.endsWith("Always say learners.\n"));
  const newer = bundle.agentsBlock.replace("any AI assistant", "every AI assistant");
  const twice = applyAgentsBlock(once, newer);
  assert.equal(twice.match(/availabooks:start/g).length, 1);
  assert.match(twice, /every AI assistant/);
  assert.ok(twice.endsWith("Always say learners.\n"));
  assert.match(applyAgentsBlock(null, bundle.agentsBlock), /^# AI instructions\n\n<!-- availabooks:start/);
  assert.match(applyAgentsBlock("No heading here.\n", bundle.agentsBlock), /availabooks:end -->\n\nNo heading here\.\n$/);
});

test("installing the instructions, then updating them", async () => {
  const empty = branch({ "AGENTS.md": "# Old book\n\nMy rules.\n", [`${SKILL_DIR}/references/gone.md`]: "old" });
  const first = await instructionsChanges(bundle, empty.files, empty.readText);
  assert.match(first.message, /^Add the Availabooks AI instructions/);
  assert.equal(first.putText[`${SKILL_DIR}/SKILL.md`], bundle.skill["SKILL.md"]);
  assert.equal(first.putText["CLAUDE.md"], "@AGENTS.md\n");
  assert.match(first.putText["AGENTS.md"], /My rules\./);
  assert.deepEqual(first.remove, [`${SKILL_DIR}/references/gone.md`]);

  // Once applied, nothing more to do.
  const after = { ...Object.fromEntries(Object.entries(first.putText)) };
  const installed = branch(after);
  assert.equal(await installedVersion(installed.files, installed.readText), bundle.version);
  assert.equal(await instructionsChanges(bundle, installed.files, installed.readText), null);

  // An older version gets updated.
  const old = branch({ ...after, [`${SKILL_DIR}/VERSION`]: "0\n", [`${SKILL_DIR}/SKILL.md`]: "old skill" });
  const update = await instructionsChanges(bundle, old.files, old.readText);
  assert.match(update.message, /\(0 to /);
  assert.deepEqual(Object.keys(update.putText).sort(), [`${SKILL_DIR}/SKILL.md`, `${SKILL_DIR}/VERSION`]);
});

test("workflows: installed when missing, updated when older, never over someone else's", async () => {
  const none = branch({});
  assert.equal(await workflowState(bundle, "pages.yml", none.files, none.readText), "missing");
  const add = await workflowChanges(bundle, "pages.yml", none.files, none.readText);
  assert.equal(add.putText[".github/workflows/pages.yml"], bundle.workflows["pages.yml"]);

  const current = branch({ ".github/workflows/pages.yml": bundle.workflows["pages.yml"] });
  assert.equal(await workflowChanges(bundle, "pages.yml", current.files, current.readText), null);

  const older = branch({ ".github/workflows/pages.yml": "# availabooks-workflow: pages 0\n" });
  assert.equal(await workflowState(bundle, "pages.yml", older.files, older.readText), "outdated");

  const theirs = branch({ ".github/workflows/pages.yml": "name: mine\n" });
  await assert.rejects(workflowChanges(bundle, "pages.yml", theirs.files, theirs.readText), /wasn't made by Author Tools/);
});

test("a new book's files fill in the title, author and slug safely", () => {
  const files = newBookFiles(bundle, { title: 'The "Best" Book $& More', slug: "best-book", author: "Ada O'Neil" });
  const config = JSON.parse(files["config.json"]);
  assert.equal(config.title, 'The "Best" Book $& More');
  assert.deepEqual(config.authors, ["Ada O'Neil"]);
  assert.equal(config.appSlug, "best-book");
  assert.ok(files["AGENTS.md"].startsWith('# AI instructions for The "Best" Book $& More\n\n<!-- availabooks:start'));
  assert.doesNotMatch(files["AGENTS.md"], /\{\{/);
  assert.equal(files[`${SKILL_DIR}/VERSION`], bundle.skill.VERSION);
  assert.equal(files[".github/workflows/pages.yml"], bundle.workflows["pages.yml"]);
  assert.equal(files["CLAUDE.md"], "@AGENTS.md\n");
});

test("slugify", () => {
  assert.equal(slugify("An Introduction to First-Person History!"), "an-introduction-to-first-person-history");
  assert.equal(slugify("Café Société"), "cafe-societe");
  assert.equal(slugify("???"), "book");
});

test("a new book's config.json has availabooksVersion 1, so Author Tools lists it", () => {
  const files = newBookFiles(bundle, { title: "T", slug: "t", author: "A" });
  assert.equal(JSON.parse(files["config.json"]).availabooksVersion, 1);
});

test("managedBlock finds the part of AGENTS.md this app keeps, or null", () => {
  const text = applyAgentsBlock("# My book\n\nMy own rules.\n", bundle.agentsBlock);
  assert.equal(managedBlock(text), bundle.agentsBlock.trim());
  assert.equal(managedBlock(text.replace("My own rules.", "Changed rules.")), managedBlock(text));
  assert.equal(managedBlock("# Just mine\n"), null);
  assert.equal(managedBlock(null), null);
});
