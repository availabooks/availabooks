// How a clip's words are said: the book's pronunciation list, years as words, and closing punctuation. Used for
// the script an author records from, and for clips made by a narration provider. None of it changes which file
// a clip is saved as: a clip's id comes from the page's text.
//
// Moved from the narration extensions (the retired page-narration/background/pronunciations.js and voicewave.js), rule for
// rule, so clips sound the same whichever way they were made.

export const PRONUNCIATIONS_FILE = "pronunciations.json";
const MAX_ENTRIES = 2000;

const WORD_CHAR = /[\p{L}\p{N}]/u;

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Rewrites text with the pronunciation list: each `written` form becomes its `spoken` form. Matching is exact
 * (case included), longest form first, and a form that starts or ends with a letter or digit isn't matched inside
 * a longer word, so "&c" changes in "bread, &c." but not in "&co".
 * @param {string} text
 * @param {{ written: string, spoken: string }[]} entries
 */
export function applyPronunciations(text, entries) {
  const usable = (entries || []).filter((entry) => entry && entry.written && entry.spoken);
  if (usable.length === 0) return text;
  const spokenFor = new Map(usable.map((entry) => [entry.written, entry.spoken]));
  const alternatives = [...spokenFor.keys()]
    .sort((a, b) => b.length - a.length)
    .map((written) => {
      const before = WORD_CHAR.test(written[0]) ? "(?<![\\p{L}\\p{N}])" : "";
      const after = WORD_CHAR.test(written[written.length - 1]) ? "(?![\\p{L}\\p{N}])" : "";
      return `${before}${escapeRegExp(written)}${after}`;
    });
  return String(text).replace(new RegExp(alternatives.join("|"), "gu"), (match) => spokenFor.get(match) ?? match);
}

/**
 * What's wrong with a pronunciation list, in words, or null when it can be saved.
 * @param {{ written: string, spoken: string }[]} entries
 */
export function pronunciationProblem(entries) {
  if (entries.length > MAX_ENTRIES) return `The list is limited to ${MAX_ENTRIES.toLocaleString()} rows.`;
  const seen = new Set();
  for (const entry of entries) {
    if (!entry.written || !entry.spoken) return "Every row needs both the written form and how to say it.";
    if (entry.written.length > 100 || entry.spoken.length > 300) return "A row is too long (100 characters written, 300 spoken).";
    if (seen.has(entry.written)) return `"${entry.written}" is listed twice.`;
    seen.add(entry.written);
  }
  return null;
}

/**
 * The list kept in pronunciations.json ({ entries, updatedAt }), tidied: rows without both forms are dropped.
 * @param {unknown} data
 * @returns {{ written: string, spoken: string }[]}
 */
export function pronunciationEntries(data) {
  const entries = data && typeof data === "object" && Array.isArray(data.entries) ? data.entries : [];
  return entries
    .filter((entry) => entry && typeof entry.written === "string" && typeof entry.spoken === "string")
    .map(({ written, spoken }) => ({ written, spoken }));
}

/**
 * The words as they're sent to be spoken: years as words, and a period added to text without closing
 * punctuation, since voices tend to swallow the last word of a heading or label that has none.
 */
export function speakable(text) {
  const trimmed = yearsAsWords(String(text).trim());
  return /[.!?…:;]["'”’)\]]*$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

/**
 * A clip's words as a narrator should say them: the pronunciation list, then speakable.
 * @param {string} text
 * @param {{ written: string, spoken: string }[]} [entries]
 */
export function spokenText(text, entries = []) {
  return speakable(applyPronunciations(text, entries));
}

const ONES = ["", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve",
  "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"];
const TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];

/** 1–99 in words ("seventy-six"). */
function twoDigits(n) {
  if (n < 20) return ONES[n];
  return TENS[Math.floor(n / 10)] + (n % 10 ? `-${ONES[n % 10]}` : "");
}

/** A decade word: "seventy" → "seventies", "twenty" → "twenties". */
function plural(word) {
  return word.endsWith("y") ? `${word.slice(0, -1)}ies` : `${word}s`;
}

/**
 * Four-digit numbers from 1000 to 2099 that read as years, written the way they're said: 1776 → "seventeen
 * seventy-six", 1805 → "eighteen oh five", 1800 → "eighteen hundred", 2004 → "two thousand four", 1770s →
 * "seventeen seventies". Numbers that are amounts are left alone: with a currency sign, comma, decimal point,
 * percent sign or more digits next to them.
 */
export function yearsAsWords(text) {
  // Ranges: 1776-1783 / 1776–83 → "1776 to 1783" / "1776 to 83".
  text = text.replace(/(?<![\d$£€.,])((?:1\d|20)\d\d)\s?[-–]\s?(\d\d(?:\d\d)?)(?![\d%])/g, "$1 to $2");
  return text.replace(/(?<![\d$£€.,])(1\d|20)(\d\d)(s|’s|'s)?(?![\d%]|[.,]\d)/g, (match, century, rest, suffix) => {
    const high = Number(century);
    const low = Number(rest);
    let words;
    if (high === 20 && low < 10) {
      words = low ? `two thousand ${ONES[low]}` : "two thousand";
    } else if (high === 10 && low === 0) {
      words = "one thousand";
    } else if (low === 0) {
      words = `${twoDigits(high)} hundred`;
    } else if (low < 10) {
      words = `${twoDigits(high)} oh ${ONES[low]}`;
    } else {
      words = `${twoDigits(high)} ${twoDigits(low)}`;
    }
    if (!suffix) return words;
    // Decades and centuries: 1770s, 1800s.
    if (low % 10 === 0 && !(high === 20 && low === 0)) {
      return low === 0 ? `${twoDigits(high)} hundreds` : `${twoDigits(high)} ${plural(TENS[low / 10])}`;
    }
    return words + suffix;
  });
}
