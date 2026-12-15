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

/**
 * config.json's text with one narration voice set ("narration.voices.heading"
 * or ".body"), keeping its indentation and final newline. The Page Narration
 * extension's Set as heading voice / Set as body voice.
 * @param {string} text - config.json as it is.
 * @param {"heading" | "body"} role
 * @param {string} voice - A VoiceWave voice id.
 * @returns {string}
 */
export function withNarrationVoice(text, role, voice) {
  if (role !== "heading" && role !== "body") throw new Error(`"${role}" isn't a narration voice; use heading or body.`);
  if (!/^[A-Za-z0-9_.-]{1,100}$/.test(voice || "")) throw new Error(`"${voice}" isn't a VoiceWave voice id.`);
  let config;
  try {
    config = JSON.parse(text);
  } catch (err) {
    throw new Error(`config.json isn't valid JSON (${err.message}), so the voice wasn't saved.`);
  }
  if (!config || typeof config !== "object" || Array.isArray(config)) throw new Error("config.json isn't a JSON object.");
  const narration = config.narration && typeof config.narration === "object" && !Array.isArray(config.narration) ? config.narration : {};
  const voices = narration.voices && typeof narration.voices === "object" && !Array.isArray(narration.voices) ? narration.voices : {};
  config.narration = { ...narration, voices: { ...voices, [role]: voice } };
  const indent = /^\{\r?\n([ \t]+)"/.exec(text)?.[1] || "  ";
  const newline = /\r\n/.test(text) ? "\r\n" : "\n";
  const out = JSON.stringify(config, null, indent).replace(/\n/g, newline);
  return /\r?\n$/.test(text) ? `${out}${newline}` : out;
}

/**
 * config.json's text with a chapter's title changed, in every version that lists the chapter, keeping the file's
 * formatting (only the title's text changes).
 * @param {string} text - config.json as it is.
 * @param {string} version - The version the page is from ("full").
 * @param {string} filename - The page's file in that version ("1.html").
 * @param {string} title - The new title.
 * @returns {string | null} null when the version doesn't list that page.
 */
export function withChapterTitle(text, version, filename, title) {
  const clean = String(title).replace(/\s+/g, " ").trim();
  if (!clean) throw new Error("A chapter needs a title.");
  let config;
  try {
    config = JSON.parse(text);
  } catch (err) {
    throw new Error(`config.json isn't valid JSON (${err.message}), so the title wasn't saved.`);
  }
  const id = config?.versions?.[version]?.chapters?.find((chapter) => chapter.filename === filename)?.id;
  if (typeof id !== "string") return null;
  let changed = false;
  const out = text.replace(/\{[^{}]*\}/g, (object) => {
    let parsed;
    try {
      parsed = JSON.parse(object);
    } catch {
      return object;
    }
    if (parsed.id !== id || typeof parsed.title !== "string") return object;
    changed = true;
    return object.replace(/("title"\s*:\s*)"(?:[^"\\]|\\.)*"/, (_, key) => `${key}${JSON.stringify(clean)}`);
  });
  if (!changed) return null;
  JSON.parse(out);
  return out;
}
