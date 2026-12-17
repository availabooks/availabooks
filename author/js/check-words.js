// The book check's problems (build/check.js) in an author's words: what's
// wrong and where, and a request the author can paste into their AI to fix it.
// No DOM and no network here, so it can be tested in Node.

import { chapterList } from "./book-home.js";

// What each of the check's rules means for a reader, by rule id.
const TITLES = {
  "book-link": "A link goes nowhere",
  "figure-link": "A link to a figure goes nowhere",
  "figure-ref": "A figure reference shows as ¿…?",
  "figure-id": "A figure's name is wrong",
  "image-missing": "A picture is missing",
  "image-path": "A picture's path is written oddly",
  "no-h1": "A chapter has its own top heading",
  footnote: "A footnote doesn't match up",
  "front-matter": "A chapter's opening settings are broken",
  convert: "A chapter couldn't be read",
  config: "The book's settings need a fix",
  "chapter-id": "The chapter list doesn't match the chapter files",
  "unlisted-chapter": "A chapter isn't in the book",
  assessment: "A quiz needs a fix",
  "retired-module": "A chapter loads something that's gone",
  read: "A chapter couldn't be read",
};

/** What the problem is about, for the author: the chapter's title, else the file. */
function placeOf(file, chapters) {
  const chapter = chapters.find((c) => c.path === file);
  if (chapter) return { chapter: chapter.title, file };
  if (file === "config.json") return { chapter: null, file, label: "the book's settings (config.json)" };
  return { chapter: null, file, label: file };
}

/** The sentence that says what's wrong, with the check's detail where it helps. */
function sentence(problem, where) {
  const m = problem.message;
  const quoted = (re) => re.exec(m)?.[1];
  switch (problem.rule) {
    case "book-link":
      return `${where}, a link points to the chapter "${quoted(/'([^']+)'/)}", which isn't in the book.`;
    case "figure-link":
      return `${where}, a link points to a figure that isn't there (${quoted(/'([^']+)'/) || "a missing chapter"}).`;
    case "figure-ref":
      return `${where}, [@${quoted(/\[@([^\]]+)\]/)}] doesn't match any figure in that chapter, so readers see "¿…?".`;
    case "image-missing":
      return `${where}, the picture "${quoted(/Image not found: (.+)$/)}" hasn't been added to the book.`;
    case "image-path":
      return `${where}, a picture's path should start with images/ (it says ${quoted(/: (\S+)$/)}).`;
    case "no-h1":
      return `${where}, a line is a top-level heading. The book adds each chapter's title itself, so sections use ## instead.`;
    case "unlisted-chapter":
      return `${where} isn't in the book's chapter list, so readers won't see it.`;
    default:
      return `${where}: ${m}`;
  }
}

/**
 * One check problem, in plain words.
 * @param {{ severity: "error" | "warning", rule: string, file: string, line?: number, message: string }} problem
 * @param {{ chapters: { path: string, title: string }[] }} book - chapterList's answer for the branch.
 * @returns {{ severity: string, title: string, text: string, file: string, line?: number, chapter: string | null, problem: object }}
 */
export function plainProblem(problem, { chapters }) {
  const place = placeOf(problem.file, chapters);
  const where = place.chapter ? `In ${place.chapter}` : `In ${place.label}`;
  const text = problem.rule === "unlisted-chapter" && place.chapter ? sentence(problem, `The chapter ${place.chapter}`) : sentence(problem, where);
  return {
    severity: problem.severity,
    title: TITLES[problem.rule] || (problem.severity === "error" ? "Something needs a fix" : "Something to look at"),
    text,
    file: problem.file,
    line: problem.line,
    chapter: place.chapter,
    problem,
  };
}

/**
 * The check's report in plain words: errors first, then warnings.
 * @param {{ problems: object[] }} report
 * @param {object | null} config - The branch's config.json, parsed.
 * @param {string[]} paths - The branch's files.
 */
export function plainReport(report, config, paths) {
  const chapters = chapterList(config, paths);
  const order = { error: 0, warning: 1 };
  return report.problems
    .map((problem) => plainProblem(problem, { chapters }))
    .sort((a, b) => (order[a.severity] ?? 2) - (order[b.severity] ?? 2));
}

/** The heading and line above the list: how many, and whether they stop publishing. */
export function problemsHeading(items) {
  const errors = items.filter((item) => item.severity === "error").length;
  const count = items.length;
  if (!count) return { title: "Nothing to fix", text: "The check read every chapter and found no problems." };
  const title = count === 1 ? "1 thing to look at" : `${count} things to look at`;
  if (!errors) return { title, text: "These won't stop you publishing, but readers would notice them." };
  return {
    title,
    text:
      errors === count
        ? "Fix these before you publish: readers would see them broken."
        : `Fix the ${errors === 1 ? "first one" : `first ${errors}`} before you publish: readers would see ${errors === 1 ? "it" : "them"} broken. The rest won't stop you.`,
  };
}

/**
 * What to paste into the author's AI to fix one or more problems.
 * @param {ReturnType<typeof plainProblem>[]} items
 * @param {{ repo: string, branch: string }} where
 */
export function fixRequest(items, { repo, branch }) {
  const line = (item) => `- ${item.text} (${item.file}${item.line ? `, line ${item.line}` : ""}; the check says: ${item.problem.message})`;
  const what = items.length === 1 ? "this problem" : "these problems";
  return [
    `The AvailaBooks check found ${what} in my book ${repo}, on the branch ${branch}:`,
    "",
    ...items.map(line),
    "",
    `Please fix ${items.length === 1 ? "it" : "them"} on ${branch}, following AGENTS.md, and save.`,
  ].join("\n");
}
