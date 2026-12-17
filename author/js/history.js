// What the Version history page (js/views/history.js) says about each saved version: commit messages in plain words,
// grouped by day, and editions by their date. No DOM and no network here, so it can be tested in Node.

import { EDITION_PREFIX } from "./drafts.js";

const FILE_CHANGE = /^(Add|Update|Delete|Edit|Change)\s+(\S+\.\w+)$/i;
const VERBS = { add: "Added", update: "Changed", delete: "Deleted", edit: "Changed", change: "Changed" };

/**
 * A saved version in words.
 * @param {{ message: string, merge?: boolean }} version
 * @param {Record<string, string>} [titles] - chapter path -> title, to name chapters rather than files.
 * @returns {string}
 */
export function describeVersion({ message = "", merge = false }, titles = {}) {
  const line = String(message).split("\n")[0].replace(/\s*\((?:Author Tools|author tools)\)\s*$/, "").trim();
  if (/^Bring the manuscript into /.test(line)) return "Brought in the manuscript's newest writing";
  const restored = /^Restore .+ to the version of (\d{4}-\d\d-\d\d)/.exec(line);
  if (restored) return `Went back to the version of ${formatDay(restored[1])}`;
  if (merge || /^Merge (pull request|branch|remote-tracking|draft|[\w./-]+ into)/.test(line)) return "Combined writing from a draft";
  const file = FILE_CHANGE.exec(line);
  if (file) return `${VERBS[file[1].toLowerCase()]} ${titles[file[2]] || file[2]}`;
  return line || "Saved";
}

/** "16 Dec 2026", for a YYYY-MM-DD day. */
export function formatDay(day) {
  const date = new Date(`${day}T12:00:00Z`);
  return Number.isNaN(date.getTime()) ? day : date.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}

/** A date's day where the author is, as YYYY-MM-DD. */
export function localDay(date) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** "4:05 pm", where the author is. */
export function timeOfDay(iso) {
  if (!iso) return "";
  return new Date(iso).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }).toLowerCase();
}

/**
 * Versions grouped by the day they were saved where the author is, newest first: "Today", "Yesterday", then dates.
 * @template {{ date: string | null }} V
 * @param {V[]} versions - newest first.
 * @returns {{ day: string, versions: V[] }[]}
 */
export function byDay(versions, now = new Date()) {
  const key = localDay;
  const today = key(now);
  const yesterday = key(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 12));
  const groups = [];
  for (const v of versions) {
    const when = v.date ? key(new Date(v.date)) : "";
    const day = !when ? "Undated" : when === today ? "Today" : when === yesterday ? "Yesterday" : formatDay(when);
    const last = groups.at(-1);
    if (last?.day === day) last.versions.push(v);
    else groups.push({ day, versions: [v] });
  }
  return groups;
}

/**
 * Published editions, newest first, with the day each names (edition-2026-12-16-2 is the second that day).
 * @param {{ name: string, sha: string }[]} tags
 * @returns {{ name: string, sha: string, day: string, label: string }[]}
 */
export function editions(tags) {
  const parsed = tags
    .map((tag) => {
      const m = new RegExp(`^${EDITION_PREFIX}(\\d{4}-\\d\\d-\\d\\d)(?:-(\\d+))?$`).exec(tag.name);
      return m ? { ...tag, day: m[1], n: Number(m[2] || 1) } : null;
    })
    .filter(Boolean)
    .sort((a, b) => b.day.localeCompare(a.day) || b.n - a.n);
  return parsed.map(({ n, ...tag }) => ({ ...tag, label: `Published ${formatDay(tag.day)}${n > 1 ? ` (${ordinal(n)} that day)` : ""}` }));
}

const ordinal = (n) => `${n}${n % 10 === 2 && n % 100 !== 12 ? "nd" : n % 10 === 3 && n % 100 !== 13 ? "rd" : "th"}`;
