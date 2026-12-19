// The Book details form (js/views/book-details.js) over config.json, and the
// "Always remember" part of AGENTS.md (Settings, Your AI). Pure functions, so
// tests run them in Node.
//
// The form saves by itself as the author types. A save reads config.json as it
// is on GitHub now and changes only the fields the author changed since the
// form was loaded (applyDetails), so an AI assistant's edits made meanwhile,
// such as a new chapter, are kept.

/** Reader features: the form's name for each, its config.json key and what the build does without the key. */
export const FEATURES = [
  { name: "notes", key: "annotationsEnabled", default: true, title: "Highlight and take notes", text: "Readers keep their own notes in the margins." },
  { name: "feedback", key: "feedbackEnabled", default: true, title: "Send you feedback", text: "A feedback button on every page." },
  {
    name: "profile",
    key: "learnerProfileEnabled",
    default: true,
    title: "Track what they've learned",
    text: "A learner profile built from the skills each chapter teaches.",
  },
  {
    name: "check",
    key: "comprehensionPromptEnabled",
    default: false,
    title: "Check their understanding",
    text: "Short prompts asking readers to explain what they just read.",
  },
  { name: "listen", key: "audioEnabled", default: false, title: "Listen to the book", text: "Turns on narration." },
];

/** What a chapter can be called; anything else is "Other". */
export const CHAPTER_LABELS = ["Chapter", "Lesson", "Unit", "Module", "Part", "Week", "Session"];

/** A picture the build can show behind the table of contents. */
export const COVER_TYPES = /\.(jpe?g|png|webp|gif|avif|svg)$/i;

const SLUG = /^[a-z0-9][a-z0-9-]*$/;

/** The edition (config.json's "versions" entry) the form edits: "default", else the first. */
export function editionName(config) {
  const names = Object.keys(isObject(config?.versions) ? config.versions : {});
  return names.includes("default") ? "default" : (names[0] ?? null);
}

/**
 * The form's fields, from config.json.
 * @param {object} config - Parsed config.json.
 */
export function readDetails(config) {
  const edition = editionName(config);
  const chapters = edition && Array.isArray(config.versions[edition]?.chapters) ? config.versions[edition].chapters : [];
  return {
    title: str(config.title),
    authors: Array.isArray(config.authors) ? config.authors.filter((a) => typeof a === "string") : [],
    authorBios: readBios(config.authorBios),
    subject: str(config.subject),
    description: str(config.description),
    chapterLabel: str(config.chapterLabel) || "Chapter",
    heroImage: str(config.heroImage),
    appSlug: str(config.appSlug),
    system: config.system === "stable" ? "stable" : "dev",
    edition,
    editions: Object.keys(isObject(config.versions) ? config.versions : {}),
    chapters: chapters.filter((c) => isObject(c) && typeof c.id === "string").map((c) => ({ id: c.id, title: str(c.title), appendix: c.appendix === true })),
    features: Object.fromEntries(FEATURES.map((f) => [f.name, typeof config[f.key] === "boolean" ? config[f.key] : f.default])),
  };
}

/**
 * config.json with the author's changes put in: each field that differs between base (the form as loaded or
 * last saved) and form is written to latest (config.json as it is now); everything else stays as latest has it.
 * @param {object} latest - Parsed config.json, as it is on GitHub now.
 * @param {ReturnType<typeof readDetails>} base
 * @param {ReturnType<typeof readDetails>} form
 * @returns {object} a new object; latest isn't changed
 */
export function applyDetails(latest, base, form) {
  const config = structuredClone(latest);
  const changed = (field) => JSON.stringify(base[field]) !== JSON.stringify(form[field]);

  if (changed("title")) config.title = form.title.trim();
  if (changed("authors")) config.authors = form.authors.map((a) => a.trim()).filter(Boolean);
  // Author by author, so an AI's edit to another author's bio made meanwhile is kept.
  for (const name of new Set([...Object.keys(base.authorBios), ...Object.keys(form.authorBios)])) {
    if (JSON.stringify(base.authorBios[name]) === JSON.stringify(form.authorBios[name])) continue;
    const bios = isObject(config.authorBios) ? config.authorBios : {};
    const entry = cleanBio(form.authorBios[name]);
    if (entry) bios[name] = entry;
    else delete bios[name];
    if (Object.keys(bios).length) config.authorBios = bios;
    else delete config.authorBios;
  }
  for (const field of ["subject", "description", "heroImage"]) {
    if (!changed(field)) continue;
    const value = form[field].trim();
    if (value) config[field] = value;
    else delete config[field];
  }
  if (changed("chapterLabel")) {
    const label = form.chapterLabel.trim() || "Chapter";
    if (label === "Chapter" && config.chapterLabel === undefined) delete config.chapterLabel;
    else config.chapterLabel = label;
  }
  if (changed("appSlug")) config.appSlug = form.appSlug.trim();
  if (changed("system")) {
    if (form.system === "stable") config.system = "stable";
    else if (config.system !== undefined) config.system = "dev";
  }
  for (const feature of FEATURES) {
    const was = base.features[feature.name];
    const now = form.features[feature.name];
    if (was === now) continue;
    if (now === feature.default && config[feature.key] === undefined) continue;
    config[feature.key] = now;
  }

  // Chapters: titles by id, and the order of the ones the form knows. A chapter added meanwhile keeps its place.
  const edition = form.edition;
  const list = edition && Array.isArray(config.versions?.[edition]?.chapters) ? config.versions[edition].chapters : null;
  if (list) {
    const baseTitles = new Map(base.chapters.map((c) => [c.id, c.title]));
    for (const chapter of form.chapters) {
      if (baseTitles.get(chapter.id) === chapter.title || !baseTitles.has(chapter.id)) continue;
      const entry = list.find((c) => c?.id === chapter.id);
      if (entry) entry.title = chapter.title.trim();
    }
    const order = form.chapters.map((c) => c.id);
    if (JSON.stringify(base.chapters.map((c) => c.id)) !== JSON.stringify(order)) {
      const rank = new Map(order.map((id, i) => [id, i]));
      const known = list.filter((c) => rank.has(c?.id)).sort((a, b) => rank.get(a.id) - rank.get(b.id));
      let next = 0;
      config.versions[edition].chapters = list.map((c) => (rank.has(c?.id) ? known[next++] : c));
    }
  }
  return config;
}

/**
 * What's wrong with the form, by field: the form isn't saved while there's anything.
 * @returns {Record<string, string>}
 */
export function detailsProblems(form) {
  const problems = {};
  if (!form.title.trim()) problems.title = "Your book needs a title.";
  if (!form.authors.some((a) => a.trim())) problems.authors = "Add at least one author.";
  if (!SLUG.test(form.appSlug)) problems.appSlug = "Use lowercase letters, numbers and dashes, such as my-book.";
  form.chapters.forEach((chapter, i) => {
    if (!chapter.title.trim()) problems[`chapter-${i}`] = "A chapter needs a title.";
  });
  return problems;
}

/** Each chapter's label as readers see it: "Chapter 1", ..., "Appendix A". */
export function chapterLabels(chapters, label = "Chapter") {
  let number = 0;
  let appendix = 0;
  return chapters.map((c) => (c.appendix ? `Appendix ${letter(appendix++)}` : `${label || "Chapter"} ${++number}`));
}

/** What changed between two forms, in a few words, for a commit message and the undo button. */
export function describeChange(before, after) {
  const names = {
    title: "the title",
    authors: "the authors",
    subject: "the subject",
    description: "the description",
    chapterLabel: "what a chapter is called",
    heroImage: "the cover picture",
    authorBios: "About the authors",
    appSlug: "the web address",
    system: "the reader version",
  };
  const parts = Object.entries(names)
    .filter(([field]) => JSON.stringify(before[field]) !== JSON.stringify(after[field]))
    .map(([, name]) => name);
  const beforeIds = before.chapters.map((c) => c.id).join("\n");
  const afterIds = after.chapters.map((c) => c.id).join("\n");
  if (beforeIds !== afterIds) parts.push("the chapter order");
  if (before.chapters.some((c) => after.chapters.find((d) => d.id === c.id)?.title !== c.title)) parts.push("a chapter title");
  for (const feature of FEATURES) {
    if (before.features[feature.name] !== after.features[feature.name]) parts.push(`"${feature.title}"`);
  }
  if (!parts.length) return "";
  return parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
}

/**
 * config.json's new text, formatted like the old one: its indentation, line endings and final newline.
 * @param {string} text - config.json as it was.
 * @param {object} config
 */
export function configTextLike(text, config) {
  const indent = /^\{\r?\n([ \t]+)"/.exec(text)?.[1] || "  ";
  const newline = /\r\n/.test(text) ? "\r\n" : "\n";
  const out = JSON.stringify(config, null, indent).replace(/\n/g, newline);
  return /\r?\n$/.test(text) || !text ? `${out}${newline}` : out;
}

// ----- AGENTS.md: "Always remember" -----------------------------------------------------------

export const REMEMBER_HEADING = "## Always remember";
const REMEMBER_NOTE = "<!-- What every AI assistant should keep in mind for this book. Author Tools' Settings edits this section. -->";

/** The author's "Always remember" notes in AGENTS.md: the section's text, without its heading and note. */
export function rememberText(agents) {
  const section = findSection(agents ?? "");
  if (!section) return "";
  return section.body.replace(REMEMBER_NOTE, "").trim();
}

/**
 * AGENTS.md with its "Always remember" section set to text: replaced where it is, added at the end
 * when it's new, and taken out when text is empty. Everything else stays as it is.
 * @param {string | null} agents - AGENTS.md now, or null when the book has none.
 * @param {string} text
 * @param {string} [title] - The book's title, for a new AGENTS.md.
 */
export function withRemember(agents, text, title = "this book") {
  const newline = agents && /\r\n/.test(agents) ? "\r\n" : "\n";
  const source = (agents ?? `# AI instructions for ${title}\n`).replace(/\r\n/g, "\n");
  const value = text.replace(/\r\n/g, "\n").trim();
  const section = findSection(source);
  const block = value ? `${REMEMBER_HEADING}\n\n${REMEMBER_NOTE}\n\n${value}\n` : "";
  let out;
  if (section) {
    const before = source.slice(0, section.start);
    const after = source.slice(section.end);
    out = `${before}${block}${block && after ? "\n" : ""}${after}`;
    if (!block) out = out.replace(/\n{3,}/g, "\n\n");
  } else {
    if (!block) return agents;
    out = `${source.replace(/\s*$/, "")}\n\n${block}`;
  }
  out = `${out.replace(/\s*$/, "")}\n`;
  return newline === "\r\n" ? out.replace(/\n/g, "\r\n") : out;
}

/** The "Always remember" section: where it starts and ends (at the next ## or # heading), and its body. */
function findSection(text) {
  const normal = text.replace(/\r\n/g, "\n");
  const heading = new RegExp(`^${REMEMBER_HEADING}[ \\t]*$`, "m").exec(normal);
  if (!heading) return null;
  const start = heading.index;
  const from = start + heading[0].length;
  const next = /^#{1,2} /m.exec(normal.slice(from));
  const end = next ? from + next.index : normal.length;
  return { start, end, body: normal.slice(from, end) };
}

/**
 * config.json's authorBios as the form keeps it: { [author name]: { photo, bio } }, both strings.
 * @param {unknown} bios
 * @returns {Record<string, { photo: string, bio: string }>}
 */
function readBios(bios) {
  if (!isObject(bios)) return {};
  const out = {};
  for (const [name, entry] of Object.entries(bios)) {
    if (isObject(entry)) out[name] = { photo: str(entry.photo), bio: str(entry.bio) };
  }
  return out;
}

/** One author's entry as config.json keeps it: only what's filled in, or null when nothing is. */
function cleanBio(entry) {
  const photo = str(entry?.photo).trim();
  const bio = str(entry?.bio).trim();
  if (!photo && !bio) return null;
  return { ...(photo ? { photo } : {}), ...(bio ? { bio } : {}) };
}

function str(value) {
  return typeof value === "string" ? value : "";
}

function isObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function letter(i) {
  return String.fromCharCode(65 + (i % 26));
}
