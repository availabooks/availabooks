// Lets the author's AI use Author Tools as the author would: see the controls on screen (buttons, tabs, links, fields)
// and click, type, choose, tick or scroll to one of them. The authoring package in the author's cloud asks over the
// channel (its current_view with controls, and use_page); js/assistant-channel.js passes the asks here.
//
// The AI can press anything the author can, Publish and Merge included, with no approval step: Author Tools is built for
// writing with an AI, and the author chose that. What it can't do:
// Author Tools' own "Are you sure?" boxes (window.confirm) are answered yes for the AI, for a few seconds after each of
// its actions or until the author touches the page, so they don't stop it either.
// - see or type in a private field (the GitHub token);
// - throw away unsaved changes: app.js's confirmDiscard refuses while the AI acts (`acting`), a box asking to throw
//   them away is answered no, and the AI hears why;
// - press anything in the note this page shows about the AI.
//
// Each control gets an id ("c12") the first time it is listed, kept while the element lives, so the AI can list the
// controls, then use one.

export const PAGE_ACTION = "page.action";
export const PAGE_RESULT = "page.result";
export const ACTIONS = ["click", "type", "choose", "check", "uncheck", "scroll"];
export const CONTROL_ID = /^c\d{1,6}$/;
export const MAX_CONTROLS = 200;
const MAX_LABEL = 120;
const MAX_VALUE = 300;
const MAX_OPTIONS = 30;
const MAX_TEXT = 20_000; // characters the AI may type at once
const NOTE_MS = 8_000;
const CONFIRM_MS = 5_000; // how long after an action the AI's "Are you sure?" boxes are answered for it
const DISCARDS = /unsaved|throw (it |them )?away/i;

const CONTROLS =
  'button, a[href], input:not([type="hidden"]), select, textarea, summary, [role="button"], [role="tab"], [role="link"], ' +
  '[role="menuitem"], [role="checkbox"], [role="switch"], [contenteditable="true"], [contenteditable=""]';
const OWN = "[data-ai-page-note]"; // this module's note: never listed, never pressed
const CONTEXT = 'dialog, [role="dialog"], details, section, form, header, nav, aside, fieldset';
const TEXT_INPUTS = new Set(["", "text", "search", "email", "url", "tel", "number", "date", "time", "datetime-local", "month", "week", "color", "range"]);

const squash = (s) => String(s ?? "").replace(/\s+/g, " ").trim();
const cap = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** Whether an element is shown: it has a box and isn't hidden by style (a closed <details>' content has no box). */
function shown(el) {
  if (!el.isConnected || el.closest("[hidden], [inert]")) return false;
  if (typeof el.getClientRects === "function" && !el.getClientRects().length) return false;
  const style = el.ownerDocument.defaultView?.getComputedStyle?.(el);
  return !style || (style.visibility !== "hidden" && style.display !== "none");
}

function kindOf(el) {
  const tag = el.tagName.toLowerCase();
  const role = el.getAttribute("role");
  if (tag === "input") {
    const type = (el.getAttribute("type") || "").toLowerCase();
    if (type === "checkbox") return "checkbox";
    if (type === "radio") return "radio";
    if (["button", "submit", "reset", "image"].includes(type)) return "button";
    if (type === "file") return "file";
    return "field";
  }
  if (tag === "select") return "choice";
  if (tag === "textarea" || el.isContentEditable || el.getAttribute("contenteditable") === "true" || el.getAttribute("contenteditable") === "") return "field";
  if (tag === "summary") return "section";
  if (role === "tab") return "tab";
  if (role === "checkbox" || role === "switch") return "checkbox";
  if (tag === "a" || role === "link") return "link";
  return "button";
}

/** A field whose value the AI mustn't see or set: passwords, the GitHub token, anything marked data-ai-private. */
export function isPrivate(el) {
  if (el.closest("[data-ai-private]")) return true;
  const type = (el.getAttribute("type") || "").toLowerCase();
  if (type === "password") return true;
  const hint = `${el.id} ${el.getAttribute("name") || ""} ${el.getAttribute("autocomplete") || ""}`.toLowerCase();
  return /token|password|secret|key\b/.test(hint);
}

function textOf(doc, ids) {
  return squash(
    String(ids || "")
      .split(/\s+/)
      .map((id) => doc.getElementById(id)?.textContent || "")
      .join(" "),
  );
}

/** A label's words without the control inside it (a list's options would otherwise join in). */
function ownText(label, control) {
  if (!label) return "";
  const copy = label.cloneNode(true);
  for (const inner of copy.querySelectorAll("select, textarea, input")) inner.remove();
  return squash(copy.textContent);
}

/** What a person would call the control. */
export function labelOf(el) {
  const doc = el.ownerDocument;
  const aria = squash(el.getAttribute("aria-label")) || textOf(doc, el.getAttribute("aria-labelledby"));
  if (aria) return cap(aria, MAX_LABEL);
  const tag = el.tagName.toLowerCase();
  if (tag === "input" || tag === "select" || tag === "textarea") {
    const byFor = el.id ? squash([...doc.querySelectorAll("label[for]")].find((l) => l.htmlFor === el.id)?.textContent) : "";
    const wrapping = ownText(el.closest("label"), el);
    const type = (el.getAttribute("type") || "").toLowerCase();
    const own = ["button", "submit", "reset"].includes(type) ? squash(el.value) : "";
    const label = own || byFor || wrapping || squash(el.getAttribute("placeholder")) || squash(el.getAttribute("title")) || squash(el.getAttribute("name"));
    return cap(label, MAX_LABEL);
  }
  const text = squash(el.innerText ?? el.textContent);
  if (text) return cap(text, MAX_LABEL);
  const img = el.querySelector?.("img[alt]");
  return cap(squash(el.getAttribute("title")) || squash(img?.getAttribute("alt")), MAX_LABEL);
}

/** The part of the page a control is in: its dialog, section or form's name, or its first heading. */
function whereOf(el) {
  let box = el.closest(CONTEXT);
  while (box) {
    const named =
      squash(box.getAttribute("aria-label")) ||
      textOf(box.ownerDocument, box.getAttribute("aria-labelledby")) ||
      squash(box.querySelector(":scope > summary, :scope > legend, h1, h2, h3, h4")?.textContent);
    if (named && !(box.tagName.toLowerCase() === "details" && el.tagName.toLowerCase() === "summary" && box === el.parentElement)) return cap(named, MAX_LABEL);
    box = box.parentElement?.closest(CONTEXT) || null;
  }
  return "";
}

/**
 * @param {object} [options]
 * @param {Document} [options.doc]
 * @param {Window} [options.win] - whose confirm() the AI's answers stand in for
 * @param {number} [options.confirmMs] - how long after an action they do
 * @param {(el: Element) => boolean} [options.isShown] - whether an element is on screen (tests without layout pass their own)
 * @param {() => string} [options.aiName] - the AI's name for the page's note
 * @param {() => object} [options.route] - where the page is (views.current), to offer Back after a move
 * @param {(route: object) => void} [options.goBack] - returns to a route
 * @param {(text: string) => void} [options.log] - the activity log, for each thing the AI does
 */
export function createPageControl({ doc = document, win = doc.defaultView, confirmMs = CONFIRM_MS, isShown = shown, aiName = () => "Your AI", route = () => null, goBack = null, log = () => {} } = {}) {
  const ids = new WeakMap(); // element -> id
  const byId = new Map(); // id -> WeakRef(element)
  let next = 1;
  let note = null;
  let noteTimer = 0;
  let realConfirm = null; // window.confirm while the AI's answers stand in for it
  let confirmTimer = 0;

  // "Are you sure?" boxes the AI's action raises are answered for it; the author's own input ends that at once.
  function answerConfirms() {
    if (!win) return;
    clearTimeout(confirmTimer);
    if (!realConfirm) {
      realConfirm = win.confirm;
      win.confirm = (message) => {
        const said = squash(message).slice(0, 200);
        if (DISCARDS.test(said)) {
          state.blocked = state.blocked || "unsaved changes";
          log(`Kept your unsaved changes ("${said}")`);
          return false;
        }
        log(`Answered yes to "${said}"`);
        return true;
      };
      win.addEventListener("pointerdown", stopAnswering, { capture: true });
      win.addEventListener("keydown", stopAnswering, { capture: true });
    }
    confirmTimer = setTimeout(stopAnswering, confirmMs);
  }
  function stopAnswering(event) {
    if (event && (!event.isTrusted || event.target?.closest?.(OWN))) return; // the AI's own click, or the note's Back
    clearTimeout(confirmTimer);
    if (!realConfirm) return;
    win.confirm = realConfirm;
    realConfirm = null;
    win.removeEventListener("pointerdown", stopAnswering, { capture: true });
    win.removeEventListener("keydown", stopAnswering, { capture: true });
  }

  const idFor = (el) => {
    let id = ids.get(el);
    if (!id) {
      id = `c${next++}`;
      ids.set(el, id);
      byId.set(id, new WeakRef(el));
    }
    return id;
  };

  function describe(el) {
    const kind = kindOf(el);
    const label = labelOf(el);
    const out = { id: idFor(el), kind, label };
    const where = whereOf(el);
    if (where && where !== label) out.where = where;
    if (el.disabled || el.getAttribute("aria-disabled") === "true") out.disabled = true;
    if (kind === "tab" || el.getAttribute("aria-current") || el.getAttribute("aria-selected")) {
      if (el.getAttribute("aria-selected") === "true" || (el.getAttribute("aria-current") && el.getAttribute("aria-current") !== "false")) out.current = true;
    }
    if (kind === "section") out.open = Boolean(el.parentElement?.open);
    if (kind === "checkbox" || kind === "radio") out.checked = el.tagName.toLowerCase() === "input" ? el.checked : el.getAttribute("aria-checked") === "true";
    if (kind === "field") {
      if (isPrivate(el)) out.private = true;
      else {
        const value = squash(el.isContentEditable ? el.textContent : el.value);
        if (value) out.value = cap(value, MAX_VALUE);
      }
    }
    if (kind === "choice") {
      const options = [...el.options].filter((o) => !o.hidden && !o.disabled);
      out.options = options.slice(0, MAX_OPTIONS).map((o) => cap(squash(o.textContent) || o.value, 80));
      if (el.selectedIndex >= 0) out.value = cap(squash(el.options[el.selectedIndex].textContent) || el.value, 80);
    }
    return out;
  }

  /** The controls on screen, in page order, at most MAX_CONTROLS. */
  function listControls() {
    const out = [];
    for (const el of doc.querySelectorAll(CONTROLS)) {
      if (el.closest(OWN) || !isShown(el)) continue;
      const control = describe(el);
      if (!control.label && control.kind !== "field") continue; // nothing to call it by: an icon with no name
      out.push(control);
      if (out.length >= MAX_CONTROLS) break;
    }
    return out;
  }

  function find(id) {
    const el = CONTROL_ID.test(id || "") ? byId.get(id)?.deref() : null;
    return el && el.isConnected && !el.closest(OWN) && isShown(el) ? el : null;
  }

  // The note the page shows about what the AI did, with Back after a move.
  function showNote(text, buttons = []) {
    clearTimeout(noteTimer);
    if (!note) {
      note = doc.createElement("div");
      note.className = "ai-page-note";
      note.setAttribute("data-ai-page-note", "");
      note.setAttribute("role", "status");
      note.setAttribute("aria-live", "polite");
      doc.body.append(note);
    }
    const words = doc.createElement("span");
    words.textContent = text;
    note.replaceChildren(
      words,
      ...buttons.map(({ label, onClick, primary }) => {
        const b = doc.createElement("button");
        b.type = "button";
        b.textContent = label;
        if (primary) b.className = "primary";
        b.addEventListener("click", onClick);
        return b;
      }),
    );
    note.hidden = false;
    noteTimer = setTimeout(hideNote, NOTE_MS);
  }
  function hideNote() {
    clearTimeout(noteTimer);
    if (note) note.hidden = true;
  }

  function flash(el) {
    el.classList.add("ai-touched");
    setTimeout(() => el.classList.remove("ai-touched"), 1600);
  }

  const state = {
    /** True while the AI's action runs: app.js's confirmDiscard refuses then, and says why in `blocked`. */
    acting: false,
    /** What confirmDiscard refused to throw away during the AI's action. */
    blocked: null,
    listControls,
    /**
     * Does one thing the AI asked. Resolves with { status, note?, control? }: done, refused or not_found. Never rejects.
     * @param {{ control: string, action: string, text?: string, ai?: string }} ask
     */
    async act({ control, action, text } = {}) {
      if (!ACTIONS.includes(action)) return { status: "refused", note: `action is one of ${ACTIONS.join(", ")}.` };
      const el = find(control);
      if (!el) return { status: "not_found", note: "That control isn't on the screen now. List the controls again: the page may have changed." };
      const about = describe(el);
      const seen = { id: about.id, kind: about.kind, label: about.label };
      if (about.disabled && action !== "scroll") return { status: "refused", control: seen, note: "That control is turned off right now." };
      if (action === "type" && about.kind !== "field") return { status: "refused", control: seen, note: "Only a field can be typed in." };
      if (action === "type" && about.private) return { status: "refused", control: seen, note: "Author Tools doesn't let an AI see or type in this field." };
      if (action === "type" && (typeof text !== "string" || text.length > MAX_TEXT)) return { status: "refused", control: seen, note: `text is what to type, up to ${MAX_TEXT} characters.` };
      if (action === "choose" && about.kind !== "choice" && about.kind !== "radio") return { status: "refused", control: seen, note: "Only a list or a radio button can be chosen." };
      if ((action === "check" || action === "uncheck") && about.kind !== "checkbox") return { status: "refused", control: seen, note: "Only a checkbox can be ticked." };
      if (action === "click" && about.kind === "file") return { status: "refused", control: seen, note: "Choosing a file from the author's computer is theirs to do." };
      const ai = aiName() || "Your AI";
      return perform(el, action, text, about, ai);
    },
  };

  function perform(el, action, text, about, ai) {
    const seen = { id: about.id, kind: about.kind, label: about.label };
    const before = route();
    state.acting = true;
    state.blocked = null;
    answerConfirms();
    try {
      el.scrollIntoView?.({ block: "center", behavior: "smooth" });
      if (action === "click" || (action === "choose" && about.kind === "radio")) {
        el.focus?.({ preventScroll: true });
        el.click();
      } else if (action === "check" || action === "uncheck") {
        const want = action === "check";
        const now = el.tagName.toLowerCase() === "input" ? el.checked : el.getAttribute("aria-checked") === "true";
        if (now !== want) el.click();
      } else if (action === "type") {
        el.focus?.({ preventScroll: true });
        if (el.isContentEditable) el.textContent = text;
        else el.value = text;
        el.dispatchEvent(new Event("input", { bubbles: true }));
        el.dispatchEvent(new Event("change", { bubbles: true }));
      } else if (action === "choose") {
        const wanted = squash(text).toLowerCase();
        const option = [...el.options].find((o) => squash(o.textContent).toLowerCase() === wanted || o.value === text);
        if (!option) return { status: "refused", control: seen, note: `"${text}" isn't one of its options.` };
        el.value = option.value;
        el.dispatchEvent(new Event("input", { bubbles: true }));
        el.dispatchEvent(new Event("change", { bubbles: true }));
      }
    } catch (err) {
      return { status: "refused", control: seen, note: `It didn't work: ${err.message}` };
    } finally {
      state.acting = false;
    }
    if (state.blocked) {
      const what = state.blocked;
      state.blocked = null;
      return { status: "refused", control: seen, note: `The author has unsaved changes (${what}), so Author Tools didn't leave them. Ask the author to save or discard them.` };
    }
    flash(el);
    const did =
      action === "type" ? `typed in “${about.label || "a field"}”` : action === "scroll" ? `showed you “${about.label}”` : action === "choose" ? `chose “${text}” in “${about.label}”` : action === "click" ? `pressed “${about.label}”` : `${action === "check" ? "ticked" : "unticked"} “${about.label}”`;
    log(did.replace(/[“”]/g, '"').replace(/^./, (c) => c.toUpperCase()));
    // Back appears once the screen has moved: a click's work may finish a moment later.
    setTimeout(() => {
      const after = route();
      const moved = before && after && JSON.stringify(before) !== JSON.stringify(after);
      showNote(`${ai} ${did}.`, moved && goBack ? [{ label: "Back", onClick: () => (hideNote(), goBack(before)) }] : []);
    }, 150);
    return { status: "done", control: seen };
  }

  return state;
}

/**
 * The action an ask names, or null when it isn't one.
 * @returns {{ jobId: string, control: string, action: string, text?: string } | null}
 */
export function readAction(body) {
  if (!body || typeof body !== "object") return null;
  const { jobId, control, action, text } = body;
  if (typeof jobId !== "string" || !/^[A-Za-z0-9-]{1,64}$/.test(jobId)) return null;
  if (typeof control !== "string" || !CONTROL_ID.test(control) || !ACTIONS.includes(action)) return null;
  return { jobId, control, action, ...(typeof text === "string" ? { text: text.slice(0, MAX_TEXT + 1) } : {}) };
}
