// The manuscript's clips, for the Narration tab: only the manuscript is narrated, never a draft. The staged
// copy's clip-order.json serves when it was built from the manuscript as it is now and says each clip's words
// (`say`); otherwise the manuscript is built here, with the same build Stage runs, so narrating never waits for
// Stage.

import { MANUSCRIPT_BRANCH } from "../github.js";
import { bookSlug, loadBookSource } from "../book-source.js";
import { fetchTemplate, runBuild } from "../preview/host.js";

export const CLIP_ORDER_FILE = "clip-order.json";

// One build per manuscript commit, while the page is open.
const built = new Map(); // `${repo}@${commit}` -> order

/** Parsed clip-order.json, or null when it isn't one. */
export function parseOrder(text) {
  try {
    const order = JSON.parse(text);
    return order && Array.isArray(order.chapters) ? order : null;
  } catch {
    return null;
  }
}

/**
 * Whether a staged clip-order.json is the manuscript's as it is now, with each clip's whole words.
 * @param {object | null} staged
 * @param {string | null} head - manuscript's head commit.
 */
export function stagedIsCurrent(staged, head) {
  if (!staged || !head || staged.commit !== head) return false;
  return staged.chapters.every((chapter) => (chapter.clips || []).every((clip) => typeof clip.say === "string"));
}

/** clip-order.json from a build's files ([path, data] pairs, as the build worker sends them). */
export function orderFromFiles(files, commit) {
  const entry = (files || []).find(([path]) => path === CLIP_ORDER_FILE);
  if (!entry) return { commit, chapters: [] }; // narration off, or no clips
  const data = entry[1];
  const text = typeof data === "string" ? data : new TextDecoder().decode(data);
  return parseOrder(text) || { commit, chapters: [] };
}

/**
 * The manuscript's clip list.
 * @param {{ gh: object, repo: string, staged: object | null, progress?: (text: string) => void }} options
 *   staged: the site branch's clip-order.json, parsed, or null.
 * @returns {Promise<{ order: object, from: "staged" | "built" }>}
 */
export async function manuscriptOrder({ gh, repo, staged, progress = () => {} }) {
  const head = await gh.headSha(repo, MANUSCRIPT_BRANCH);
  if (!head) throw new Error(`${repo} has no ${MANUSCRIPT_BRANCH} branch yet.`);
  if (stagedIsCurrent(staged, head)) return { order: staged, from: "staged" };
  const key = `${repo}@${head}`;
  if (built.has(key)) return { order: built.get(key), from: "built" };

  const source = await loadBookSource(gh, repo, MANUSCRIPT_BRANCH, { progress });
  const config = JSON.parse(source.texts["config.json"]);
  progress("Reading the page template…");
  const template = await fetchTemplate(config);
  progress("Building the manuscript to list its clips…");
  const result = await runBuild({ source, template, slug: bookSlug(config, repo), target: "pages", clips: {} }, progress);
  if (result.buildError) throw new Error(`The manuscript didn't build: ${result.buildError}`);
  const order = orderFromFiles(result.site?.files, source.commitSha);
  built.set(key, order);
  return { order, from: "built" };
}
