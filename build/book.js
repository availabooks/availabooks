// A book's source files, and the questions the build asks about them. The
// build never touches a file system: it is handed every file of the book
// (from GitHub in the browser, from disk in Node), keyed by path relative to
// the book's root, such as "chapters/01-introduction.md".

const decoder = new TextDecoder("utf-8");

export class BookFiles {
  /**
   * @param {Map<string, Uint8Array | string> | Record<string, Uint8Array | string>} files
   */
  constructor(files) {
    this.files = files instanceof Map ? files : new Map(Object.entries(files));
  }

  has(path) {
    return this.files.has(path);
  }

  /** A file's bytes, or null. */
  bytes(path) {
    const data = this.files.get(path);
    if (data === undefined) return null;
    return typeof data === "string" ? new TextEncoder().encode(data) : data;
  }

  /** A file as text, or null. */
  text(path) {
    const data = this.files.get(path);
    if (data === undefined) return null;
    return typeof data === "string" ? data : decoder.decode(data);
  }

  /** Like text(), but throws when the file is missing. */
  read(path) {
    const text = this.text(path);
    if (text === null) throw new Error(`The book has no ${path}.`);
    return text;
  }

  /** Names of the files directly in a folder (not in its subfolders), sorted. */
  list(dir) {
    const prefix = dir.endsWith("/") ? dir : `${dir}/`;
    const names = [];
    for (const path of this.files.keys()) {
      if (path.startsWith(prefix) && !path.slice(prefix.length).includes("/")) names.push(path.slice(prefix.length));
    }
    return names.sort();
  }
}

/**
 * Chapter file bases (names without .md) in chapters/, in natural order.
 * @param {BookFiles} book
 */
export function listChapters(book) {
  return book
    .list("chapters")
    .map((name) => /^(.+)\.md$/i.exec(name))
    .filter(Boolean)
    .map((match) => match[1])
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" }));
}

/**
 * The chapters/ file base a config.json chapter id refers to: the base
 * itself, or the first base ending with the id ("introduction" matches
 * "01-introduction").
 * @param {BookFiles} book
 * @param {string} chapterId
 */
export function sourceBaseForChapterId(book, chapterId) {
  const bases = listChapters(book);
  const match = bases.find((base) => base === chapterId) || bases.find((base) => base.endsWith(chapterId));
  if (!match) {
    throw new Error(`No chapter file in chapters/ ends with id '${chapterId}'.`);
  }
  return match;
}

/** The path of a chapter's markdown. */
export function chapterPath(base) {
  return `chapters/${base}.md`;
}

/**
 * File names in assessments/, sorted.
 * @param {BookFiles} book
 */
export function listAssessments(book) {
  return book.list("assessments");
}

/**
 * File names in images/, sorted.
 * @param {BookFiles} book
 */
export function listImages(book) {
  return book.list("images");
}

const FORMAL_FIGURE_RE = /!\[([^\]]*)\]\([^)]*\)\s*\{[^}]*#fig:([a-z0-9-]+)[^}]*\}/gi;

/**
 * Every formal (numbered) figure a chapter's markdown defines,
 * `![caption](src){#fig:id ...}`, in document order.
 * @param {string} markdownText
 * @returns {{ figureId: string, label: string }[]}
 */
export function listFormalFigures(markdownText) {
  const figures = [];
  FORMAL_FIGURE_RE.lastIndex = 0;
  let match;
  while ((match = FORMAL_FIGURE_RE.exec(markdownText))) {
    const [, alt, figureId] = match;
    figures.push({ figureId, label: alt.trim() || `(untitled figure ${figureId})` });
  }
  return figures;
}

/** The names of config.json's versions. */
export function versionNames(config) {
  return config.versions ? Object.keys(config.versions) : [];
}

/**
 * The book's config.json, parsed.
 * @param {BookFiles} book
 */
export function readConfig(book) {
  const text = book.text("config.json");
  if (text === null) throw new Error("This repository has no config.json, so it isn't a book.");
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(`config.json isn't valid JSON: ${error.message}`);
  }
}
