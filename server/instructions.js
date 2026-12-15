// Copied from availabooks/availabooks author/js/instructions.js by author-hub/scripts/build.mjs. Edit it there.

// What Author Tools writes into a book repository besides the book itself:
// the AI instructions (a Claude skill any assistant is told to read, plus a
// managed block in AGENTS.md), the publishing workflows, and a new book's
// starter files. Plain functions over a "bundle" of this repo's
// ../instructions/ (made by scripts/bundle.mjs), so they run the
// same in the browser and in Node tests.

export const SKILL_DIR = ".claude/skills/availabooks";
export const WORKFLOW_DIR = ".github/workflows";
export const PAGES_WORKFLOW = "pages.yml";

const BLOCK = /<!-- availabooks:start[^]*?<!-- availabooks:end -->/;
const MARKER = /^# availabooks-workflow: (\S+) (\d+)\s*$/m;

/**
 * @typedef {{
 *   version: string,
 *   skill: Record<string, string>,
 *   agentsBlock: string,
 *   newBook: Record<string, string>,
 *   workflows: Record<string, string>,
 * }} Bundle
 */

/** AGENTS.md's managed block (the part this app keeps), or null when it has none. */
export function managedBlock(text) {
  return BLOCK.exec(text || "")?.[0] ?? null;
}

/** The skill version a book has installed (its VERSION file's text), or null. */
export async function installedVersion(files, readText) {
  if (!files[`${SKILL_DIR}/VERSION`]) return null;
  return ((await readText(`${SKILL_DIR}/VERSION`)) || "").trim() || null;
}

/**
 * AGENTS.md with the managed block put in, or replaced where it already is.
 * Everything outside the block is the author's and is kept.
 * @param {string | null} existing
 * @param {string} block
 */
export function applyAgentsBlock(existing, block) {
  const clean = block.trim();
  if (existing == null || existing.trim() === "") return `# AI instructions\n\n${clean}\n`;
  if (BLOCK.test(existing)) return existing.replace(BLOCK, () => clean);
  // After the first heading if the file opens with one, else at the top.
  const lines = existing.split("\n");
  if (/^# /.test(lines[0])) {
    const rest = lines.slice(1).join("\n").replace(/^\n+/, "");
    return `${lines[0]}\n\n${clean}\n\n${rest}`.replace(/\n*$/, "\n");
  }
  return `${clean}\n\n${existing}`;
}

/**
 * The commit that brings a book's AI instructions up to the bundle's: the
 * skill folder made to match exactly, the AGENTS.md block, and CLAUDE.md if
 * it's missing. Returns null when nothing would change.
 * @param {Bundle} bundle
 * @param {Record<string, unknown>} files - The branch's files by path.
 * @param {(path: string) => Promise<string | null>} readText
 */
export async function instructionsChanges(bundle, files, readText) {
  const putText = {};
  for (const [path, text] of Object.entries(bundle.skill)) {
    const full = `${SKILL_DIR}/${path}`;
    if (!files[full] || (await readText(full)) !== text) putText[full] = text;
  }
  const remove = Object.keys(files).filter((path) => path.startsWith(`${SKILL_DIR}/`) && !(path.slice(SKILL_DIR.length + 1) in bundle.skill));

  const agents = files["AGENTS.md"] ? await readText("AGENTS.md") : null;
  const nextAgents = applyAgentsBlock(agents, bundle.agentsBlock);
  if (nextAgents !== agents) putText["AGENTS.md"] = nextAgents;
  if (!files["CLAUDE.md"]) putText["CLAUDE.md"] = "@AGENTS.md\n";

  if (!Object.keys(putText).length && !remove.length) return null;
  const from = await installedVersion(files, readText);
  const message = from
    ? `Update the Availabooks AI instructions (${from} to ${bundle.version})`
    : `Add the Availabooks AI instructions (version ${bundle.version})`;
  return { message, putText, remove };
}

/** A workflow file's kind and version from its marker comment, or null. */
export function workflowMarker(text) {
  const m = MARKER.exec(text || "");
  return m ? { kind: m[1], version: Number(m[2]) } : null;
}

/**
 * How a book's publishing workflow stands against the bundle's.
 * @returns {Promise<"missing" | "current" | "outdated" | "custom">} custom: a file
 *   of that name without our marker, which we don't overwrite.
 */
export async function workflowState(bundle, name, files, readText) {
  const path = `${WORKFLOW_DIR}/${name}`;
  if (!files[path]) return "missing";
  const have = workflowMarker(await readText(path));
  if (!have) return "custom";
  const want = workflowMarker(bundle.workflows[name]);
  return have.version >= want.version ? "current" : "outdated";
}

/**
 * The commit that installs (or updates) a publishing workflow; null when it's
 * current. Refuses to overwrite a file of the same name that isn't ours.
 */
export async function workflowChanges(bundle, name, files, readText) {
  const state = await workflowState(bundle, name, files, readText);
  if (state === "current") return null;
  if (state === "custom") {
    throw new Error(`${WORKFLOW_DIR}/${name} exists but wasn't made by Author Tools, so it was left alone. Rename or delete it, then try again.`);
  }
  return {
    message: `${state === "missing" ? "Add" : "Update"} the ${name} publishing workflow (Author Tools)`,
    putText: { [`${WORKFLOW_DIR}/${name}`]: bundle.workflows[name] },
  };
}

/** A string as it goes inside a JSON string literal (without the quotes). */
const jsonInner = (s) => JSON.stringify(s).slice(1, -1);

/**
 * A new book's files by path: the starter book, the AI instructions and the
 * Pages workflow.
 * @param {Bundle} bundle
 * @param {{ title: string, slug: string, author: string }} book
 */
export function newBookFiles(bundle, { title, slug, author }) {
  const files = {};
  for (const [path, template] of Object.entries(bundle.newBook)) {
    const esc = path.endsWith(".json") ? jsonInner : (s) => s;
    files[path] = template
      // Functions, so a "$" in a title isn't read as a replacement pattern.
      .replaceAll("{{availabooks}}", () => bundle.agentsBlock.trim())
      .replaceAll("{{title}}", () => esc(title))
      .replaceAll("{{slug}}", () => esc(slug))
      .replaceAll("{{author}}", () => esc(author));
  }
  for (const [path, text] of Object.entries(bundle.skill)) files[`${SKILL_DIR}/${path}`] = text;
  files[`${WORKFLOW_DIR}/${PAGES_WORKFLOW}`] = bundle.workflows[PAGES_WORKFLOW];
  return files;
}

/** A repository-name-safe slug from a title: "My Book!" -> "my-book". */
export function slugify(title) {
  return (
    String(title)
      .normalize("NFKD")
      .replace(/[̀-ͯ]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60)
      .replace(/-+$/, "") || "book"
  );
}
