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
 * @param {string} voice - A voice id, named with its provider ("voicewave:123"; a bare id is VoiceWave's).
 * @returns {string}
 */
export function withNarrationVoice(text, role, voice) {
  if (role !== "heading" && role !== "body") throw new Error(`"${role}" isn't a narration voice; use heading or body.`);
  // A voice is named with its provider ("revoicer:ab12"); a bare id is VoiceWave's.
  if (!/^(?:[a-z][a-z0-9-]{0,30}:)?[A-Za-z0-9_.-]{1,100}$/.test(voice || "")) throw new Error(`"${voice}" isn't a voice id.`);
  return withNarration(text, (narration) => {
    const voices = narration.voices && typeof narration.voices === "object" && !Array.isArray(narration.voices) ? narration.voices : {};
    return { ...narration, voices: { ...voices, [role]: voice } };
  });
}

/**
 * config.json's text with the narration speed set (0.5 to 2), or taken out (null: the narrator's own speed),
 * keeping the file's formatting.
 * @param {string} text
 * @param {number | null} speed
 */
export function withNarrationSpeed(text, speed) {
  if (speed !== null && !(typeof speed === "number" && speed >= 0.5 && speed <= 2)) throw new Error("The speed must be from 0.5 to 2.");
  return withNarration(text, (narration) => {
    const { speed: _old, ...rest } = narration;
    return speed === null ? rest : { ...rest, speed };
  });
}

/** config.json's text with its "narration" changed by `change`, in the file's own indent and line endings. */
function withNarration(text, change) {
  let config;
  try {
    config = JSON.parse(text);
  } catch (err) {
    throw new Error(`config.json isn't valid JSON (${err.message}), so narration wasn't saved.`);
  }
  if (!config || typeof config !== "object" || Array.isArray(config)) throw new Error("config.json isn't a JSON object.");
  const narration = config.narration && typeof config.narration === "object" && !Array.isArray(config.narration) ? config.narration : {};
  config.narration = change(narration);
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

/**
 * A new chapter, added to the book: the chapter file to make and config.json's text with the chapter listed at the end
 * of every version's chapters (before any appendices), so the next build includes it. The file is numbered after the
 * existing chapter files (chapters/07-<id>.md), and its page after the version's last numbered page ("7.html").
 * @param {string} text - config.json as it is.
 * @param {string} title - The chapter's title.
 * @param {string[]} paths - The branch's files (only chapters/*.md count).
 * @returns {{ text: string, path: string, id: string, markdown: string }}
 */
export function withNewChapter(text, title, paths) {
  const clean = String(title || "").replace(/\s+/g, " ").trim();
  if (!clean) throw new Error("A chapter needs a title.");
  let config;
  try {
    config = JSON.parse(text);
  } catch (err) {
    throw new Error(`config.json isn't valid JSON (${err.message}), so the chapter wasn't added.`);
  }
  if (!config || typeof config !== "object" || Array.isArray(config)) throw new Error("config.json isn't a JSON object.");
  const files = paths.map((p) => /^chapters\/([^/]+)\.md$/i.exec(p)?.[1]).filter(Boolean);
  const versions = config.versions && typeof config.versions === "object" && !Array.isArray(config.versions) ? config.versions : {};
  if (!Object.keys(versions).length) config.versions = { default: { chapters: [] } };
  const ids = new Set(Object.values(config.versions).flatMap((v) => (Array.isArray(v?.chapters) ? v.chapters.map((c) => c?.id) : [])));
  // An id no chapter has, and no file name ends with (the build finds a chapter's file by the end of its name).
  const base =
    clean
      .normalize("NFKD")
      .replace(/[̀-ͯ]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40)
      .replace(/-+$/, "") || "chapter";
  let id = base;
  for (let n = 2; ids.has(id) || files.some((f) => f === id || f.endsWith(`-${id}`) || f.endsWith(`_${id}`)); n++) id = `${base}-${n}`;
  const numbers = files.map((f) => /^(\d+)/.exec(f)).filter(Boolean);
  const next = numbers.reduce((max, m) => Math.max(max, Number(m[1])), 0) + 1;
  const width = Math.max(2, ...numbers.map((m) => m[1].length));
  const path = `chapters/${String(next).padStart(width, "0")}-${id}.md`;
  for (const version of Object.values(config.versions)) {
    if (!version || typeof version !== "object") continue;
    if (!Array.isArray(version.chapters)) version.chapters = [];
    const pages = version.chapters.map((c) => /^(\d+)\.html$/.exec(String(c?.filename || ""))).filter(Boolean);
    const page = pages.reduce((max, m) => Math.max(max, Number(m[1])), 0) + 1;
    const at = version.chapters.findIndex((c) => c?.appendix);
    version.chapters.splice(at < 0 ? version.chapters.length : at, 0, { id, title: clean, filename: `${page}.html` });
  }
  const indent = /^\{\r?\n([ \t]+)"/.exec(text)?.[1] || "  ";
  const newline = /\r\n/.test(text) ? "\r\n" : "\n";
  const out = JSON.stringify(config, null, indent).replace(/\n/g, newline);
  return { text: /\r?\n$/.test(text) ? `${out}${newline}` : out, path, id, markdown: "Coming soon.\n" };
}
