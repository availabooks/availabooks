// The Audio step: a book's narration clips, listed in book order from the
// staged build's clip-order.json, each with an Upload button; the commit
// queue for the audio branch; and the bridge to the VoiceWave Narration
// extension. Moved
// from the retired audio-manager app, which this page replaces (the
// extension still finds it by the availabooks-audio-manager meta tag).

import { AUDIO_BRANCH, CLIPS_FILE, CLIP_NAME, MANUSCRIPT_BRANCH, SITE_BRANCH, parseClips, bytesFromBase64 } from "../github.js";
import { withNarrationVoice } from "../book-config.js";
import { addPending, allPending, removePending, markPendingError } from "./queue.js";
import { looksLikeMp3, durationMs } from "./mp3.js";

// Clips gather for this long before a commit, so a run makes a commit every
// few clips instead of one per clip. Uploads from this page commit at once.
const BATCH_WAIT_MS = 20000;
const BATCH_MAX = 25;
const COMMIT_CHECK_MS = 3000;
const CLIP_PAGE = 300;
// Written by the build (build/build.js): every chapter's clips in reading order.
const CLIP_ORDER_FILE = "clip-order.json";

// JSON files the extension may read and write on a book's audio branch.
const NARRATION_FILE = "narration.json";
const JSON_FILES = new Set([NARRATION_FILE, "pronunciations.json"]);
const CLIP_ID = /^[0-9a-z]{4,12}(?:-[0-9]+)?$/;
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
 * @param {(repo: string) => Promise<string>} app.bookUrl - Where the published book is.
 * @param {(text: string, kind?: string) => void} app.log
 */
export function createAudioPanel(app) {
  const { log, requireAccess } = app;
  const state = {
    repo: null, // the book shown in the tab
    files: {},
    clips: {},
    narration: null, // narration.json: the voices the extension uses for this book
    order: null, // the staged build's clip-order.json: { commit, chapters: [{ page, title, clips: [{ id, text }] }] }
    branchExists: false,
    pending: [],
    committing: false,
    forceCommit: false,
    clipLimit: CLIP_PAGE,
    selected: new Set(),
    extensionConnected: false,
  };

  // ----- The book's clips ---------------------------------------------------------

  async function show(repo) {
    if (state.repo !== repo) {
      state.selected.clear();
      state.clipLimit = CLIP_PAGE;
      $("clip-filter").value = "";
      state.order = null;
    }
    state.repo = repo;
    $("repo-branch-link").href = `https://github.com/${repo}/tree/${AUDIO_BRANCH}`;
    $("open-book-status").textContent = "";
    await refresh();
  }

  async function refresh() {
    const repo = state.repo;
    if (!repo || !app.gh()) return;
    $("repo-summary").textContent = "Loading…";
    try {
      const [{ files, commitSha }, orderFile] = await Promise.all([
        app.gh().branchFiles(repo, AUDIO_BRANCH),
        app.gh().fileAt(repo, CLIP_ORDER_FILE, SITE_BRANCH).catch(() => null),
      ]);
      const clips = files[CLIPS_FILE] ? parseClips(await app.gh().blobText(repo, files[CLIPS_FILE].sha)) : {};
      const narration = files[NARRATION_FILE] ? parseJson(await app.gh().blobText(repo, files[NARRATION_FILE].sha)) : null;
      if (state.repo !== repo) return;
      state.files = files;
      state.clips = clips;
      state.narration = narration;
      const order = orderFile ? parseJson(orderFile.text) : null;
      state.order = Array.isArray(order?.chapters) ? order : null;
      state.branchExists = Boolean(commitSha);
    } catch (err) {
      $("repo-summary").textContent = err.message;
      log(err.message, "err");
      return;
    }
    renderSummary();
    renderClips();
    await refreshPending();
  }

  function committedIds() {
    return Object.keys(state.files)
      .map((name) => CLIP_NAME.exec(name))
      .filter(Boolean)
      .map((match) => match[1])
      .sort();
  }

  function renderSummary() {
    const ids = committedIds();
    const bytes = ids.reduce((sum, id) => sum + (state.files[`${id}.mp3`]?.size || 0), 0);
    const ms = ids.reduce((sum, id) => sum + (state.clips[id]?.ms || 0), 0);
    const inBook = bookClipIds();
    const have = new Set(ids);
    const coverage = inBook.length ? `${inBook.filter((id) => have.has(id)).length} of the book's ${inBook.length} clips have audio. ` : "";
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
    } else if (state.branchExists) {
      parts.push("No voices saved for this book yet. The narration extension saves them when you start recording.");
    }
    $("narration-voices").textContent = parts.join(" ");
  }

  /** The staged book's clip ids, in book order. */
  function bookClipIds() {
    return (state.order?.chapters || []).flatMap((chapter) => (chapter.clips || []).map((clip) => clip.id));
  }

  /**
   * The list as groups: each chapter of the staged book with its clips, then
   * the audio branch's clips the book doesn't use. Without clip-order.json
   * (not staged since it was added), just the audio branch's clips by id.
   */
  function clipGroups() {
    const listed = new Set();
    const groups = [];
    for (const chapter of state.order?.chapters || []) {
      const clips = (chapter.clips || []).filter((clip) => CLIP_ID.test(clip.id || ""));
      for (const clip of clips) listed.add(clip.id);
      groups.push({ title: chapter.title || chapter.page, clips });
    }
    const extra = committedIds().filter((id) => !listed.has(id));
    if (extra.length) {
      groups.push({
        title: state.order ? "On the audio branch, but not in the staged book" : "On the audio branch",
        extra: Boolean(state.order),
        clips: extra.map((id) => ({ id, text: "" })),
      });
    }
    return groups;
  }

  function renderClipSource() {
    const order = state.order;
    $("clip-source").textContent = order
      ? `In book order, from the staged copy${order.commit ? ` (manuscript ${String(order.commit).slice(0, 7)})` : ""}. ` +
        "After changing the book, stage it again to update this list."
      : "Stage the book (step 6) to list its clips in book order, each with its words. Until then, these are the clips " +
        "already on the audio branch, by id. (A book with narration off has no clips to list.)";
  }

  function renderClips() {
    renderClipSource();
    const filter = $("clip-filter").value.trim().toLowerCase();
    const missingOnly = $("clip-missing-only").checked;
    const committed = new Set(committedIds());
    const pending = new Map(state.pending.filter((clip) => clip.repo === state.repo).map((clip) => [clip.id, clip]));
    const matches = (clip) =>
      (!missingOnly || (!committed.has(clip.id) && !pending.has(clip.id))) &&
      (!filter ||
        clip.id.includes(filter) ||
        (clip.text || "").toLowerCase().includes(filter) ||
        (state.clips[clip.id]?.voice || "").toLowerCase().includes(filter));

    const groups = clipGroups();
    const total = new Set(groups.flatMap((group) => group.clips.map((clip) => clip.id))).size;
    $("clip-count").textContent = `(${total})`;
    const list = $("clip-list");
    list.innerHTML = "";
    let shown = 0;
    let hidden = 0;
    for (const group of groups) {
      const clips = group.clips.filter(matches);
      if (!clips.length) continue;
      const head = document.createElement("li");
      head.className = "clip-chapter";
      const recorded = group.clips.filter((clip) => committed.has(clip.id)).length;
      head.textContent = group.extra || !state.order ? `${group.title} (${group.clips.length})` : `${group.title} · ${recorded} of ${group.clips.length} have audio`;
      if (group.extra) {
        const all = document.createElement("button");
        all.className = "link-btn small";
        all.textContent = "select all";
        all.addEventListener("click", () => {
          for (const clip of group.clips) state.selected.add(clip.id);
          renderClips();
        });
        head.append(" ", all);
      }
      if (shown < state.clipLimit) list.appendChild(head);
      for (const clip of clips) {
        if (shown >= state.clipLimit) {
          hidden++;
          continue;
        }
        list.appendChild(clipRow(clip, committed.has(clip.id), pending.get(clip.id)));
        shown++;
      }
    }
    if (!total) {
      const li = document.createElement("li");
      li.className = "muted clip-chapter";
      li.textContent = "No clips yet.";
      list.appendChild(li);
    }
    $("clip-more").hidden = hidden === 0;
    $("delete-selected").disabled = state.selected.size === 0;
  }

  /** One clip's line: select (to delete), id, words and state, play, upload. */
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
    const body = document.createElement("span");
    body.className = "clip-body";
    if (clip.text) {
      const words = document.createElement("span");
      words.className = "words";
      words.textContent = clip.text;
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
    const repo = state.repo;
    const play = pendingClip
      ? playButton(async () => pendingClip.bytes)
      : isCommitted
        ? playButton(() => app.gh().blobBytes(repo, state.files[`${id}.mp3`].sha))
        : document.createElement("span");
    const upload = document.createElement("button");
    upload.className = "small-btn";
    upload.textContent = isCommitted || pendingClip ? "Replace" : "Upload";
    upload.title = `Choose an MP3 file to save as ${id}.mp3`;
    upload.addEventListener("click", () => chooseFileFor(id));
    li.append(box, idEl, body, play, upload);
    return li;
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
  $("clip-missing-only").addEventListener("change", () => {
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
    const repo = state.repo;
    $("delete-selected").disabled = true;
    try {
      await withCommitLock(() => app.gh().saveClips(repo, [], ids));
      log(`Deleted ${ids.length} clip(s) from ${repo}.`, "ok");
      state.selected.clear();
    } catch (err) {
      log(`Couldn't delete: ${err.message}`, "err");
    }
    await refresh();
  });

  // "Open the book": with the extension, it opens (or reuses) the book's tab and
  // loads it in the side panel with this repository; without, it just opens it.
  $("open-book").addEventListener("click", async () => {
    const repo = state.repo;
    if (!repo) return;
    // Opened straight from the click when there's no extension, so it isn't blocked.
    const tab = state.extensionConnected ? null : window.open("about:blank", "_blank");
    const url = await app.bookUrl(repo);
    if (!state.extensionConnected) {
      if (tab) tab.location = url;
      $("open-book-status").textContent = "Opened the book. Install the VoiceWave Narration extension to narrate it from here.";
      return;
    }
    $("open-book").disabled = true;
    $("open-book-status").textContent = "Opening the book and loading it in the extension…";
    try {
      const result = await callExtension("loadBook", { repo, url });
      const text = `Loaded “${result.bookTitle}” in the extension: ${result.chapters} chapters, ${result.clips} clips, ${result.missing} without audio. Open the extension's side panel to narrate.`;
      $("open-book-status").textContent = result.error ? `${text} ${result.error}` : text;
      log(`Loaded ${repo} in the extension (${result.missing} of ${result.clips} clips need audio).`, "ok");
    } catch (err) {
      $("open-book-status").textContent = err.message;
      log(`Couldn't load ${repo} in the extension: ${err.message}`, "err");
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

  // ----- The commit queue -------------------------------------------------------------

  async function refreshPending() {
    state.pending = await allPending();
    renderPending();
    if (state.repo) renderClips();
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
      if (!state.extensionConnected) log(`VoiceWave Narration extension connected (version ${version}).`, "ok");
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
    $("ext-status").textContent = connected ? "Extension connected" : "Extension not connected";
    $("ext-status").className = `pill ${connected ? "pill-on" : "pill-off"}`;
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
        reject(new Error("The extension didn't answer. Reload the extension and this page, then try again."));
      }, timeoutMs);
      extensionCalls.set(id, (reply) => {
        clearTimeout(timer);
        if (reply.ok) resolve(reply.result);
        else reject(new Error(reply.error || "The extension couldn't do that."));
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
