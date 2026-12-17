// Choosing clips in the Narration tab, with no DOM (tested in Node): which clips a selection takes (the whole
// book or one chapter; missing only or all; headings, body or both), matching uploaded files to clips, the
// script an author records from, and which clips on the audio branch nothing uses any more.
//
// A clip is one entry of clip-order.json (build/build.js): { id, text, say, voice, mid? }. A file staged before
// the build wrote `say` and `voice` has only { id, text }.

import { spokenText } from "./speech.js";

export const CLIP_ID = /^[0-9a-z]{4,12}(?:-[0-9]+)?$/;

/**
 * The book's chapters, each with its clips in reading order.
 * @param {{ chapters?: { page: string, title?: string, clips?: object[] }[] } | null} order - clip-order.json.
 * @returns {{ index: number, title: string, page: string, clips: object[] }[]}
 */
export function chaptersOf(order) {
  return (order?.chapters || []).map((chapter, index) => ({
    index,
    title: chapter.title || chapter.page,
    page: chapter.page,
    clips: (chapter.clips || []).filter((clip) => CLIP_ID.test(clip?.id || "")),
  }));
}

/** Every clip id the book uses, in reading order. */
export function clipIds(order) {
  return chaptersOf(order).flatMap((chapter) => chapter.clips.map((clip) => clip.id));
}

/** A clip's voice part: "heading" or "body" (a clip listed before the build said which counts as body). */
export function partOf(clip) {
  return clip.voice === "heading" ? "heading" : "body";
}

/** What a clip narrates, whole: `say`, or the start of its words from an older clip-order.json. */
export function wordsOf(clip) {
  return clip.say || clip.text || "";
}

/**
 * The clips a selection takes, in reading order, each with its chapter's index.
 * @param {object} order - clip-order.json.
 * @param {{ chapter?: number | null, which?: "missing" | "all", heading?: boolean, body?: boolean }} selection
 *   chapter: one chapter's index, or null for the whole book.
 * @param {(id: string) => boolean} hasAudio - Whether a clip has audio (committed or waiting to be).
 */
export function selectClips(order, { chapter = null, which = "missing", heading = true, body = true } = {}, hasAudio = () => false) {
  const picked = [];
  for (const each of chaptersOf(order)) {
    if (chapter !== null && chapter !== undefined && each.index !== chapter) continue;
    for (const clip of each.clips) {
      const part = partOf(clip);
      if (part === "heading" ? !heading : !body) continue;
      if (which === "missing" && hasAudio(clip.id)) continue;
      picked.push({ ...clip, chapter: each.index });
    }
  }
  return picked;
}

/**
 * A selection in words, for its buttons: "12 missing body clips in Chapter 3: Contracts".
 * @param {{ chapter?: number | null, which?: string, heading?: boolean, body?: boolean }} selection
 * @param {number} count
 * @param {string} [chapterTitle]
 */
export function describeSelection({ chapter = null, which = "missing", heading = true, body = true } = {}, count, chapterTitle = "") {
  const kind = heading && body ? "" : heading ? "heading " : body ? "body " : "";
  const missing = which === "missing" ? "missing " : "";
  const noun = count === 1 ? "clip" : "clips";
  const where = chapter === null || chapter === undefined ? "in the book" : `in ${chapterTitle || `chapter ${chapter + 1}`}`;
  return `${count} ${missing}${kind}${noun} ${where}`;
}

/**
 * Matches chosen files to clips by name: "<clip id>.mp3" (any case) goes to that clip.
 * @param {string[]} names - File names.
 * @param {Iterable<string>} ids - The clip ids the book uses.
 * @returns {{ matched: { name: string, id: string }[], unmatched: string[] }}
 *   A second file for the same clip is unmatched, so one file never silently replaces another.
 */
export function matchUploads(names, ids) {
  const known = new Set(ids);
  const matched = [];
  const unmatched = [];
  const taken = new Set();
  for (const name of names) {
    const base = String(name).split(/[\\/]/).pop();
    const match = /^(.+)\.mp3$/i.exec(base);
    const id = match ? match[1].trim().toLowerCase() : null;
    if (id && known.has(id) && !taken.has(id)) {
      taken.add(id);
      matched.push({ name, id });
    } else {
      unmatched.push(name);
    }
  }
  return { matched, unmatched };
}

/**
 * The script for a selection as plain text: each clip's id and part, then its words, for recording in any tool
 * and saving each recording as "<id>.mp3".
 * @param {object[]} clips - From selectClips.
 * @param {{ chapters?: { title: string }[], pronunciations?: object[], spoken?: boolean }} [options]
 *   spoken: the words as a narrator should say them (pronunciations and years as words).
 */
export function scriptText(clips, { chapters = [], pronunciations = [], spoken = false } = {}) {
  const lines = [];
  let chapter = null;
  for (const clip of clips) {
    if (clip.chapter !== chapter) {
      chapter = clip.chapter;
      const title = chapters[chapter]?.title;
      if (title) lines.push(`== ${title} ==`, "");
    }
    const words = spoken ? spokenText(wordsOf(clip), pronunciations) : wordsOf(clip);
    lines.push(`${clip.id}.mp3 (${partOf(clip)})`, words, "");
  }
  return lines.join("\n");
}

function csvField(value) {
  const text = String(value ?? "");
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/**
 * The script for a selection as CSV: file, part, chapter, words.
 * @param {object[]} clips - From selectClips.
 * @param {{ chapters?: { title: string }[], pronunciations?: object[], spoken?: boolean }} [options]
 */
export function scriptCsv(clips, { chapters = [], pronunciations = [], spoken = false } = {}) {
  const rows = [["file", "part", "chapter", "words"]];
  for (const clip of clips) {
    const words = spoken ? spokenText(wordsOf(clip), pronunciations) : wordsOf(clip);
    rows.push([`${clip.id}.mp3`, partOf(clip), chapters[clip.chapter]?.title || "", words]);
  }
  return `${rows.map((row) => row.map(csvField).join(",")).join("\r\n")}\r\n`;
}

/**
 * The audio branch's clips nothing uses: not the manuscript, and not the published edition, whose narration
 * availabooks.org still plays from the audio branch. Clips only the published edition uses are listed apart:
 * they become unused when the book is published again.
 *
 * Without the manuscript's list (still loading, or its build failed) nothing is unused, since every clip would
 * look so.
 * @param {Iterable<string>} audioIds - Clips on the audio branch.
 * @param {Iterable<string> | null} manuscriptIds - Clips the manuscript uses, or null when not known.
 * @param {Iterable<string> | null} [publishedIds] - Clips the published edition uses (null: none published).
 * @returns {{ unused: string[], publishedOnly: string[] }}
 */
export function unusedClips(audioIds, manuscriptIds, publishedIds = null) {
  if (!manuscriptIds) return { unused: [], publishedOnly: [] };
  const inManuscript = new Set(manuscriptIds);
  if (inManuscript.size === 0) return { unused: [], publishedOnly: [] };
  const inPublished = new Set(publishedIds || []);
  const unused = [];
  const publishedOnly = [];
  for (const id of new Set(audioIds)) {
    if (inManuscript.has(id)) continue;
    if (inPublished.has(id)) publishedOnly.push(id);
    else unused.push(id);
  }
  return { unused: unused.sort(), publishedOnly: publishedOnly.sort() };
}

/**
 * Each clip's words from the clip lists given, first list first: for clips the manuscript no longer has.
 * @param {(object | null)[]} orders - clip-order.json files, newest first.
 * @returns {Map<string, string>}
 */
export function wordsById(orders) {
  const words = new Map();
  for (const order of orders) {
    for (const chapter of chaptersOf(order)) {
      for (const clip of chapter.clips) if (!words.has(clip.id)) words.set(clip.id, wordsOf(clip));
    }
  }
  return words;
}
