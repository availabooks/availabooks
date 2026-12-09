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
// OPEN_VOICEWAVE, OPEN_OPTIONS, VOICE_LIBRARY, SET_VOICE) and draws the job (background/state.js), read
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
  const SHOWN_KEY = "pageNarrationShown"; // false: the toolbar button hid the tools
  const VOLUME_KEY = "pageNarrationVolume"; // { volume: 0..1, muted }, for every book and tab
  const GENDERS_KEY = "pageNarrationVoiceGenders"; // { male, female }: the chooser's boxes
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
  let shown = true;
  let notice = ""; // a request's error, until the next request
  let broken = false; // the extension was reloaded or removed since this page opened
  let volume = { volume: 1, muted: false };
  const regenRoles = { heading: true, body: true }; // the Regenerate block's boxes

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
    .bar .volume { float: right; display: flex; gap: 6px; align-items: center; margin-left: 12px; color: #5b6575; font-size: 12px; }
    .bar .volume input { width: 90px; margin: 0; accent-color: #2f7de1; cursor: pointer; }
    .bar .volume .level { min-width: 3.2em; text-align: right; font-variant-numeric: tabular-nums; }
    .bar .volume .mute { width: 26px; padding: 0; }
    .bar .head { display: flex; flex-wrap: wrap; gap: 6px 12px; align-items: baseline; }
    .bar .name { font-weight: 600; }
    .bar .line { margin-top: 4px; }
    .bar .buttons { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 6px; }
    .bar .regen { margin-top: 8px; padding-top: 6px; border-top: 1px solid #dfe4ec; }
    .bar .regen .title { font-weight: 600; }
    .bar .regen .options { display: flex; flex-wrap: wrap; gap: 6px 14px; align-items: center; margin-top: 4px; }
    .bar .regen label { display: inline-flex; gap: 4px; align-items: center; cursor: pointer; }
    .bar .regen input { margin: 0; accent-color: #2f7de1; }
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
    [hidden] { display: none !important; }
    .chooser {
      display: flex; flex-wrap: wrap; align-items: flex-start; gap: 12px; margin-top: 8px; padding: 8px;
      border: 1px solid #dfe4ec; border-radius: 8px; background: #fff;
    }
    .chooser .picker { flex: 0 1 250px; min-width: 200px; }
    .chooser .tiles { display: flex; flex-wrap: wrap; gap: 12px; }
    .chooser .card {
      display: flex; align-items: center; gap: 8px; padding: 6px 8px; border: 1px solid #d32f2f; border-radius: 8px;
      background: #fff7f7;
    }
    .chooser .tile {
      display: flex; flex-direction: column; align-items: center; gap: 6px; width: 150px; padding: 10px 8px;
      border: 1px solid #e3e8ef; border-radius: 8px; text-align: center;
    }
    .chooser .avatar, .chooser .big-avatar {
      flex: none; border-radius: 50%; object-fit: cover; background: #e9edf3;
      display: inline-flex; align-items: center; justify-content: center; font-weight: 600; color: #5b6575;
    }
    .chooser .avatar { width: 40px; height: 40px; }
    .chooser .big-avatar { width: 112px; height: 112px; font-size: 36px; }
    .chooser .who { flex: 1; min-width: 0; }
    .chooser .label { font-size: 11px; color: #5b6575; text-transform: uppercase; letter-spacing: .04em; }
    .chooser .voice-name { font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 100%; }
    .chooser .tile .voice-name { white-space: normal; overflow: visible; overflow-wrap: break-word; }
    .chooser .hint { font-size: 11px; color: #5b6575; }
    .chooser .tile button { width: 100%; }
    .chooser .play { padding: 2px 8px; }
    .chooser input[type="search"] {
      box-sizing: border-box; width: 100%; margin-top: 8px; padding: 4px 8px; font: inherit; border: 1px solid #b8c2d0; border-radius: 5px;
    }
    .chooser .voice-list {
      display: flex; flex-direction: column; margin-top: 6px; max-height: 300px; overflow-y: auto;
      border: 1px solid #e3e8ef; border-radius: 6px;
    }
    .chooser .voice {
      display: flex; justify-content: space-between; gap: 8px; text-align: left; border: 0; border-bottom: 1px solid #f0f2f6;
      border-radius: 0; padding: 5px 8px; font-size: 13px;
    }
    .chooser .voice.chosen { background: #fde8e8; }
    .chooser .roles { color: #5b6575; font-size: 11px; }
    .chooser .genders { display: flex; gap: 12px; margin-top: 6px; font-size: 12px; }
    .chooser .genders label { display: inline-flex; gap: 4px; align-items: center; cursor: pointer; }
    .chooser .genders input { margin: 0; accent-color: #2f7de1; }
    .chooser .genders input:disabled + span { opacity: .5; }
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
    const show = shown && ready() && job.clipsChecked && !marksHidden();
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
    // Below the chapter's heading in the text (not the page header's title),
    // so it scrolls away with the chapter.
    const content = document.querySelector(".entry-content, [data-pagefind-body]");
    const heading = content?.querySelector("h1") || document.querySelector("[data-audio-id]:is(h1, h2)");
    if (heading) heading.after(bar.host);
    else if (content) content.prepend(bar.host);
    else document.body.prepend(bar.host);
  } else {
    tocEl.prepend(bar.host);
  }

  /** The clip being made now, as "Chapter 3", or null. */
  function nowMaking() {
    const chapter = job.chapters.find((c) => c.items.some((item) => item.status === "generating" || item.status === "uploading"));
    return chapter ? chapter.label || chapter.title : null;
  }

  // ---------------------------------------------------------------------------
  // The voice chooser. On the left, a narrow column: the voice picked in the
  // list (avatar, name, sample), a search box and VoiceWave's voices by name.
  // To its right (below it, on a narrow page), a tile each for the heading
  // and body voices: a large avatar, the sample, and Use selected, which
  // writes config.json on manuscript through Author Tools. Built once and
  // kept, so the bar's redraws don't reset its list, filter or scroll.
  // ---------------------------------------------------------------------------

  const LIBRARY_BASE = "https://eu-central-1.linodeobjects.com/voicewave-ai/";
  const prettyName = (text) => {
    const spaced = String(text || "").replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim();
    return spaced === spaced.toLowerCase() ? spaced.replace(/\b\p{L}/gu, (letter) => letter.toUpperCase()) : spaced;
  };

  const chooser = {
    open: false,
    library: null, // null | "loading" | { id, name, avatar, sample }[] | { error }
    selected: null, // a voice id
    filter: "",
    saving: false,
    pending: null, // { role, id }: shown in its tile while config.json is being saved
    status: null, // { text, error }
    sample: null, // { key, audio } playing now
    genders: { male: true, female: true }, // the boxes; a voice whose gender isn't known is always listed
  };

  /** A voice's details: from VoiceWave's list, else made from its id. */
  function voiceDetails(id) {
    if (!id) return null;
    const known = Array.isArray(chooser.library) ? chooser.library.find((voice) => voice.id === id) : null;
    return known || {
      id,
      name: prettyName(id),
      avatar: `${LIBRARY_BASE}library/avatars/${encodeURIComponent(id)}-80px.png`,
      sample: `${LIBRARY_BASE}library/audio/${encodeURIComponent(id)}_en.mp3`,
    };
  }

  /** The book's voices, with the one being saved already in its place. */
  function currentVoices() {
    const voices = hello?.narration?.voices || { heading: "", body: "" };
    return chooser.pending ? { ...voices, [chooser.pending.role]: chooser.pending.id } : voices;
  }

  function playSample(key, voice) {
    const same = chooser.sample?.key === key;
    if (chooser.sample) chooser.sample.audio.pause();
    chooser.sample = null;
    if (!same && voice?.sample) {
      const audio = withVolume(new Audio(voice.sample));
      chooser.sample = { key, audio };
      const stop = () => {
        if (chooser.sample?.audio === audio) chooser.sample = null;
        renderCards();
      };
      const failed = () => {
        chooser.status = { text: `VoiceWave has no sample for ${voice.name} (${voice.sample}).`, error: true };
        stop();
      };
      audio.addEventListener("ended", stop);
      audio.addEventListener("error", failed);
      audio.play().catch(() => {}); // a missing file is reported by the error event
    }
    renderCards();
  }

  const voicesBox = h("div", { class: "chooser" });
  voicesBox.hidden = true;
  const selectedEl = h("div");
  const filterEl = h("input", { type: "search", placeholder: "Find a voice", "aria-label": "Find a voice" });
  const genderBoxes = {
    male: h("input", { type: "checkbox", checked: true }),
    female: h("input", { type: "checkbox", checked: true }),
  };
  const gendersEl = h("div", { class: "genders" },
    h("label", {}, genderBoxes.male, h("span", {}, "Male")),
    h("label", {}, genderBoxes.female, h("span", {}, "Female")),
  );
  for (const [gender, box] of Object.entries(genderBoxes)) {
    box.addEventListener("change", () => {
      chooser.genders = { ...chooser.genders, [gender]: box.checked };
      chrome.storage.local.set({ [GENDERS_KEY]: chooser.genders }).catch(() => {});
      renderList();
    });
  }
  const genderNote = h("div", { class: "hint" });
  const listEl = h("div", { class: "voice-list", role: "listbox", "aria-label": "VoiceWave's voices" });
  const chooserStatus = h("div", { class: "note" });
  const tilesEl = h("div", { class: "tiles" });
  voicesBox.append(h("div", { class: "picker" }, selectedEl, filterEl, gendersEl, genderNote, listEl, chooserStatus), tilesEl);
  filterEl.addEventListener("input", () => {
    chooser.filter = filterEl.value;
    renderList();
  });

  function avatarFor(voice, className) {
    if (!voice) return h("span", { class: `${className} empty` });
    const img = h("img", { class: className, src: voice.avatar, alt: "" });
    img.addEventListener("error", () => img.replaceWith(h("span", { class: `${className} empty` }, voice.name.slice(0, 1))));
    return img;
  }

  function playButton(key, voice) {
    const playing = chooser.sample?.key === key;
    const title = voice ? (playing ? "Pause the sample" : "Play the sample") : "No voice";
    return h("button", { class: "play", disabled: !voice?.sample, title, "aria-label": playing ? "Pause" : "Play", onclick: () => playSample(key, voice) },
      playing ? "❚❚ Pause" : "▶ Play");
  }

  /** The voice picked in the list. */
  function selectedCard() {
    const voice = voiceDetails(chooser.selected);
    return h("div", { class: "card picked" },
      avatarFor(voice, "avatar"),
      h("div", { class: "who" },
        h("div", { class: "label" }, "Selected"),
        h("div", { class: "voice-name" }, voice ? voice.name : "Click a voice below"),
      ),
      playButton("selected", voice),
    );
  }

  /** A tile for the heading or body voice. */
  function roleTile(role, label) {
    const id = currentVoices()[role];
    const voice = voiceDetails(id);
    const usable = chooser.selected && chooser.selected !== id && !chooser.saving && job?.repository;
    return h("div", { class: "tile" },
      h("div", { class: "label" }, label),
      avatarFor(voice, "big-avatar"),
      h("div", { class: "voice-name" }, voice ? voice.name : "None set"),
      playButton(role, voice),
      h("button", {
        class: "use",
        disabled: !usable,
        title: chooser.selected ? `Make ${voiceDetails(chooser.selected).name} the ${role} voice (saved in config.json)` : "Click a voice in the list first",
        onclick: () => setVoice(role),
      }, "Use selected"),
    );
  }

  function renderCards() {
    selectedEl.replaceChildren(selectedCard());
    tilesEl.replaceChildren(roleTile("heading", "Heading voice"), roleTile("body", "Body voice"));
    chooserStatus.className = chooser.status?.error ? "line error" : "note";
    chooserStatus.textContent = chooser.status?.text || "";
  }

  function renderList() {
    listEl.replaceChildren();
    if (chooser.library === "loading") return listEl.append(h("div", { class: "note" }, "Asking VoiceWave for its voices… (it opens in a tab if it isn't open)"));
    if (chooser.library?.error) {
      return listEl.append(h("div", { class: "line error" }, chooser.library.error), h("button", { onclick: loadLibrary }, "Try again"));
    }
    for (const [gender, box] of Object.entries(genderBoxes)) box.checked = chooser.genders[gender] !== false;
    if (!Array.isArray(chooser.library)) return;
    // The boxes only work when VoiceWave's list says which voices are which.
    const known = chooser.library.some((voice) => voice.gender);
    for (const box of Object.values(genderBoxes)) box.disabled = !known;
    genderNote.textContent = known ? "" : "VoiceWave's list doesn't say which voices are male or female; set the Voice gender field on the Options page.";
    const needle = chooser.filter.trim().toLowerCase();
    const shown = chooser.library.filter((voice) =>
      (!needle || voice.name.toLowerCase().includes(needle)) && (!known || !voice.gender || chooser.genders[voice.gender] !== false));
    if (shown.length === 0) listEl.append(h("div", { class: "note" }, "No voice matches."));
    const { heading, body } = currentVoices();
    for (const voice of shown) {
      const roles = [voice.gender, voice.id === heading ? "heading" : null, voice.id === body ? "body" : null].filter(Boolean);
      listEl.append(
        h("button", {
          class: `voice${voice.id === chooser.selected ? " chosen" : ""}`,
          role: "option",
          "aria-selected": voice.id === chooser.selected ? "true" : "false",
          onclick: (event) => {
            chooser.selected = voice.id;
            chooser.status = null;
            for (const el of listEl.querySelectorAll(".voice")) {
              el.classList.toggle("chosen", el === event.currentTarget);
              el.setAttribute("aria-selected", el === event.currentTarget ? "true" : "false");
            }
            playSample("selected", voice);
          },
        }, voice.name, roles.length ? h("span", { class: "roles" }, roles.join(" · ")) : null),
      );
    }
  }

  async function loadLibrary() {
    chooser.library = "loading";
    renderList();
    const answer = await send({ type: "VOICE_LIBRARY" });
    chooser.library = answer?.ok ? answer.voices : { error: answer?.error || "Couldn't list VoiceWave's voices." };
    renderList();
    renderCards();
  }

  function toggleChooser() {
    chooser.open = !chooser.open;
    voicesBox.hidden = !chooser.open;
    if (!chooser.open && chooser.sample) playSample(chooser.sample.key);
    if (chooser.open && !Array.isArray(chooser.library) && chooser.library !== "loading") loadLibrary();
    renderCards();
    renderBar();
  }

  async function setVoice(role) {
    const voice = voiceDetails(chooser.selected);
    if (!voice) return;
    // The tile shows the new voice now; config.json follows.
    chooser.saving = true;
    chooser.pending = { role, id: voice.id };
    chooser.status = { text: `Saving the ${role} voice in config.json…` };
    render();
    renderList();
    const answer = await send({ type: "SET_VOICE", role, voice: voice.id });
    chooser.saving = false;
    chooser.pending = null;
    if (answer?.ok) {
      hello = { ...hello, narration: answer.narration };
      chooser.status = { text: `${voice.name} is now the ${role} voice (config.json on ${answer.branch}). Clips made from now on use it.` };
      render();
      renderList();
    } else {
      // Back to the voice config.json still has.
      chooser.status = { text: `${answer?.error || "Couldn't save the voice."} The ${role} voice is unchanged.`, error: true };
      render();
      renderList();
    }
  }

  /** "Voices: headings x; body y", with where they came from when not config.json. */
  function voiceLines() {
    const narration = hello?.narration;
    if (!narration) return [];
    const { sources } = narration;
    const voices = currentVoices();
    const describe = (role) => (voices[role] ? `${voiceDetails(voices[role]).name}${sources[role] === "narration.json" && chooser.pending?.role !== role ? " (from narration.json)" : ""}` : "none set");
    const lines = [h("div", { class: "note" }, `Voices: headings ${describe("heading")}; body ${describe("body")}.`)];
    if (!chooser.open && (!voices.heading || !voices.body)) {
      lines.push(h("div", { class: "note" }, "Choose them with Voices."));
    }
    return lines;
  }

  // ---------------------------------------------------------------------------
  // Volume: for the clips played from the hover toolbar and the voices'
  // samples. Built once, outside the redrawn part of the bar, so a redraw
  // doesn't interrupt dragging it. Kept in storage, so every page and book
  // shares it.
  // ---------------------------------------------------------------------------

  const effectiveVolume = () => (volume.muted ? 0 : volume.volume);

  /** An Audio at the current volume. */
  function withVolume(audio) {
    audio.volume = effectiveVolume();
    return audio;
  }

  const volumeSlider = h("input", { type: "range", min: "0", max: "100", step: "1", "aria-label": "Volume" });
  const volumeLevel = h("span", { class: "level" });
  const muteButton = h("button", { class: "mute" });
  const volumeEl = h("div", { class: "volume" }, muteButton, volumeSlider, volumeLevel);

  function renderVolume() {
    const percent = Math.round(volume.volume * 100);
    volumeSlider.value = String(percent);
    volumeLevel.textContent = volume.muted ? "Muted" : `${percent}%`;
    muteButton.textContent = volume.muted || percent === 0 ? "🔇" : percent < 50 ? "🔉" : "🔊";
    muteButton.title = volume.muted ? "Unmute" : "Mute";
    muteButton.setAttribute("aria-label", muteButton.title);
    for (const audio of [playing?.audio, chooser.sample?.audio]) if (audio) audio.volume = effectiveVolume();
  }

  function setVolume(change) {
    volume = { ...volume, ...change };
    renderVolume();
    chrome.storage.local.set({ [VOLUME_KEY]: volume }).catch(() => {});
  }

  volumeSlider.addEventListener("input", () => setVolume({ volume: Number(volumeSlider.value) / 100, muted: false }));
  muteButton.addEventListener("click", () => setVolume(volume.muted || volume.volume === 0 ? { muted: false, volume: volume.volume || 1 } : { muted: true }));

  function cleanVolume(value) {
    const level = Number(value?.volume);
    return { volume: Number.isFinite(level) ? Math.min(1, Math.max(0, level)) : 1, muted: Boolean(value?.muted) };
  }

  const barStatus = h("div");
  bar.body.append(h("div", { class: "bar" }, volumeEl, barStatus, voicesBox));

  function renderBar() {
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
        lines.push(h("div", { class: "note" }, "VoiceWave isn't open; it opens in a tab when clips are made. Log in to it there."));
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
        if (!chapter) {
          const bookIds = summary.missingIds(job.chapters.flatMap((c) => c.items), job);
          buttons.push(h("button", { class: "primary", disabled: bookIds.length === 0, onclick: () => ask({ type: "PAGE_GENERATE", ids: bookIds }) }, `Generate missing in the whole book (${bookIds.length})`));
        }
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
      const { heading, body } = currentVoices();
      buttons.push(h("button", { class: !chooser.open && (!heading || !body) ? "primary" : null, onclick: toggleChooser, title: "Hear VoiceWave's voices and choose the book's" }, chooser.open ? "Hide voices" : "Voices"));
      buttons.push(refresh);
    }
    // The contents page's bar is the main one: Settings lives there.
    if (!isChapter && !broken) buttons.push(h("button", { onclick: () => ask({ type: "OPEN_OPTIONS" }), title: "VoiceWave's requests and pacing" }, "Settings"));
    if (notice) lines.push(h("div", { class: "line error" }, notice));
    const regen = !broken && ready() && job.clipsChecked ? regenerateBlock(currentChapter()) : "";
    barStatus.replaceChildren(h("div", { class: "head" }, h("span", { class: "name" }, name)), ...lines, buttons.length ? h("div", { class: "buttons" }, buttons) : "", regen);
  }

  /**
   * "Regenerate All Chapter Audio" (or Book, on the contents page): makes every
   * clip again, headings, text or both, in the voices set now.
   */
  function regenerateBlock(chapter) {
    const items = chapter ? chapter.items : job.chapters.flatMap((c) => c.items);
    const where = chapter ? "this chapter" : "the whole book";
    const roles = Object.keys(regenRoles).filter((role) => regenRoles[role]);
    const ids = summary.roleIds(items, job, roles);
    const box = (role, label) =>
      h("label", {},
        h("input", { type: "checkbox", checked: regenRoles[role], onchange: (event) => { regenRoles[role] = event.target.checked; renderBar(); } }),
        `${label} (${summary.roleIds(items, job, [role]).length})`);
    const go = () => {
      const what = roles.length === 2 ? "heading and text" : roles[0] === "heading" ? "heading" : "text";
      if (!window.confirm(`Make all ${ids.length} ${what} clip(s) in ${where} again with VoiceWave, in the voices set now? Clips that exist are replaced.`)) return;
      ask({ type: "PAGE_GENERATE", ids });
    };
    return h("div", { class: "regen" },
      h("div", { class: "title" }, chapter ? "Regenerate All Chapter Audio" : "Regenerate All Book Audio"),
      h("div", { class: "options" },
        box("heading", "Headings"),
        box("body", "Text"),
        h("button", { disabled: ids.length === 0, onclick: go, title: `Make every chosen clip in ${where} again` }, `Regenerate (${ids.length})`),
      ),
    );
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
  let playing = null; // { id, audio, objectUrl }: objectUrl when playing this browser's copy
  let toolsNote = "";

  function audioUrl(id, version) {
    const base = `https://raw.githubusercontent.com/${job.repository}/audio/${id}.mp3`;
    return version ? `${base}?v=${version}` : base;
  }

  /**
   * The copy of a clip this browser made (background/clipCache.js), as an
   * object URL, when it is the latest made; else null.
   */
  async function localClipUrl(item) {
    try {
      const key = `pageNarrationClip:${job.repository}:${item.id}`;
      const copy = (await chrome.storage.local.get(key))[key];
      if (!copy?.base64 || (item.audioVersion && copy.version < item.audioVersion)) return null;
      const bytes = Uint8Array.from(atob(copy.base64), (char) => char.charCodeAt(0));
      return URL.createObjectURL(new Blob([bytes], { type: "audio/mpeg" }));
    } catch {
      return null;
    }
  }

  function stopPlaying() {
    if (!playing) return;
    playing.audio.pause();
    if (playing.objectUrl) URL.revokeObjectURL(playing.objectUrl);
    playing = null;
  }

  async function play(item) {
    if (playing) {
      const same = playing.id === item.id;
      stopPlaying();
      if (same) return renderTools();
    }
    // A clip made here plays from this browser's copy: at once, and in its new voice.
    const objectUrl = await localClipUrl(item);
    if (playing) stopPlaying(); // another Play was pressed meanwhile
    const audio = withVolume(new Audio(objectUrl || audioUrl(item.id, item.audioVersion)));
    playing = { id: item.id, audio, objectUrl };
    toolsNote = "";
    audio.addEventListener("ended", () => {
      if (playing?.audio === audio) stopPlaying();
      renderTools();
    });
    audio.addEventListener("error", () => {
      if (playing?.audio === audio) stopPlaying();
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
    // The toolbar button (popup/) hides everything: marks, bars and counts.
    bar.host.style.display = shown ? "" : "none";
    for (const { ui } of rows) ui.host.style.display = shown ? "" : "none";
    if (!shown && chooser.sample) playSample(chooser.sample.key);
    renderMarks();
    renderBar();
    if (chooser.open) renderCards();
    renderRows();
    if (hovered && !hovered.hasAttribute(MARK)) hover(null);
    else renderTools();
  }

  // The toolbar button asks whether this tab is a book (to show or hide the tools here).
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type !== "PAGE_NARRATION_PING") return undefined;
    sendResponse({ book: true, shown });
    return undefined;
  });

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
    if (changes[SHOWN_KEY]) shown = changes[SHOWN_KEY].newValue !== false;
    if (changes[GENDERS_KEY]) {
      chooser.genders = { male: true, female: true, ...changes[GENDERS_KEY].newValue };
      renderList();
    }
    if (changes[VOLUME_KEY]) {
      volume = cleanVolume(changes[VOLUME_KEY].newValue);
      renderVolume();
    }
    if (changes[JOB_KEY] || changes[PROGRESS_KEY] || changes[HIDE_KEY] || changes[SHOWN_KEY]) render();
  });

  chrome.storage.local.get([JOB_KEY, PROGRESS_KEY, HIDE_KEY, SHOWN_KEY, VOLUME_KEY, GENDERS_KEY]).then((stored) => {
    chooser.genders = { male: true, female: true, ...stored[GENDERS_KEY] };
    shown = stored[SHOWN_KEY] !== false;
    volume = cleanVolume(stored[VOLUME_KEY]);
    renderVolume();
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
