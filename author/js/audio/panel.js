// The Narration tab: the manuscript's clips in reading order, chapter by chapter, each with Play and Upload; a
// selection (the whole book or a chapter, missing or all, headings or body) for uploading many recordings at
// once and for the script to record them from; the book's pronunciation list; the recordings nothing uses any
// more; the commit queue for the audio branch; and the bridge the narration extensions call. Moved from the
// retired audio-manager app, which this page replaces (the extensions still find it by the
// availabooks-audio-manager meta tag).
//
// Recording is the author's to do however she likes. A narration helper extension, when installed, adds making
// clips to the same selection (js/audio/providers.js); nothing here depends on one.

import { AUDIO_BRANCH, CLIPS_FILE, CLIP_NAME, MANUSCRIPT_BRANCH, PUBLISHED_BRANCH, SITE_BRANCH, parseClips, bytesFromBase64 } from "../github.js";
import { withNarrationSpeed, withNarrationVoice } from "../book-config.js";
import { addPending, allPending, removePending, markPendingError } from "./queue.js";
import { looksLikeMp3, durationMs } from "./mp3.js";
import { CLIP_ORDER_FILE, manuscriptOrder, parseOrder } from "./clip-source.js";
import {
  CLIP_ID,
  chaptersOf,
  clipIds,
  describeSelection,
  matchUploads,
  partOf,
  scriptCsv,
  scriptText,
  selectClips,
  unusedClips,
  wordsById,
  wordsOf,
} from "./selection.js";
import { PRONUNCIATIONS_FILE, pronunciationEntries, pronunciationProblem } from "./speech.js";
import { createGenerator } from "./generate.js";
import { getProvider, joinVoice, listProviders, onProvidersChange, splitVoice, synthesize } from "./providers.js";
import { connectHelper } from "./helper.js";

// Clips gather for this long before a commit, so a run makes a commit every
// few clips instead of one per clip. Uploads from this page commit at once.
const BATCH_WAIT_MS = 20000;
const BATCH_MAX = 25;
const COMMIT_CHECK_MS = 3000;
const CLIP_PAGE = 300;

// JSON files the extension may read and write on a book's audio branch.
const NARRATION_FILE = "narration.json";
const JSON_FILES = new Set([NARRATION_FILE, PRONUNCIATIONS_FILE]);
const CHANNEL = "availabooks-audio";

const $ = (id) => document.getElementById(id);

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/**
 * @param {object} app
 * @param {() => ReturnType<import("../github.js").createGitHub> | null} app.gh
 * @param {() => { login: string } | null} app.user
 * @param {() => string | null} app.repo - The open book.
 * @param {(repo: string) => Promise<void>} app.requireAccess
 * @param {(repo: string) => Promise<void>} app.openRepo
 * @param {(repo: string) => Promise<string | null>} app.bookUrl - Where the published book is; null when it isn't online.
 * @param {(text: string, kind?: string) => void} app.log
 */
export function createAudioPanel(app) {
  const { log, requireAccess } = app;
  const state = {
    repo: null, // the book shown in the tab
    files: {},
    clips: {},
    narration: null, // narration.json: the voices the extension uses for this book
    order: null, // the manuscript's clip-order.json: { commit, chapters: [{ page, title, clips: [{ id, text, say, voice }] }] }
    orderFrom: null, // "staged" or "built"
    orderError: null, // why the manuscript's clips couldn't be listed
    loadingOrder: false,
    staged: null, // the site branch's clip-order.json
    published: null, // the published branch's clip-order.json
    branchExists: false,
    pending: [],
    committing: false,
    forceCommit: false,
    clipLimit: CLIP_PAGE,
    selected: new Set(), // committed clips ticked for deleting
    collapsed: new Set(), // chapter indexes folded shut in the list
    selection: { chapter: null, which: "missing", heading: true, body: true },
    pron: { entries: [], version: null, loaded: false, dirty: false },
    extensionConnected: false,
    voices: { heading: null, body: null }, // config.json's narration voices on manuscript ("voicewave:123")
    speed: null,
    library: new Map(), // provider id -> { voices: object[] | null, loading: boolean, error: string | null }
    chooserProvider: null,
  };

  // ----- The book's clips ---------------------------------------------------------

  async function show(repo) {
    if (state.repo !== repo) {
      state.selected.clear();
      state.collapsed.clear();
      state.clipLimit = CLIP_PAGE;
      state.selection = { chapter: null, which: "missing", heading: true, body: true };
      $("clip-filter").value = "";
      $("upload-report").hidden = true;
      state.order = null;
      state.orderError = null;
      state.staged = null;
      state.published = null;
      state.pron = { entries: [], version: null, loaded: false, dirty: false };
      state.voices = { heading: null, body: null };
      state.speed = null;
      generator.reset();
    }
    state.repo = repo;
    $("repo-branch-link").href = `https://github.com/${repo}/tree/${AUDIO_BRANCH}`;
    $("open-book-status").textContent = "";
    await refresh();
  }

  async function refresh() {
    const repo = state.repo;
    const gh = app.gh();
    if (!repo || !gh) return;
    $("repo-summary").textContent = "Loading…";
    try {
      const [{ files, commitSha }, stagedFile, publishedFile, configFile] = await Promise.all([
        gh.branchFiles(repo, AUDIO_BRANCH),
        gh.fileAt(repo, CLIP_ORDER_FILE, SITE_BRANCH).catch(() => null),
        gh.fileAt(repo, CLIP_ORDER_FILE, PUBLISHED_BRANCH).catch(() => null),
        gh.fileAt(repo, "config.json", MANUSCRIPT_BRANCH).catch(() => null),
      ]);
      const clips = files[CLIPS_FILE] ? parseClips(await gh.blobText(repo, files[CLIPS_FILE].sha)) : {};
      const narration = files[NARRATION_FILE] ? parseJson(await gh.blobText(repo, files[NARRATION_FILE].sha)) : null;
      const pron = files[PRONUNCIATIONS_FILE] ? parseJson(await gh.blobText(repo, files[PRONUNCIATIONS_FILE].sha)) : null;
      if (state.repo !== repo) return;
      state.files = files;
      state.clips = clips;
      state.narration = narration;
      state.staged = stagedFile ? parseOrder(stagedFile.text) : null;
      state.published = publishedFile ? parseOrder(publishedFile.text) : null;
      state.branchExists = Boolean(commitSha);
      setVoicesFrom(configFile ? parseJson(configFile.text) : null);
      if (!state.pron.dirty) {
        state.pron = { entries: pronunciationEntries(pron), version: files[PRONUNCIATIONS_FILE]?.sha || null, loaded: true, dirty: false };
      }
    } catch (err) {
      $("repo-summary").textContent = err.message;
      log(err.message, "err");
      return;
    }
    renderAll();
    await refreshPending();
    await loadOrder(repo);
  }

  /** The manuscript's clips: the staged list when it's current, else a build of the manuscript here. */
  async function loadOrder(repo) {
    state.loadingOrder = true;
    state.orderError = null;
    renderClipSource();
    try {
      const { order, from } = await manuscriptOrder({
        gh: app.gh(),
        repo,
        staged: state.staged,
        progress: (text) => {
          if (state.repo === repo && state.loadingOrder) $("clip-source").textContent = text;
        },
      });
      if (state.repo !== repo) return;
      state.order = order;
      state.orderFrom = from;
    } catch (err) {
      if (state.repo !== repo) return;
      state.orderError = err.message;
      log(`Couldn't list the manuscript's clips: ${err.message}`, "err");
    } finally {
      if (state.repo === repo) state.loadingOrder = false;
    }
    renderAll();
  }

  function renderAll() {
    renderSummary();
    renderChapterChoice();
    renderSelection();
    renderClips();
    renderPronunciations();
    renderUnused();
    renderGenerate();
    renderVoicesCard();
  }

  function committedIds() {
    return Object.keys(state.files)
      .map((name) => CLIP_NAME.exec(name))
      .filter(Boolean)
      .map((match) => match[1])
      .sort();
  }

  /** Clip ids with audio: committed, or waiting in this page to be. */
  function audioIds() {
    const ids = new Set(committedIds());
    for (const clip of state.pending) if (clip.repo === state.repo) ids.add(clip.id);
    return ids;
  }

  function renderSummary() {
    const ids = committedIds();
    const bytes = ids.reduce((sum, id) => sum + (state.files[`${id}.mp3`]?.size || 0), 0);
    const ms = ids.reduce((sum, id) => sum + (state.clips[id]?.ms || 0), 0);
    const inBook = state.order ? clipIds(state.order) : [];
    const have = new Set(ids);
    const coverage = inBook.length ? `${inBook.filter((id) => have.has(id)).length} of the manuscript's ${inBook.length} clips have audio. ` : "";
    $("repo-summary").textContent =
      coverage +
      (state.branchExists
        ? `The audio branch has ${ids.length} clips · ${formatBytes(bytes)}${ms ? ` · about ${Math.round(ms / 60000)} min of audio` : ""}`
        : "No audio branch yet. The first clip saved creates it.");
    renderVoices(ids);
  }

  /**
   * The voices saved for the book (narration.json, which the extension reads
   * before every clip), and how many clips another voice made.
   */
  function renderVoices(ids) {
    const saved = state.narration?.voices || {};
    const parts = [];
    if (saved.heading || saved.body) {
      parts.push(`Voices saved for this book: headings ${saved.heading || "(none)"}, body ${saved.body || "(none)"}` +
        (typeof state.narration.speed === "number" ? `, speed ${state.narration.speed}` : "") + ".");
      const other = ids.filter((id) => {
        const { voice, role } = state.clips[id] || {};
        return voice && role && saved[role] && voice !== saved[role];
      });
      if (other.length) {
        parts.push(`${other.length} clip${other.length === 1 ? " was" : "s were"} made with a different voice; type a voice's name in the filter below to see which.`);
      }
    }
    $("narration-voices").textContent = parts.join(" ");
  }

  function renderClipSource() {
    const order = state.order;
    const text = state.loadingOrder && !order
      ? "Reading the manuscript's clips…"
      : state.orderError
        ? `Couldn't list the manuscript's clips: ${state.orderError} Until it builds, these are the clips already on the audio branch, by id.`
        : order
          ? `The manuscript's clips${order.commit ? ` (${String(order.commit).slice(0, 7)})` : ""}, in reading order. ` +
            "Only the manuscript is narrated: add a draft to it to narrate new writing."
          : "";
    $("clip-source").textContent = text;
  }

  // ----- Choosing clips ----------------------------------------------------------------

  function renderChapterChoice() {
    const select = $("sel-chapter");
    const chapters = chaptersOf(state.order);
    const wanted = state.selection.chapter;
    select.innerHTML = "";
    select.append(new Option("The whole book", ""));
    for (const chapter of chapters) select.append(new Option(chapter.title, String(chapter.index)));
    if (wanted !== null && !chapters[wanted]) state.selection.chapter = null;
    select.value = state.selection.chapter === null ? "" : String(state.selection.chapter);
    select.disabled = !state.order;
  }

  /** The clips the selection takes, in reading order. */
  function selectedClips() {
    if (!state.order) return [];
    const have = audioIds();
    return selectClips(state.order, state.selection, (id) => have.has(id));
  }

  function renderSelection() {
    const clips = selectedClips();
    const chapters = chaptersOf(state.order);
    const title = state.selection.chapter === null ? "" : chapters[state.selection.chapter]?.title;
    const ready = Boolean(state.order);
    $("sel-summary").textContent = ready
      ? describeSelection(state.selection, clips.length, title)
      : state.orderError ? "Choosing clips needs the manuscript's clip list." : "Reading the manuscript's clips…";
    for (const id of ["script-copy", "script-txt", "script-csv"]) $(id).disabled = !ready || clips.length === 0;
    $("upload-several").disabled = !ready;
  }

  function selectionChanged() {
    state.clipLimit = CLIP_PAGE;
    renderSelection();
    renderGenerate();
    renderClips();
  }

  $("sel-chapter").addEventListener("change", () => {
    const value = $("sel-chapter").value;
    state.selection.chapter = value === "" ? null : Number(value);
    if (state.selection.chapter !== null) state.collapsed.delete(state.selection.chapter);
    selectionChanged();
  });
  for (const radio of document.querySelectorAll('input[name="sel-which"]')) {
    radio.addEventListener("change", () => {
      if (radio.checked) state.selection.which = radio.value;
      selectionChanged();
    });
  }
  $("sel-heading").addEventListener("change", () => {
    state.selection.heading = $("sel-heading").checked;
    selectionChanged();
  });
  $("sel-body").addEventListener("change", () => {
    state.selection.body = $("sel-body").checked;
    selectionChanged();
  });

  // ----- The list ----------------------------------------------------------------------

  /**
   * The list as groups: each chapter of the manuscript with the clips the selection takes. Without the
   * manuscript's list (still loading, or it didn't build), the audio branch's clips by id.
   */
  function clipGroups() {
    if (!state.order) {
      const ids = committedIds();
      return ids.length ? [{ title: "On the audio branch", clips: ids.map((id) => ({ id, text: "" })), all: ids.length }] : [];
    }
    const picked = selectedClips();
    return chaptersOf(state.order)
      .map((chapter) => ({
        index: chapter.index,
        title: chapter.title,
        all: chapter.clips.length,
        recorded: chapter.clips.filter((clip) => state.files[`${clip.id}.mp3`]).length,
        clips: picked.filter((clip) => clip.chapter === chapter.index),
      }))
      .filter((group) => group.clips.length);
  }

  function renderClips() {
    renderClipSource();
    const filter = $("clip-filter").value.trim().toLowerCase();
    const committed = new Set(committedIds());
    const pending = new Map(state.pending.filter((clip) => clip.repo === state.repo).map((clip) => [clip.id, clip]));
    const matches = (clip) =>
      !filter ||
      clip.id.includes(filter) ||
      wordsOf(clip).toLowerCase().includes(filter) ||
      (state.clips[clip.id]?.voice || "").toLowerCase().includes(filter);

    const groups = clipGroups();
    const total = groups.reduce((sum, group) => sum + group.clips.length, 0);
    $("clip-count").textContent = `(${total})`;
    const list = $("clip-list");
    list.innerHTML = "";
    list.classList.toggle("can-make", canMake() && Boolean(state.order));
    let shown = 0;
    let hidden = 0;
    for (const group of groups) {
      const clips = group.clips.filter(matches);
      if (!clips.length) continue;
      const folded = group.index !== undefined && state.collapsed.has(group.index);
      if (shown < state.clipLimit) list.appendChild(chapterHead(group, folded));
      if (folded) continue;
      for (const clip of clips) {
        if (shown >= state.clipLimit) {
          hidden++;
          continue;
        }
        list.appendChild(clipRow(clip, committed.has(clip.id), pending.get(clip.id)));
        shown++;
      }
    }
    if (!list.children.length) {
      const li = document.createElement("li");
      li.className = "muted clip-chapter";
      li.textContent = state.order ? "No clips match. Choose other clips above." : state.loadingOrder ? "" : "No clips yet.";
      list.appendChild(li);
    }
    $("clip-more").hidden = hidden === 0;
    $("delete-selected").disabled = state.selected.size === 0;
  }

  /** A chapter's heading in the list: fold it, see its counts, or choose it above. */
  function chapterHead(group, folded) {
    const head = document.createElement("li");
    head.className = "clip-chapter";
    if (group.index === undefined) {
      head.textContent = `${group.title} (${group.all})`;
      return head;
    }
    const fold = document.createElement("button");
    fold.className = "link-btn fold";
    fold.textContent = `${folded ? "▸" : "▾"} ${group.title}`;
    fold.setAttribute("aria-expanded", String(!folded));
    fold.addEventListener("click", () => {
      if (folded) state.collapsed.delete(group.index);
      else state.collapsed.add(group.index);
      renderClips();
    });
    const counts = document.createElement("span");
    counts.className = "muted small";
    counts.textContent = ` · ${group.recorded} of ${group.all} have audio`;
    head.append(fold, counts);
    if (state.selection.chapter !== group.index) {
      const choose = document.createElement("button");
      choose.className = "link-btn small";
      choose.textContent = "choose this chapter";
      choose.addEventListener("click", () => {
        state.selection.chapter = group.index;
        $("sel-chapter").value = String(group.index);
        selectionChanged();
        $("clip-choose").scrollIntoView({ behavior: "smooth", block: "nearest" });
      });
      head.append(" ", choose);
    }
    return head;
  }

  /** One clip's line: select (to delete), id and part, words and state, play, upload. */
  function clipRow(clip, isCommitted, pendingClip) {
    const { id } = clip;
    const info = state.clips[id] || {};
    const li = document.createElement("li");
    li.className = isCommitted || pendingClip ? "has-audio" : "no-audio";
    let box = document.createElement("span");
    if (isCommitted) {
      box = document.createElement("input");
      box.type = "checkbox";
      box.title = "Select to delete";
      box.checked = state.selected.has(id);
      box.addEventListener("change", () => {
        if (box.checked) state.selected.add(id);
        else state.selected.delete(id);
        $("delete-selected").disabled = state.selected.size === 0;
      });
    }
    const idEl = document.createElement("span");
    idEl.className = "id";
    idEl.textContent = id;
    if (state.order && clip.voice) {
      const part = document.createElement("span");
      part.className = `part part-${partOf(clip)}`;
      part.textContent = partOf(clip) === "heading" ? "heading" : "body";
      idEl.append(part);
    }
    const body = document.createElement("span");
    body.className = "clip-body";
    const text = wordsOf(clip);
    if (text) {
      const words = document.createElement("span");
      words.className = "words";
      words.textContent = text;
      words.title = text;
      body.appendChild(words);
    }
    const meta = document.createElement("span");
    meta.className = "meta";
    meta.textContent = pendingClip
      ? `waiting to commit (${formatBytes(pendingClip.bytes.byteLength)}${pendingClip.ms ? `, ${formatMs(pendingClip.ms)}` : ""})`
      : isCommitted
        ? [
            formatBytes(state.files[`${id}.mp3`]?.size || info.bytes || 0),
            formatMs(info.ms),
            info.voice ? `${info.role ? `${info.role}: ` : ""}${info.voice}` : "",
            info.added ? `added ${info.added}` : "",
          ]
            .filter(Boolean)
            .join(" · ")
        : "no audio yet";
    body.appendChild(meta);
    const play = pendingClip
      ? playButton(async () => pendingClip.bytes)
      : isCommitted
        ? committedPlayButton(id)
        : document.createElement("span");
    const upload = document.createElement("button");
    upload.className = "small-btn";
    upload.textContent = isCommitted || pendingClip ? "Replace" : "Upload";
    upload.title = `Choose an MP3 file to save as ${id}.mp3`;
    upload.addEventListener("click", () => chooseFileFor(id));
    li.append(box, idEl, body, play, upload);
    if (canMake() && state.order) {
      const made = generator.statusOf(id);
      const make = document.createElement("button");
      make.className = "small-btn";
      make.textContent = isCommitted || pendingClip ? "Make again" : "Make";
      make.title = "Make this clip in the book's voice";
      make.disabled = made?.status === "queued" || made?.status === "making";
      make.addEventListener("click", () => generator.ask([clip]));
      li.append(make);
      if (made && made.status !== "done") {
        li.classList.add(`gen-${made.status}`);
        meta.textContent = made.status === "making" ? "being made…" : made.status === "queued" ? "queued to be made" : `couldn't be made: ${made.error}`;
      }
    }
    return li;
  }

  function committedPlayButton(id) {
    const repo = state.repo;
    return playButton(() => app.gh().blobBytes(repo, state.files[`${id}.mp3`].sha));
  }

  let playing = null;

  function playButton(loadBytes) {
    const button = document.createElement("button");
    button.className = "icon-btn";
    button.textContent = "▶";
    button.title = "Play";
    button.addEventListener("click", async () => {
      if (playing) {
        playing.audio.pause();
        URL.revokeObjectURL(playing.url);
        playing.button.textContent = "▶";
        const wasThis = playing.button === button;
        playing = null;
        if (wasThis) return;
      }
      button.textContent = "…";
      try {
        const url = URL.createObjectURL(new Blob([await loadBytes()], { type: "audio/mpeg" }));
        const audio = new Audio(url);
        playing = { audio, url, button };
        audio.addEventListener("ended", () => {
          button.textContent = "▶";
          URL.revokeObjectURL(url);
          if (playing?.audio === audio) playing = null;
        });
        await audio.play();
        button.textContent = "■";
      } catch (err) {
        button.textContent = "▶";
        log(`Couldn't play the clip: ${err.message}`, "err");
      }
    });
    return button;
  }

  $("clip-filter").addEventListener("input", () => {
    state.clipLimit = CLIP_PAGE;
    renderClips();
  });
  $("clip-more").addEventListener("click", () => {
    state.clipLimit += CLIP_PAGE;
    renderClips();
  });

  $("delete-selected").addEventListener("click", async () => {
    const ids = [...state.selected];
    if (!ids.length || !confirm(`Delete ${ids.length} clip(s) from ${state.repo}'s audio branch?`)) return;
    await deleteClips(ids);
    state.selected.clear();
  });

  /** Deletes clips from the audio branch in one commit, then lists the branch again. */
  async function deleteClips(ids) {
    const repo = state.repo;
    $("delete-selected").disabled = true;
    $("unused-delete").disabled = true;
    try {
      await requireAccess(repo);
      await withCommitLock(() => app.gh().saveClips(repo, [], ids));
      log(`Deleted ${ids.length} clip(s) from ${repo}.`, "ok");
    } catch (err) {
      log(`Couldn't delete: ${err.message}`, "err");
    }
    await refresh();
  }

  // ----- Recordings nothing uses -------------------------------------------------------------

  /** The audio branch's clips that neither the manuscript nor the published edition uses. */
  function unused() {
    const manuscript = state.order && !state.loadingOrder && !state.orderError ? clipIds(state.order) : null;
    return unusedClips(committedIds(), manuscript, state.published ? clipIds(state.published) : null);
  }

  function renderUnused() {
    const { unused: ids, publishedOnly } = unused();
    $("unused-card").hidden = ids.length === 0 && publishedOnly.length === 0;
    const bytes = ids.reduce((sum, id) => sum + (state.files[`${id}.mp3`]?.size || 0), 0);
    $("unused-count").textContent = ids.length ? `(${ids.length} · ${formatBytes(bytes)})` : "";
    $("unused-delete").hidden = ids.length === 0;
    $("unused-delete").disabled = false;
    $("unused-delete").textContent = ids.length === 1 ? "Delete it" : `Delete all ${ids.length}`;
    const words = wordsById([state.staged, state.published]);
    const list = $("unused-list");
    list.innerHTML = "";
    for (const id of ids) {
      const info = state.clips[id] || {};
      const li = document.createElement("li");
      const idEl = document.createElement("span");
      idEl.className = "id";
      idEl.textContent = id;
      const body = document.createElement("span");
      body.className = "clip-body";
      const text = words.get(id);
      const wordsEl = document.createElement("span");
      wordsEl.className = text ? "words" : "words muted";
      wordsEl.textContent = text || "(its words aren't in any list any more)";
      if (text) wordsEl.title = text;
      const meta = document.createElement("span");
      meta.className = "meta";
      meta.textContent = [
        formatBytes(state.files[`${id}.mp3`]?.size || info.bytes || 0),
        formatMs(info.ms),
        info.voice || "",
        info.added ? `added ${info.added}` : "",
      ]
        .filter(Boolean)
        .join(" · ");
      body.append(wordsEl, meta);
      const remove = document.createElement("button");
      remove.className = "small-btn";
      remove.textContent = "Delete";
      remove.addEventListener("click", async () => {
        if (!confirm(`Delete ${id}.mp3 from ${state.repo}'s audio branch? It stays in the branch's history.`)) return;
        await deleteClips([id]);
      });
      li.append(document.createElement("span"), idEl, body, committedPlayButton(id), remove);
      list.appendChild(li);
    }
    const note = $("published-only");
    note.hidden = publishedOnly.length === 0;
    note.textContent = publishedOnly.length
      ? `${publishedOnly.length} more ${publishedOnly.length === 1 ? "recording is" : "recordings are"} no longer in the manuscript ` +
        "but still in the published edition, so readers hear them. They can be deleted once the book is published again."
      : "";
  }

  $("unused-delete").addEventListener("click", async () => {
    const { unused: ids } = unused();
    if (!ids.length) return;
    if (!confirm(`Delete ${ids.length} unused clip${ids.length === 1 ? "" : "s"} from ${state.repo}'s audio branch? They stay in the branch's history.`)) return;
    await deleteClips(ids);
  });

  // "Open the book": with the extension, it opens (or reuses) the book's tab and
  // loads it in the side panel with this repository; without, it just opens it.
  $("open-book").addEventListener("click", async () => {
    const repo = state.repo;
    if (!repo) return;
    // Opened straight from the click when there's no extension, so it isn't blocked.
    const tab = state.extensionConnected ? null : window.open("about:blank", "_blank");
    const url = await app.bookUrl(repo);
    if (!url) {
      tab?.close();
      $("open-book-status").textContent = "Your book isn't online yet. Publish it first, then open it here.";
      return;
    }
    if (!state.extensionConnected) {
      if (tab) tab.location = url;
      $("open-book-status").textContent = "Opened the book in another tab.";
      return;
    }
    $("open-book").disabled = true;
    $("open-book-status").textContent = "Opening the book…";
    try {
      const result = await callExtension("loadBook", { repo, url });
      const text = `Opened “${result.bookTitle}”: ${result.chapters} chapters, ${result.clips} clips, ${result.missing} without audio.`;
      $("open-book-status").textContent = result.error ? `${text} ${result.error}` : text;
      log(`Opened ${repo} for narration (${result.missing} of ${result.clips} clips need audio).`, "ok");
    } catch (err) {
      $("open-book-status").textContent = err.message;
      log(`Couldn't open ${repo} for narration: ${err.message}`, "err");
    } finally {
      $("open-book").disabled = false;
    }
  });

  // ----- Uploading a file as one clip ------------------------------------------------

  let uploadFor = null; // the clip id the file chooser is open for

  function chooseFileFor(id) {
    uploadFor = { repo: state.repo, id };
    $("clip-file").click();
  }

  $("clip-file").addEventListener("change", async (event) => {
    const file = event.target.files[0];
    event.target.value = "";
    const target = uploadFor;
    uploadFor = null;
    if (!file || !target) return;
    const bytes = await file.arrayBuffer();
    if (!looksLikeMp3(bytes)) {
      log(`${file.name} isn't an MP3 file, so it wasn't saved as ${target.id}.`, "err");
      return;
    }
    await addPending({ repo: target.repo, id: target.id, bytes, ms: await durationMs(bytes), source: "upload" });
    log(`Queued ${file.name} as ${target.id}.mp3 for ${target.repo}.`);
    scheduleCommit(true);
    await refreshPending();
  });

  // ----- Uploading many recordings at once ---------------------------------------------------
  // Each file named "<clip id>.mp3" goes to that clip, whichever clips are chosen above: the names say where.

  $("upload-several").addEventListener("click", () => $("upload-files").click());
  $("upload-files").addEventListener("change", async (event) => {
    const files = [...event.target.files];
    event.target.value = "";
    await uploadMany(files);
  });

  const dropZone = $("clip-choose");
  dropZone.addEventListener("dragover", (event) => {
    if (!state.order || ![...(event.dataTransfer?.types || [])].includes("Files")) return;
    event.preventDefault();
    dropZone.classList.add("dropping");
  });
  dropZone.addEventListener("dragleave", (event) => {
    if (!dropZone.contains(event.relatedTarget)) dropZone.classList.remove("dropping");
  });
  dropZone.addEventListener("drop", async (event) => {
    dropZone.classList.remove("dropping");
    if (!state.order) return;
    event.preventDefault();
    await uploadMany([...(event.dataTransfer?.files || [])]);
  });

  async function uploadMany(files) {
    const repo = state.repo;
    if (!repo || !files.length || !state.order) return;
    const report = $("upload-report");
    const { matched, unmatched } = matchUploads(files.map((file) => file.name), clipIds(state.order));
    const byName = new Map(files.map((file) => [file.name, file]));
    const have = audioIds();
    const replacing = matched.filter(({ id }) => have.has(id));
    if (replacing.length && !confirm(`${replacing.length} of these clips already have audio. Replace ${replacing.length === 1 ? "it" : "them"}?`)) {
      report.hidden = false;
      report.textContent = "Nothing was uploaded.";
      return;
    }
    const notMp3 = [];
    let queued = 0;
    for (const { name, id } of matched) {
      const bytes = await byName.get(name).arrayBuffer();
      if (!looksLikeMp3(bytes)) {
        notMp3.push(name);
        continue;
      }
      await addPending({ repo, id, bytes, ms: await durationMs(bytes), source: "upload" });
      queued++;
    }
    const parts = [];
    if (queued) parts.push(`${queued} recording${queued === 1 ? "" : "s"} queued; ${queued === 1 ? "it is" : "they are"} committed in a moment.`);
    if (unmatched.length) {
      parts.push(
        `${unmatched.length} file${unmatched.length === 1 ? "" : "s"} didn't match a clip in the manuscript (a name must be a clip's id, ` +
          `like the script's): ${unmatched.slice(0, 8).join(", ")}${unmatched.length > 8 ? "…" : ""}.`,
      );
    }
    if (notMp3.length) parts.push(`Not MP3, so not saved: ${notMp3.join(", ")}.`);
    report.hidden = false;
    report.textContent = parts.join(" ") || "No files.";
    if (queued) {
      log(`Queued ${queued} recording(s) for ${repo}.`);
      scheduleCommit(true);
      await refreshPending();
    }
  }

  // ----- The script for the chosen clips ---------------------------------------------------------

  function script(format) {
    const options = { chapters: chaptersOf(state.order), pronunciations: state.pron.entries, spoken: $("script-spoken").checked };
    const clips = selectedClips();
    return format === "csv" ? scriptCsv(clips, options) : scriptText(clips, options);
  }

  function scriptName(extension) {
    const book = (state.repo || "book").split("/").pop();
    const chapter = state.selection.chapter === null ? "book" : `chapter-${state.selection.chapter + 1}`;
    return `${book}-${chapter}-${state.selection.which}-script.${extension}`;
  }

  function download(name, text, type) {
    const url = URL.createObjectURL(new Blob([text], { type }));
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  $("script-copy").addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(script("txt"));
      log(`Copied the script for ${$("sel-summary").textContent}.`, "ok");
    } catch (err) {
      log(`Couldn't copy the script: ${err.message}`, "err");
    }
  });
  $("script-txt").addEventListener("click", () => download(scriptName("txt"), script("txt"), "text/plain;charset=utf-8"));
  $("script-csv").addEventListener("click", () => download(scriptName("csv"), `﻿${script("csv")}`, "text/csv;charset=utf-8"));

  // ----- The pronunciation list (pronunciations.json on the audio branch) ---------------------------

  function renderPronunciations() {
    const { entries, loaded, dirty } = state.pron;
    $("pron-count").textContent = loaded ? `(${entries.length})` : "";
    $("pron-save").disabled = !dirty;
    const list = $("pron-list");
    list.innerHTML = "";
    entries.forEach((entry, index) => {
      const li = document.createElement("li");
      const written = document.createElement("input");
      written.value = entry.written;
      written.placeholder = "As written";
      written.setAttribute("aria-label", "As written");
      const spoken = document.createElement("input");
      spoken.value = entry.spoken;
      spoken.placeholder = "As said";
      spoken.setAttribute("aria-label", "As said");
      const edited = () => {
        state.pron.entries[index] = { written: written.value, spoken: spoken.value };
        markPronDirty();
      };
      written.addEventListener("input", edited);
      spoken.addEventListener("input", edited);
      const find = document.createElement("button");
      find.className = "small-btn";
      find.textContent = "Find";
      find.title = "Show the clips with this word";
      find.addEventListener("click", () => findWord(written.value));
      const remove = document.createElement("button");
      remove.className = "icon-btn";
      remove.textContent = "×";
      remove.title = "Remove this word";
      remove.addEventListener("click", () => {
        state.pron.entries.splice(index, 1);
        markPronDirty();
        renderPronunciations();
      });
      li.append(written, document.createTextNode("→"), spoken, find, remove);
      list.appendChild(li);
    });
  }

  function markPronDirty() {
    state.pron.dirty = true;
    $("pron-save").disabled = false;
    $("pron-status").textContent = "Not saved yet.";
    $("pron-count").textContent = `(${state.pron.entries.length})`;
  }

  /** Shows every clip in the book with the word, recorded or not, so it can be recorded again. */
  function findWord(word) {
    if (!word.trim()) return;
    state.selection = { chapter: null, which: "all", heading: true, body: true };
    $("sel-chapter").value = "";
    for (const radio of document.querySelectorAll('input[name="sel-which"]')) radio.checked = radio.value === "all";
    $("sel-heading").checked = true;
    $("sel-body").checked = true;
    state.collapsed.clear();
    $("clip-filter").value = word.trim();
    selectionChanged();
    $("clip-list").scrollIntoView({ behavior: "smooth", block: "nearest" });
  }

  $("pron-add").addEventListener("click", () => {
    state.pron.entries.push({ written: "", spoken: "" });
    markPronDirty();
    renderPronunciations();
    const inputs = $("pron-list").querySelectorAll("input");
    inputs[inputs.length - 2]?.focus();
  });

  $("pron-save").addEventListener("click", async () => {
    const repo = state.repo;
    const entries = state.pron.entries.map(({ written, spoken }) => ({ written: written.trim(), spoken: spoken.trim() }));
    const problem = pronunciationProblem(entries);
    if (problem) {
      $("pron-status").textContent = problem;
      return;
    }
    $("pron-save").disabled = true;
    $("pron-status").textContent = "Saving…";
    try {
      await requireAccess(repo);
      const data = { entries, updatedAt: new Date().toISOString() };
      const result = await withCommitLock(() => app.gh().writeJson(repo, PRONUNCIATIONS_FILE, data, state.pron.version));
      if (state.repo !== repo) return;
      if (result.ok) {
        state.pron = { entries, version: result.version, loaded: true, dirty: false };
        $("pron-status").textContent = "Saved.";
        log(`Saved ${repo}'s pronunciation list (${entries.length} words).`, "ok");
      } else {
        // Someone (or the narration extension) saved the list since it was loaded: show theirs, keep nothing lost.
        const theirs = pronunciationEntries(result.conflict.data);
        const mine = entries.filter((entry) => !theirs.some((other) => other.written === entry.written));
        state.pron = { entries: [...theirs, ...mine], version: result.conflict.version, loaded: true, dirty: mine.length > 0 };
        $("pron-status").textContent = mine.length
          ? "The list was changed elsewhere since it was loaded. Here it is with your new words added; check it and save again."
          : "The list was changed elsewhere since it was loaded; this is the saved list now.";
      }
    } catch (err) {
      $("pron-status").textContent = `Couldn't save: ${err.message}`;
      state.pron.dirty = true;
    }
    renderPronunciations();
  });

  // ----- Making clips with a narration provider (only while a helper offers one) ----------------------

  const generator = createGenerator({
    synthesize,
    // A made clip joins the commit queue like an upload; it is committed with the next batch.
    save: async ({ id, bytes, ms, voice, role, speed }) => {
      const provider = getProvider(splitVoice(voice).provider);
      await addPending({ repo: state.repo, id, bytes, ms, source: provider?.name || "a voice service", voice, role, speed });
      await refreshPending();
    },
    voices: () => ({ ...state.voices, speed: state.speed }),
    pronunciations: () => state.pron.entries,
    onChange: () => scheduleGenerateRender(),
  });

  let generateRender = 0;
  function scheduleGenerateRender() {
    if (generateRender) return;
    generateRender = requestAnimationFrame(() => {
      generateRender = 0;
      renderGenerate();
      renderClips();
    });
  }

  function canMake() {
    return listProviders().length > 0;
  }

  onProvidersChange(() => {
    if (!state.repo) return;
    renderGenerate();
    renderVoicesCard();
    renderClips();
  });

  function renderGenerate() {
    const able = canMake();
    $("generate-slot").hidden = !able;
    $("generate-offer").hidden = able;
    if (!able) return;
    const { running, paused, stopped, counts } = generator.state();
    const clips = selectedClips();
    const chapters = chaptersOf(state.order);
    const title = state.selection.chapter === null ? "" : chapters[state.selection.chapter]?.title;
    const go = $("gen-go");
    go.textContent = `Make ${describeSelection(state.selection, clips.length, title)}`;
    go.disabled = !state.order || clips.length === 0;
    $("gen-pause").hidden = !(running && !paused);
    $("gen-resume").hidden = !(paused && counts.queued > 0);
    $("gen-clear").hidden = counts.queued === 0;
    $("gen-retry").hidden = counts.failed === 0;
    const parts = [];
    if (counts.making || counts.queued) parts.push(`${counts.making ? "Making a clip; " : ""}${counts.queued} queued.`);
    if (paused && !stopped && counts.queued) parts.push("Paused.");
    if (counts.done) parts.push(`${counts.done} made.`);
    if (counts.failed) parts.push(`${counts.failed} couldn't be made.`);
    if (stopped) parts.push(`Stopped: ${stopped}`);
    $("gen-status").textContent = parts.join(" ");
    $("gen-status").classList.toggle("err", Boolean(stopped));
  }

  $("gen-go").addEventListener("click", () => {
    const clips = selectedClips();
    if (!clips.length) return;
    if (!state.voices.heading && clips.some((clip) => partOf(clip) === "heading")) return say("Choose a heading voice first, under Voices.");
    if (!state.voices.body && clips.some((clip) => partOf(clip) === "body")) return say("Choose a body voice first, under Voices.");
    const have = audioIds();
    const replacing = clips.filter((clip) => have.has(clip.id)).length;
    if (replacing && !confirm(`${replacing} of these ${clips.length} clips already have audio, which the new clips replace. Make them?`)) return;
    generator.ask(clips);
    log(`Making ${clips.length} clip(s) for ${state.repo}.`);
  });
  $("gen-pause").addEventListener("click", () => generator.pause());
  $("gen-resume").addEventListener("click", () => generator.resume());
  $("gen-clear").addEventListener("click", () => generator.clear());
  $("gen-retry").addEventListener("click", () => generator.retryFailed());

  function say(text) {
    $("gen-status").textContent = text;
    $("voice-chooser").open = true;
  }

  // ----- The book's voices (config.json's "narration" on manuscript) -----------------------------------

  /** Reads the voices and speed from config.json, else the side panel's narration.json (bare VoiceWave ids). */
  function setVoicesFrom(config) {
    const narration = config && typeof config.narration === "object" ? config.narration : {};
    const saved = narration.voices || {};
    const old = state.narration?.voices || {};
    state.voices = { heading: saved.heading || old.heading || null, body: saved.body || old.body || null };
    state.speed = typeof narration.speed === "number" ? narration.speed : null;
  }

  function renderVoicesCard() {
    const card = $("voices-card");
    card.hidden = !canMake();
    if (card.hidden) return;
    // The chosen voices' names and pictures come from their providers' lists.
    for (const voice of [state.voices.heading, state.voices.body]) {
      const { provider } = voice ? splitVoice(voice) : {};
      if (provider && getProvider(provider) && !state.library.has(provider)) loadLibrary(provider);
    }
    for (const tile of card.querySelectorAll(".voice-tile")) {
      const voice = state.voices[tile.dataset.part];
      const entry = voice ? voiceEntry(voice) : null;
      const { provider } = voice ? splitVoice(voice) : {};
      tile.querySelector(".voice-name").textContent = voice
        ? `${entry?.name || splitVoice(voice).id} (${getProvider(provider)?.name || provider})`
        : "None chosen yet";
      const avatar = tile.querySelector(".voice-avatar");
      avatar.hidden = !entry?.avatar;
      if (entry?.avatar) avatar.src = entry.avatar;
      const play = tile.querySelector(".voice-play");
      play.hidden = !entry?.sample;
      play.onclick = () => playSample(entry.sample, play);
    }
    const speed = $("voice-speed");
    if (document.activeElement !== speed) speed.value = state.speed ?? "";
    renderChooser();
  }

  /** A saved voice's entry in its provider's list, when the list is loaded. */
  function voiceEntry(voice) {
    const { provider, id } = splitVoice(voice);
    return state.library.get(provider)?.voices?.find((entry) => String(entry.id) === id) || null;
  }

  function renderChooser() {
    const providers = listProviders();
    const select = $("voice-provider");
    if (!providers.some((provider) => provider.id === state.chooserProvider)) state.chooserProvider = providers[0]?.id || null;
    select.innerHTML = "";
    for (const provider of providers) select.append(new Option(`${provider.name}${provider.signedIn ? "" : " (not signed in)"}`, provider.id));
    select.value = state.chooserProvider || "";
    select.hidden = providers.length < 2;
    if (!$("voice-chooser").open || !state.chooserProvider) return;
    const library = state.library.get(state.chooserProvider);
    if (!library) {
      loadLibrary(state.chooserProvider);
      return;
    }
    const status = $("voice-status");
    const list = $("voice-list");
    list.innerHTML = "";
    if (library.loading) return void (status.textContent = "Loading the voices…");
    if (library.error) return void (status.textContent = `Couldn't list the voices: ${library.error}`);
    const find = $("voice-find").value.trim().toLowerCase();
    const male = $("voice-male").checked;
    const female = $("voice-female").checked;
    const shown = library.voices.filter((entry) => {
      if (find && !String(entry.name || entry.id).toLowerCase().includes(find)) return false;
      if (entry.gender === "male" && !male) return false;
      if (entry.gender === "female" && !female) return false;
      return true;
    });
    const genders = library.voices.some((entry) => entry.gender === "male" || entry.gender === "female");
    $("voice-male").disabled = $("voice-female").disabled = !genders;
    status.textContent = `${shown.length} of ${library.voices.length} voices.`;
    for (const entry of shown.slice(0, 300)) list.appendChild(voiceRow(entry));
  }

  function voiceRow(entry) {
    const voice = joinVoice(state.chooserProvider, String(entry.id));
    const li = document.createElement("li");
    const avatar = document.createElement("img");
    avatar.className = "voice-avatar";
    avatar.alt = "";
    if (entry.avatar) avatar.src = entry.avatar;
    else avatar.style.visibility = "hidden";
    const name = document.createElement("span");
    name.className = "voice-name";
    name.textContent = entry.name || entry.id;
    if (entry.gender) name.append(` · ${entry.gender}`);
    const play = document.createElement("button");
    play.className = "icon-btn";
    play.textContent = "▶";
    play.title = "Play a sample";
    play.disabled = !entry.sample;
    play.addEventListener("click", () => playSample(entry.sample, play));
    li.append(avatar, name, play);
    for (const part of ["heading", "body"]) {
      const use = document.createElement("button");
      use.className = "small-btn";
      const current = state.voices[part] === voice;
      use.textContent = current ? (part === "heading" ? "Headings ✓" : "Body ✓") : part === "heading" ? "Use for headings" : "Use for body";
      use.disabled = current;
      use.addEventListener("click", () => saveVoice(part, voice));
      li.append(use);
    }
    return li;
  }

  async function loadLibrary(providerId) {
    const provider = getProvider(providerId);
    if (!provider) return;
    state.library.set(providerId, { voices: null, loading: true, error: null });
    renderChooser();
    try {
      const voices = await provider.listVoices();
      state.library.set(providerId, { voices: Array.isArray(voices) ? voices : [], loading: false, error: null });
    } catch (err) {
      state.library.set(providerId, { voices: null, loading: false, error: err.message });
    }
    renderVoicesCard();
  }

  let sample = null;
  function playSample(url, button) {
    if (sample) {
      sample.audio.pause();
      sample.button.textContent = "▶";
      const same = sample.button === button;
      sample = null;
      if (same) return;
    }
    const audio = new Audio(url);
    sample = { audio, button };
    button.textContent = "■";
    audio.addEventListener("ended", () => {
      button.textContent = "▶";
      if (sample?.audio === audio) sample = null;
    });
    audio.play().catch((err) => {
      button.textContent = "▶";
      log(`Couldn't play the sample: ${err.message}`, "err");
    });
  }

  /** Saves one voice, or the speed, in config.json on manuscript (one commit). */
  async function saveNarration(change, message) {
    const repo = state.repo;
    await requireAccess(repo);
    let config = null;
    const result = await app.gh().commitToBranch(repo, MANUSCRIPT_BRANCH, async ({ readText }) => {
      const text = await readText("config.json");
      if (text === null) throw new Error(`${repo} has no config.json on ${MANUSCRIPT_BRANCH}.`);
      const updated = change(text);
      config = JSON.parse(updated);
      return updated === text ? null : { message, putText: { "config.json": updated } };
    });
    if (state.repo === repo && config) setVoicesFrom(config);
    return result;
  }

  async function saveVoice(part, voice) {
    const before = state.voices[part];
    state.voices = { ...state.voices, [part]: voice };
    renderVoicesCard();
    try {
      await saveNarration((text) => withNarrationVoice(text, part, voice), `Narration: ${part} voice ${voice} (Author Tools)`);
      log(`Set ${state.repo}'s ${part} voice to ${voiceEntry(voice)?.name || voice}.`, "ok");
    } catch (err) {
      state.voices = { ...state.voices, [part]: before };
      log(`Couldn't save the voice: ${err.message}`, "err");
    }
    renderVoicesCard();
  }

  $("voice-speed").addEventListener("change", async () => {
    const raw = $("voice-speed").value.trim();
    const speed = raw === "" ? null : Number(raw);
    if (speed !== null && !(speed >= 0.5 && speed <= 2)) {
      log("The speed must be from 0.5 to 2.", "err");
      $("voice-speed").value = state.speed ?? "";
      return;
    }
    try {
      await saveNarration((text) => withNarrationSpeed(text, speed), `Narration: speed ${speed ?? "the narrator's own"} (Author Tools)`);
      log(`Set ${state.repo}'s narration speed to ${speed ?? "the narrator's own"}.`, "ok");
    } catch (err) {
      log(`Couldn't save the speed: ${err.message}`, "err");
    }
    renderVoicesCard();
  });
  $("voice-chooser").addEventListener("toggle", () => renderChooser());
  $("voice-provider").addEventListener("change", () => {
    state.chooserProvider = $("voice-provider").value;
    renderChooser();
  });
  for (const id of ["voice-find", "voice-male", "voice-female"]) $(id).addEventListener("input", () => renderChooser());

  // ----- The commit queue -------------------------------------------------------------

  async function refreshPending() {
    state.pending = await allPending();
    renderPending();
    if (state.repo) {
      // A clip waiting to commit has audio: the counts and what "missing" takes change with the queue.
      renderSelection();
      renderGenerate();
      renderClips();
    }
  }

  function renderPending() {
    const mine = state.pending.filter((clip) => clip.repo === state.repo);
    const others = state.pending.length - mine.length;
    $("pending-card").classList.toggle("empty", state.pending.length === 0);
    $("pending-count").textContent = state.pending.length ? `(${mine.length}${others ? `, plus ${others} for other books` : ""})` : "(none)";
    const list = $("pending-list");
    list.innerHTML = "";
    for (const clip of state.pending.slice(0, 200)) {
      const li = document.createElement("li");
      const idEl = document.createElement("span");
      idEl.className = "id";
      idEl.textContent = clip.id;
      const meta = document.createElement("span");
      meta.className = "meta";
      meta.textContent = `${clip.repo === state.repo ? "" : `${clip.repo} · `}${formatBytes(clip.bytes.byteLength)}${clip.ms ? ` · ${formatMs(clip.ms)}` : ""}${clip.voice ? ` · ${clip.voice}` : ""} · from ${clip.source}`;
      const play = playButton(async () => clip.bytes);
      const remove = document.createElement("button");
      remove.className = "icon-btn";
      remove.textContent = "×";
      remove.title = "Don't commit this clip";
      remove.addEventListener("click", async () => {
        await removePending([clip.key]);
        refreshPending();
      });
      li.append(document.createElement("span"), idEl, meta, play, remove);
      if (clip.error) {
        const err = document.createElement("span");
        err.className = "err";
        err.textContent = clip.error;
        li.appendChild(err);
      }
      list.appendChild(li);
    }
  }

  // Every audio-branch commit goes through this lock, so clip batches,
  // deletions and JSON writes from this tab never race each other.
  let commitLock = Promise.resolve();
  function withCommitLock(fn) {
    const run = commitLock.then(fn);
    commitLock = run.catch(() => {});
    return run;
  }

  function scheduleCommit(force = false) {
    if (force) state.forceCommit = true;
  }

  async function commitTick() {
    if (state.committing || !app.gh()) return;
    const pending = await allPending();
    state.pending = pending;
    if (!pending.length) {
      state.forceCommit = false;
      renderPending();
      return;
    }
    const oldest = Math.min(...pending.map((clip) => clip.queuedAt));
    const due = state.forceCommit || pending.length >= BATCH_MAX || Date.now() - oldest >= BATCH_WAIT_MS;
    if (!due) {
      const wait = Math.ceil((BATCH_WAIT_MS - (Date.now() - oldest)) / 1000);
      $("commit-status").textContent = `Next commit in about ${wait}s, or press Commit now.`;
      renderPending();
      return;
    }
    state.committing = true;
    state.forceCommit = false;
    const repo = pending[0].repo;
    const batch = pending.filter((clip) => clip.repo === repo).slice(0, BATCH_MAX);
    const keys = batch.map((clip) => clip.key);
    try {
      await requireAccess(repo);
      const result = await withCommitLock(() =>
        app.gh().saveClips(repo, batch, [], (text) => {
          $("commit-status").textContent = `${repo}: ${text}`;
        }),
      );
      // A clip queued again while this batch was committing is newer: keep it.
      const now = await allPending();
      const committedKeys = keys.filter((key) => {
        const current = now.find((clip) => clip.key === key);
        const original = batch.find((clip) => clip.key === key);
        return current && current.queuedAt === original.queuedAt;
      });
      await removePending(committedKeys);
      $("commit-status").textContent = `Committed ${batch.length} clip(s) to ${repo} at ${new Date().toLocaleTimeString()}.`;
      log(`Committed ${batch.length} clip(s) to ${repo}${result ? ` (${result.commitSha.slice(0, 7)})` : ""}.`, "ok");
      if (repo === state.repo) await refresh();
    } catch (err) {
      await markPendingError(keys, err.message);
      $("commit-status").textContent = `Commit failed; trying again shortly. ${err.message}`;
      log(`Commit to ${repo} failed: ${err.message}`, "err");
      // Don't hammer GitHub: wait one batch period before the next try.
      await new Promise((resolve) => setTimeout(resolve, BATCH_WAIT_MS));
    } finally {
      state.committing = false;
      await refreshPending();
    }
  }

  $("commit-now").addEventListener("click", () => {
    scheduleCommit(true);
    commitTick();
  });

  window.addEventListener("beforeunload", (event) => {
    if (state.pending.length) {
      // The clips are kept and committed next time, but say so.
      event.preventDefault();
      event.returnValue = "";
    }
  });

  // ----- The extension bridge. The VoiceWave Narration extension's content script
  // (extension/content/managerBridge.js) relays calls with window.postMessage. -----

  const handlers = {
    async hello({ version }) {
      setExtensionConnected(true);
      return status();
    },

    async status() {
      return status();
    },

    async openRepo({ repo }) {
      await app.openRepo(repo, { tab: "audio" });
      return { ok: true };
    },

    /** Every clip id the book has, committed or waiting to be. */
    async listClips({ repo }) {
      await requireAccess(repo);
      const { files, commitSha } = await app.gh().branchFiles(repo, AUDIO_BRANCH);
      const ids = new Set(
        Object.keys(files)
          .map((name) => CLIP_NAME.exec(name))
          .filter(Boolean)
          .map((match) => match[1]),
      );
      for (const clip of await allPending()) {
        if (clip.repo === repo) ids.add(clip.id);
      }
      if (app.repo() !== repo) app.openRepo(repo, { tab: "audio" }).catch(() => {});
      return { branchExists: Boolean(commitSha), ids: [...ids] };
    },

    // voice, role and speed come from extension 0.4 and later; older ones leave them out.
    async queueClip({ repo, id, base64, ms, voice, role, speed }) {
      await requireAccess(repo);
      if (!CLIP_ID.test(id || "")) throw new Error(`"${id}" isn't a clip id.`);
      const bytes = bytesFromBase64(base64);
      if (!looksLikeMp3(bytes)) throw new Error("The clip isn't MP3, so it wasn't saved.");
      await addPending({
        repo,
        id,
        bytes,
        ms: ms || null,
        source: "VoiceWave",
        voice: typeof voice === "string" && voice ? voice : null,
        role: role === "heading" || role === "body" ? role : null,
        speed: typeof speed === "number" ? speed : null,
      });
      await refreshPending();
      return { queued: true, pending: state.pending.length };
    },

    async readJson({ repo, name }) {
      if (!JSON_FILES.has(name)) throw new Error(`${name} isn't a file this page reads.`);
      await requireAccess(repo);
      return app.gh().readJson(repo, name);
    },

    /**
     * config.json's "narration" on manuscript (what Stage builds), for the
     * Page Narration extension: { narration, branch }.
     */
    async readConfigNarration({ repo }) {
      await requireAccess(repo);
      const file = await app.gh().fileAt(repo, "config.json", MANUSCRIPT_BRANCH);
      if (!file) throw new Error(`${repo} has no config.json on ${MANUSCRIPT_BRANCH}.`);
      let config;
      try {
        config = JSON.parse(file.text);
      } catch (err) {
        throw new Error(`config.json on ${MANUSCRIPT_BRANCH} isn't valid JSON: ${err.message}`);
      }
      return { narration: config?.narration ?? null, branch: MANUSCRIPT_BRANCH };
    },

    /** Sets a narration voice in config.json on manuscript (Page Narration's Set as … voice). */
    async setNarrationVoice({ repo, role, voice }) {
      await requireAccess(repo);
      let narration = null;
      const result = await app.gh().commitToBranch(repo, MANUSCRIPT_BRANCH, async ({ readText }) => {
        const text = await readText("config.json");
        if (text === null) throw new Error(`${repo} has no config.json on ${MANUSCRIPT_BRANCH}.`);
        const updated = withNarrationVoice(text, role, voice);
        narration = JSON.parse(updated).narration;
        return updated === text ? null : { message: `Narration: ${role} voice ${voice} (Author Tools)`, putText: { "config.json": updated } };
      });
      if (result) log(`Set ${repo}'s ${role} voice to ${voice} in config.json on ${MANUSCRIPT_BRANCH}.`, "ok");
      return { narration, branch: MANUSCRIPT_BRANCH, changed: Boolean(result) };
    },

    async writeJson({ repo, name, data, version }) {
      if (!JSON_FILES.has(name)) throw new Error(`${name} isn't a file this page writes.`);
      await requireAccess(repo);
      const result = await withCommitLock(() => app.gh().writeJson(repo, name, data, version));
      if (result.ok) log(`Saved ${name} for ${repo}.`, "ok");
      return result;
    },
  };

  function status() {
    return {
      // The name the extension looks for; kept from the audio manager.
      app: "availabooks-audio-manager",
      signedIn: Boolean(app.gh()),
      login: app.user()?.login || null,
      repo: app.repo(),
      pending: state.pending.length,
    };
  }

  function setExtensionConnected(connected) {
    state.extensionConnected = connected;
  }

  window.addEventListener("message", async (event) => {
    if (event.source !== window || event.origin !== location.origin) return;
    const message = event.data;
    if (!message || message.channel !== CHANNEL || message.direction !== "to-page") return;
    const reply = (body) => window.postMessage({ channel: CHANNEL, direction: "to-extension", id: message.id, ...body }, location.origin);
    const handler = handlers[message.call];
    if (!handler) {
      reply({ ok: false, error: `Unknown call: ${message.call}` });
      return;
    }
    try {
      reply({ ok: true, result: await handler(message.args || {}) });
    } catch (err) {
      reply({ ok: false, error: err.message, code: err.code || (err.status === 401 ? "signed_out" : undefined) });
    }
  });

  // Calls from this page to the extension, answered with direction "reply-to-page".
  const extensionCalls = new Map();
  let nextExtensionCall = 1;

  function callExtension(call, args, timeoutMs = 120000) {
    return new Promise((resolve, reject) => {
      const id = `page-${Date.now()}-${nextExtensionCall++}`;
      const timer = setTimeout(() => {
        extensionCalls.delete(id);
        reject(new Error("No answer. Reload this page and try again."));
      }, timeoutMs);
      extensionCalls.set(id, (reply) => {
        clearTimeout(timer);
        if (reply.ok) resolve(reply.result);
        else reject(new Error(reply.error || "That didn't work."));
      });
      window.postMessage({ channel: CHANNEL, direction: "to-extension", type: "extension-call", id, call, args }, location.origin);
    });
  }

  window.addEventListener("message", (event) => {
    if (event.source !== window || event.origin !== location.origin) return;
    const message = event.data;
    if (!message || message.channel !== CHANNEL || message.direction !== "reply-to-page") return;
    const done = extensionCalls.get(message.id);
    if (done) {
      extensionCalls.delete(message.id);
      done(message);
    }
  });

  /** Starts the committer and tells an already-loaded content script the page is ready. */
  function start() {
    connectHelper({ log });
    refreshPending().catch((err) => log(`Couldn't read the commit queue: ${err.message}`, "err"));
    setInterval(() => commitTick().catch((err) => log(err.message, "err")), COMMIT_CHECK_MS);
    window.postMessage({ channel: CHANNEL, direction: "to-extension", type: "page-ready" }, location.origin);
  }

  return { show, refresh, start, scheduleCommit, get clips() { return state.clips; } };
}

function formatBytes(bytes) {
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function formatMs(ms) {
  if (!ms) return "";
  const seconds = Math.round(ms / 1000);
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}
