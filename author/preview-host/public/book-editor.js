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
import { markBlocks } from "/book-keys.js";
import "/book-ai.js";

const app = appOriginFor(location);
const top = window.top !== window ? window.top : null;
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

function blockOf(node) {
  const el = node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement;
  let block = el?.closest("[data-ab-key]") || ownerOfPart(el);
  // A tool is one block: what's in it (its own marked parts, or what it drew) picks the whole tool.
  for (let up = block; up; up = up.parentElement?.closest("[data-ab-key]")) if (isTool(up)) block = up;
  return block || null;
}

// ----- An undo or redo under way --------------------------------------------------------------------

// Author Tools saves it, then builds the page again (which replaces this one): meanwhile the page says so, and the
// chapter is dimmed and can't be changed.
let updatingNote = null;

function showUpdating(text) {
  document.documentElement.classList.toggle("abe-updating", Boolean(text));
  if (!text) return updatingNote?.remove();
  addStyle();
  if (!updatingNote) {
    updatingNote = document.createElement("div");
    updatingNote.className = "abe-updating-note";
    updatingNote.setAttribute("role", "status");
  }
  updatingNote.textContent = text;
  if (!updatingNote.isConnected) document.body.append(updatingNote);
}

// ----- Tools: one block each -------------------------------------------------------------------------

// Which blocks are tools (an aQuiz, a circuit lab...): a CSS selector from Author Tools' list of tools. A block the
// page hides (a tool that draws itself beside its block, such as the spreadsheet) counts as one too.
let toolSelector = "";

function isTool(el) {
  if (!el?.dataset?.abKey || el.hidden) return false;
  if (el.dataset.abeTool) return true;
  try {
    if (toolSelector && el.matches(toolSelector)) return true;
  } catch {
    toolSelector = "";
  }
  return /^(PRE|DIV)$/.test(el.tagName) && getComputedStyle(el).display === "none";
}

/** What a tool drew beside its block (up to the next block), marked as the tool's: a click there picks the tool. */
function markParts() {
  for (const el of document.querySelectorAll("[data-abe-part]")) delete el.dataset.abePart;
  for (const el of document.querySelectorAll("[data-ab-key]")) {
    if (!isTool(el)) {
      delete el.dataset.abeIsTool;
      continue;
    }
    el.dataset.abeIsTool = "1";
    for (let next = el.nextSibling; next; next = next.nextSibling) {
      if (next.nodeType === Node.COMMENT_NODE && /^\s*ab-src:/.test(next.data)) break;
      if (next.nodeType !== Node.ELEMENT_NODE) continue;
      if (next.dataset.abKey || next.querySelector("[data-ab-key]") || /^(SCRIPT|STYLE|SECTION)$/.test(next.tagName)) break;
      if (String(next.className).startsWith("abe-")) continue;
      next.dataset.abePart = el.dataset.abKey;
    }
  }
}

function ownerOfPart(el) {
  const key = el?.closest?.("[data-abe-part]")?.dataset.abePart;
  return key ? document.querySelector(`[data-ab-key="${CSS.escape(key)}"]`) : null;
}

function partsOf(el) {
  const key = el?.dataset?.abKey;
  return key ? [...document.querySelectorAll(`[data-abe-part="${CSS.escape(key)}"]`)] : [];
}

/** Where a block is on the page: a tool hidden in favour of what it drew is where that is. */
function rectOf(el) {
  const box = el.getBoundingClientRect();
  const part = !box.height && partsOf(el)[0];
  return part ? part.getBoundingClientRect() : box;
}

// ----- What goes to Author Tools ---------------------------------------------------------------------

/** A copy of an element as its markdown made it: without what the build and the page's scripts added. */
function cleaned(el) {
  const copy = el.cloneNode(true);
  copy.querySelectorAll(`${NUMBER}, .abe-toolbar`).forEach((x) => x.remove());
  // The editor's own wrapper, and the reader's highlights (notes.js paints them as <mark class="ab-hl">), aren't
  // the author's writing: their words stay, the wrapping goes.
  copy.querySelectorAll(".abe-words, mark.ab-hl, mark.ab-flash").forEach((x) => x.replaceWith(...x.childNodes));
  copy.querySelectorAll(".ab-ui").forEach((x) => x.remove());
  // A line break at the end of a paragraph or cell only holds the caret open in an empty one.
  copy.querySelectorAll("br").forEach((br) => !br.nextSibling && br.remove());
  [...copy.querySelectorAll(ATOMS)].forEach((atom, i) => atom.replaceWith(document.createTextNode(`⟦ab:${i}⟧`)));
  for (const node of [copy, ...copy.querySelectorAll("*")]) {
    for (const name of [...node.getAttributeNames()]) {
      // A table cell's alignment is the author's (a pipe table's :--:); any other style is the page's.
      const alignment = name === "style" && /^(TH|TD|COL)$/.test(node.tagName) ? /text-align:\s*(left|right|center)/.exec(node.getAttribute("style")) : null;
      if (alignment) node.setAttribute("style", `text-align: ${alignment[1]};`);
      else if (name.startsWith("data-") || name === "contenteditable" || name === "spellcheck" || name === "style") node.removeAttribute(name);
    }
    node.classList?.remove(...[...(node.classList || [])].filter((c) => c.startsWith("abe-") || c.startsWith("ab-")));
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

let pendingLink = null; // a link clicked in a block not yet being edited: its card shows once it is
let tabbing = null; // { key, dir }: the block Tab moved to, still being asked about
const textOnly = new Set(); // blocks that only open as text, which Tab passes over

function pick(el, event, { tab = 0 } = {}) {
  if (active?.el === el) return;
  finish();
  select(el);
  pendingLink = event?.target?.closest?.("a[href]") || null;
  tabbing = tab ? { key: el.dataset.abKey, dir: tab } : null;
  el.classList.add("abe-asking");
  partsOf(el).forEach((x) => x.classList.add("abe-asking"));
  const figure = el.tagName === "FIGURE";
  tell({
    type: "ab-pick",
    key: el.dataset.abKey,
    tag: el.tagName.toLowerCase(),
    html: figure ? null : cleaned(el).outerHTML,
    caption: figure ? captionHtml(el) : null,
    point: event ? { x: event.clientX, y: event.clientY } : null,
    // Reached with Tab: a block that only opens as text is passed over, not opened.
    skipText: Boolean(tab),
  });
}

/** The blocks that can be edited, in page order: a box's own blocks rather than the box. */
function editableBlocks() {
  return shownBlocks().filter((el) => !el.querySelector("[data-ab-key]") && !textOnly.has(el.dataset.abKey));
}

/** The marked blocks still on the page (one deleted stays, hidden, until it can't be undone). */
function shownBlocks() {
  // What's in a tool isn't a block of its own.
  return [...document.querySelectorAll("[data-ab-key]")].filter((el) => !el.closest("[hidden]") && blockOf(el) === el);
}

/** Tab and Shift+Tab: the next (dir 1) or previous (dir -1) block that can be edited, after el. */
function moveFrom(el, dir) {
  const all = shownBlocks().filter((x) => !x.querySelector("[data-ab-key]"));
  let i = all.indexOf(el);
  if (i < 0) return;
  const blocks = editableBlocks();
  for (i += dir; i >= 0 && i < all.length; i += dir) {
    if (!blocks.includes(all[i])) continue;
    all[i].scrollIntoView({ block: "nearest", behavior: "smooth" });
    pick(all[i], null, { tab: dir });
    return;
  }
}

function begin(key, mode, point) {
  const el = document.querySelector(`[data-ab-key="${CSS.escape(key)}"]`);
  if (!el) return;
  el.classList.remove("abe-asking");
  partsOf(el).forEach((x) => x.classList.remove("abe-asking"));
  const tab = tabbing?.key === key ? tabbing.dir : 0;
  tabbing = null;
  if (mode === "text") textOnly.add(key);
  if (mode === "text" && tab) return moveFrom(el, tab);
  if (mode === "text") {
    document.querySelectorAll(".abe-aside").forEach((x) => x.classList.remove("abe-aside"));
    el.classList.add("abe-aside");
    return;
  }
  let target = mode === "caption" ? el.querySelector("figcaption") : el;
  if (!target) return;
  const number = /^H[1-6]$/.test(el.tagName) ? el.querySelector(`:scope > ${NUMBER}`) : null;
  if (number) {
    // Only the heading's words are editable: they go in a span of their own while it's edited.
    const words = document.createElement("span");
    words.className = "abe-words";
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
  el.classList.add("abe-active");
  active = { key, el, target, mode, timer: null };
  target.focus();
  if (fresh === key) {
    fresh = null;
    const first = target.querySelector("th, td, li") || target;
    const range = document.createRange();
    range.selectNodeContents(first.querySelector(":scope > p") || first);
    getSelection().removeAllRanges();
    getSelection().addRange(range);
  } else if (point) {
    const range = document.caretRangeFromPoint?.(point.x, point.y);
    if (range && target.contains(range.startContainer)) {
      const selection = getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
    }
  }
  showToolbar();
  const link = pendingLink;
  pendingLink = null;
  if (linkAt(link)) showLinkCard(link);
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
  if (target.classList.contains("abe-words")) target.replaceWith(...target.childNodes);
  el.classList.remove("abe-active");
  hideToolbar();
  if (card) card.hidden = true;
  cardLink = null;
  tell({ type: "ab-done", key: active.key });
  active = null;
}

function send() {
  if (!active) return;
  active.timer = null;
  tell({ type: "ab-change", key: active.key, mode: active.mode, html: payload() });
}

document.addEventListener("selectionchange", () => {
  if (!active || !/^(UL|OL)$/.test(active.el.tagName)) return;
  const node = getSelection().anchorNode;
  const li = node && (node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement)?.closest("li");
  const own = li && [...active.el.children].find((item) => item === li || item.contains(li));
  if (own) caretItem = { el: active.el, index: [...active.el.children].filter((x) => x.tagName === "LI").indexOf(own) };
});

function changed() {
  if (!active) return;
  clearTimeout(active.timer);
  active.timer = setTimeout(send, TYPING_PAUSE);
}

// ----- The toolbar -----------------------------------------------------------------------------------

let toolbar = null;
let levels = null;
let tableTools = null;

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
  if (!active || !headingLevel(active.el) || headingLevel(active.el) === n || n < TOP_LEVEL || n > BOTTOM_LEVEL) return;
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
    if (!number || heading.closest("[hidden]")) continue;
    const level = headingLevel(heading);
    counts[level]++;
    counts.fill(0, level + 1);
    number.textContent = [chapter, ...counts.slice(2, level + 1)].join(".");
  }
}

// Headings move between ## (a section, 1.1), ### (1.1.1) and #### (1.1.1.1).
const TOP_LEVEL = 2;
const BOTTOM_LEVEL = 4;

function renderLevels() {
  if (!levels) return;
  const level = headingLevel(active?.el);
  levels.hidden = !level || level < TOP_LEVEL;
  if (levels.hidden) return;
  const chapter = chapterNumber();
  const shape = (n) => [chapter, ...Array(n - 1).fill("1")].join(".");
  const [up, down] = levels.children;
  up.disabled = level <= TOP_LEVEL;
  down.disabled = level >= BOTTOM_LEVEL;
  up.title = up.disabled ? "This is already the biggest heading" : `Up a level, a bigger heading (${shape(level)} → ${shape(level - 1)})`;
  down.title = down.disabled ? "This is already the smallest heading" : `Down a level, a smaller heading (${shape(level)} → ${shape(level + 1)})`;
  up.setAttribute("aria-label", up.title);
  down.setAttribute("aria-label", down.title);
}

function makeToolbar() {
  toolbar = document.createElement("div");
  toolbar.className = "abe-toolbar";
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
    const selection = getSelection();
    const inLink = linkAt(selection.anchorNode);
    if (inLink) return showLinkCard(inLink, "edit");
    // A new link: on the words selected, or on the address itself when nothing is.
    const range = selection.rangeCount && active.target.contains(selection.anchorNode) ? selection.getRangeAt(0).cloneRange() : null;
    showLinkCard(null, "edit", range);
  });
  button("Remove formatting", "Plain", () => document.execCommand("removeFormat"));
  // A heading's level, one step at a time: up is a bigger heading (1.1.1 → 1.1), down a smaller one.
  levels = document.createElement("span");
  levels.className = "abe-levels";
  levels.setAttribute("role", "group");
  levels.setAttribute("aria-label", "Heading level");
  toolbar.append(levels);
  const arrow = (d) =>
    `<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="${d}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
  levels.append(
    button("Up a level", arrow("M8 13V3M3.5 7.5 8 3l4.5 4.5"), () => setLevel(headingLevel(active?.el) - 1)),
    button("Down a level", arrow("M8 3v10M3.5 8.5 8 13l4.5-4.5"), () => setLevel(headingLevel(active?.el) + 1)),
  );
  button("Insert a picture after this", "Picture", () => choosePicture());
  // A table's rows and columns, while a table is being edited.
  tableTools = document.createElement("span");
  tableTools.className = "abe-levels abe-table-tools";
  tableTools.setAttribute("role", "group");
  tableTools.setAttribute("aria-label", "Table");
  toolbar.append(tableTools);
  tableTools.append(
    button("Add a row above", "+ Row ↑", () => addRow(-1)),
    button("Add a row below", "+ Row ↓", () => addRow(1)),
    button("Add a column to the left", "+ Col ←", () => addColumn(-1)),
    button("Add a column to the right", "+ Col →", () => addColumn(1)),
    button("Delete this row", "− Row", () => deleteRow()),
    button("Delete this column", "− Col", () => deleteColumn()),
  );
  document.body.append(toolbar);
}

function showToolbar() {
  if (!toolbar) makeToolbar();
  toolbar.hidden = false;
  renderLevels();
  if (tableTools) tableTools.hidden = active?.el.tagName !== "TABLE";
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

// ----- Links: see one, change it, remove it, or make a QR code of it --------------------------------------

let card = null;
let cardLink = null; // the <a> the card is about; null while making a new link
let cardRange = null; // where a new link goes
let cardAnchor = null; // what the card sits under when it isn't about a link (a picture's caption)

/** An ordinary link (not one the build made, nor a footnote) the node is in, in the block being edited. */
function linkAt(node) {
  const el = node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement;
  const a = el?.closest("a[href]");
  return a && active?.target.contains(a) && !a.matches(ATOMS) ? a : null;
}

/** What an author typed as a link's address, made whole (example.org → https://example.org), or null. */
function address(typed) {
  const value = String(typed).trim();
  if (!value) return null;
  if (/^(https?:|mailto:|tel:|#)/i.test(value)) return value;
  if (/^[\w-]+(\.[\w-]+)+(\/\S*)?$/.test(value)) return `https://${value}`;
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) return `mailto:${value}`;
  return null;
}

function cardButton(text, run, cls = "") {
  const b = document.createElement("button");
  b.type = "button";
  b.textContent = text;
  if (cls) b.className = cls;
  b.addEventListener("click", run);
  return b;
}

function openCard(anchor) {
  ensureCard();
  cardLink = null;
  cardRange = null;
  cardAnchor = anchor;
  card.hidden = false;
  card.replaceChildren();
}

function ensureCard() {
  if (!card) {
    card = document.createElement("div");
    card.className = "abe-linkcard";
    card.setAttribute("role", "dialog");
    card.setAttribute("aria-label", "Link");
    // The card holds the focus while it's open, so the words being edited don't count as left.
    card.tabIndex = -1;
    document.body.append(card);
  }
}

function showLinkCard(link, view = "view", range = null) {
  if (!active) return;
  ensureCard();
  cardAnchor = null;
  cardLink = link;
  cardRange = range;
  card.hidden = false;
  card.replaceChildren();
  if (view === "edit") renderLinkEdit();
  else {
    if (view === "qr") renderLinkQr();
    else renderLinkView();
    // Clicking the link keeps the caret in the words; a button in the card, now gone, gives the card focus.
    if (!active.target.contains(document.activeElement)) card.focus();
  }
  placeCard();
}

function renderLinkView() {
  const href = cardLink.getAttribute("href");
  const open = document.createElement("a");
  open.className = "abe-linkcard-url";
  open.href = href;
  open.target = "_blank";
  open.rel = "noopener";
  open.textContent = `${href.replace(/^mailto:/, "")} ↗`;
  open.title = "Open the link in a new tab";
  const row = document.createElement("div");
  row.className = "abe-linkcard-row";
  row.append(
    cardButton("Edit link", () => showLinkCard(cardLink, "edit")),
    cardButton("QR code", () => showLinkCard(cardLink, "qr")),
    cardButton("Remove link", removeLink),
  );
  card.append(open, row);
}

function renderLinkEdit() {
  const form = document.createElement("form");
  const label = document.createElement("label");
  label.textContent = cardLink ? "Link to" : "Link the words to";
  const input = document.createElement("input");
  input.type = "text";
  input.inputMode = "url";
  input.spellcheck = false;
  input.value = cardLink ? cardLink.getAttribute("href") : "";
  input.placeholder = "https://example.org";
  label.append(input);
  const problem = document.createElement("p");
  problem.className = "abe-linkcard-problem";
  problem.hidden = true;
  const row = document.createElement("div");
  row.className = "abe-linkcard-row";
  row.append(cardButton("Save", () => form.requestSubmit(), "abe-primary"), cardButton("Cancel", closeLinkCard));
  form.append(label, problem, row);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const href = address(input.value);
    if (!href) {
      problem.hidden = false;
      problem.textContent = "That isn't a web address. Try one like https://example.org.";
      input.focus();
      return;
    }
    saveLink(href);
  });
  input.addEventListener("keydown", (event) => {
    event.stopPropagation();
    if (event.key === "Escape") {
      event.preventDefault();
      closeLinkCard();
    }
  });
  card.append(form);
  input.focus();
  input.select();
}

function saveLink(href) {
  if (cardLink) {
    cardLink.setAttribute("href", href);
  } else {
    active.target.focus();
    const selection = getSelection();
    selection.removeAllRanges();
    if (cardRange && !cardRange.collapsed) {
      selection.addRange(cardRange);
      document.execCommand("createLink", false, href);
    } else {
      // Nothing selected: the address itself becomes the link's words.
      const a = document.createElement("a");
      a.href = href;
      a.textContent = href.replace(/^mailto:/, "");
      const range = cardRange || document.createRange();
      if (!cardRange) {
        range.selectNodeContents(active.target);
        range.collapse(false);
      }
      range.insertNode(a);
      range.setStartAfter(a);
      range.collapse(true);
      selection.addRange(range);
    }
  }
  changed();
  closeLinkCard();
}

function removeLink() {
  if (!cardLink) return;
  cardLink.replaceWith(...cardLink.childNodes);
  changed();
  closeLinkCard();
}

let qrLibrary = null;

/** The QR code maker (qrcode.js, the same as the reader's, served beside this file). */
function loadQr() {
  if (window.qrcode) return Promise.resolve(window.qrcode);
  qrLibrary ||= new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = new URL("qrcode.js", import.meta.url).href;
    script.onload = () => (window.qrcode ? resolve(window.qrcode) : reject(new Error("qrcode.js loaded without window.qrcode")));
    script.onerror = () => reject(new Error("Couldn't load qrcode.js"));
    document.head.append(script);
  }).catch((err) => {
    qrLibrary = null;
    throw err;
  });
  return qrLibrary;
}

async function renderLinkQr() {
  const href = cardLink.href;
  const box = document.createElement("div");
  box.className = "abe-linkcard-qr";
  box.textContent = "Making the QR code…";
  const caption = document.createElement("p");
  caption.className = "abe-linkcard-caption";
  caption.textContent = href.replace(/^mailto:/, "");
  const row = document.createElement("div");
  row.className = "abe-linkcard-row";
  card.append(box, caption, row);
  let svg;
  try {
    svg = brandedQr(await loadQr(), href);
  } catch (err) {
    console.error("Couldn't make a QR code for", href, err);
    box.textContent = "Couldn't make the QR code. Try again in a moment.";
    row.append(cardButton("Back", () => showLinkCard(cardLink)));
    return;
  }
  // A picture, so the browser's own Copy Image and Save Image work on it too.
  const picture = new Image();
  picture.alt = `QR code for ${href}`;
  pngBlob(svg)
    .then((blob) => (picture.src = URL.createObjectURL(blob)))
    .catch((err) => console.error("Couldn't draw the QR code as a picture:", err));
  box.replaceChildren(picture);
  const name = `qr-${(cardLink.textContent || "link").trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "link"}`;
  const copy = cardButton("Copy image", async () => {
    let copied = false;
    try {
      // Safari wants the clipboard item at once, with its picture still being made.
      await navigator.clipboard.write([new ClipboardItem({ "image/png": pngBlob(svg) })]);
      copied = true;
    } catch (err) {
      // Safari doesn't let a page inside another site's frame copy: Author Tools, around it, can.
      console.warn("Copying in the preview wasn't allowed, so Author Tools copies the QR code:", err);
      try {
        copied = await copyThroughAuthorTools(await pngBlob(svg));
      } catch (err2) {
        console.error("Couldn't copy the QR code:", err2);
      }
    }
    copy.textContent = copied ? "Copied ✓" : "Couldn't copy: right-click it, or download it";
    setTimeout(() => (copy.textContent = "Copy image"), 3000);
  }, "abe-primary");
  row.append(
    copy,
    cardButton("Download image", () =>
      pngBlob(svg)
        .then((blob) => download(blob, `${name}.png`))
        .catch((err) => console.error("Couldn't save the QR code as a PNG:", err)),
    ),
    cardButton("SVG", () => download(new Blob([svg], { type: "image/svg+xml" }), `${name}.svg`)),
    cardButton("Back", () => showLinkCard(cardLink)),
  );
  placeCard();
}

function download(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  // Inside the card, so the focus never seems to leave it (which would end the editing).
  const holder = card && !card.hidden ? card : document.body;
  holder.append(a);
  a.click();
  a.remove();
  if (holder === card && !card.contains(document.activeElement)) card.focus();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

// Availabooks' colours (runtime/system/css.css): ink navy, and the orange of heading numbers.
const BRAND_INK = "#1B2A4A";
const BRAND_ORANGE = "#C2662D";

/**
 * A link's QR code in Availabooks' look: slightly rounded navy squares, rounded corner markers with orange
 * centres, on a white card with rounded corners.
 */
function brandedQr(qrcode, text) {
  qrcode.stringToBytes = qrcode.stringToBytesFuncs["UTF-8"];
  const qr = qrcode(0, "M");
  qr.addData(text);
  qr.make();
  const n = qr.getModuleCount();
  const margin = 4;
  const size = n + margin * 2;
  const finder = (r, c) => (r < 7 && c < 7) || (r < 7 && c >= n - 7) || (r >= n - 7 && c < 7);
  // Squares touch, rounded only at their corners: gaps between them stop scanners reading the code.
  const dots = [];
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (!finder(r, c) && qr.isDark(r, c)) dots.push(`<rect x="${c + margin}" y="${r + margin}" width="1" height="1" rx="0.3"/>`);
    }
  }
  const eyes = [[0, 0], [0, n - 7], [n - 7, 0]]
    .map(([r, c]) => {
      const x = c + margin;
      const y = r + margin;
      return (
        `<rect x="${x + 0.5}" y="${y + 0.5}" width="6" height="6" rx="1.8" fill="none" stroke="${BRAND_INK}" stroke-width="1"/>` +
        `<rect x="${x + 2}" y="${y + 2}" width="3" height="3" rx="0.9" fill="${BRAND_ORANGE}"/>`
      );
    })
    .join("");
  const label = String(text).replace(/[<>&"]/g, (ch) => `&#${ch.charCodeAt(0)};`);
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" role="img" aria-label="QR code for ${label}">` +
    `<rect width="${size}" height="${size}" rx="${size * 0.08}" fill="#fff"/>` +
    `<g fill="${BRAND_INK}">${dots.join("")}</g>${eyes}</svg>`
  );
}

let copyAsks = 0;
const copyAnswers = new Map();

/** Asks Author Tools to put a picture on the clipboard: whether it could. */
function copyThroughAuthorTools(blob) {
  const id = ++copyAsks;
  return new Promise((resolve) => {
    copyAnswers.set(id, resolve);
    tell({ type: "ab-copy-image", id, blob });
    setTimeout(() => copyAnswers.has(id) && (copyAnswers.delete(id), resolve(false)), 5000);
  });
}

/** The QR code as a 1200px PNG, for slides and print; outside its rounded corners is see-through. */
async function pngBlob(svg) {
  const image = new Image();
  const url = URL.createObjectURL(new Blob([svg.replace("<svg ", '<svg width="1200" height="1200" ')], { type: "image/svg+xml" }));
  try {
    image.src = url;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1200;
    canvas.getContext("2d").drawImage(image, 0, 0, 1200, 1200);
    return await new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("The canvas made no PNG"))), "image/png"));
  } finally {
    URL.revokeObjectURL(url);
  }
}

function placeCard() {
  if (!card || card.hidden) return;
  const anchor = cardLink || cardAnchor || active?.target;
  if (!anchor) return;
  const box = (cardLink ? cardLink.getClientRects()[0] : null) || anchor.getBoundingClientRect();
  const width = card.offsetWidth || 300;
  const left = Math.min(Math.max(8, box.left), innerWidth - width - 8);
  card.style.top = `${Math.round(box.bottom + 8 + scrollY)}px`;
  card.style.left = `${Math.round(left + scrollX)}px`;
}

function closeLinkCard() {
  if (!card || card.hidden) return;
  card.hidden = true;
  cardLink = null;
  cardRange = null;
  cardAnchor = null;
  if (active) active.target.focus();
}

// ----- Tables: cells, rows and columns ----------------------------------------------------------------

function currentCell() {
  const node = getSelection().anchorNode;
  const el = node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement;
  const cell = el?.closest("td, th");
  return cell && active?.el.contains(cell) ? cell : null;
}

function rowsOf(table) {
  return [...table.rows];
}

function putCaretIn(cell, atEnd = false) {
  const range = document.createRange();
  range.selectNodeContents(cell);
  range.collapse(!atEnd);
  getSelection().removeAllRanges();
  getSelection().addRange(range);
}

/** An empty cell like another (th in the header row), keeping its column's alignment. */
function emptyCell(like) {
  const cell = document.createElement(like?.tagName === "TH" ? "th" : "td");
  const align = /text-align:\s*(left|right|center)/.exec(like?.getAttribute("style") || "");
  if (align) cell.style.textAlign = align[1];
  return cell;
}

function addRow(dir) {
  const cell = currentCell();
  const table = active.el;
  const row = cell?.closest("tr") || rowsOf(table).at(-1);
  if (!row) return;
  // The header row stays the header: a row above it goes below it instead.
  const header = row.parentElement.tagName === "THEAD";
  const body = table.tBodies[0] || table.createTBody();
  const model = (header ? body.rows[0] : row) || row;
  const next = document.createElement("tr");
  for (const c of model.cells) next.append(emptyCell(c.tagName === "TH" && !header ? c : { tagName: "TD", getAttribute: (n) => c.getAttribute(n) }));
  if (header) body.prepend(next);
  else if (dir < 0) row.before(next);
  else row.after(next);
  putCaretIn(next.cells[Math.max(0, cell ? cell.cellIndex : 0)]);
  changed();
}

function addColumn(dir) {
  const cell = currentCell();
  const table = active.el;
  const index = cell ? cell.cellIndex + (dir > 0 ? 1 : 0) : rowsOf(table)[0]?.cells.length || 0;
  for (const row of rowsOf(table)) {
    const fresh = document.createElement(row.parentElement.tagName === "THEAD" ? "th" : "td");
    const at = row.cells[index];
    if (at) at.before(fresh);
    else row.append(fresh);
  }
  table.querySelector("colgroup")?.remove(); // column widths no longer add up; the build works them out again
  putCaretIn((cell?.closest("tr") || rowsOf(table)[0]).cells[index]);
  changed();
}

function deleteRow() {
  const cell = currentCell();
  const row = cell?.closest("tr");
  if (!row) return;
  if (row.parentElement.tagName === "THEAD") return flash("A table keeps its header row: change its words instead.");
  const table = active.el;
  if (rowsOf(table).length <= 2) return flash("A table needs a row besides its header.");
  const next = row.nextElementSibling || row.previousElementSibling;
  const index = cell.cellIndex;
  row.remove();
  if (next) putCaretIn(next.cells[Math.min(index, next.cells.length - 1)]);
  changed();
}

function deleteColumn() {
  const cell = currentCell();
  if (!cell) return;
  const table = active.el;
  if (cell.parentElement.cells.length <= 1) return flash("A table needs at least one column.");
  const index = cell.cellIndex;
  const row = cell.parentElement;
  for (const r of rowsOf(table)) r.cells[index]?.remove();
  table.querySelector("colgroup")?.remove();
  putCaretIn(row.cells[Math.min(index, row.cells.length - 1)]);
  changed();
}

/** Moves the caret by rows and columns in the table; false when it would leave it. */
function moveInTable(down, across) {
  const cell = currentCell();
  if (!cell) return false;
  const rows = rowsOf(active.el);
  const r = rows.indexOf(cell.parentElement) + down;
  const c = cell.cellIndex + across;
  if (r < 0 || r >= rows.length || c < 0 || c >= rows[r].cells.length) return false;
  putCaretIn(rows[r].cells[c], true);
  return true;
}

/** Tab in a table: the next cell (or the first of the next row); past the last cell, a new row. */
function tableTab(dir) {
  const cell = currentCell();
  if (!cell) return false;
  const cells = rowsOf(active.el).flatMap((row) => [...row.cells]);
  const i = cells.indexOf(cell) + dir;
  if (i >= 0 && i < cells.length) {
    putCaretIn(cells[i], true);
    return true;
  }
  if (dir > 0) {
    addRow(1);
    putCaretIn(cell.closest("tr").nextElementSibling.cells[0]);
    return true;
  }
  return false;
}

let flashTimer = null;

/** A short note by the toolbar, for something that can't be done. */
function flash(text) {
  if (!toolbar) return;
  let note = toolbar.querySelector(".abe-flash");
  if (!note) {
    note = document.createElement("span");
    note.className = "abe-flash";
    note.setAttribute("role", "status");
    toolbar.append(note);
  }
  note.textContent = text;
  note.hidden = false;
  clearTimeout(flashTimer);
  flashTimer = setTimeout(() => (note.hidden = true), 3500);
}

// ----- New paragraphs and pictures -----------------------------------------------------------------------

let added = 0;

/** A key for a block made here: the same file as the block it follows. */
function newKey(afterKey) {
  return `${afterKey.replace(/:[^:]*$/, "")}:new-${Date.now().toString(36)}-${++added}`;
}

/** Enter in a paragraph: what's after the caret becomes a new paragraph below it, being edited. */
function splitParagraph() {
  const { el, target, key } = active;
  const selection = getSelection();
  if (!selection.rangeCount) return;
  const range = selection.getRangeAt(0);
  range.deleteContents();
  const rest = document.createRange();
  rest.setStart(range.startContainer, range.startOffset);
  rest.setEnd(target, target.childNodes.length);
  const moved = rest.extractContents();
  const next = document.createElement("p");
  next.append(moved);
  if (!next.textContent.trim()) next.replaceChildren(document.createElement("br"));
  if (!target.textContent.trim()) target.replaceChildren(document.createElement("br"));
  el.after(next);
  const fresh = newKey(key);
  next.dataset.abKey = fresh;
  tell({ type: "ab-new", afterKey: key, key: fresh });
  // The paragraph split saves first, then the new one.
  if (active.timer) clearTimeout(active.timer);
  send();
  finish();
  begin(fresh, "inline");
  putCaretIn(next);
  if (next.textContent.trim()) changed();
}

let picker = null;

/** Picture: choose a file, give it a caption, and it goes in after the block being edited (in a list, in its item). */
function choosePicture() {
  if (!active) return;
  const after = active.el;
  const item = caretItem?.el === after ? caretItem.index : null;
  if (!picker) {
    picker = document.createElement("input");
    picker.type = "file";
    picker.accept = "image/png,image/jpeg,image/gif,image/webp";
    picker.hidden = true;
    document.body.append(picker);
  }
  picker.value = "";
  picker.onchange = () => {
    const file = picker.files?.[0];
    if (file) askCaption(file, pointAfter(after), item);
  };
  picker.click();
}

function askCaption(file, point, item = null) {
  if (!/^image\/(png|jpeg|gif|webp)$/.test(file.type)) return note("Choose a PNG, JPEG, GIF or WebP picture.");
  if (file.size > 5 * 1024 * 1024) return note("That picture is over 5 MB: make it smaller and try again.");
  const afterKey = point.key;
  const after = point.el;
  const li = item === null ? null : [...after.children].filter((x) => x.tagName === "LI")[item];
  // Choosing the file took the focus, which ended the editing: the card stands on its own, under the block.
  openCard(li || after);
  const url = URL.createObjectURL(file);
  const form = document.createElement("form");
  const thumb = new Image();
  thumb.src = url;
  thumb.alt = "";
  thumb.className = "abe-linkcard-thumb";
  const label = document.createElement("label");
  label.textContent = li ? "Caption (the picture goes in this step, under its words)" : "Caption (readers see it under the picture)";
  const input = document.createElement("input");
  input.type = "text";
  input.placeholder = "What the picture shows";
  label.append(input);
  const row = document.createElement("div");
  row.className = "abe-linkcard-row";
  row.append(cardButton("Add picture", () => form.requestSubmit(), "abe-primary"), cardButton("Cancel", () => (URL.revokeObjectURL(url), closeLinkCard())));
  form.append(thumb, label, row);
  input.addEventListener("keydown", (event) => {
    event.stopPropagation();
    if (event.key === "Escape") closeLinkCard();
  });
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const caption = input.value.trim();
    const figure = document.createElement("figure");
    const img = new Image();
    img.src = url;
    img.alt = caption;
    const figcaption = document.createElement("figcaption");
    figcaption.textContent = caption;
    figure.append(img, figcaption);
    figure.classList.add("abe-saving");
    const key = newKey(afterKey);
    closeLinkCard();
    finish();
    if (li) {
      // In the item, the list is the block: the picture is part of it.
      figure.dataset.abePicture = key;
      li.append(figure);
    } else {
      figure.dataset.abKey = key;
      point.place(figure);
      select(figure);
    }
    tell({ type: "ab-insert-picture", afterKey, key, blob: file, name: file.name, caption, item: li ? item : null });
  });
  card.replaceChildren(form);
  placeCard();
  input.focus();
}

// ----- The chapter's title ---------------------------------------------------------------------------------
// The title isn't in the chapter's markdown but in config.json; the page's heading is "Chapter 1: Title". Only the
// title is editable (the label is the build's, like a heading's number), and Author Tools saves it to config.json.

const TITLE_LABEL = /^[^:]+:\s+/;
let titleEdit = null; // { el, span, timer, last }

function chapterHeading() {
  return document.querySelector('h1[data-pagefind-meta="title"]');
}

function startTitle(h1) {
  if (titleEdit?.el === h1) return;
  finish();
  endTitle();
  const first = h1.firstChild;
  if (first?.nodeType !== Node.TEXT_NODE || !TITLE_LABEL.test(first.data)) return;
  const label = TITLE_LABEL.exec(first.data)[0];
  const span = document.createElement("span");
  span.className = "abe-words";
  span.append(document.createTextNode(first.data.slice(label.length)), ...[...h1.childNodes].slice(1));
  first.data = label;
  h1.append(span);
  span.contentEditable = "true";
  span.spellcheck = true;
  h1.classList.add("abe-active");
  titleEdit = { el: h1, span, timer: null, last: span.textContent };
  span.focus();
  const range = document.createRange();
  range.selectNodeContents(span);
  range.collapse(false);
  getSelection().removeAllRanges();
  getSelection().addRange(range);
  // New things go under the title now.
  setPicked([]);
  titleChosen = true;
  announce();
}

function sendTitle() {
  if (!titleEdit) return;
  clearTimeout(titleEdit.timer);
  titleEdit.timer = null;
  const title = titleEdit.span.textContent.replace(/\s+/g, " ").trim();
  if (!title || title === titleEdit.last) return;
  titleEdit.last = title;
  tell({ type: "ab-title", title, page: location.pathname });
}

function endTitle() {
  if (!titleEdit) return;
  const { el, span } = titleEdit;
  sendTitle();
  span.removeAttribute("contenteditable");
  // Back into one piece of text: the label and the title.
  const label = el.firstChild;
  const words = span.textContent;
  span.remove();
  label.data += words;
  el.classList.remove("abe-active");
  titleEdit = null;
}

document.addEventListener("input", (event) => {
  if (!titleEdit || !titleEdit.span.contains(event.target)) return;
  clearTimeout(titleEdit.timer);
  titleEdit.timer = setTimeout(sendTitle, TYPING_PAUSE);
});

document.addEventListener(
  "keydown",
  (event) => {
    if (!titleEdit || !titleEdit.span.contains(event.target)) return;
    if (event.key === "Enter" || event.key === "Escape") {
      event.preventDefault();
      endTitle();
    } else if (event.key === "Tab" && !event.altKey && !event.ctrlKey && !event.metaKey) {
      event.preventDefault();
      endTitle();
      const next = editableBlocks()[event.shiftKey ? -1 : 0];
      if (!event.shiftKey && next) pick(next, null, { tab: 1 });
    }
    event.stopPropagation();
  },
  true,
);

document.addEventListener("paste", (event) => {
  if (!titleEdit || !titleEdit.span.contains(event.target)) return;
  event.preventDefault();
  document.execCommand("insertText", false, (event.clipboardData?.getData("text/plain") || "").replace(/\s+/g, " "));
});

document.addEventListener("focusout", (event) => {
  if (!titleEdit || (event.relatedTarget && titleEdit.span.contains(event.relatedTarget))) return;
  setTimeout(() => titleEdit && !titleEdit.span.contains(document.activeElement) && endTitle(), 0);
});

// ----- Adding, deleting and moving blocks ------------------------------------------------------------------
// Author Tools' bar above the preview adds blocks after the selected one (or under the chapter's title, or at the
// end of the chapter), and moves or deletes what's selected. A click selects a block; ⌘/Ctrl-click adds blocks to
// the selection, to move or delete them together. A grip beside each selected block drags them all somewhere
// else (a click on a grip selects the whole block, a callout box included). The page changes at once; Author
// Tools saves, and says if a change couldn't be saved, when the page puts things back.

let picked = []; // the blocks the bar works on, in page order
let titleChosen = false; // the chapter's title is what new things go under
let caretItem = null; // { el, index }: the list item the caret was last in, for a picture in a step
let fresh = null; // the key of a block just added, whose placeholder words are selected when it opens
const undoing = new Map(); // key -> { parent, next } of a block moved, to put it back if the move can't be saved

const pathOf = (el) => el.dataset.abKey.replace(/:[^:]*$/, "");

function inPageOrder(els) {
  return els.sort((a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
}

/** The selected blocks still on the page, in page order. */
function chosen() {
  return inPageOrder(picked.filter((el) => el.isConnected && !el.closest("[hidden]")));
}

/** Makes these the blocks the bar works on, and tells Author Tools. */
function setPicked(list) {
  picked.forEach((el) => [el, ...partsOf(el)].forEach((x) => x.classList.remove("abe-selected")));
  picked = list;
  titleChosen = false;
  picked.forEach((el) => [el, ...partsOf(el)].forEach((x) => x.classList.add("abe-selected")));
  if (caretItem && !(picked.length === 1 && caretItem.el === picked[0])) caretItem = null;
  renderGrips();
  announce();
}

/** One block (null: none) is the selection. */
function select(el) {
  if (!el && !picked.length && !titleChosen) return;
  if (el && picked.length === 1 && picked[0] === el) return;
  setPicked(el ? [el] : []);
}

/** ⌘/Ctrl-click: a block joins the selection, or leaves it. A box and a block inside it aren't both selected. */
function togglePick(el) {
  const has = picked.includes(el);
  setPicked(inPageOrder(has ? picked.filter((x) => x !== el) : [...picked.filter((x) => !x.contains(el) && !el.contains(x)), el]));
}

const NUMBER_TEXT = /^\s*[\d.]+\s+/;

function kindOf(el) {
  if (el.tagName === "FIGURE") return "the picture";
  if (el.tagName === "TABLE") return "the table";
  if (el.tagName === "DIV") return "the box";
  return "the block";
}

const CALLOUT_CLASS = /\b(note|tip|caution|term|review)\b/;

/** The callout box a block is, or is in. */
function calloutOf(el) {
  for (let x = el; x; x = boxOf(x)) if (x.tagName === "DIV" && CALLOUT_CLASS.test(x.className)) return x;
  return null;
}

/** Shows a callout box as another kind (Author Tools saves it). */
function paintCallout(box, kind) {
  box.className = box.className.replace(CALLOUT_CLASS, kind);
}

/** The bar's callout kind: the selected callout becomes a note, tip, caution, term or review. */
function setCalloutKind(kind) {
  const els = chosen();
  const box = els.length === 1 ? calloutOf(els[0]) : null;
  if (!box || !CALLOUT_CLASS.test(kind)) return note("Select a callout first: click inside it.");
  const old = box.className.match(CALLOUT_CLASS)[1];
  if (old === kind) return;
  paintCallout(box, kind);
  announce();
  tell({ type: "ab-callout", key: box.dataset.abKey, kind, was: old });
}

function announce() {
  if (titleChosen) return tell({ type: "ab-target", key: "title", label: "the chapter title", up: false, down: false, title: true, count: 0 });
  const els = chosen();
  rememberPick(els);
  if (!els.length) return tell({ type: "ab-target", key: null });
  const first = els[0];
  const last = els.at(-1);
  const together = els.every((el) => boxOf(el) === boxOf(first));
  const words = (first.querySelector(".abe-words") || first).textContent.replace(NUMBER_TEXT, "").replace(/\s+/g, " ").trim();
  tell({
    type: "ab-target",
    key: first.dataset.abKey,
    label: els.length > 1 ? `${els.length} blocks` : words.length > 40 ? `${words.slice(0, 38)}…` : words || kindOf(first),
    count: els.length,
    callout: els.length === 1 ? calloutOf(first)?.className.match(CALLOUT_CLASS)?.[1] || null : null,
    up: together && Boolean(neighbour(first, -1)),
    down: together && Boolean(neighbour(last, 1)),
  });
}

/** The box (a marked block) el is in, or null at the chapter's top level. */
function boxOf(el) {
  return el.parentElement?.closest("[data-ab-key]") || null;
}

/** The block before (dir -1) or after (dir 1) el, in the same box. */
function neighbour(el, dir) {
  const box = boxOf(el);
  const same = shownBlocks().filter((x) => x === el || (boxOf(x) === box && !el.contains(x)));
  return same[same.indexOf(el) + dir] || null;
}

/** A short note in Author Tools' editing panel, for something that couldn't be done. */
function note(text) {
  tell({ type: "ab-note", text });
}

/**
 * Where a new block goes, as { key, el, place(node) }: after the last block selected, under the chapter's title (before
 * the chapter's first block), or at the end of the chapter. A callout or heading goes after the box the selection is
 * in, not inside it.
 */
function insertionPoint(kind = "") {
  if (active) selectActive();
  const els = chosen();
  if (!els.length && titleChosen) {
    const first = shownBlocks().find((x) => !boxOf(x));
    const heading = chapterHeading();
    return first && heading ? { key: `${pathOf(first)}:top`, el: heading, place: (node) => first.before(node) } : null;
  }
  let el = els.at(-1) || null;
  if (!el) {
    const top = shownBlocks().filter((x) => !boxOf(x));
    el = top[top.length - 1] || null;
  }
  if (!el) return null;
  if (TOP_LEVEL_KINDS.has(kind) || kind.startsWith("tool:")) while (boxOf(el)) el = boxOf(el);
  return pointAfter(el);
}
const TOP_LEVEL_KINDS = new Set(["h2", "note", "tip", "caution", "term", "review", "objectives"]);

function pointAfter(el) {
  return { key: el.dataset.abKey, el, place: (node) => el.after(node) };
}

function selectActive() {
  if (active && !(picked.length === 1 && picked[0] === active.el)) select(active.el);
}

/** A block of a kind, from the bar: added here at once, saved by Author Tools. */
function insertBlock(kind) {
  const point = insertionPoint(kind);
  if (!point) return note("This page has nothing to add after.");
  finish();
  endTitle();
  const key = newKey(point.key);
  if (kind === "p") {
    const p = document.createElement("p");
    p.append(document.createElement("br"));
    p.dataset.abKey = key;
    point.place(p);
    tell({ type: "ab-new", afterKey: point.key, key });
    select(p);
    begin(key, "inline");
    putCaretIn(p);
    return;
  }
  const placeholder = document.createElement("p");
  placeholder.className = "abe-placeholder";
  placeholder.dataset.abePlaceholder = key;
  placeholder.textContent = "Adding…";
  point.place(placeholder);
  tell({ type: "ab-insert", afterKey: point.key, key, kind });
}

/** Author Tools saved a block added from the bar: it replaces the placeholder, ready to type in. */
function inserted(key, html) {
  const placeholder = document.querySelector(`[data-abe-placeholder="${CSS.escape(key)}"]`);
  if (!placeholder) return;
  const box = document.createElement("div");
  box.innerHTML = html;
  // The marks in it are the new block's (id 0) and those of the blocks inside it (0.1, ...).
  markBlocks(box, (path, id) => key + id.slice(1));
  const nodes = [...box.childNodes];
  placeholder.replaceWith(...nodes);
  const block = nodes.find((node) => node.nodeType === Node.ELEMENT_NODE && node.dataset.abKey === key);
  if (!block) return;
  if (/^H[2-6]$/.test(block.tagName) && document.querySelector(`h2 > ${NUMBER}, h3 > ${NUMBER}`)) {
    const number = document.createElement("span");
    number.className = NUMBER.slice(1);
    block.prepend(number, " ");
    renumber();
  }
  select(block);
  // The first thing in it to type in. (In a box, a list in it before its title: learning objectives start at the
  // first objective.)
  const leaves = [...block.querySelectorAll("[data-ab-key]")].filter((x) => !x.querySelector("[data-ab-key]"));
  const first = block.matches("p, h2, h3, h4, h5, h6, ul, ol, table, blockquote") ? block : leaves.find((x) => /^(UL|OL)$/.test(x.tagName)) || leaves[0];
  if (first) {
    fresh = first.dataset.abKey;
    first.scrollIntoView({ block: "nearest", behavior: "smooth" });
    pick(first, null);
  }
}

/** Delete: the blocks go from the page at once (kept, hidden, until they're known to be saved) and Author Tools saves. */
function deleteBlocks(els = chosen()) {
  if (!els.length) return note("Select something to delete first: click it, or the grip beside it.");
  finish();
  const prev = neighbour(els[0], -1);
  const next = neighbour(els.at(-1), 1);
  const box = boxOf(els[0]);
  els.forEach((el) => [el, ...partsOf(el)].forEach((x) => (x.hidden = true)));
  renumber();
  select(next || prev || box);
  tell({ type: "ab-delete", keys: els.map((el) => el.dataset.abKey), prevKey: prev?.dataset.abKey || null, nextKey: next?.dataset.abKey || null });
}

/** Up and Down: the selected blocks past the block before or after them, in the same box. */
function moveBy(dir) {
  const els = chosen();
  if (!els.length) return note("Select something to move first: click it, or the grip beside it.");
  if (!els.every((el) => boxOf(el) === boxOf(els[0]))) return note("Those are in different boxes: drag them instead.");
  const other = neighbour(dir < 0 ? els[0] : els.at(-1), dir);
  if (!other) return note(dir < 0 ? "That's already first." : "That's already last.");
  moveGroup(els, other, dir < 0 ? "before" : "after");
}

/** Moves blocks before or after another, keeping their order, and asks Author Tools to save it. */
function moveGroup(els, anchor, where) {
  if (!els.length || els.some((el) => el === anchor || el.contains(anchor))) return;
  finish();
  for (const el of els) {
    const key = el.dataset.abKey;
    if (!undoing.has(key)) undoing.set(key, { parent: el.parentNode, next: el.nextSibling });
  }
  if (where === "after") {
    let ref = anchor;
    for (const el of els) {
      ref.after(el);
      ref = el;
    }
  } else els.forEach((el) => anchor.before(el));
  renumber();
  els[0].scrollIntoView({ block: "nearest", behavior: "smooth" });
  setPicked(els);
  tell({ type: "ab-move", keys: els.map((el) => el.dataset.abKey), anchorKey: anchor.dataset.abKey, where });
}

// The grips: one beside each selected block, and beside the callouts around a single one.
const grips = [];
let dragging = null; // { els, grip, startY, moved, anchor, where }
let dropLine = null;

function gripFor(i) {
  if (grips[i]) return grips[i];
  const grip = document.createElement("button");
  grip.type = "button";
  grip.className = "abe-grip";
  grip.innerHTML = `<svg viewBox="0 0 10 16" width="10" height="16" aria-hidden="true">${[3, 8, 13].map((y) => `<circle cx="2.5" cy="${y}" r="1.4"/><circle cx="7.5" cy="${y}" r="1.4"/>`).join("")}</svg>`;
  grip.title = "Drag to move · click to select";
  grip.setAttribute("aria-label", grip.title);
  grip.addEventListener("pointerdown", startDrag);
  grip.addEventListener("click", (event) => event.preventDefault());
  document.body.append(grip);
  grips[i] = grip;
  return grip;
}

/** Grips beside the selected blocks (none until something has been clicked), and the callouts around a single one. */
function renderGrips() {
  if (dragging) return;
  // [block, how far out]: a box's grip stands further out than the grip of the block inside it.
  const show = [];
  const els = on ? chosen() : [];
  if (els.length === 1) {
    const left = rectOf(els[0]).left;
    let depth = 0;
    for (let el = els[0]; el; el = boxOf(el)) show.push([el, Math.min(left, rectOf(el).left) - 24 - 20 * depth++]);
  } else els.forEach((el) => show.push([el, rectOf(el).left - 24]));
  show.forEach(([el, left], i) => {
    const grip = gripFor(i);
    const box = rectOf(el);
    grip.style.top = `${Math.round(box.top + scrollY + 2)}px`;
    // No room beside it (a narrow page): at its right end, where it covers less of the words.
    const x = left >= 2 ? left : Math.max(2, box.right - 22 - (show.length - 1 - i) * 22);
    grip.style.left = `${Math.round(x + scrollX)}px`;
    grip.hidden = false;
    grip.abeBlock = el;
    grip.classList.toggle("abe-grip-on", picked.includes(el));
  });
  grips.slice(show.length).forEach((grip) => (grip.hidden = true));
}

function startDrag(event) {
  const grip = event.currentTarget;
  const el = grip.abeBlock;
  if (!el || event.button > 0) return;
  event.preventDefault();
  grip.setPointerCapture(event.pointerId);
  // A grip of a selected block drags every selected block; any other grip, its own block.
  const group = chosen();
  const els = group.length > 1 && group.includes(el) ? group : [el];
  dragging = { els, el, grip, startY: event.clientY, startX: event.clientX, moved: false, anchor: null, where: null };
  grip.addEventListener("pointermove", dragMove);
  grip.addEventListener("pointerup", endDrag, { once: true });
  grip.addEventListener("pointercancel", endDrag, { once: true });
}

function dragMove(event) {
  const d = dragging;
  if (!d) return;
  if (!d.moved && Math.hypot(event.clientX - d.startX, event.clientY - d.startY) < 5) return;
  if (!d.moved) {
    d.moved = true;
    finish();
    d.els.forEach((el) => el.classList.add("abe-dragging"));
    grips.forEach((grip) => grip !== d.grip && (grip.hidden = true));
    document.documentElement.classList.add("abe-moving");
  }
  d.grip.style.top = `${Math.round(event.clientY + scrollY - 8)}px`;
  // Near the top or bottom of the window, it scrolls.
  if (event.clientY < 48) scrollBy(0, -14);
  else if (event.clientY > innerHeight - 48) scrollBy(0, 14);
  // The block under the pointer, or in the chapter's column at that height.
  d.grip.style.pointerEvents = "none";
  const column = d.el.getBoundingClientRect().left + 24;
  const at = document.elementFromPoint(event.clientX, event.clientY);
  let target = blockOf(at) || blockOf(document.elementFromPoint(column, event.clientY));
  d.grip.style.pointerEvents = "";
  if (target && d.els.some((el) => el === target || el.contains(target))) target = null;
  d.anchor = target;
  if (!target) return dropLine && (dropLine.hidden = true);
  const box = target.getBoundingClientRect();
  d.where = event.clientY < box.top + box.height / 2 ? "before" : "after";
  if (!dropLine) {
    dropLine = document.createElement("div");
    dropLine.className = "abe-dropline";
    document.body.append(dropLine);
  }
  dropLine.hidden = false;
  dropLine.style.top = `${Math.round((d.where === "before" ? box.top - 4 : box.bottom + 2) + scrollY)}px`;
  dropLine.style.left = `${Math.round(box.left + scrollX)}px`;
  dropLine.style.width = `${Math.round(box.width)}px`;
}

function endDrag(event) {
  const d = dragging;
  if (!d) return;
  d.grip.removeEventListener("pointermove", dragMove);
  dragging = null;
  d.els.forEach((el) => el.classList.remove("abe-dragging"));
  document.documentElement.classList.remove("abe-moving");
  if (dropLine) dropLine.hidden = true;
  if (!d.moved) {
    // A click: that whole block is selected (with ⌘/Ctrl, added to the selection), for the bar's Up, Down and Delete.
    finish();
    if (event.metaKey || event.ctrlKey) togglePick(d.el);
    else select(d.el);
  } else if (event.type === "pointerup" && d.anchor) {
    moveGroup(d.els, d.anchor, d.where);
  }
  renderGrips();
}

addEventListener("scroll", () => renderGrips(), { passive: true });
addEventListener("resize", () => renderGrips());

/** A change Author Tools couldn't save: the page puts the block back. */
function putBack(key, what) {
  const el = document.querySelector(`[data-ab-key="${CSS.escape(key)}"]`);
  if (what === "delete") {
    if (el) [el, ...partsOf(el)].forEach((x) => (x.hidden = false));
  } else if (what === "insert") {
    document.querySelector(`[data-abe-placeholder="${CSS.escape(key)}"]`)?.remove();
    // A tool is shown before it's saved: it goes again.
    el?.remove();
  } else if (what === "move") {
    const was = undoing.get(key);
    if (el && was?.parent.isConnected) was.parent.insertBefore(el, was.next?.parentNode === was.parent ? was.next : null);
  } else if (what === "picture") {
    (el || document.querySelector(`[data-abe-picture="${CSS.escape(key)}"]`))?.remove();
  }
  undoing.delete(key);
  renumber();
  renderGrips();
  announce();
}

/** Undo and redo: typing in a block undoes with the browser's own history; anything else is Author Tools'. */
document.addEventListener(
  "keydown",
  (event) => {
    if (!on || event.altKey || !(event.metaKey || event.ctrlKey)) return;
    const key = event.key.toLowerCase();
    const redo = key === "y" || (key === "z" && event.shiftKey);
    if (key !== "z" && key !== "y") return;
    if ((active || titleEdit) && document.queryCommandEnabled?.(redo ? "redo" : "undo")) return;
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || "")) return;
    event.preventDefault();
    event.stopPropagation();
    finish();
    endTitle();
    tell({ type: redo ? "ab-redo" : "ab-undo" });
  },
  true,
);

/** With blocks selected (and none being typed in): Delete deletes them, Alt+arrows move them. */
document.addEventListener("keydown", (event) => {
  if (!on || active || titleEdit || !picked.length || event.defaultPrevented) return;
  if (/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || "") || card?.contains(document.activeElement)) return;
  if (event.metaKey || event.ctrlKey) return;
  if (event.key === "Delete" || event.key === "Backspace") {
    event.preventDefault();
    deleteBlocks();
  } else if (event.altKey && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
    event.preventDefault();
    moveBy(event.key === "ArrowUp" ? -1 : 1);
  } else if (event.key === "Escape") {
    select(null);
  } else if (event.key === "Enter" && chosen().length === 1) {
    event.preventDefault();
    pick(chosen()[0], null);
  }
});

// Where the author was, to open there again when the preview is built again (after an undo).
const relativePage = () => location.pathname.replace(/^\/p\/[^/]+\//, "");
let scrollSaved = 0;
addEventListener(
  "scroll",
  () => {
    clearTimeout(scrollSaved);
    scrollSaved = setTimeout(() => {
      try {
        sessionStorage.setItem("abe-scroll", JSON.stringify({ page: relativePage(), y: Math.round(scrollY) }));
      } catch (err) {
        console.warn("Couldn't remember where the page was scrolled to:", err);
      }
    }, 150);
  },
  { passive: true },
);

/**
 * What's selected, by where it is among the page's blocks, so the page built again (after a tool is deleted, or an
 * undo) has the same place selected: after a delete, the block that took the deleted one's place.
 */
function rememberPick(els) {
  try {
    const at = els.length === 1 ? shownBlocks().indexOf(els[0]) : -1;
    if (at < 0) sessionStorage.removeItem("abe-pick");
    else sessionStorage.setItem("abe-pick", JSON.stringify({ page: relativePage(), at }));
  } catch {
    // Not kept: nothing is selected after a rebuild.
  }
}

let pickPending = false;

function restorePick() {
  let saved = null;
  try {
    saved = JSON.parse(sessionStorage.getItem("abe-pick") || "null");
  } catch {
    return;
  }
  if (!saved || saved.page !== relativePage() || !Number.isInteger(saved.at)) return;
  const blocks = shownBlocks();
  const el = blocks[Math.min(saved.at, blocks.length - 1)];
  if (el && !active && !picked.length) select(el);
}

function restoreScroll() {
  let saved = null;
  try {
    saved = JSON.parse(sessionStorage.getItem("abe-scroll") || "null");
  } catch (err) {
    console.warn("Couldn't read where the page was scrolled to:", err);
  }
  if (!saved || saved.page !== relativePage() || !Number.isFinite(saved.y)) return;
  // The page's own scripts lay it out after it loads: go there again a moment later too.
  for (const wait of [0, 400, 1200]) setTimeout(() => scrollTo(0, saved.y), wait);
}

// ----- Turning Edit on and off -----------------------------------------------------------------------

function addStyle() {
  if (styled) return;
  styled = true;
  const style = document.createElement("style");
  style.textContent = `
    /* The reader's tools, for readers older than their own check of data-reader-tools (runtime/system/css.css). */
    html[data-reader-tools="off"] :is(.ab-toolbar, .ab-panel, .feedback-context-menu, .lp-marker) { display: none !important; }
    html[data-reader-tools="off"] mark.ab-hl { background: none !important; box-shadow: none !important; }
    html.abe-editing [data-ab-key] { cursor: text; border-radius: 3px; transition: outline-color .15s; outline: 2px solid transparent; outline-offset: 5px; }
    html.abe-editing [data-ab-key]:hover { outline-color: #c9d6f5; }
    html.abe-editing h1[data-pagefind-meta="title"] { cursor: text; outline: 2px solid transparent; outline-offset: 5px; border-radius: 3px; }
    html.abe-editing h1[data-pagefind-meta="title"]:hover { outline-color: #c9d6f5; }
    html.abe-editing h1[data-pagefind-meta="title"].abe-active { outline-color: #2357c6; }
    html.abe-editing [data-ab-key].abe-asking { outline-color: #c9d6f5; }
    html.abe-editing [data-ab-key].abe-active { outline-color: #2357c6; }
    html.abe-editing [data-ab-key].abe-aside { outline: 2px dashed #7c4ddc; }
    /* Deleted, until it's saved: a tool's own styles (a-quiz's :host { display: block }) beat the browser's [hidden]. */
    html.abe-editing [data-ab-key][hidden], html.abe-editing [data-abe-part][hidden] { display: none !important; }
    html.abe-editing [data-abe-part] { cursor: pointer; }
    html.abe-updating .post-body, html.abe-updating main { opacity: .55; pointer-events: none; transition: opacity .2s; }
    .abe-updating-note { position: fixed; top: 14px; left: 50%; transform: translateX(-50%); z-index: 2147483001;
      display: flex; align-items: center; gap: 10px; padding: 10px 16px; border-radius: 999px; background: #1d2330; color: #fff;
      font: 600 14px/1 system-ui, sans-serif; box-shadow: 0 8px 20px rgba(29,35,48,.25); }
    .abe-updating-note::before { content: ""; width: 14px; height: 14px; border-radius: 50%; border: 2px solid rgba(255,255,255,.35);
      border-top-color: #fff; animation: abe-spin .8s linear infinite; }
    @keyframes abe-spin { to { transform: rotate(360deg); } }
    html.abe-editing [data-abe-part].abe-selected { outline: 2px dashed #2357c6; outline-offset: 4px; }
    html.abe-editing [data-abe-part].abe-asking { outline: 2px solid #c9d6f5; outline-offset: 4px; }
    /* A tool's own controls (and anything in a frame) don't take clicks while editing: a click picks the tool's block. */
    html.abe-editing [data-ab-key]:not(:has([data-ab-key])) :is(iframe, canvas, svg, button, input, select, textarea, label),
    html.abe-editing [data-abe-is-tool] :is(iframe, canvas, svg, button, input, select, textarea, label),
    html.abe-editing [data-abe-part] :is(iframe, canvas, svg, button, input, select, textarea, label) { pointer-events: none; }
    html.abe-editing [contenteditable="true"] { caret-color: #2357c6; }
    html.abe-editing [contenteditable="true"]:not(.abe-active) { outline: none; }
    html.abe-editing .abe-active .header-section-number { user-select: none; cursor: default; opacity: .55; }
    html.abe-editing [contenteditable="false"] { user-select: all; }
    .abe-toolbar { position: absolute; z-index: 2147483000; display: flex; gap: 2px; padding: 4px; border-radius: 10px;
      background: #1d2330; box-shadow: 0 8px 20px rgba(29,35,48,.25); font: 14px/1 system-ui, sans-serif; }
    .abe-toolbar[hidden] { display: none; }
    .abe-toolbar button { all: unset; box-sizing: border-box; min-width: 36px; height: 34px; padding: 0 10px; border-radius: 6px;
      color: #fff; text-align: center; cursor: pointer; }
    .abe-toolbar button:hover, .abe-toolbar button:focus-visible { background: #3a4254; }
    .abe-toolbar .abe-levels { display: flex; gap: 2px; margin: 0 4px; padding: 0 4px; border-left: 1px solid #3a4254; border-right: 1px solid #3a4254; }
    .abe-toolbar .abe-levels[hidden] { display: none; }
    .abe-toolbar .abe-levels button { display: inline-grid; place-items: center; }
    .abe-toolbar button:disabled { opacity: .35; cursor: default; background: none; }
    .abe-linkcard { position: absolute; z-index: 2147483001; width: min(320px, calc(100vw - 16px)); box-sizing: border-box;
      padding: 12px; border-radius: 12px; background: #fff; color: #1d2330; border: 1px solid #d5dbe6;
      box-shadow: 0 10px 28px rgba(29,35,48,.22); font: 14px/1.4 system-ui, sans-serif; }
    .abe-linkcard[hidden] { display: none; }
    .abe-linkcard:focus { outline: none; }
    .abe-linkcard a.abe-linkcard-url { display: block; color: #2357c6; text-decoration: underline; overflow-wrap: anywhere; margin-bottom: 10px; }
    .abe-linkcard label { display: flex; flex-direction: column; gap: 6px; font-weight: 600; }
    .abe-linkcard input { font: inherit; font-weight: 400; padding: 8px 10px; border: 1px solid #b9c2d3; border-radius: 8px; }
    .abe-linkcard input:focus { outline: 2px solid #2357c6; outline-offset: 1px; }
    .abe-linkcard-row { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 10px; }
    .abe-linkcard-row button { all: unset; box-sizing: border-box; min-height: 34px; padding: 6px 12px; border-radius: 8px;
      border: 1px solid #c9cfdb; background: #fff; color: #1d2330; cursor: pointer; }
    .abe-linkcard-row button:hover, .abe-linkcard-row button:focus-visible { background: #eef3ff; }
    .abe-linkcard-row button.abe-primary { background: #2357c6; border-color: #2357c6; color: #fff; font-weight: 600; }
    .abe-linkcard-problem { margin: 8px 0 0; color: #b3261e; }
    .abe-linkcard-qr { display: grid; place-items: center; min-height: 120px; }
    .abe-linkcard-qr img { width: 220px; height: 220px; filter: drop-shadow(0 1px 3px rgba(27,42,74,.18)); }
    .abe-linkcard-caption { margin: 6px 0 0; color: #5b6475; font-size: 12px; text-align: center; overflow-wrap: anywhere; }
    .abe-toolbar { flex-wrap: wrap; max-width: min(720px, calc(100vw - 16px)); }
    .abe-toolbar .abe-table-tools[hidden] { display: none; }
    .abe-toolbar .abe-flash { flex-basis: 100%; padding: 6px 8px 2px; color: #ffd8a8; }
    .abe-toolbar .abe-flash[hidden] { display: none; }
    html.abe-editing table.abe-active td, html.abe-editing table.abe-active th { outline: 1px dashed #c9d6f5; outline-offset: -1px; min-width: 3em; }
    html.abe-editing figure.abe-saving { opacity: .6; }
    html.abe-editing [data-ab-key].abe-tool-waiting { position: relative; }
    html.abe-editing [data-ab-key].abe-tool-waiting::after { content: "Getting your tool ready…"; position: absolute; inset: 0; display: flex; align-items: center; justify-content: center;
      border-radius: 6px; font: 600 14px system-ui, sans-serif; color: #2357c6; pointer-events: none;
      background: linear-gradient(90deg, rgba(255,255,255,.7), rgba(232,239,255,.95), rgba(255,255,255,.7)); background-size: 200% 100%; animation: abe-wait 1.4s linear infinite; }
    @keyframes abe-wait { from { background-position: 200% 0; } to { background-position: -200% 0; } }
    @media (prefers-reduced-motion: reduce) { html.abe-editing [data-ab-key].abe-tool-waiting::after { animation: none; } }
    html.abe-editing [data-ab-key].abe-selected:not(.abe-active) { outline: 2px dashed #2357c6; }
    html.abe-editing .abe-placeholder { color: #5b6475; font-style: italic; }
    html.abe-editing [data-ab-key].abe-dragging { opacity: .35; }
    html.abe-moving, html.abe-moving * { cursor: grabbing !important; user-select: none !important; }
    .abe-grip { all: unset; position: absolute; z-index: 2147482999; box-sizing: border-box; width: 20px; height: 26px;
      display: grid; place-items: center; border-radius: 6px; color: #8a93a6; background: rgba(255,255,255,.85);
      cursor: grab; touch-action: none; }
    .abe-grip[hidden] { display: none; }
    .abe-grip svg { fill: currentColor; }
    .abe-grip:hover, .abe-grip:focus-visible, .abe-grip.abe-grip-on { color: #2357c6; background: #eef3ff; }
    .abe-dropline { position: absolute; z-index: 2147482998; height: 3px; border-radius: 2px; background: #2357c6; pointer-events: none;
      box-shadow: 0 0 0 2px rgba(35,87,198,.18); }
    .abe-dropline[hidden] { display: none; }
    .abe-linkcard-thumb { display: block; max-width: 100%; max-height: 160px; margin: 0 auto 10px; border-radius: 8px; }
  `;
  document.head.append(style);
}

function setMode(next) {
  on = next;
  document.documentElement.classList.toggle("abe-editing", on);
  // The reader's own tools (notes, feedback, the learner profile, narration's click-to-play) stand down while the
  // page is edited. Readers from runtime/system check this themselves; for older ones the styles below hide them.
  if (on) document.documentElement.dataset.readerTools = "off";
  else delete document.documentElement.dataset.readerTools;
  if (on) {
    addStyle();
    markBlocks();
    markParts();
    watchForSwaps();
  } else {
    finish();
    endTitle();
    select(null);
    document.querySelectorAll(".abe-aside, .abe-asking").forEach((x) => x.classList.remove("abe-aside", "abe-asking"));
  }
  renderGrips();
}

// ----- A tool that puts its own element in place of the block's ---------------------------------------------

// Some tools mount by replacing the block's element with their own (Andy Labs' circuit lab loads its library from
// another site, so it does that well after the page is marked): the new element takes the block's key, so it can
// still be selected, moved and deleted.
let swapWatch = null;
let partsTimer = null;

function watchForSwaps() {
  if (swapWatch || typeof MutationObserver !== "function") return;
  swapWatch = new MutationObserver((records) => {
    const lost = [];
    for (const record of records) {
      for (const node of record.removedNodes) {
        if (node.nodeType !== Node.ELEMENT_NODE) continue;
        for (const el of [node, ...node.querySelectorAll("[data-ab-key]")]) {
          // Only a tool's block (a fence's <pre>, a div, a custom element): words and lists are the editor's own.
          if (el.dataset.abKey && /^(PRE|DIV)$|-/.test(el.tagName)) lost.push({ key: el.dataset.abKey, record, top: el === node });
        }
      }
    }
    for (const { key, record, top } of lost) {
      if (!top || document.querySelector(`[data-ab-key="${CSS.escape(key)}"]`)) continue;
      const added = [...record.addedNodes].find((n) => n.nodeType === Node.ELEMENT_NODE && n.isConnected && !n.dataset.abKey && !n.closest(".abe-toolbar"));
      const near = added || followingElement(record.previousSibling, record.target);
      if (near && !near.dataset.abKey && !/^(SCRIPT|STYLE|SECTION)$/.test(near.tagName) && !String(near.className).startsWith("abe-")) {
        near.dataset.abKey = key;
        near.dataset.abeTool = "1";
      }
    }
    if (lost.length) renderGrips();
    // A tool drew itself (or something beside it): what it drew is the tool's.
    if (records.some((r) => [...r.addedNodes].some((n) => n.nodeType === Node.ELEMENT_NODE && !n.closest?.("[contenteditable=true]")))) {
      clearTimeout(partsTimer);
      partsTimer = setTimeout(markParts, 150);
    }
  });
  swapWatch.observe(document.body, { childList: true, subtree: true });
}

/** The first element after a node (or first in the parent, when there's none before it). */
function followingElement(before, parent) {
  let el = before ? before.nextSibling : parent?.firstChild;
  while (el && el.nodeType !== Node.ELEMENT_NODE) el = el.nextSibling;
  return el && el.isConnected ? el : null;
}

// ----- Events ----------------------------------------------------------------------------------------

document.addEventListener(
  "click",
  (event) => {
    if (!on) return;
    // The editor's own buttons get their clicks (stopping it here, before them, would stop the buttons too).
    if (toolbar?.contains(event.target) || card?.contains(event.target)) return;
    const h1 = event.target.closest?.('h1[data-pagefind-meta="title"]');
    if (h1) {
      event.preventDefault();
      event.stopPropagation();
      startTitle(h1);
      return;
    }
    if (titleEdit && !titleEdit.el.contains(event.target)) endTitle();
    const el = blockOf(event.target);
    if (el?.closest("[hidden]")) return;
    if ((event.metaKey || event.ctrlKey) && el) {
      // ⌘/Ctrl-click: the block joins (or leaves) the selection, without opening it for typing.
      event.preventDefault();
      event.stopPropagation();
      const was = active?.el;
      finish();
      if (was && !picked.includes(was)) setPicked([...picked, was]);
      togglePick(el);
      return;
    }
    // Links in the chapter's text don't go anywhere while editing; the book's own navigation still works.
    if (el && event.target.closest("a")) event.preventDefault();
    // Nor do the reader's tools see the click (narration's click-to-play, a highlight's note).
    if (el) event.stopPropagation();
    if (!el) {
      if (grips.some((grip) => grip.contains(event.target))) return;
      if (active && !active.el.contains(event.target)) finish();
      if (!active && event.target.closest?.("main, article, body") && !event.target.closest("a, button, input, select, textarea, summary")) select(null);
      return;
    }
    if (active?.el === el) {
      // A link in the words being edited: its card. Anywhere else in them: the card goes.
      const link = linkAt(event.target);
      if (link) showLinkCard(link);
      else if (card && !card.hidden) closeLinkCard();
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    pick(el, event);
  },
  true,
);

// What the reader's tools watch for (selecting words for a note, right-clicking for feedback) doesn't reach them
// from the chapter's text while the page is edited. (Not from the editor's toolbar and cards: stopping an event
// here, before it reaches them, would stop their own buttons and fields too.)
for (const type of ["mouseup", "touchend", "keyup", "contextmenu"]) {
  document.addEventListener(
    type,
    (event) => {
      if (on && blockOf(event.target)) event.stopPropagation();
    },
    true,
  );
}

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
    if ((event.key === "Home" || event.key === "End") && !event.shiftKey && currentCell()) {
      // In a table, Home and End go to the start and end of the cell.
      event.preventDefault();
      putCaretIn(currentCell(), event.key === "End");
    } else if ((event.key === "Home" || event.key === "End") && !event.shiftKey && active.target.classList.contains("abe-words")) {
      // A heading's words are a span of their own, where browsers don't move Home and End reliably.
      event.preventDefault();
      const range = document.createRange();
      range.selectNodeContents(active.target);
      range.collapse(event.key === "Home");
      getSelection().removeAllRanges();
      getSelection().addRange(range);
    } else if (event.key === "Tab" && !event.altKey && !event.ctrlKey && !event.metaKey) {
      event.preventDefault();
      // In a table, Tab goes cell to cell, and on from the last cell adds a row, as in a document.
      if (active.el.tagName === "TABLE" && tableTab(event.shiftKey ? -1 : 1)) return event.stopPropagation();
      // Tab: on to the next thing to edit (Shift+Tab: back), as in a form.
      const from = active.el;
      finish();
      moveFrom(from, event.shiftKey ? -1 : 1);
    } else if (event.key === "Escape") {
      event.preventDefault();
      if (card && !card.hidden) closeLinkCard();
      else finish();
    } else if (event.key === "Enter" && active.el.tagName === "TABLE") {
      // In a table, Enter goes to the cell below.
      event.preventDefault();
      moveInTable(1, 0);
    } else if (event.key === "Enter" && active.el.tagName === "P" && active.mode === "inline" && !event.shiftKey) {
      // Enter starts a new paragraph, as in a document: what's after the caret moves into it.
      event.preventDefault();
      splitParagraph();
    } else if (event.key === "Enter" && active.el.tagName !== "UL" && active.el.tagName !== "OL") {
      // A heading or a caption holds one line: Enter finishes it.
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
  if (next && (active.target.contains(next) || toolbar?.contains(next) || card?.contains(next))) return;
  // Clicking the toolbar keeps focus in the text (its buttons stop mousedown), so leaving is leaving.
  setTimeout(() => {
    const at = document.activeElement;
    if (active && !active.target.contains(at) && !card?.contains(at)) finish();
  }, 0);
});

addEventListener("scroll", () => (placeToolbar(), placeCard()), { passive: true });
addEventListener("resize", () => (placeToolbar(), placeCard()));

addEventListener("message", (event) => {
  if (!app || event.origin !== app || event.source !== top) return;
  const data = event.data || {};
  if (data.type === "ab-mode") {
    setMode(Boolean(data.on));
    if (data.restore) {
      restoreScroll();
      // Once the page knows which blocks are tools (they count as one block each): Author Tools says next.
      pickPending = Boolean(data.on);
    }
  } else if (data.type === "ab-flush") {
    // Author Tools is about to undo or redo: what's being typed goes first.
    finish();
    endTitle();
    tell({ type: "ab-flushed", id: data.id });
  } else if (data.type === "ab-callout-reset") {
    const box = document.querySelector(`[data-ab-key="${CSS.escape(data.key)}"]`);
    if (box) paintCallout(box, String(data.kind));
    announce();
  }
  else if (data.type === "ab-picture-saved") {
    document.querySelector(`[data-ab-key="${CSS.escape(data.key)}"], [data-abe-picture="${CSS.escape(data.key)}"]`)?.classList.remove("abe-saving");
  } else if (data.type === "ab-command" && on) {
    // From the bar above the preview.
    if (data.command === "insert") insertBlock(String(data.kind));
    else if (data.command === "delete") deleteBlocks();
    else if (data.command === "callout-type") setCalloutKind(String(data.kind));
    else if (data.command === "up") moveBy(-1);
    else if (data.command === "down") moveBy(1);
    else if (data.command === "picture" && data.file instanceof Blob) {
      const point = insertionPoint();
      if (!point) note("This page has nothing to add the picture after.");
      else askCaption(data.file, point, caretItem?.el === point.el ? caretItem.index : null);
    }
  } else if (data.type === "ab-inserted") inserted(data.key, String(data.html || ""));
  else if (data.type === "ab-updating") showUpdating(data.on ? String(data.text || "Updating…") : "");
  else if (data.type === "ab-tools") {
    toolSelector = typeof data.selector === "string" ? data.selector : "";
    if (on) markParts();
    if (on && pickPending) restorePick();
    pickPending = false;
  } else if (data.type === "ab-tool-waiting") {
    // A tool just added: it works once the page is built again, which Author Tools is doing; this shows meanwhile.
    const el = document.querySelector(`[data-ab-key="${CSS.escape(data.key)}"]`);
    el?.classList.toggle("abe-tool-waiting", Boolean(data.on));
    if (el) el.setAttribute("aria-busy", String(Boolean(data.on)));
  } else if (data.type === "ab-put-back") putBack(data.key, data.what);
  else if (data.type === "ab-restore") {
    const el = document.querySelector(`[data-ab-key="${CSS.escape(data.key)}"]`);
    if (el) {
      el.hidden = false;
      renumber();
      select(el);
      el.scrollIntoView({ block: "nearest", behavior: "smooth" });
    }
  } else if (data.type === "ab-moved") {
    for (const key of data.keys || []) undoing.delete(key);
  } else if (data.type === "ab-copied") {
    copyAnswers.get(data.id)?.(Boolean(data.ok));
    copyAnswers.delete(data.id);
  }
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
    document.querySelectorAll(".abe-aside").forEach((x) => x.classList.remove("abe-aside"));
  }
});

// Say hello, so Author Tools turns Edit on here if it's on.
tell({ type: "ab-hello", page: location.pathname });
