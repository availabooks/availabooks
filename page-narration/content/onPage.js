// The on-page narration tools, on a staged book (https://<owner>.github.io/<repo>/).
//
// On a chapter page: each narrated block (every [data-audio-id], as the build
// tags them) gets a mark for whether its clip exists; hovering one shows a
// small toolbar to play its clip or make it with VoiceWave; and a bar above
// the chapter's heading counts the chapter's clips, with buttons to make the
// missing ones. On the table of contents: the same bar for the whole book,
// and each chapter's counts beside it.
//
// The work itself is the worker's (background/worker.js): it makes each clip
// with VoiceWave and hands it to Author Tools to commit. This script only asks
// (PAGE_HELLO, PAGE_GENERATE, PAUSE, RESUME, CLEAR_QUEUE, OPEN_MANAGER,
// OPEN_VOICEWAVE, LIST_VOICES) and draws the job (background/state.js), read
// from storage, again whenever it changes. Counting is content/summary.js.

(() => {
  if (window.__availaNarrationPage) return;
  window.__availaNarrationPage = true;

  const summary = globalThis.availaNarrationSummary;
  const isChapter = Boolean(document.getElementById("audio-manifest"));
  const tocEl = document.querySelector(".book-toc");
  if (!summary || (!isChapter && !tocEl)) return;

  const JOB_KEY = "pageNarrationJob";
  const PROGRESS_KEY = "pageNarrationLoadProgress";
  const HIDE_KEY = "availaNarrationHideMarks"; // { [siteBase]: true }
  const HELLO_EVERY_MS = 30000;
  const MARK = "data-availa-narration";

  const STATE_LABELS = {
    has: "Has audio",
    missing: "No audio yet",
    working: "Being made…",
    queued: "Queued",
    failed: "Failed",
  };

  let job = null;
  let hello = null; // the last PAGE_HELLO answer
  let progress = "";
  let hiddenFor = {};
  let notice = ""; // a request's error, until the next request
  let broken = false; // the extension was reloaded or removed since this page opened

  // ---------------------------------------------------------------------------
  // Talking to the worker
  // ---------------------------------------------------------------------------

  async function send(message) {
    try {
      return await chrome.runtime.sendMessage(message);
    } catch {
      broken = true;
      render();
      return null;
    }
  }

  /**
   * @param {boolean} [refresh] - Ask Author Tools again now which clips exist.
   * @param {boolean} [load] - Load this book if another (not running) is loaded.
   */
  async function sayHello(refresh = false, load = true) {
    const answer = await send({ type: "PAGE_HELLO", url: location.href, refresh, load });
    if (answer) hello = answer;
    render();
  }

  async function ask(message) {
    notice = "";
    const answer = await send(message);
    if (answer && !answer.ok) notice = answer.error || "That didn't work.";
    render();
  }

  // ---------------------------------------------------------------------------
  // Which chapter, which item
  // ---------------------------------------------------------------------------

  const plainHref = (href) => String(href || "").replace(/[?#].*$/, "").replace(/^\.\//, "").replace(/\.html$/, "");

  function ready() {
    return Boolean(job?.siteBase && location.href.startsWith(`${job.siteBase}/`) && hello?.ok && hello.state === "ready");
  }

  function chapterForHref(href) {
    const wanted = plainHref(href);
    return job.chapters.find((chapter) => plainHref(chapter.href) === wanted) || null;
  }

  /** The job's chapter for this page: by address, else by the first clip on it. */
  function currentChapter() {
    if (!isChapter) return null;
    const folder = new URL(`${job.siteBase}/`).pathname;
    const byHref = location.pathname.startsWith(folder) ? chapterForHref(location.pathname.slice(folder.length)) : null;
    if (byHref) return byHref;
    const first = document.querySelector("[data-audio-id]")?.getAttribute("data-audio-id");
    return job.chapters.find((chapter) => chapter.items.some((item) => item.id === first)) || null;
  }

  /** id → item, this chapter's first (the same id can be in another chapter). */
  function itemsById() {
    const map = new Map();
    const chapter = currentChapter();
    for (const item of chapter?.items || []) if (!map.has(item.id)) map.set(item.id, item);
    for (const other of job.chapters) for (const item of other.items) if (!map.has(item.id)) map.set(item.id, item);
    return map;
  }

  const marksHidden = () => Boolean(job?.siteBase && hiddenFor[job.siteBase]);

  // ---------------------------------------------------------------------------
  // Little DOM helpers
  // ---------------------------------------------------------------------------

  /** h("button", { onclick }, "text", child) */
  function h(tag, props = {}, ...children) {
    const el = document.createElement(tag);
    for (const [key, value] of Object.entries(props)) {
      if (value == null || value === false) continue;
      if (key.startsWith("on")) el.addEventListener(key.slice(2), value);
      else if (key === "class") el.className = value;
      else el.setAttribute(key, value === true ? "" : value);
    }
    for (const child of children.flat()) if (child != null && child !== false) el.append(child);
    return el;
  }

  const UI_CSS = `
    :host { all: initial; }
    .bar, .row, .tools {
      font: 13px/1.4 system-ui, -apple-system, "Segoe UI", sans-serif; color: #1d2430;
    }
    .bar {
      display: block; margin: 0 0 1em; padding: 8px 12px; border: 1px solid #cfd6e0; border-radius: 8px;
      background: #f6f8fb;
    }
    .bar .head { display: flex; flex-wrap: wrap; gap: 6px 12px; align-items: baseline; }
    .bar .name { font-weight: 600; }
    .bar .line { margin-top: 4px; }
    .bar .buttons { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 6px; }
    .bar .note { margin-top: 4px; color: #5b6575; font-size: 12px; }
    .bar .error, .tools .error { color: #b42318; }
    button {
      font: inherit; font-size: 12px; padding: 2px 8px; border: 1px solid #b8c2d0; border-radius: 5px;
      background: #fff; color: #1d2430; cursor: pointer;
    }
    button:hover:not(:disabled) { background: #eef3fb; border-color: #2f7de1; }
    button:disabled { opacity: .5; cursor: default; }
    button.primary { background: #2f7de1; border-color: #2f7de1; color: #fff; }
    button.primary:hover:not(:disabled) { background: #2468c0; }
    .row { display: inline-flex; gap: 6px; align-items: baseline; margin-left: 10px; font-size: 12px; color: #5b6575; }
    .row button { font-size: 11px; padding: 0 6px; }
    .tools {
      display: flex; gap: 6px; align-items: center; padding: 3px 6px; border: 1px solid #cfd6e0; border-radius: 6px;
      background: #fff; box-shadow: 0 2px 8px rgba(0, 0, 0, .15); white-space: nowrap; font-size: 12px;
    }
    .tools .state { color: #5b6575; }
    .tools .error { max-width: 320px; overflow: hidden; text-overflow: ellipsis; }
    .bar .voices {
      margin-top: 6px; max-height: 220px; overflow: auto; padding: 6px 8px; border: 1px solid #dfe4ec; border-radius: 6px;
      background: #fff; font-size: 12px; columns: 2 260px;
    }
    .bar code { font: 12px ui-monospace, Consolas, monospace; user-select: all; }
    .dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; }
    .dot.has { background: #2e9e5b; } .dot.missing { background: #e0a100; } .dot.failed { background: #d64545; }
    .dot.working, .dot.queued { background: #2f7de1; }
  `;

  /** A shadow-rooted element, so the book's styles can't reach in (nor ours out). */
  function shadowHost(tag, className) {
    const host = document.createElement(tag);
    host.className = className;
    host.setAttribute("data-availa-narration-ui", "");
    const root = host.attachShadow({ mode: "open" });
    root.append(h("style", {}, UI_CSS));
    const body = h("span");
    root.append(body);
    return { host, body };
  }

  // ---------------------------------------------------------------------------
  // Marks on the text
  // ---------------------------------------------------------------------------

  const MARK_CSS = `
    [${MARK}] { --availa-mark: transparent; transition: box-shadow .2s, background-color .2s; }
    [${MARK}="has"] { --availa-mark: #2e9e5b; }
    [${MARK}="missing"] { --availa-mark: #e0a100; background-color: rgba(224, 161, 0, .07); }
    [${MARK}="working"] { --availa-mark: #2f7de1; background-color: rgba(47, 125, 225, .08); animation: availa-pulse 1.2s ease-in-out infinite; }
    [${MARK}="queued"] { --availa-mark: #8db6ec; }
    [${MARK}="failed"] { --availa-mark: #d64545; background-color: rgba(214, 69, 69, .07); }
    [${MARK}]:not(.audio-chunk) { box-shadow: -9px 0 0 -5px var(--availa-mark); }
    .audio-chunk[${MARK}] { box-shadow: inset 0 -2px 0 var(--availa-mark); -webkit-box-decoration-break: clone; box-decoration-break: clone; }
    [${MARK}][data-availa-narration-hover] { outline: 1px dashed rgba(47, 125, 225, .6); outline-offset: 2px; }
    @keyframes availa-pulse { 50% { background-color: rgba(47, 125, 225, .2); } }
    @media print { [${MARK}] { box-shadow: none !important; background-color: transparent !important; outline: none !important; } }
  `;

  document.head.append(h("style", { "data-availa-narration-ui": "" }, MARK_CSS));

  function renderMarks() {
    const show = ready() && job.clipsChecked && !marksHidden();
    const items = show ? itemsById() : null;
    for (const el of document.querySelectorAll("[data-audio-id]")) {
      const item = items?.get(el.getAttribute("data-audio-id"));
      if (item) el.setAttribute(MARK, summary.itemState(item, job));
      else el.removeAttribute(MARK);
    }
  }

  // ---------------------------------------------------------------------------
  // The bar: above the chapter's heading, or at the top of the contents
  // ---------------------------------------------------------------------------

  const bar = shadowHost("div", "availa-narration-bar");
  if (isChapter) {
    const heading = document.querySelector("h1");
    if (heading) heading.before(bar.host);
    else document.body.prepend(bar.host);
  } else {
    tocEl.prepend(bar.host);
  }

  /** The clip being made now, as "Chapter 3", or null. */
  function nowMaking() {
    const chapter = job.chapters.find((c) => c.items.some((item) => item.status === "generating" || item.status === "uploading"));
    return chapter ? chapter.label || chapter.title : null;
  }

  // VoiceWave's voices, listed on request so their ids can go in config.json:
  // null (hidden), { loading }, { voices }, or { error }.
  let voiceList = null;

  async function showVoices() {
    if (voiceList) {
      voiceList = null;
      return render();
    }
    voiceList = { loading: true };
    render();
    const answer = await send({ type: "LIST_VOICES" });
    voiceList = answer?.ok ? { voices: answer.voices } : { error: answer?.error || "Couldn't list VoiceWave's voices." };
    render();
  }

  /** "Voices: headings x, body y (config.json)" and how to set what's missing. */
  function voiceLines() {
    const narration = hello?.narration;
    if (!narration) return [];
    const { voices, sources } = narration;
    const describe = (role) => (voices[role] ? `${voices[role]}${sources[role] === "narration.json" ? " (from narration.json)" : ""}` : "none set");
    const lines = [h("div", { class: "note" }, `Voices: headings ${describe("heading")}; body ${describe("body")}.`)];
    if (!voices.heading || !voices.body || Object.values(sources).includes("narration.json")) {
      lines.push(h("div", { class: "note" }, 'Set them in config.json as "narration": { "voices": { "heading": "<voice id>", "body": "<voice id>" } }, then stage the book again.'));
    }
    if (voiceList?.loading) lines.push(h("div", { class: "note" }, "Asking VoiceWave for its voices…"));
    if (voiceList?.error) lines.push(h("div", { class: "line error" }, voiceList.error));
    if (voiceList?.voices) {
      lines.push(
        h("div", { class: "voices" },
          voiceList.voices.length === 0 ? "VoiceWave listed no voices (see the Options page's Voice list)." : null,
          voiceList.voices.map((voice) => h("div", {}, h("code", {}, voice.id), voice.name && voice.name !== voice.id ? ` ${voice.name}` : "")),
        ),
      );
    }
    return lines;
  }

  function renderBar() {
    const body = bar.body;
    body.replaceChildren();
    const lines = [];
    const buttons = [];
    let name = "Narration";

    const refresh = h("button", { onclick: () => sayHello(true), title: "Ask Author Tools again which clips exist" }, "Refresh");
    const openManager = h("button", { class: "primary", onclick: async () => { await ask({ type: "OPEN_MANAGER" }); setTimeout(() => sayHello(true), 4000); } }, "Open Author Tools");
    const openVoicewave = h("button", { onclick: async () => { await ask({ type: "OPEN_VOICEWAVE" }); setTimeout(() => sayHello(), 4000); } }, "Open VoiceWave");

    if (broken) {
      lines.push(h("div", { class: "line error" }, "Page Narration was reloaded. Reload this page to use it."));
    } else if (!hello) {
      lines.push(h("div", { class: "line" }, progress || "Checking which paragraphs have audio…"));
    } else if (!hello.ok) {
      lines.push(h("div", { class: "line error" }, hello.error || "Couldn't read this book."));
      buttons.push(refresh);
    } else if (hello.state === "other-book" && hello.running) {
      lines.push(h("div", { class: "line" }, `Page Narration is making clips for “${hello.bookTitle || "another book"}”. Pause that to work on this book.`));
      buttons.push(h("button", { onclick: async () => { await ask({ type: "PAUSE" }); sayHello(true); } }, "Pause it"));
    } else if (hello.state === "other-book") {
      lines.push(h("div", { class: "line" }, `Page Narration has “${hello.bookTitle || "another book"}” open.`));
      buttons.push(h("button", { class: "primary", onclick: () => { hello = null; render(); sayHello(true); } }, "Work on this book"));
    } else if (!job || !ready()) {
      lines.push(h("div", { class: "line" }, progress || "Loading this book…"));
    } else {
      const chapter = currentChapter();
      const counts = chapter ? summary.chapterCounts(chapter, job) : summary.bookCounts(job);
      const book = summary.bookCounts(job);
      name = chapter ? `Narration · ${chapter.label || chapter.title}` : `Narration · ${job.bookTitle || "this book"}`;
      const manager = hello.manager || {};
      if (!job.clipsChecked || !manager.open || !manager.signedIn) {
        const why = !manager.open ? "Author Tools isn't open." : !manager.signedIn ? "Author Tools isn't signed in." : "";
        lines.push(h("div", { class: "line" }, `${why} Open it, signed in, to see which paragraphs have audio and to make clips.`.trim()));
        buttons.push(openManager);
      }
      if (hello.voicewave === false) {
        lines.push(h("div", { class: "line" }, "VoiceWave isn't open. Clips are made through a VoiceWave tab you are logged in to."));
        buttons.push(openVoicewave);
      }
      if (job.clipsChecked) {
        lines.push(h("div", { class: "line" }, summary.countsText(counts)));
        if (chapter) lines.push(h("div", { class: "note" }, `Whole book: ${summary.countsText(book)}`));
        if (job.running) {
          const where = nowMaking();
          lines.push(h("div", { class: "line" }, `Making clips: ${book.working + book.queued} to go${where ? ` · now in ${where}` : ""}.`));
        } else if (book.queued) {
          lines.push(h("div", { class: "line" }, `Paused, with ${book.queued} clip(s) queued.`));
        }
        if (!job.running && job.error) lines.push(h("div", { class: "line error" }, job.error));
        if (chapter) {
          const ids = summary.missingIds(chapter.items, job);
          buttons.push(h("button", { class: "primary", disabled: ids.length === 0, onclick: () => ask({ type: "PAGE_GENERATE", ids }) }, `Generate missing in this chapter (${ids.length})`));
        }
        const bookIds = summary.missingIds(job.chapters.flatMap((c) => c.items), job);
        buttons.push(h("button", { class: chapter ? null : "primary", disabled: bookIds.length === 0, onclick: () => ask({ type: "PAGE_GENERATE", ids: bookIds }) }, `Generate missing in the whole book (${bookIds.length})`));
        if (job.running) buttons.push(h("button", { onclick: () => ask({ type: "PAUSE" }) }, "Pause"));
        if (!job.running && book.queued) buttons.push(h("button", { onclick: () => ask({ type: "RESUME" }) }, "Resume"));
        if (book.queued) buttons.push(h("button", { onclick: () => ask({ type: "CLEAR_QUEUE" }), title: "Forget the clips queued but not made yet" }, "Clear queue"));
        if (isChapter) {
          buttons.push(h("button", { onclick: toggleMarks }, marksHidden() ? "Show marks" : "Hide marks"));
        }
        if (job.chapters.some((c) => c.items.some((item) => item.status === "done"))) {
          lines.push(h("div", { class: "note" }, "Clips made here are in Author Tools; the book's own player has them once the book is staged again."));
        }
      }
      lines.push(...voiceLines());
      buttons.push(h("button", { onclick: showVoices, title: "List VoiceWave's voices and their ids, for config.json" }, voiceList ? "Hide voices" : "VoiceWave voices"));
      buttons.push(refresh);
    }
    if (notice) lines.push(h("div", { class: "line error" }, notice));
    body.append(h("div", { class: "bar" }, h("div", { class: "head" }, h("span", { class: "name" }, name)), lines, buttons.length ? h("div", { class: "buttons" }, buttons) : null));
  }

  async function toggleMarks() {
    hiddenFor = { ...hiddenFor, [job.siteBase]: !marksHidden() };
    if (!hiddenFor[job.siteBase]) delete hiddenFor[job.siteBase];
    await chrome.storage.local.set({ [HIDE_KEY]: hiddenFor });
  }

  // ---------------------------------------------------------------------------
  // The table of contents: each chapter's counts
  // ---------------------------------------------------------------------------

  const rows = tocEl
    ? [...tocEl.querySelectorAll(".book-chapter")].map((row) => {
        const ui = shadowHost("span", "availa-narration-row");
        row.append(ui.host);
        return { href: row.querySelector("a")?.getAttribute("href"), ui };
      })
    : [];

  function renderRows() {
    for (const { href, ui } of rows) {
      ui.body.replaceChildren();
      if (!ready() || !job.clipsChecked) continue;
      const chapter = chapterForHref(href);
      if (!chapter) continue;
      const counts = summary.chapterCounts(chapter, job);
      const ids = summary.missingIds(chapter.items, job);
      const state = counts.working + counts.queued ? "working" : counts.failed ? "failed" : counts.missing ? "missing" : "has";
      ui.body.append(
        h("span", { class: "row" },
          h("span", { class: `dot ${state}` }),
          `${counts.has} / ${counts.total}${counts.missing ? ` · ${counts.missing} missing` : ""}${counts.working ? ` · ${counts.working} being made` : ""}${counts.queued ? ` · ${counts.queued} queued` : ""}${counts.failed ? ` · ${counts.failed} failed` : ""}`,
          ids.length ? h("button", { onclick: () => ask({ type: "PAGE_GENERATE", ids }), title: `Make this chapter's ${ids.length} missing clip(s)` }, "Generate missing") : null,
        ),
      );
    }
  }

  // ---------------------------------------------------------------------------
  // The hover toolbar
  // ---------------------------------------------------------------------------

  const tools = shadowHost("div", "availa-narration-tools");
  Object.assign(tools.host.style, { position: "absolute", zIndex: "2147483000", display: "none", top: "0", left: "0" });
  document.body.append(tools.host);
  let hovered = null;
  let hideTimer = null;
  let playing = null; // { id, audio }
  let toolsNote = "";

  function audioUrl(id, version) {
    const base = `https://raw.githubusercontent.com/${job.repository}/audio/${id}.mp3`;
    return version ? `${base}?v=${version}` : base;
  }

  function play(item) {
    if (playing) {
      playing.audio.pause();
      const same = playing.id === item.id;
      playing = null;
      if (same) return renderTools();
    }
    const audio = new Audio(audioUrl(item.id, item.audioVersion));
    playing = { id: item.id, audio };
    toolsNote = "";
    audio.addEventListener("ended", () => { playing = null; renderTools(); });
    audio.addEventListener("error", () => {
      playing = null;
      toolsNote = "Not on the audio branch yet: Author Tools commits new clips every few. Try again shortly.";
      renderTools();
    });
    audio.play().catch(() => {});
    renderTools();
  }

  function renderTools() {
    const body = tools.body;
    body.replaceChildren();
    if (!hovered || !ready() || !job.clipsChecked) {
      tools.host.style.display = "none";
      return;
    }
    const item = itemsById().get(hovered.getAttribute("data-audio-id"));
    if (!item) {
      tools.host.style.display = "none";
      return;
    }
    const state = summary.itemState(item, job);
    const has = state === "has" || item.hasExistingAudio;
    const busy = state === "working" || state === "queued";
    const isPlaying = playing?.id === item.id;
    body.append(
      h("div", { class: "tools" },
        h("span", { class: `dot ${state}` }),
        h("span", { class: "state" }, STATE_LABELS[state]),
        state === "failed" && item.error ? h("span", { class: "error", title: item.error }, item.error) : null,
        has ? h("button", { onclick: () => play(item), title: isPlaying ? "Stop" : "Play this clip" }, isPlaying ? "■ Stop" : "▶ Play") : null,
        item.text
          ? h("button", { class: has ? null : "primary", disabled: busy, onclick: () => ask({ type: "PAGE_GENERATE", ids: [item.id] }), title: has ? "Make this clip again with VoiceWave" : "Make this clip with VoiceWave" }, has ? "Regenerate" : "Generate")
          : h("span", { class: "state" }, "· no words to read"),
        toolsNote ? h("span", { class: "error", title: toolsNote }, toolsNote) : null,
      ),
    );
    tools.host.style.display = "block";
    const rect = hovered.getBoundingClientRect();
    const width = tools.host.offsetWidth;
    const left = Math.max(window.scrollX + 4, rect.right + window.scrollX - width);
    const top = Math.max(window.scrollY + 4, rect.top + window.scrollY - tools.host.offsetHeight - 4);
    tools.host.style.left = `${left}px`;
    tools.host.style.top = `${top}px`;
  }

  function hover(el) {
    clearTimeout(hideTimer);
    if (el === hovered) return;
    hovered?.removeAttribute("data-availa-narration-hover");
    hovered = el;
    toolsNote = "";
    hovered?.setAttribute("data-availa-narration-hover", "");
    renderTools();
  }

  function leaveSoon() {
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => hover(null), 400);
  }

  document.addEventListener("mouseover", (event) => {
    if (tools.host.contains(event.target) || event.target === tools.host) return;
    const el = event.target.closest?.(`[${MARK}]`);
    if (el) hover(el);
    else if (hovered) leaveSoon();
  });
  tools.host.addEventListener("mouseenter", () => clearTimeout(hideTimer));
  tools.host.addEventListener("mouseleave", leaveSoon);

  // ---------------------------------------------------------------------------
  // Drawing, and keeping up with the job
  // ---------------------------------------------------------------------------

  function render() {
    renderMarks();
    renderBar();
    renderRows();
    if (hovered && !hovered.hasAttribute(MARK)) hover(null);
    else renderTools();
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    if (changes[JOB_KEY]) {
      job = changes[JOB_KEY].newValue || null;
      // Another book was loaded (in the side panel, or another book's tab).
      const ours = job?.siteBase && location.href.startsWith(`${job.siteBase}/`);
      if (job && !ours && hello?.state === "ready") {
        hello = { ...hello, state: "other-book", bookTitle: job.bookTitle, running: Boolean(job.running) };
      }
    }
    if (changes[PROGRESS_KEY]) progress = changes[PROGRESS_KEY].newValue || "";
    if (changes[HIDE_KEY]) hiddenFor = changes[HIDE_KEY].newValue || {};
    if (changes[JOB_KEY] || changes[PROGRESS_KEY] || changes[HIDE_KEY]) render();
  });

  chrome.storage.local.get([JOB_KEY, PROGRESS_KEY, HIDE_KEY]).then((stored) => {
    job = stored[JOB_KEY] || null;
    progress = stored[PROGRESS_KEY] || "";
    hiddenFor = stored[HIDE_KEY] || {};
    render();
    sayHello();
  });

  setInterval(() => {
    if (document.visibilityState === "visible" && !broken) sayHello(false, false);
  }, HELLO_EVERY_MS);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && !broken) sayHello();
  });
})();
