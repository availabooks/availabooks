// The HTML of Author Tools' page as it is now, for the author's AI: its current_view with html: true. That includes
// what a browser extension added to the page, such as the Narration Helper's card, so the AI can read what the author
// sees there. It is sent in parts (MAX_HTML characters each) to fit a channel message.
//
// Left out: scripts, styles and SVG drawings (no words), images' data: URLs, and the value of any private field (the
// GitHub token, passwords; page-control.js's isPrivate). A field's current value and a checkbox's state are written
// in, as the author sees them. The book preview inside its frame isn't included: current_view's preview part covers it.

import { isPrivate } from "./page-control.js";

export const MAX_HTML = 30_000;

const DROP = "script, style, noscript, template, link, meta";
const FIELDS = "input, textarea, select";

/** The live element's state written into its copy, or its value removed when it's private. */
function copyState(live, copy) {
  const tag = live.tagName.toLowerCase();
  if (isPrivate(live)) {
    copy.removeAttribute("value");
    if (tag === "textarea") copy.textContent = "";
    copy.setAttribute("data-value-left-out", "");
    return;
  }
  if (tag === "select") {
    [...copy.options].forEach((option, i) => option.toggleAttribute("selected", live.options[i]?.selected === true));
    return;
  }
  if (tag === "textarea") {
    copy.textContent = live.value;
    return;
  }
  const type = (live.getAttribute("type") || "").toLowerCase();
  if (type === "checkbox" || type === "radio") copy.toggleAttribute("checked", live.checked);
  else if (type !== "file") copy.setAttribute("value", live.value ?? "");
}

/**
 * The page's HTML from `from`, at most MAX_HTML characters.
 * @param {Document} doc
 * @param {{ from?: number }} [ask]
 * @returns {{ html: string, htmlFrom: number, htmlTotal: number, htmlNext?: number }}
 */
export function pageHtml(doc, { from = 0 } = {}) {
  const body = doc.body;
  const copy = body.cloneNode(true);
  // Fields first, while the copy still lines up with the page element for element.
  const live = [...body.querySelectorAll(FIELDS)];
  const copies = [...copy.querySelectorAll(FIELDS)];
  live.forEach((el, i) => copies[i] && copyState(el, copies[i]));
  for (const el of copy.querySelectorAll(DROP)) el.remove();
  for (const svg of copy.querySelectorAll("svg")) svg.replaceChildren();
  for (const el of copy.querySelectorAll("[src^='data:'], [href^='data:']")) {
    for (const name of ["src", "href"]) if (el.getAttribute(name)?.startsWith("data:")) el.setAttribute(name, "data:…");
  }
  for (const el of copy.querySelectorAll("[data-ai-private]")) {
    if (el.matches(FIELDS)) continue; // a private field: its value is already left out
    el.replaceChildren();
    el.setAttribute("data-content-left-out", "");
  }
  const html = copy.outerHTML.replace(/>\s+</g, "> <").replace(/\s{2,}/g, " ");
  const start = Math.max(0, Math.min(Number.isInteger(from) ? from : 0, html.length));
  const part = html.slice(start, start + MAX_HTML);
  const out = { html: part, htmlFrom: start, htmlTotal: html.length };
  if (start + part.length < html.length) out.htmlNext = start + part.length;
  return out;
}
