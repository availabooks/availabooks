// Watching the author's AI work, on Author Tools' side (the book page's side is preview-host/public/book-ai.js).
//
// The AI is connected to the author's cloud and tells this page, over a channel (js/ai-presence.js), which paragraph
// it's thinking about and what it saved. Here that becomes: the paragraph glowing in the preview with a note, the
// AI's new writing typed out where it went, and a card beside the preview that says what the AI is doing and lists
// what it changed, each with Undo. An AI that doesn't send those still shows up: the preview's check for new writing
// finds its saves, and what changed is worked out from the chapter's words.
//
// Nothing here changes the book. Undo saves an edit of the author's own, like any other.

import { bus, changesBetween, chapterAt, connectPrompt, findPassage, pageFor } from "../ai-presence.js";
import { previewMadeAt } from "../preview/host.js";

const $ = (id) => document.getElementById(id);
const FOCUS_MS = 90_000; // a highlight nobody cleared goes after this
const LIST_MAX = 12;

/**
 * @param {{
 *   frame: () => HTMLIFrameElement,
 *   previewOrigin: string,
 *   built: () => ({ repo: string, branch: string, texts: Record<string, string> } | null),
 *   refresh: () => Promise<void>,
 *   showBranch: (branch: string) => void,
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
    building: false, // a preview is being built, with the AI's changes: the card says so
    incoming: false, // the AI saved, and the build for it hasn't started
    deferred: false, // new writing is waiting for the author to stop typing
    connection: "unknown", // "ready" | "connect" | "allow" | "install" | "unknown"
    opened: false, // the connect steps have been opened for the author once
    lastActive: 0,
    focusTimer: 0,
    heardAt: 0, // when the AI last announced anything (a focus or a save)
    connectOpenedAt: 0, // when the connect window was opened, to tell an answer to its prompt from older news
    aiName: "", // what the AI called itself in its last announcement; "Your AI" until it says
    page: "", // the book page the author is on: /p/<preview>/<version>/<file>
    elsewhere: null, // { repo, branch, path, note, saved }: what the AI is on, when it isn't the book and branch shown
    waiting: null, // a focus that came while the preview was still being built
    previewId: null, // the preview showing now (/p/<id>/…): pages of an older one, still loading as it's replaced, are ignored
    editTimer: 0,
    asks: new Map(), // what the AI's current_view is waiting on from the book page: ask -> resolve
  };

  // ----- The book page -------------------------------------------------------------------------------

  function bookWindow() {
    try {
      return app.frame().contentWindow?.frames[0] || null;
    } catch {
      return null;
    }
  }

  const aiName = () => s.aiName || "Your AI";
  const tell = (message) => bookWindow()?.postMessage({ ...message, name: aiName() }, app.previewOrigin);

  function sendPending() {
    if (s.focus?.key) tell({ type: "ab-ai-focus", key: s.focus.key, note: s.focus.note || "", scroll: !s.focus.found });
    else if (s.focus && !s.focus.went) goToChapter();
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
    // A page of a preview that a newer build replaced, still saying things as it goes: not the one showing. (A new
    // preview's first page can say hello before its build reports it's done, so the newest preview seen is the one.)
    const from = /^\/p\/([^/]+)\//.exec(String(data.page || ""))?.[1];
    if (from) {
      if (s.previewId && previewMadeAt(from) < previewMadeAt(s.previewId)) return;
      // A newer preview: the jump to the AI's chapter is tried again on it (one sent to the old one went nowhere).
      if (from !== s.previewId && s.focus) {
        s.focus.went = false;
        s.focus.goingTo = null;
      }
      s.previewId = from;
    }
    if (data.type === "ab-hello") {
      s.page = String(data.page || "");
      if (s.focus?.goingTo && s.page.endsWith(`/${s.focus.goingTo}`)) s.focus.went = true;
      sendPending();
    }
    else if (data.type === "ab-typing") {
      s.typing = Boolean(data.on);
      // New writing waited for the author to stop typing: it's shown now.
      if (!s.typing && s.deferred) {
        s.deferred = false;
        app.refresh().catch((err) => app.log(`Couldn't show the new writing: ${err.message}`, "err"));
      }
    } else if (data.type === "ab-ai-focused" && s.focus && s.focus.key === data.key) {
      s.focus.found = Boolean(data.found);
      if (!s.focus.found && !s.focus.went) goToChapter();
      render();
    } else if (data.type === "ab-view-is" && s.asks.has(data.ask)) {
      s.asks.get(data.ask)(data);
      s.asks.delete(data.ask);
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

  /** Opens the page of the chapter the AI is on, unless the author is typing or is on it already. */
  function goToChapter() {
    const built = app.built();
    if (!s.focus || !built || s.typing) return;
    const here = s.page.replace(/^\/p\/[^/]+\//, ""); // the page the author is on, as the preview has it
    const page = pageFor(built.texts, s.focus.path, here);
    if (!page) {
      s.focus.went = true;
      console.info(`Your AI is on ${s.focus.path}, which no version of the book lists, so the preview stays where it is.`);
      return;
    }
    if (page === here) {
      s.focus.went = true;
      return;
    }
    // Done once a page of that chapter says hello: a jump sent to a page that a new build was replacing is sent again
    // to the page that replaced it. After that, the author can read elsewhere without being pulled back.
    s.focus.goingTo = page;
    tell({ type: "ab-ai-go", page });
  }

  /** Shows a focus; `now` when the page showing is the one to act on (not one about to be replaced by a new build). */
  function showFocus(d, { now = true } = {}) {
    const built = app.built();
    const chapter = built.texts[d.path];
    const id = d.text && typeof chapter === "string" ? findPassage(chapter, d.text) : null;
    s.focus = { path: d.path, key: id ? `${d.path}:${id}` : null, note: d.note || "", text: d.text || "", found: null, went: false };
    if (!now) return; // the next page to say hello gets it (sendPending)
    if (s.focus.key) tell({ type: "ab-ai-focus", key: s.focus.key, note: s.focus.note, scroll: true });
    else goToChapter(); // the paragraph isn't in what the preview shows (yet): the chapter, at least
    clearTimeout(s.focusTimer);
    s.focusTimer = setTimeout(clearFocus, FOCUS_MS);
  }

  bus.addEventListener("focus", (event) => {
    const d = event.detail;
    s.lastActive = Date.now();
    if (d.ai) s.aiName = d.ai;
    s.heardAt = Date.now();
    const built = app.built();
    console.info(`Your AI ${d.done ? "is done with" : "is on"} ${d.repo} ${d.branch} ${d.path}${d.note ? ` (${d.note})` : ""}.`);
    if (d.done) {
      if (s.elsewhere && !s.elsewhere.saved) s.elsewhere = null;
      s.waiting = null;
      return clearFocus();
    }
    if (!built) {
      // The preview is still being built: shown once it is.
      s.waiting = d;
    } else if (built.repo !== d.repo || built.branch !== d.branch) {
      s.elsewhere = { repo: d.repo, branch: d.branch, path: d.path, note: d.note || "", text: d.text || "", saved: false };
      clearFocus();
    } else {
      s.elsewhere = null;
      showFocus(d);
    }
    render();
  });

  bus.addEventListener("edited", (event) => {
    const d = event.detail;
    s.lastActive = Date.now();
    if (d.ai) s.aiName = d.ai;
    s.heardAt = Date.now();
    console.info(`Your AI saved ${d.path} on ${d.repo} ${d.branch}.`);
    if (!here(d)) {
      // Saved to another branch (or book) than the one shown: the card says so, with a way to see it.
      s.elsewhere = { repo: d.repo, branch: d.branch, path: d.path, note: "", text: "", saved: true };
      return render();
    }
    // A few saves in a row are one refresh.
    clearTimeout(s.editTimer);
    s.incoming = true;
    s.editTimer = setTimeout(() => {
      app
        .refresh()
        .catch((err) => app.log(`Couldn't show your AI's changes: ${err.message}`, "err"))
        .finally(() => {
          s.incoming = false;
          render();
        });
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
    const name = aiName();
    const show = s.connection !== "unknown" || s.changes.length || s.focus || s.building || s.incoming;
    card.hidden = !show;
    if (!show) return;
    $("watch-title").textContent = name;
    $("watch-avatar").textContent = s.aiName ? s.aiName.charAt(0).toUpperCase() : "AI";
    const active = s.connection === "ready" && Date.now() - s.lastActive < 120_000;
    card.classList.toggle("active", active);
    $("watch-sub").textContent =
      s.connection === "ready" ? (s.heardAt ? "Connected" : "Waiting for your AI") : s.connection === "unknown" ? "" : "Not connected";
    // Connecting: a button opens the steps and the prompt; once the AI has been heard it's a quiet link instead.
    const heard = s.heardAt > 0;
    const open = $("watch-connect-open");
    open.hidden = s.connection === "unknown";
    open.className = heard ? "link-button" : "primary";
    open.textContent = heard ? "Connection steps" : "Connect your AI";
    // In the window: what this page still needs before its AI can reach it.
    const needsSteps = s.connection === "connect" || s.connection === "allow" || s.connection === "install";
    $("watch-connect-page").hidden = !needsSteps;
    $("watch-connect-form").hidden = s.connection !== "connect";
    $("watch-connect-allow").hidden = s.connection !== "allow";
    $("watch-connect-install").hidden = s.connection !== "install";
    const answered = s.heardAt >= s.connectOpenedAt && s.connectOpenedAt > 0;
    $("aic-status").classList.toggle("active", answered);
    $("aic-status-text").textContent = answered
      ? `${s.aiName || "Your AI"} is connected.`
      : needsSteps
        ? "Finish step 1 first."
        : "Waiting for your AI…";

    const now = $("watch-now");
    const working = s.building || s.incoming;
    now.hidden = !s.focus && !working;
    if (working) {
      // What the AI's changes are doing now. It comes before what the AI is thinking about: the preview is on its way.
      $("watch-now-text").replaceChildren(
        Object.assign(document.createElement("b"), { textContent: "Building the preview" }),
      );
    } else if (s.focus) {
      const what = s.focus.text ? `${chapterName(s.focus.path)}: “${words(s.focus.text)}”` : chapterName(s.focus.path);
      $("watch-now-text").replaceChildren(
        Object.assign(document.createElement("b"), { textContent: "Thinking about " }),
        document.createTextNode(what + (s.focus.note ? ` · ${s.focus.note}` : "")),
        ...(s.focus.key && s.focus.found === false ? [Object.assign(document.createElement("span"), { className: "hint", textContent: " (on another page)" })] : []),
      );
    }

    const away = $("watch-elsewhere");
    away.hidden = !s.elsewhere;
    if (s.elsewhere) {
      const e = s.elsewhere;
      const built = app.built();
      const sameBook = built && built.repo === e.repo;
      $("watch-elsewhere-text").textContent =
        `${name} ${e.saved ? "saved to" : "is on"} ${sameBook ? e.branch : `${e.repo} (${e.branch})`}${e.note ? `: ${e.note}` : ""}.`;
      $("watch-elsewhere-show").hidden = !sameBook;
      $("watch-elsewhere-show").textContent = `Show ${e.branch}`;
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

  /** Opens the connect window: the prompt names the book, the draft shown and the chapter in view. */
  function openConnect() {
    const built = app.built();
    const repo = built?.repo || app.repo();
    const branch = built?.branch || app.branch();
    const chapter = built ? chapterAt(built.texts, s.page.replace(/^\/p\/[^/]+\//, "")) : null;
    $("aic-prompt").value = connectPrompt({ repo, branch, chapter });
    $("aic-copied").textContent = "";
    s.connectOpenedAt = Date.now();
    render();
    $("ai-connect").showModal();
  }
  $("watch-connect-open").addEventListener("click", openConnect);
  $("aic-close").addEventListener("click", () => $("ai-connect").close());
  $("aic-copy").addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText($("aic-prompt").value);
      $("aic-copied").textContent = "Copied. Paste it into your AI.";
    } catch (err) {
      app.log(`Couldn't copy to the clipboard: ${err.message}`, "err");
      $("aic-copied").textContent = "Your browser didn't let this page copy. Select the words and copy them yourself.";
    }
  });

  $("watch-elsewhere-show").addEventListener("click", () => {
    const e = s.elsewhere;
    if (!e) return;
    s.elsewhere = null;
    // Its highlight shows once that draft's preview is built.
    if (!e.saved) s.waiting = { repo: e.repo, branch: e.branch, path: e.path, note: e.note, text: e.text };
    render();
    app.showBranch(e.branch);
  });

  $("watch-clear").addEventListener("click", () => {
    s.changes.forEach((c) => (c.dismissed = true));
    tell({ type: "ab-ai-clear" });
    render();
  });
  setInterval(() => $("watch-card").hidden || render(), 20_000);

  // ----- From the preview ----------------------------------------------------------------------------

  /** The page the book page answered from, as the preview has it ("full/2.html"), with the chapter it is, if it is one. */
  function chapterOn(page) {
    const built = app.built();
    if (!built || !page) return null;
    const found = chapterAt(built.texts, page);
    return found && pageFor(built.texts, found.path, page) === page ? { path: found.path, title: found.title } : null;
  }

  return {
    /**
     * What the author sees in the book page, for the AI's current_view: the page and chapter, the paragraphs on screen
     * and the words selected. { loaded: false } when no page is showing or it doesn't answer.
     */
    async view() {
      const book = bookWindow();
      if (!book) return { loaded: false };
      const ask = crypto.randomUUID();
      const answer = await new Promise((resolve) => {
        s.asks.set(ask, resolve);
        book.postMessage({ type: "ab-view", ask }, app.previewOrigin);
        setTimeout(() => {
          if (s.asks.delete(ask)) resolve(null);
        }, 1500);
      });
      if (!answer) return { loaded: false };
      const page = String(answer.page || "").replace(/^\/p\/[^/]+\//, "");
      const passage = (p) =>
        p && typeof p.text === "string" ? { text: p.text, ...(typeof p.path === "string" ? { path: p.path, block: String(p.block || "") } : {}) } : null;
      const chapter = chapterOn(page);
      return {
        page,
        ...(chapter ? { chapter } : {}),
        visible: (Array.isArray(answer.visible) ? answer.visible : []).map(passage).filter(Boolean).slice(0, 20),
        ...(passage(answer.selection) ? { selection: passage(answer.selection) } : {}),
      };
    },
    /** A preview is being built with the AI's changes (on), or isn't any more (off). */
    building(on) {
      s.building = on;
      if (on) s.incoming = false;
      render();
    },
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
     * A preview was built and is showing, as `previewId`: a highlight that came meanwhile, for this book and draft, shows
     * now.
     */
    ready(previewId) {
      if (previewId && !(previewMadeAt(previewId) < previewMadeAt(s.previewId))) s.previewId = previewId;
      const d = s.waiting;
      const built = app.built();
      if (!d || !built || built.repo !== d.repo || built.branch !== d.branch) return;
      s.waiting = null;
      showFocus(d);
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
      s.elsewhere = null;
      s.waiting = null;
      s.aiName = "";
      render();
    },
  };
}
