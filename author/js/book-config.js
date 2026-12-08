// What makes a repository a book: a config.json with a numeric top-level
// "availabooksVersion". Configure also checks the fields the build needs
// before saving an edit. Pure functions, so tests run them in Node.

import { narrationProblems } from "availabooks-build/narration-config.js";

/** Whether config.json's text marks its repository as a book. */
export function isBookConfig(text) {
  try {
    const config = JSON.parse(text);
    return Boolean(config) && typeof config === "object" && typeof config.availabooksVersion === "number";
  } catch {
    return false;
  }
}

/**
 * What's wrong with an edited config.json, for Configure to show before
 * saving: an empty list when it's fine.
 * @param {string} text
 * @returns {{ config: object | null, problems: string[] }}
 */
export function checkConfigText(text) {
  let config;
  try {
    config = JSON.parse(text);
  } catch (err) {
    return { config: null, problems: [`It isn't valid JSON: ${err.message}`] };
  }
  if (!config || typeof config !== "object" || Array.isArray(config)) {
    return { config: null, problems: ["It must be a JSON object ({ … })."] };
  }
  const problems = [];
  if (typeof config.availabooksVersion !== "number") {
    problems.push('It needs "availabooksVersion": 1, or Author Tools won\'t list the book.');
  }
  if (typeof config.title !== "string" || !config.title.trim()) problems.push('It needs a "title".');
  if (!Array.isArray(config.authors)) problems.push('"authors" must be a list, such as ["Ada Lovelace"].');
  if (typeof config.appSlug !== "string" || !config.appSlug.trim()) problems.push('It needs an "appSlug" (the book\'s address on availabooks.org).');
  problems.push(...narrationProblems(config));
  return { config, problems };
}
