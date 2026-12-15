// Watching the author's AI work, on the book's own page (the author's side is js/views/preview-ai.js). Author
// Tools, the page around the preview, says which paragraph the AI is thinking about (a glow and a tag), and which
// paragraphs it just wrote (they're typed out, then keep a quiet mark until the author clicks them).
//
// Blocks are found by the key book-editor.js puts on each one (data-ab-key, "path:n"). Everything added here is a
// class starting abe-ai- or an element with class ab-ui, which book-editor.js leaves out of what it sends back, so
// none of it can end up in the author's writing. Typing in progress is finished before anything is clicked.
//
// When the author's AI asks what they're viewing (its current_view tool), Author Tools asks this page for the paragraphs on
// screen and the words selected (ab-view); this page answers with their words and keys, and nothing else.
//
// Messages only go to, and are only taken from, the Author Tools this preview site belongs to.

import { appOriginFor } from "/origins.js";
import { markBlocks } from "/book-keys.js";

const app = appOriginFor(location);
const top = window.top !== window ? window.top : null;
const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
const SKIP = ".ab-ui, script, style";

let focused = null; // the block the AI is thinking about
const typing = new Set(); // { finish } for each block being typed out

function tell(message) {
  if (top && app) top.postMessage(message, app);
}

// Blocks have their keys once Edit is on; while reading, they're given here.
const find = (key) => {
  if (!document.querySelector("[data-ab-key]")) markBlocks();
  return document.querySelector(`[data-ab-key="${CSS.escape(String(key))}"]`);
};

function style() {
  if (document.getElementById("abe-ai-style")) return;
  const css = document.createElement("style");
  css.id = "abe-ai-style";
  css.textContent = `
    .abe-ai-focus, .abe-ai-new { position: relative; outline-offset: 6px; border-radius: 2px; }
    .abe-ai-focus { outline: 2px solid #7c4ddc; background: linear-gradient(90deg, #f6f1ff 0%, #ebe1ff 50%, #f6f1ff 100%); background-size: 200% 100%; animation: abe-ai-sweep 2.4s linear infinite; }
    .abe-ai-new { outline: 1px solid #ddd0fb; background: #faf7ff; }
    .abe-ai-tag { position: absolute; right: 0; top: -2em; z-index: 6; display: inline-flex; align-items: center; gap: 6px; max-width: 100%;
      font: 600 12px/1.3 system-ui, sans-serif; letter-spacing: 0; text-transform: none; text-indent: 0; text-align: left; white-space: nowrap;
      color: #fff; background: #7c4ddc; border-radius: 6px; padding: 3px 8px; pointer-events: none; }
    .abe-ai-tag i { width: 6px; height: 6px; border-radius: 50%; background: #fff; animation: abe-ai-blink 1s step-end infinite; }
    .abe-ai-caret { display: inline-block; width: 2px; height: 1.1em; background: #7c4ddc; vertical-align: text-bottom; margin-left: 1px; animation: abe-ai-blink 1s step-end infinite; }
    @keyframes abe-ai-sweep { 0% { background-position: 0 0; } 100% { background-position: -200% 0; } }
    @keyframes abe-ai-blink { 50% { opacity: 0; } }
    @media (prefers-reduced-motion: reduce) { .abe-ai-focus, .abe-ai-tag i, .abe-ai-caret { animation: none; } }
  `;
  document.head.append(css);
}

function tag(el, html) {
  el.querySelectorAll(":scope > .abe-ai-tag").forEach((t) => t.remove());
  const t = document.createElement("span");
  t.className = "ab-ui abe-ai-tag";
  t.setAttribute("aria-hidden", "true");
  t.innerHTML = html;
  el.prepend(t);
}

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

function clearFocus() {
  if (!focused) return;
  focused.classList.remove("abe-ai-focus");
  focused.querySelectorAll(":scope > .abe-ai-tag").forEach((t) => t.remove());
  focused = null;
}

function clearMark(el) {
  el.classList.remove("abe-ai-new");
  el.querySelectorAll(":scope > .abe-ai-tag").forEach((t) => t.remove());
}

/** Brings a block into view, unless it already is: the page only moves when it has to. */
function reveal(el) {
  const r = el.getBoundingClientRect();
  if (r.top >= 40 && r.bottom <= innerHeight - 20) return;
  el.scrollIntoView({ block: "center", behavior: reduced ? "auto" : "smooth" });
}

/** Shows the AI's attention on a block; says whether this page has it. */
function focus({ key, note, name, scroll }) {
  clearFocus();
  const el = key ? find(key) : null;
  if (!el) return false;
  style();
  focused = el;
  el.classList.add("abe-ai-focus");
  tag(el, `<i></i>${esc(name)} is thinking about this${note ? ` · ${esc(note)}` : ""}`);
  if (scroll) reveal(el);
  return true;
}

/** Types a block's words out, keeping its markup: its text nodes start empty and fill in. */
function typeOut(el) {
  const nodes = [];
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => (n.parentElement?.closest(SKIP) || !n.data.trim() ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  });
  for (let n = walker.nextNode(); n; n = walker.nextNode()) nodes.push(n);
  const full = nodes.map((n) => n.data);
  const total = full.reduce((sum, s) => sum + s.length, 0);
  if (reduced || !total) return;
  nodes.forEach((n) => (n.data = ""));
  const caret = document.createElement("span");
  caret.className = "ab-ui abe-ai-caret";
  caret.setAttribute("aria-hidden", "true");
  el.append(caret);
  // About 3 seconds for a long paragraph, and never slower than a couple of letters a tick.
  const per = Math.max(2, Math.ceil(total / 180));
  let at = 0;
  let inside = 0;
  let timer = 0;
  const job = {
    finish() {
      clearTimeout(timer);
      nodes.forEach((n, i) => (n.data = full[i]));
      caret.remove();
      typing.delete(job);
    },
  };
  typing.add(job);
  const tick = () => {
    let room = per;
    while (room > 0 && at < nodes.length) {
      const take = Math.min(room, full[at].length - inside);
      inside += take;
      nodes[at].data = full[at].slice(0, inside);
      room -= take;
      if (inside >= full[at].length) {
        at++;
        inside = 0;
      }
    }
    caret.remove();
    (nodes[Math.min(at, nodes.length - 1)] || el).after(caret);
    if (at >= nodes.length) job.finish();
    else timer = setTimeout(tick, 16);
  };
  tick();
}

/** Marks blocks the AI just wrote, and types them out. Says which of the keys this page has. */
function written({ blocks, name, scroll }) {
  style();
  const found = [];
  let first = null;
  for (const { key, kind } of blocks) {
    const el = find(key);
    if (!el) continue;
    found.push(key);
    if (el === focused) clearFocus();
    el.classList.add("abe-ai-new");
    tag(el, `${esc(name)} ${kind === "added" ? "added this" : "just rewrote this"}`);
    typeOut(el);
    first ||= el;
  }
  if (first && scroll) reveal(first);
  return found;
}

/** A block's words as the reader sees them, without anything Author Tools added (tags, carets). */
function wordsOf(el) {
  let out = "";
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => (n.parentElement?.closest(SKIP) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  });
  for (let n = walker.nextNode(); n; n = walker.nextNode()) out += n.data;
  return out.replace(/\s+/g, " ").trim();
}

/** "chapters/03-joins.md:4.1" as { path, block }. */
function place(key) {
  const at = String(key || "").lastIndexOf(":");
  return at > 0 ? { path: key.slice(0, at), block: key.slice(at + 1) } : {};
}

/**
 * What the author can see on this page: the blocks on screen (the innermost ones, so a box's paragraphs come one by one),
 * and the words they've selected with the block they start in.
 */
function view() {
  if (!document.querySelector("[data-ab-key]")) markBlocks();
  const visible = [];
  for (const el of document.querySelectorAll("[data-ab-key]")) {
    if (el.querySelector("[data-ab-key]")) continue;
    const r = el.getBoundingClientRect();
    if (r.bottom <= 0 || r.top >= innerHeight || (!r.width && !r.height)) continue;
    const text = wordsOf(el).slice(0, 600);
    if (text) visible.push({ ...place(el.dataset.abKey), text });
    if (visible.length >= 20) break;
  }
  let selection = null;
  const sel = getSelection();
  if (sel && !sel.isCollapsed && sel.rangeCount) {
    const text = sel.toString().replace(/\s+/g, " ").trim().slice(0, 4000);
    const start = sel.getRangeAt(0).startContainer;
    const block = (start.nodeType === Node.ELEMENT_NODE ? start : start.parentElement)?.closest("[data-ab-key]");
    if (text) selection = { ...(block ? place(block.dataset.abKey) : {}), text };
  }
  return { visible, selection };
}

function finishTyping() {
  for (const job of [...typing]) job.finish();
}

// Whatever the author does to a block, typing in it is finished first, so what they click is whole. Clicking a block the AI
// wrote takes its mark off: they've seen it.
document.addEventListener(
  "pointerdown",
  (event) => {
    finishTyping();
    const mark = event.target.closest?.(".abe-ai-new");
    if (mark) clearMark(mark);
  },
  true,
);
document.addEventListener("keydown", finishTyping, true);

// Author Tools waits to show the AI's new writing while the author is typing: it's told when they are, and when they stop.
let typingTimer = 0;
document.addEventListener(
  "input",
  () => {
    if (!typingTimer) tell({ type: "ab-typing", on: true });
    clearTimeout(typingTimer);
    typingTimer = setTimeout(() => {
      typingTimer = 0;
      tell({ type: "ab-typing", on: false });
    }, 2500);
  },
  true,
);

addEventListener("message", (event) => {
  if (!app || event.origin !== app || event.source !== top) return;
  const data = event.data || {};
  const name = String(data.name || "Your AI").slice(0, 40);
  if (data.type === "ab-ai-focus") {
    const found = data.done ? (clearFocus(), false) : focus({ key: data.key, note: data.note ? String(data.note).slice(0, 160) : "", name, scroll: data.scroll === true });
    tell({ type: "ab-ai-focused", key: data.key || null, found, page: location.pathname });
  } else if (data.type === "ab-ai-written" && Array.isArray(data.blocks)) {
    const blocks = data.blocks.filter((b) => b && typeof b.key === "string").slice(0, 200).map((b) => ({ key: b.key, kind: b.kind === "added" ? "added" : "changed" }));
    tell({ type: "ab-ai-written-shown", keys: written({ blocks, name, scroll: data.scroll === true }), page: location.pathname });
  } else if (data.type === "ab-ai-go" && /^([^/\\?#]+\/)?[^/\\?#]+\.html$/.test(String(data.page)) && !String(data.page).includes("..")) {
    // The chapter the AI is on, in this preview: /p/<preview>/<version>/<file>.
    // Only to a page that is there: a missing one would replace the book with "This preview isn't here any more".
    const [, p, preview] = location.pathname.split("/");
    const target = `/p/${preview}/${String(data.page).split("/").map(encodeURIComponent).join("/")}`;
    if (p === "p" && preview) {
      fetch(target, { method: "GET" }).then(
        (res) => {
          if (res.ok) location.href = target;
          else console.warn(`Your AI's chapter isn't in this preview (${res.status} for ${target}), so the preview stays here.`);
        },
        (err) => console.warn(`Couldn't check for your AI's chapter at ${target}: ${err.message}`),
      );
    }
  } else if (data.type === "ab-view") {
    tell({ type: "ab-view-is", ask: String(data.ask || "").slice(0, 64), page: location.pathname, ...view() });
  } else if (data.type === "ab-ai-clear") {
    finishTyping();
    clearFocus();
    document.querySelectorAll(".abe-ai-new").forEach(clearMark);
  }
});
