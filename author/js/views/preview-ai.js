// Watching the author's AI work, on Author Tools' side (the book page's side is preview-host/public/book-ai.js).
//
// The AI is connected to the author's cloud and tells this page, over a channel (js/ai-presence.js), which paragraph
// it's thinking about and what it saved. Here that becomes: the paragraph glowing in the preview with a note, the
// AI's new writing typed out where it went, and a card beside the preview that says what the AI is doing and lists
// what it changed, each with Undo. An AI that doesn't send those still shows up: the preview's check for new writing
// finds its saves, and what changed is worked out from the chapter's words.
//
// Nothing here changes the book. Undo saves an edit of the author's own, like any other.

import { bus, changesBetween, findPassage } from "../ai-presence.js";

const $ = (id) => document.getElementById(id);
const FOCUS_MS = 90_000; // a highlight nobody cleared goes after this
const LIST_MAX = 12;

/**
 * @param {{
 *   frame: () => HTMLIFrameElement,
 *   previewOrigin: string,
 *   built: () => ({ repo: string, branch: string, texts: Record<string, string> } | null),
 *   name: () => string,
 *   refresh: () => Promise<void>,
 *   revert: (change: { path: string, before: string, after: string }) => Promise<boolean>,
 *   log: (text: string, kind?: string) => void,
 * }} app
 */
export function createPreviewAi(app) {
  const s = {
    focus: null, // { path, key, note, text, found }
    changes: [], // { id, path, key, kind, text, before, at, undone, shown }
    pending: null, // blocks to type out when the page that has them has loaded: [{ key, kind }]
    typing: false, // the author is typing in the preview
    deferred: false, // new writing is waiting for the author to stop typing
    connection: "unknown", // "ready" | "connect" | "allow" | "install" | "unknown"
    opened: false, // the connect steps have been opened for the author once
    lastActive: 0,
    focusTimer: 0,
    editTimer: 0,
  };

  // ----- The book page -------------------------------------------------------------------------------

  function bookWindow() {
    try {
      return app.frame().contentWindow?.frames[0] || null;
    } catch {
      return null;
    }
  }

  const tell = (message) => bookWindow()?.postMessage({ ...message, name: app.name() }, app.previewOrigin);

  function sendPending() {
    if (s.focus?.key) tell({ type: "ab-ai-focus", key: s.focus.key, note: s.focus.note || "" });
    if (s.pending?.length) {
      tell({ type: "ab-ai-written", blocks: s.pending, scroll: !s.typing });
      s.pending = null;
    }
  }

  window.addEventListener("message", (event) => {
    if (event.origin !== app.previewOrigin) return;
    const book = bookWindow();
    if (!book || event.source !== book) return;
    const data = event.data || {};
    if (data.type === "ab-hello") sendPending();
    else if (data.type === "ab-typing") {
      s.typing = Boolean(data.on);
      // New writing waited for the author to stop typing: it's shown now.
      if (!s.typing && s.deferred) {
        s.deferred = false;
        app.refresh().catch((err) => app.log(`Couldn't show the new writing: ${err.message}`, "err"));
      }
    } else if (data.type === "ab-ai-focused" && s.focus && s.focus.key === data.key) {
      s.focus.found = Boolean(data.found);
      render();
    } else if (data.type === "ab-ai-written-shown" && Array.isArray(data.keys)) {
      for (const change of s.changes) if (data.keys.includes(change.key)) change.shown = true;
      render();
    }
  });

  // ----- What the AI announces -----------------------------------------------------------------------

  const here = (d) => {
    const built = app.built();
    return built && built.repo === d.repo && built.branch === d.branch ? built : null;
  };

  function clearFocus() {
    clearTimeout(s.focusTimer);
    s.focus = null;
    tell({ type: "ab-ai-focus", done: true });
    render();
  }

  bus.addEventListener("focus", (event) => {
    const d = event.detail;
    const built = here(d);
    if (!built) return;
    s.lastActive = Date.now();
    if (d.done) return clearFocus();
    const chapter = built.texts[d.path];
    const id = d.text && typeof chapter === "string" ? findPassage(chapter, d.text) : null;
    s.focus = { path: d.path, key: id ? `${d.path}:${id}` : null, note: d.note || "", text: d.text || "", found: null };
    tell({ type: "ab-ai-focus", key: s.focus.key, note: s.focus.note, scroll: true });
    clearTimeout(s.focusTimer);
    s.focusTimer = setTimeout(clearFocus, FOCUS_MS);
    render();
  });

  bus.addEventListener("edited", (event) => {
    if (!here(event.detail)) return;
    s.lastActive = Date.now();
    // A few saves in a row are one refresh.
    clearTimeout(s.editTimer);
    s.editTimer = setTimeout(() => {
      app.refresh().catch((err) => app.log(`Couldn't show your AI's changes: ${err.message}`, "err"));
    }, 1200);
    render();
  });

  // ----- The panel -----------------------------------------------------------------------------------

  const chapterName = (path) => path.replace(/^chapters\//, "").replace(/\.md$/, "").replace(/^\d+[-_]?/, "").replace(/[-_]+/g, " ") || path;
  const words = (text, n = 8) => {
    const t = String(text || "").replace(/^[#>\s*_-]+/, "").replace(/\s+/g, " ").trim();
    const parts = t.split(" ");
    return parts.length > n ? `${parts.slice(0, n).join(" ")}…` : t;
  };
  const ago = (at) => {
    const secs = Math.max(0, Math.round((Date.now() - at) / 1000));
    return secs < 10 ? "just now" : secs < 60 ? `${secs} seconds ago` : `${Math.round(secs / 60)} min ago`;
  };

  function render() {
    const card = $("watch-card");
    const name = app.name();
    const show = s.connection !== "unknown" || s.changes.length || s.focus;
    card.hidden = !show;
    if (!show) return;
    $("watch-title").textContent = name;
    $("watch-avatar").textContent = name.charAt(0).toUpperCase();
    const active = s.connection === "ready" && Date.now() - s.lastActive < 120_000;
    card.classList.toggle("active", active);
    $("watch-sub").textContent =
      s.connection === "ready" ? "Connected through your cloud" : s.connection === "unknown" ? "" : "Not connected to this page yet";
    $("watch-connect").querySelector("summary").textContent =
      s.connection === "connect" ? "Connect your cloud so your AI can show its work here" : "Connect your AI so you can watch it work here";

    // Connecting: when the AI can't reach this page yet, the steps to do it.
    const needsSteps = s.connection === "connect" || s.connection === "allow" || s.connection === "install";
    $("watch-connect").hidden = !needsSteps;
    // The first time there's something to do, the steps are open; after that it's the author's to open or close.
    if (needsSteps && !s.opened) {
      s.opened = true;
      $("watch-connect").open = true;
    }
    $("watch-connect-form").hidden = s.connection !== "connect";
    $("watch-connect-allow").hidden = s.connection !== "allow";
    $("watch-connect-install").hidden = s.connection !== "install";

    const now = $("watch-now");
    now.hidden = !s.focus;
    if (s.focus) {
      const what = s.focus.text ? `${chapterName(s.focus.path)}: “${words(s.focus.text)}”` : chapterName(s.focus.path);
      $("watch-now-text").replaceChildren(
        Object.assign(document.createElement("b"), { textContent: "Thinking about " }),
        document.createTextNode(what + (s.focus.note ? ` · ${s.focus.note}` : "")),
        ...(s.focus.key && s.focus.found === false ? [Object.assign(document.createElement("span"), { className: "hint", textContent: " (on another page)" })] : []),
      );
    }

    const list = $("watch-changes");
    list.hidden = !s.changes.length;
    list.replaceChildren(
      ...s.changes.slice(0, LIST_MAX).map((change) => {
        const li = document.createElement("li");
        const what = change.kind === "added" ? "Added a paragraph" : "Rewrote a paragraph";
        const text = document.createElement("span");
        text.textContent = `${what} in ${chapterName(change.path)}: “${words(change.text, 6)}” · ${ago(change.at)}`;
        li.append(text);
        if (change.kind === "changed" && !change.undone) {
          const undo = document.createElement("button");
          undo.type = "button";
          undo.className = "link-button";
          undo.textContent = "Undo";
          undo.addEventListener("click", () => revert(change, undo));
          li.append(" ", undo);
        } else if (change.undone) li.append(" · undone");
        return li;
      }),
    );
    $("watch-clear").hidden = !s.changes.some((c) => c.shown && !c.dismissed);
  }

  async function revert(change, button) {
    button.disabled = true;
    try {
      if (await app.revert({ path: change.path, before: change.before, after: change.text })) change.undone = true;
    } catch (err) {
      app.log(`Couldn't undo your AI's change: ${err.message}`, "err");
    }
    render();
  }

  $("watch-clear").addEventListener("click", () => {
    s.changes.forEach((c) => (c.dismissed = true));
    tell({ type: "ab-ai-clear" });
    render();
  });
  setInterval(() => $("watch-card").hidden || render(), 20_000);

  // ----- From the preview ----------------------------------------------------------------------------

  return {
    /** The author is typing in the preview, or saves are going out: new writing waits. */
    get typing() {
      return s.typing;
    },
    /** New writing has come but the author is typing: it's shown when they stop. */
    defer() {
      s.deferred = true;
    },
    /**
     * A build showed new writing that wasn't the author's: what changed in it is typed out on the page, and listed.
     * @param {Record<string, string>} before - the chapters' markdown the preview showed until now
     * @param {Record<string, string>} after - what it shows now
     */
    wrote(before, after) {
      const found = changesBetween(before, after);
      if (!found.length) return;
      s.lastActive = Date.now();
      const at = Date.now();
      const blocks = [];
      for (const { path, changes } of found) {
        for (const c of changes) {
          const key = `${path}:${c.id}`;
          blocks.push({ key, kind: c.kind });
          s.changes.unshift({ ...c, path, key, at, undone: false, shown: false, dismissed: false });
        }
      }
      s.changes = s.changes.slice(0, 50);
      s.pending = blocks;
      // Where the highlighted passage is now: blocks may have moved.
      if (s.focus?.text && typeof after[s.focus.path] === "string") {
        const id = findPassage(after[s.focus.path], s.focus.text);
        s.focus.key = id ? `${s.focus.path}:${id}` : null;
      }
      render();
    },
    /**
     * How the AI reaches this page: "ready"; "connect" (the page isn't connected to a cloud); "allow" (connected, but the
     * author hasn't allowed channels); "install" (allowed, but the package isn't in the cloud); or "unknown".
     */
    setConnection(state) {
      s.connection = state;
      render();
    },
    /** Another book is opening. */
    clear() {
      clearTimeout(s.focusTimer);
      clearTimeout(s.editTimer);
      s.focus = null;
      s.changes = [];
      s.pending = null;
      s.deferred = false;
      render();
    },
  };
}
