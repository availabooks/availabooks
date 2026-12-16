// What a book's home screen says: its chapters with their titles, the
// newest draft with writing manuscript doesn't have, and the one next step
// to show. No DOM and no network here, so it can be tested in Node.

const CHAPTER = /^chapters\/([^/]+)\.md$/i;

/** The chapter list config.json gives titles from: versions.default's, else the first version's. */
function configChapters(config) {
  const versions = config?.versions || {};
  const version = versions.default || Object.values(versions)[0];
  return Array.isArray(version?.chapters) ? version.chapters : [];
}

/** "07-advanced-filtering" → "Advanced filtering", for a chapter config.json doesn't name. */
function titleFromName(base) {
  const words = base.replace(/^[\d._-]+/, "").replace(/[-_]+/g, " ").trim();
  return words ? words[0].toUpperCase() + words.slice(1) : base;
}

/**
 * The book's chapters, in the order the build reads them (file-name order,
 * as build/book.js listChapters), each with its title from config.json: the
 * entry whose id the file's name ends with.
 * @param {object | null} config - config.json, parsed.
 * @param {string[]} paths - The branch's files.
 * @returns {{ path: string, title: string }[]}
 */
export function chapterList(config, paths) {
  const entries = configChapters(config);
  return paths
    .map((path) => CHAPTER.exec(path))
    .filter(Boolean)
    .sort((a, b) => a[1].localeCompare(b[1], undefined, { numeric: true, sensitivity: "base" }))
    .map(([path, base]) => {
      const entry = entries.find((c) => c?.id && (base === c.id || base.endsWith(`-${c.id}`) || base.endsWith(`_${c.id}`)));
      return { path, title: entry?.title || titleFromName(base) };
    });
}

/**
 * The draft to preview: of the drafts with writing manuscript doesn't have,
 * the one saved most recently.
 * @param {{ name: string, aheadBy: number, savedAt: string | null }[]} drafts
 */
export function newestDraft(drafts) {
  const time = (draft) => (draft.savedAt ? Date.parse(draft.savedAt) : 0);
  return drafts.filter((draft) => draft.aheadBy > 0).sort((a, b) => time(b) - time(a))[0] || null;
}

/**
 * The one next step for the book.
 * @param {object} facts
 * @param {string | null} facts.manuscript - manuscript's head commit, null when there's no manuscript branch.
 * @param {object | null} facts.draft - newestDraft's answer.
 * @param {{ commit: string | null, sha: string } | null} facts.staged - The site branch's build info: the last
 *   build published (to the author's cloud since December 2026; to GitHub Pages before).
 * @param {{ sha: string } | null} facts.published - The published branch's build info (listed books).
 * @param {boolean} facts.listed - availabooks.org lists the book.
 * @param {{ url: string } | null} [facts.cloud] - The book's website in the author's cloud; null when it has none,
 *   undefined when that isn't known.
 * @returns {{ kind: string, stage: number }} kind: "no-manuscript", "new-writing", "start", "changed",
 *   "to-cloud", "review-copy" or "up-to-date"; stage: how far along written (0), preview (1), publish (2) it is.
 *   "to-cloud": built before, but not on the author's cloud yet (published before books went there).
 *   "review-copy": on the cloud, with a version availabooks.org doesn't have (publishing there is optional).
 */
export function nextStep({ manuscript, draft, staged, published, listed, cloud }) {
  if (!manuscript) return { kind: "no-manuscript", stage: 0 };
  if (draft) return { kind: "new-writing", stage: 1 };
  if (!staged && !published) return { kind: "start", stage: 0 };
  if (staged && staged.commit !== manuscript) return { kind: "changed", stage: 1 };
  if (cloud === null) return { kind: "to-cloud", stage: 2 };
  if (listed && staged && published?.sha !== staged.sha) return { kind: "review-copy", stage: 2 };
  return { kind: "up-to-date", stage: 3 };
}

/** The chapters a draft changed, by title, in book order. */
export function changedChapters(chapters, files) {
  const changed = new Set(files);
  return chapters.filter((chapter) => changed.has(chapter.path));
}

/** "just now", "12 minutes ago", "3 hours ago", "yesterday", "4 days ago", or a date. */
export function savedAgo(iso, now = new Date()) {
  if (!iso) return "";
  const minutes = Math.round((now - new Date(iso)) / 60000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? "" : "s"} ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} hour${hours === 1 ? "" : "s"} ago`;
  const days = Math.round(hours / 24);
  if (days === 1) return "yesterday";
  if (days < 7) return `${days} days ago`;
  return `on ${new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short" })}`;
}

/** "Joins", "Joins and Grouping", "Joins, Grouping and 2 more". */
export function nameList(names, most = 3) {
  if (names.length <= most) return names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
  return `${names.slice(0, most - 1).join(", ")} and ${names.length - most + 1} more`;
}
