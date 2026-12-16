// Watching the author's AI work in the preview. The AI is connected to the author's cloud (the Availabooks
// authoring package, author-hub/), which tells this page two things over a useMyCloud channel: which paragraph
// the AI is looking at (ai.focus, from its focus tool) and which file it just saved (ai.edited, from
// write_file and delete_file). Both are announcements from code in the author's cloud, so they are data: they
// can only make this page highlight or refresh a preview. They never change the book.
//
// An AI that pushes straight to GitHub sends neither; the preview's own check for new writing finds its saves
// instead, and diffBlocks works out what changed.

import { allBlocks } from "./edit-blocks.js";

export const AI_FOCUS = "ai.focus";
export const AI_EDITED = "ai.edited";

/** Where the channel's announcements go inside this page: the preview listens (js/views/preview-ai.js). */
export const bus = new EventTarget();

const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const BRANCH = /^[A-Za-z0-9._/-]{1,200}$/;
/** The name an AI gave itself (the package cleans it too): letters, digits, spaces and a few marks, up to 40. */
export function cleanAiName(value) {
  if (typeof value !== "string") return undefined;
  return value.replace(/[^\p{L}\p{N} .+_-]/gu, "").replace(/\s+/g, " ").trim().slice(0, 40) || undefined;
}

const text = (value, max) => (typeof value === "string" && value.trim() ? value.trim().slice(0, max) : undefined);

function place(body) {
  if (!body || typeof body !== "object") return null;
  const { repo, branch, path } = body;
  if (typeof repo !== "string" || !REPO.test(repo)) return null;
  if (typeof branch !== "string" || !BRANCH.test(branch) || branch.includes("..")) return null;
  if (typeof path !== "string" || !path || path.length > 300 || path.includes("..")) return null;
  return { repo, branch, path };
}

/** What an ai.focus message says, or null when it isn't one. */
export function readFocus(body) {
  const where = place(body);
  if (!where) return null;
  return { ...where, text: text(body.text, 600), note: text(body.note, 160), done: body.done === true, ai: cleanAiName(body.ai) };
}

/** What an ai.edited message says, or null when it isn't one. */
export function readEdited(body) {
  const where = place(body);
  if (!where) return null;
  return { ...where, commit: text(body.commit, 40) || null, action: body.action === "delete" ? "delete" : "write", ai: cleanAiName(body.ai) };
}

const squash = (s) => String(s).replace(/\s+/g, " ").trim();

/**
 * The block of a chapter a passage is in, found by its words: the first block that holds the passage's opening, or the
 * whole passage when it's short. Blocks inside boxes count; the outer box only when nothing inside holds it.
 * @returns {string | null} the block's id (as in <!--ab-src:path:id-->), or null
 */
export function findPassage(chapterText, passage) {
  const wanted = squash(passage || "").slice(0, 80);
  if (!wanted) return null;
  const blocks = allBlocks(chapterText);
  const holds = blocks.filter((b) => squash(b.text).includes(wanted));
  if (!holds.length) return null;
  // The innermost block that holds it: the last one that starts after the others.
  return holds.reduce((inner, b) => (b.id.split(".").length >= inner.id.split(".").length ? b : inner)).id;
}

/**
 * What changed in a chapter between two versions of its markdown, by its top-level blocks: a block with new words is
 * "changed" (with what it said before), a block that wasn't there is "added", and blocks that are gone are counted.
 * Ids are the new chapter's.
 * @returns {{ changes: { id: string, kind: "changed" | "added", text: string, before?: string }[], removed: number }}
 */
export function diffBlocks(oldText, newText) {
  const top = (t) => allBlocks(t || "").filter((b) => !b.id.includes("."));
  const a = top(oldText);
  const b = top(newText);
  const same = (x, y) => squash(x.text) === squash(y.text);
  // Longest common subsequence of blocks: what stayed as it was.
  const lcs = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      lcs[i][j] = same(a[i], b[j]) ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    }
  }
  const changes = [];
  let removed = 0;
  let olds = [];
  let news = [];
  // Blocks between two that stayed: the old ones that went and the new ones that came. They pair up in order as
  // changes (a rewritten paragraph is one that went and one that came); the new ones left over are additions.
  const flush = () => {
    news.forEach((block, n) => {
      if (n < olds.length) changes.push({ id: block.id, kind: "changed", text: block.text, before: olds[n].text });
      else changes.push({ id: block.id, kind: "added", text: block.text });
    });
    removed += Math.max(0, olds.length - news.length);
    olds = [];
    news = [];
  };
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && same(a[i], b[j])) {
      flush();
      i++;
      j++;
    } else if (j >= b.length || (i < a.length && lcs[i + 1][j] >= lcs[i][j + 1])) olds.push(a[i++]);
    else news.push(b[j++]);
  }
  flush();
  return { changes, removed };
}

/**
 * The book page a chapter file is built into, as "<version>/<file>" (such as "full/4.html"), for the preview to open on
 * it. A chapter's id in config.json names its file exactly or as the end of its name ("joins" is 04-joins.md), as the
 * build reads it (build/chapters.js). The version the author is reading comes first, then any version that lists it.
 * @param {Record<string, string>} texts - the book's files, as the preview was built from them
 * @param {string} path - such as chapters/04-joins.md
 * @param {string} [reading] - the page the author is on, as the preview has it ("full/2.html", or "2.html" in a one-version book)
 * @returns {string | null}
 */
export function pageFor(texts, path, reading) {
  const file = /^chapters\/([^/]+)\.md$/.exec(path);
  if (!file) return null;
  let config;
  try {
    config = JSON.parse(texts["config.json"]);
  } catch {
    return null;
  }
  const bases = Object.keys(texts)
    .map((p) => /^chapters\/([^/]+)\.md$/.exec(p)?.[1])
    .filter(Boolean);
  const baseFor = (id) => bases.find((b) => b === id) || bases.find((b) => b.endsWith(id));
  const versions = Object.keys(config?.versions || {});
  // As the build lays pages out (build/build.js): a book of one version has its pages at the top, with no version folder.
  const flat = versions.length === 1;
  const current = versions.find((v) => String(reading).startsWith(`${v}/`));
  const order = current ? [current, ...versions.filter((v) => v !== current)] : versions;
  for (const version of order) {
    const entry = (config.versions[version].chapters || []).find((c) => typeof c?.id === "string" && baseFor(c.id) === file[1]);
    if (entry && /^[^/\\?#]+\.html$/.test(String(entry.filename)) && entry.filename !== "..html") return flat ? entry.filename : `${version}/${entry.filename}`;
  }
  return null;
}

/** The words of a chapter's first heading, as a reader sees them ("## Joins {#joins}" is "Joins"). */
function headingOf(markdown) {
  const line = /^#{1,6}[ \t]+(.+?)[ \t]*$/m.exec(String(markdown || ""))?.[1];
  if (!line) return "";
  return line.replace(/[ \t]*\{[^}]*\}[ \t]*$/, "").replace(/[*_`]/g, "").trim();
}

/**
 * The chapter the author is viewing in the preview: its file, its title in the book, and its first heading's words (what
 * the AI selects to show it's connected). On a page that isn't a chapter (the contents), the book's first chapter.
 * @param {Record<string, string>} texts - The branch's files.
 * @param {string} page - The page the author is on, as the preview has it ("full/2.html", or "2.html" in a one-version book).
 * @returns {{ path: string, title: string, heading: string } | null}
 */
export function chapterAt(texts, page) {
  let config;
  try {
    config = JSON.parse(texts["config.json"]);
  } catch {
    return null;
  }
  const bases = Object.keys(texts)
    .map((p) => /^chapters\/([^/]+)\.md$/.exec(p)?.[1])
    .filter(Boolean);
  const baseFor = (id) => bases.find((b) => b === id) || bases.find((b) => b.endsWith(id));
  const versions = Object.keys(config?.versions || {});
  const flat = versions.length === 1;
  let wanted = String(page || "");
  try {
    wanted = decodeURIComponent(wanted);
  } catch {
    // Not valid encoding: compared as it is.
  }
  const listed = [];
  for (const version of versions) {
    for (const entry of config.versions[version].chapters || []) {
      if (typeof entry?.id === "string" && baseFor(entry.id)) listed.push({ entry, page: flat ? entry.filename : `${version}/${entry.filename}` });
    }
  }
  const found = listed.find((c) => c.page === wanted) || listed.find((c) => !c.entry.appendix) || listed[0];
  if (!found) return null;
  const path = `chapters/${baseFor(found.entry.id)}.md`;
  const title = String(found.entry.title || "").trim();
  const heading = headingOf(texts[path]) || title;
  return { path, title: title || heading, heading };
}

/**
 * What the author pastes into their AI to check it's connected: the book and draft, and a request to select the chapter
 * they're viewing with the `focus` tool, which this page then shows.
 * @param {{ repo: string, branch: string, chapter: { path: string, title: string, heading: string } | null }} where
 */
export function connectPrompt({ repo, branch, chapter }) {
  // No book open: the AI shows it's connected by saying what the author is looking at.
  if (!repo) {
    return [
      "I'm using Availabooks Author Tools (author.availabooks.org) to write my book.",
      "",
      "Use the Availabooks author tools from my cloud. To show me we're connected, call the current_view tool and tell me in",
      "one line what I'm looking at. Don't change anything yet.",
    ].join("\n");
  }
  const lines = [
    `We're working on my Availabooks book "${repo}", on the branch "${branch}". I have it open in Author Tools' preview${chapter ? `, viewing the chapter "${chapter.title}"` : ""}.`,
    "",
    "Use the Availabooks author tools from my cloud. To show me we're connected, call the focus tool with:",
    `- repo: ${repo}`,
    `- branch: ${branch}`,
  ];
  if (chapter) lines.push(`- path: ${chapter.path}`, `- text: ${chapter.heading}`);
  lines.push("- note: Connected", "- ai: your own name", "");
  if (chapter) lines.push("The text is the chapter's title, exactly as written, so it's selected in my preview.");
  lines.push("Then tell me in one line what happened. Don't change anything yet.");
  return lines.join("\n");
}

/** What the AI changed across a build: every chapter file whose text differs, as { path, changes, removed }. */
export function changesBetween(oldTexts, newTexts) {
  const out = [];
  for (const path of Object.keys(newTexts)) {
    if (!/^chapters\/.+\.md$/.test(path)) continue;
    if (oldTexts[path] === newTexts[path]) continue;
    const { changes, removed } = diffBlocks(oldTexts[path] ?? "", newTexts[path]);
    if (changes.length || removed) out.push({ path, changes, removed });
  }
  return out;
}

let lastAiName = "";
let lastHeard = 0;
/** When the AI last announced anything (a focus or a save), or 0 if it hasn't: the only proof an AI is on the other end. */
export const aiHeardAt = () => lastHeard;
/** What the connected AI called itself, or "" until it has (the hub doesn't say which AI is calling). */
export const connectedAiName = () => lastAiName;

const STALE_MS = 60_000; // a focus older than this (a message a reconnect replays) is no longer where the AI is

/**
 * Passes one of the AI's announcements to this page's preview. The channel is the one the package's tools post on; the
 * page listens once for everything on it (assistant-channel.js hands these over).
 * @param {{ type: string, body: unknown, createdAt?: string | number }} msg
 * @param {(text: string, kind?: string) => void} log
 */
export function announce(msg, log = () => {}, now = Date.now()) {
  if (msg.type === AI_FOCUS || msg.type === AI_EDITED) {
    lastHeard = now;
    bus.dispatchEvent(new CustomEvent("heard"));
  }
  // Whichever AI spoke last is the one to name: its own name, once it has given one.
  if ((msg.type === AI_FOCUS || msg.type === AI_EDITED) && cleanAiName(msg.body?.ai)) {
    lastAiName = cleanAiName(msg.body.ai);
    bus.dispatchEvent(new CustomEvent("name", { detail: lastAiName }));
  }
  if (msg.type === AI_FOCUS) {
    const focus = readFocus(msg.body);
    if (!focus) return log("Your AI sent a focus message this page couldn't read.", "err");
    const sent = typeof msg.createdAt === "number" ? msg.createdAt * (msg.createdAt < 1e12 ? 1000 : 1) : Date.parse(msg.createdAt);
    if (Number.isFinite(sent) && now - sent > STALE_MS) return;
    bus.dispatchEvent(new CustomEvent("focus", { detail: focus }));
  } else if (msg.type === AI_EDITED) {
    const edited = readEdited(msg.body);
    if (!edited) return log("Your AI sent a save message this page couldn't read.", "err");
    bus.dispatchEvent(new CustomEvent("edited", { detail: edited }));
  }
}

/** What a focus or save message from the AI was, in a few words, for the activity log and the pill's details. */
export function describeAiMessage(msg) {
  const body = msg.body || {};
  const path = String(body.path || "").slice(0, 300);
  const where = [body.repo, body.branch].filter((x) => typeof x === "string" && x).join(", ");
  const at = where ? ` (${where})` : "";
  if (msg.type === AI_EDITED) {
    if (!path) return "Saved a file";
    return `${body.action === "delete" ? "Deleted" : "Saved"} ${path}${at}`;
  }
  const note = typeof body.note === "string" && body.note.trim() ? `: ${body.note.trim().slice(0, 120)}` : "";
  return path ? `Working on ${path}${at}${note}` : `Said what it's working on${note}`;
}
