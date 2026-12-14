// Editing in the preview, on the book's own page. Author Tools adds this to each chapter page of a preview
// (js/preview/host.js); it does nothing until Author Tools, the page around the preview, turns Edit on.
//
// Each block of the chapter comes after a hidden comment naming where its markdown is
// (<!--ab-src:<path>:<n>-->, js/edit-blocks.js). In Edit mode, clicking a block asks Author Tools how it
// can be edited: in place (a paragraph, heading or list, or a figure's caption), or as text beside the
// preview (anything with more to it, such as a callout or a quiz). In place, the block becomes editable,
// with a small toolbar, and each change goes to Author Tools as HTML; Author Tools turns it back into
// markdown and saves it to the draft. Footnote numbers and the build's links stay whole: they can't be
// typed into, and Author Tools puts them back as the markdown had them.
//
// Messages only go to, and are only taken from, the Author Tools this preview site belongs to.

import { appOriginFor } from "/origins.js";

const app = appOriginFor(location);
const top = window.top !== window ? window.top : null;
const MARK = /^\s*ab-src:(.+):(\d+(?:\.\d+)*)\s*$/;
const ATOMS = "a.footnote-ref, a.book-link, a.figure-link";
const FIGURE_NUMBER = /^\s*(Figure|Fig\.|Table)\s+[\w.]+:\s*/;
const TYPING_PAUSE = 900;
// A heading's number (1.1) is the build's, not the author's: it stays outside what's editable.
const NUMBER = ".header-section-number";

let on = false;
let active = null; // { key, el, target, mode, timer }
let styled = false;

function tell(message) {
  if (top && app) top.postMessage(message, app);
}

// ----- Finding the blocks ----------------------------------------------------------------------------

/** Every marked block on the page: its key ("path:n") on its element. */
function markBlocks() {
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_COMMENT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const mark = MARK.exec(node.data);
    if (!mark) continue;
    let el = node.nextSibling;
    while (el && el.nodeType !== Node.ELEMENT_NODE) {
      // Text other than whitespace between the mark and an element: the block isn't an element.
      if (el.nodeType === Node.TEXT_NODE && el.data.trim()) el = null;
      else el = el.nextSibling;
    }
    if (!el || el.tagName === "SCRIPT" || el.tagName === "SECTION") continue;
    el.dataset.abKey = `${mark[1]}:${mark[2]}`;
  }
}

function blockOf(node) {
  const el = node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement;
  return el?.closest("[data-ab-key]") || null;
}

// ----- What goes to Author Tools ---------------------------------------------------------------------

/** A copy of an element as its markdown made it: without what the build and the page's scripts added. */
function cleaned(el) {
  const copy = el.cloneNode(true);
  copy.querySelectorAll(`${NUMBER}, .ab-toolbar`).forEach((x) => x.remove());
  copy.querySelectorAll(".ab-words").forEach((x) => x.replaceWith(...x.childNodes));
  [...copy.querySelectorAll(ATOMS)].forEach((atom, i) => atom.replaceWith(document.createTextNode(`⟦ab:${i}⟧`)));
  for (const node of [copy, ...copy.querySelectorAll("*")]) {
    for (const name of [...node.getAttributeNames()]) {
      if (name.startsWith("data-") || name === "contenteditable" || name === "spellcheck" || name === "style") node.removeAttribute(name);
    }
    node.classList?.remove(...[...(node.classList || [])].filter((c) => c.startsWith("ab-")));
    if (node.getAttribute?.("class") === "") node.removeAttribute("class");
  }
  return copy;
}

/** A figure's caption as editable HTML: without its number. */
function captionHtml(figure) {
  const caption = figure.querySelector("figcaption");
  if (!caption) return null;
  const copy = cleaned(caption);
  const first = copy.firstChild;
  if (first?.nodeType === Node.TEXT_NODE) first.data = first.data.replace(FIGURE_NUMBER, "");
  return copy.innerHTML.trim();
}

function payload() {
  const { el, mode } = active;
  return mode === "caption" ? `<p>${captionHtml(el)}</p>` : cleaned(el).outerHTML;
}

// ----- Editing in place ------------------------------------------------------------------------------

function pick(el, event) {
  if (active?.el === el) return;
  finish();
  el.classList.add("ab-asking");
  const figure = el.tagName === "FIGURE";
  tell({
    type: "ab-pick",
    key: el.dataset.abKey,
    tag: el.tagName.toLowerCase(),
    html: figure ? null : cleaned(el).outerHTML,
    caption: figure ? captionHtml(el) : null,
    point: event ? { x: event.clientX, y: event.clientY } : null,
  });
}

function begin(key, mode, point) {
  const el = document.querySelector(`[data-ab-key="${CSS.escape(key)}"]`);
  if (!el) return;
  el.classList.remove("ab-asking");
  if (mode === "text") {
    document.querySelectorAll(".ab-aside").forEach((x) => x.classList.remove("ab-aside"));
    el.classList.add("ab-aside");
    return;
  }
  let target = mode === "caption" ? el.querySelector("figcaption") : el;
  if (!target) return;
  const number = /^H[1-6]$/.test(el.tagName) ? el.querySelector(`:scope > ${NUMBER}`) : null;
  if (number) {
    // Only the heading's words are editable: they go in a span of their own while it's edited.
    const words = document.createElement("span");
    words.className = "ab-words";
    words.append(...[...el.childNodes].filter((node) => node !== number));
    // The space between the number and the words is the number's.
    if (words.firstChild?.nodeType === Node.TEXT_NODE && /^\s/.test(words.firstChild.data)) {
      words.firstChild.data = words.firstChild.data.replace(/^\s+/, "");
      number.after(document.createTextNode(" "));
    }
    el.append(words);
    target = words;
  }
  if (mode === "caption") {
    const first = target.firstChild;
    if (first?.nodeType === Node.TEXT_NODE) first.data = first.data.replace(FIGURE_NUMBER, "");
    target.removeAttribute("aria-hidden");
  }
  for (const atom of target.querySelectorAll(ATOMS)) atom.contentEditable = "false";
  target.contentEditable = "true";
  target.spellcheck = true;
  el.classList.add("ab-active");
  active = { key, el, target, mode, timer: null };
  target.focus();
  if (point) {
    const range = document.caretRangeFromPoint?.(point.x, point.y);
    if (range && target.contains(range.startContainer)) {
      const selection = getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
    }
  }
  showToolbar();
}

/** Sends what's waiting, and leaves the block. */
function finish() {
  if (!active) return;
  const { el, target, timer } = active;
  if (timer) {
    clearTimeout(timer);
    send();
  }
  target.contentEditable = "false";
  target.removeAttribute("contenteditable");
  if (target.classList.contains("ab-words")) target.replaceWith(...target.childNodes);
  el.classList.remove("ab-active");
  hideToolbar();
  tell({ type: "ab-done", key: active.key });
  active = null;
}

function send() {
  if (!active) return;
  active.timer = null;
  tell({ type: "ab-change", key: active.key, mode: active.mode, html: payload() });
}

function changed() {
  if (!active) return;
  clearTimeout(active.timer);
  active.timer = setTimeout(send, TYPING_PAUSE);
}

// ----- The toolbar -----------------------------------------------------------------------------------

let toolbar = null;
let levels = null;

function headingLevel(el) {
  const m = /^H([1-6])$/.exec(el?.tagName || "");
  return m ? Number(m[1]) : 0;
}

/** The chapter's number, as its headings show it (the 3 of 3.2), or "1". */
function chapterNumber() {
  const shown = document.querySelector(`h2 > ${NUMBER}, h3 > ${NUMBER}, h4 > ${NUMBER}`)?.textContent || "";
  return /^(\w+)\./.exec(shown.trim())?.[1] || "1";
}

/** Makes the heading being edited a heading of level n: its element changes, and the page's numbers follow. */
function setLevel(n) {
  if (!active || !headingLevel(active.el) || headingLevel(active.el) === n) return;
  const old = active.el;
  const next = document.createElement(`h${n}`);
  for (const name of old.getAttributeNames()) next.setAttribute(name, old.getAttribute(name));
  next.append(...old.childNodes);
  old.replaceWith(next);
  active.el = next;
  if (active.target === old) active.target = next;
  renumber();
  renderLevels();
  // Moving the words lost the caret: it goes back to their end.
  active.target.focus();
  const range = document.createRange();
  range.selectNodeContents(active.target);
  range.collapse(false);
  getSelection().removeAllRanges();
  getSelection().addRange(range);
  placeToolbar();
}

/** Numbers the page's numbered headings again, as pandoc does: 3.1, 3.1.1, 3.2... */
function renumber() {
  const chapter = chapterNumber();
  const counts = [0, 0, 0, 0, 0, 0, 0];
  for (const heading of document.querySelectorAll("h2, h3, h4, h5, h6")) {
    const number = heading.querySelector(`:scope > ${NUMBER}`);
    if (!number) continue;
    const level = headingLevel(heading);
    counts[level]++;
    counts.fill(0, level + 1);
    number.textContent = [chapter, ...counts.slice(2, level + 1)].join(".");
  }
}

function renderLevels() {
  if (!levels) return;
  const level = headingLevel(active?.el);
  levels.hidden = !level || level < 2;
  const chapter = chapterNumber();
  for (const b of levels.children) {
    const n = Number(b.dataset.level);
    b.textContent = [chapter, ...Array(n - 1).fill("1")].join(".");
    b.setAttribute("aria-pressed", String(n === level));
  }
}

function makeToolbar() {
  toolbar = document.createElement("div");
  toolbar.className = "ab-toolbar";
  toolbar.setAttribute("role", "toolbar");
  toolbar.setAttribute("aria-label", "Text formatting");
  const button = (label, html, run) => {
    const b = document.createElement("button");
    b.type = "button";
    b.setAttribute("aria-label", label);
    b.title = label;
    b.innerHTML = html;
    // Keep the selection in the text when the button is pressed.
    b.addEventListener("mousedown", (event) => event.preventDefault());
    b.addEventListener("click", () => {
      run();
      changed();
    });
    toolbar.append(b);
    return b;
  };
  button("Bold", "<b>B</b>", () => document.execCommand("bold"));
  button("Italic", "<i>I</i>", () => document.execCommand("italic"));
  button("Link", "Link", () => {
    const href = prompt("Link to (a web address):", "https://");
    if (href && /^(https?:|mailto:)/i.test(href.trim())) document.execCommand("createLink", false, href.trim());
  });
  button("Remove formatting", "Plain", () => document.execCommand("removeFormat"));
  // A heading's level: a section (1.1), a subsection (1.1.1) or below it (1.1.1.1), as ##, ### and ####.
  levels = document.createElement("span");
  levels.className = "ab-levels";
  levels.setAttribute("role", "group");
  levels.setAttribute("aria-label", "Heading level");
  toolbar.append(levels);
  for (const [n, name] of [[2, "Section"], [3, "Subsection"], [4, "Sub-subsection"]]) {
    const b = button(name, "", () => setLevel(n));
    b.dataset.level = String(n);
    levels.append(b);
  }
  const done = button("Done", "Done", () => finish());
  done.className = "ab-done";
  document.body.append(toolbar);
}

function showToolbar() {
  if (!toolbar) makeToolbar();
  toolbar.hidden = false;
  renderLevels();
  placeToolbar();
}

function placeToolbar() {
  if (!toolbar || !active) return;
  const box = active.target.getBoundingClientRect();
  const height = toolbar.offsetHeight || 40;
  const top = box.top - height - 10 < 4 ? box.bottom + 10 : box.top - height - 10;
  toolbar.style.top = `${Math.round(top + scrollY)}px`;
  toolbar.style.left = `${Math.round(Math.max(8, box.left + scrollX))}px`;
}

function hideToolbar() {
  if (toolbar) toolbar.hidden = true;
}

// ----- Turning Edit on and off -----------------------------------------------------------------------

function addStyle() {
  if (styled) return;
  styled = true;
  const style = document.createElement("style");
  style.textContent = `
    html.ab-editing [data-ab-key] { cursor: text; border-radius: 3px; transition: outline-color .15s; outline: 2px solid transparent; outline-offset: 5px; }
    html.ab-editing [data-ab-key]:hover { outline-color: #c9d6f5; }
    html.ab-editing [data-ab-key].ab-asking { outline-color: #c9d6f5; }
    html.ab-editing [data-ab-key].ab-active { outline-color: #2357c6; background: #f7f9ff; }
    html.ab-editing [data-ab-key].ab-aside { outline: 2px dashed #7c4ddc; }
    html.ab-editing [contenteditable="true"] { caret-color: #2357c6; }
    html.ab-editing [contenteditable="true"]:not(.ab-active) { outline: none; }
    html.ab-editing .ab-active .header-section-number { user-select: none; cursor: default; opacity: .55; }
    html.ab-editing [contenteditable="false"] { user-select: all; }
    .ab-toolbar { position: absolute; z-index: 2147483000; display: flex; gap: 2px; padding: 4px; border-radius: 10px;
      background: #1d2330; box-shadow: 0 8px 20px rgba(29,35,48,.25); font: 14px/1 system-ui, sans-serif; }
    .ab-toolbar[hidden] { display: none; }
    .ab-toolbar button { all: unset; box-sizing: border-box; min-width: 36px; height: 34px; padding: 0 10px; border-radius: 6px;
      color: #fff; text-align: center; cursor: pointer; }
    .ab-toolbar button:hover, .ab-toolbar button:focus-visible { background: #3a4254; }
    .ab-toolbar .ab-levels { display: flex; gap: 2px; margin: 0 4px; padding: 0 4px; border-left: 1px solid #3a4254; border-right: 1px solid #3a4254; }
    .ab-toolbar .ab-levels[hidden] { display: none; }
    .ab-toolbar .ab-levels button { font-variant-numeric: tabular-nums; }
    .ab-toolbar .ab-levels button[aria-pressed="true"] { background: #fff; color: #1d2330; }
    .ab-toolbar .ab-done { background: #2357c6; font-weight: 600; margin-left: 4px; }
  `;
  document.head.append(style);
}

function setMode(next) {
  on = next;
  document.documentElement.classList.toggle("ab-editing", on);
  if (on) {
    addStyle();
    markBlocks();
  } else {
    finish();
    document.querySelectorAll(".ab-aside, .ab-asking").forEach((x) => x.classList.remove("ab-aside", "ab-asking"));
  }
}

// ----- Events ----------------------------------------------------------------------------------------

document.addEventListener(
  "click",
  (event) => {
    if (!on) return;
    if (toolbar?.contains(event.target)) return;
    const el = blockOf(event.target);
    // Links in the chapter's text don't go anywhere while editing; the book's own navigation still works.
    if (el && event.target.closest("a")) event.preventDefault();
    if (!el) {
      if (active && !active.el.contains(event.target)) finish();
      return;
    }
    if (active?.el === el) return;
    event.preventDefault();
    event.stopPropagation();
    pick(el, event);
  },
  true,
);

// A press on the part of the block that isn't editable (a heading's number) keeps the author editing:
// the caret goes to the start of the words.
document.addEventListener(
  "mousedown",
  (event) => {
    if (!active || !active.el.contains(event.target) || active.target.contains(event.target)) return;
    event.preventDefault();
    active.target.focus();
    const range = document.createRange();
    range.selectNodeContents(active.target);
    range.collapse(true);
    getSelection().removeAllRanges();
    getSelection().addRange(range);
  },
  true,
);

document.addEventListener("input", (event) => {
  if (active && active.target.contains(event.target)) changed();
});

document.addEventListener(
  "keydown",
  (event) => {
    if (!active || !active.target.contains(event.target)) return;
    if ((event.key === "Home" || event.key === "End") && !event.shiftKey && active.target.classList.contains("ab-words")) {
      // A heading's words are a span of their own, where browsers don't move Home and End reliably.
      event.preventDefault();
      const range = document.createRange();
      range.selectNodeContents(active.target);
      range.collapse(event.key === "Home");
      getSelection().removeAllRanges();
      getSelection().addRange(range);
    } else if (event.key === "Escape") {
      event.preventDefault();
      finish();
    } else if (event.key === "Enter" && active.el.tagName !== "UL" && active.el.tagName !== "OL") {
      // A new paragraph or a line break isn't something a paragraph can hold here: Enter finishes.
      event.preventDefault();
      if (!event.shiftKey) finish();
    }
    // The book's own shortcuts don't run while typing.
    event.stopPropagation();
  },
  true,
);

document.addEventListener("paste", (event) => {
  if (!active || !active.target.contains(event.target)) return;
  event.preventDefault();
  const text = event.clipboardData?.getData("text/plain") || "";
  document.execCommand("insertText", false, text.replace(/\s*\n\s*/g, " "));
});

document.addEventListener("focusout", (event) => {
  if (!active) return;
  const next = event.relatedTarget;
  if (next && (active.target.contains(next) || toolbar?.contains(next))) return;
  // Clicking the toolbar keeps focus in the text (its buttons stop mousedown), so leaving is leaving.
  setTimeout(() => {
    if (active && !active.target.contains(document.activeElement)) finish();
  }, 0);
});

addEventListener("scroll", placeToolbar, { passive: true });
addEventListener("resize", placeToolbar);

addEventListener("message", (event) => {
  if (!app || event.origin !== app || event.source !== top) return;
  const data = event.data || {};
  if (data.type === "ab-mode") setMode(Boolean(data.on));
  else if (data.type === "ab-allow" && on) begin(data.key, data.mode, data.point);
  else if (data.type === "ab-replace") {
    const el = document.querySelector(`[data-ab-key="${CSS.escape(data.key)}"]`);
    if (!el) return;
    if (active?.el === el) finish();
    const box = document.createElement("div");
    box.innerHTML = data.html;
    const next = box.firstElementChild;
    if (!next) return el.remove();
    next.dataset.abKey = data.key;
    el.replaceWith(next);
  } else if (data.type === "ab-unaside") {
    document.querySelectorAll(".ab-aside").forEach((x) => x.classList.remove("ab-aside"));
  }
});

// Say hello, so Author Tools turns Edit on here if it's on.
tell({ type: "ab-hello", page: location.pathname });
