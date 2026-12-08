// Page Narration's service worker. The staged book's pages (content/onPage.js)
// ask it to load the book (PAGE_HELLO) and to make clips (PAGE_GENERATE); it
// makes each with VoiceWave, through the open VoiceWave tab (voicewave.js),
// and hands it to Author Tools (manager.js), which commits it to the book's
// audio branch. The job (state.js) is in storage, where the pages read it.

import { getJob, setJob, setLoadProgress } from "./state.js";
import { askForClips, clearQueue, nextItem } from "./queue.js";
import { chooseNarration, configIsComplete, narrationFromConfig } from "./voices.js";
import { generateClip, listVoices, findVoicewaveTab } from "./voicewave.js";
import { managerCall, openManager, findManagerTab } from "./manager.js";
import { mp3DurationMs } from "./audio.js";
import { getSettings } from "./settings.js";
import { currentPronunciations } from "./pronunciations.js";

// The toolbar button opens the Options page (VoiceWave's requests, pacing).
chrome.action.onClicked.addListener(() => chrome.runtime.openOptionsPage());

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  handleMessage(message, sender)
    .then(sendResponse)
    .catch((err) => sendResponse({ ok: false, error: err.message }));
  return true;
});

async function handleMessage(message, sender) {
  switch (message?.type) {
    case "PAGE_HELLO":
      return pageHello(sender?.tab, Boolean(message.refresh), message.load !== false);
    case "PAGE_GENERATE":
      return pageGenerate(message.ids);
    case "RESUME":
      return startRun();
    case "PAUSE":
      return updateJob((job) => ({ ...job, running: false }));
    case "CLEAR_QUEUE":
      return updateJob((job) => clearQueue(job));
    case "OPEN_MANAGER":
      await openManager();
      return { ok: true };
    case "OPEN_VOICEWAVE": {
      const { origin } = await getSettings();
      await chrome.tabs.create({ url: origin });
      return { ok: true };
    }
    case "LIST_VOICES":
      return { ok: true, voices: await listVoices(await voicewaveTab()) };
    default:
      return { ok: false, error: `Unknown message type: ${message?.type}` };
  }
}

// ---------------------------------------------------------------------------
// Job updates, through one queue so the run's writes and the pages' requests
// never overwrite each other.
// ---------------------------------------------------------------------------

let updateQueue = Promise.resolve();

function updateJob(change) {
  const run = updateQueue.then(async () => {
    const job = await getJob();
    if (!job) return { ok: false, error: "No book is loaded. Open a page of the staged book." };
    const updated = change(job);
    await setJob(updated);
    return { ok: true, job: updated };
  });
  updateQueue = run.catch(() => {});
  return run;
}

function updateItems(change) {
  return updateJob((job) => ({
    ...job,
    chapters: job.chapters.map((chapter, chapterIndex) => ({
      ...chapter,
      items: chapter.items.map((item) => change(item, chapterIndex)),
    })),
  }));
}

// ---------------------------------------------------------------------------
// Loading the book
// ---------------------------------------------------------------------------

const CLIP_CHECK_MS = 30000;

/** Reads the whole book through the page's content/extractBook.js. */
async function extract(tab) {
  const message = { type: "AVAILABOOKS_EXTRACT_BOOK" };
  let response = await chrome.tabs.sendMessage(tab.id, message).catch(() => null);
  if (!response) {
    // Open since before the extension was (re)loaded.
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["content/extractBook.js"] }).catch(() => {});
    response = await chrome.tabs.sendMessage(tab.id, message).catch(() => null);
  }
  if (!response) throw new Error("Couldn't read this book. Reload the page and try again.");
  if (!response.ok) throw new Error(response.error);
  return response;
}

/** config.json's narration, as staged (book.json carries config.json). */
async function stagedNarration(siteBase) {
  try {
    const response = await fetch(`${siteBase}/book.json`, { cache: "no-cache" });
    return response.ok ? narrationFromConfig(await response.json()) : null;
  } catch {
    return null;
  }
}

async function existingClips(repository) {
  const { ids } = await managerCall("listClips", { repo: repository });
  return new Set(ids);
}

/**
 * Loads the book the tab shows: its chapters' clips, its voices, and which
 * clips exist (asked of Author Tools; the job says when it couldn't).
 */
async function loadBook(tab) {
  await setLoadProgress("Reading the book's chapters…");
  try {
    const response = await extract(tab);
    const narration = await stagedNarration(response.siteBase);
    let exists = new Set();
    let clipsChecked = false;
    let error = null;
    if (response.repository) {
      await setLoadProgress("Asking Author Tools which clips exist…");
      try {
        exists = await existingClips(response.repository);
        clipsChecked = true;
      } catch (err) {
        error = err.message;
      }
    } else {
      error = "Couldn't tell which GitHub repository this book is in. Stage it again from Author Tools.";
    }
    const previous = await getJob();
    const job = {
      slug: response.slug,
      audioSlug: response.audioSlug,
      repository: response.repository,
      bookTitle: response.bookTitle,
      url: response.url,
      siteBase: response.siteBase,
      siteBuiltAt: response.siteBuiltAt,
      narration,
      clipsChecked,
      lastClipCheck: clipsChecked ? Date.now() : 0,
      voicewaveTabId: previous?.voicewaveTabId ?? null,
      running: false,
      error,
      runStartedAt: 0,
      chapters: response.chapters.map((chapter) => ({
        ...chapter,
        items: chapter.items.map((item) => ({
          ...item,
          hasExistingAudio: exists.has(item.id),
          selected: false,
          status: "pending",
          error: null,
          priority: null,
        })),
      })),
    };
    await updateQueue;
    await setJob(job);
    return { ok: true, job };
  } catch (err) {
    return { ok: false, error: err.message };
  } finally {
    await setLoadProgress(null);
  }
}

// ---------------------------------------------------------------------------
// The pages
// ---------------------------------------------------------------------------

function jobHasPage(job, url) {
  return Boolean(job?.siteBase && String(url || "").startsWith(`${job.siteBase}/`));
}

async function siteBuiltAt(job) {
  try {
    const response = await fetch(`${new URL(job.siteBase).origin}/${job.slug}/build.json`, { cache: "no-cache" });
    return response.ok ? (await response.json()).builtAt || null : null;
  } catch {
    return null;
  }
}

async function refreshClips(job) {
  const exists = await existingClips(job.repository);
  await updateItems((item) => ({ ...item, hasExistingAudio: exists.has(item.id) }));
  await updateJob((current) => ({
    ...current,
    clipsChecked: true,
    lastClipCheck: Date.now(),
    error: current.clipsChecked ? current.error : null,
  }));
}

/** Author Tools' tab: { open, signedIn, login, pending } (or an error). */
async function managerStatus() {
  if ((await findManagerTab()) == null) return { open: false };
  try {
    return { open: true, ...(await managerCall("status")) };
  } catch (err) {
    return { open: true, error: err.message };
  }
}

async function voicewaveOpen() {
  const { origin } = await getSettings();
  return (await chrome.tabs.query({ url: `${origin}/*` })).length > 0;
}

let helloRun = Promise.resolve();

/**
 * A staged book's page opened, or asks again. Makes the job this book
 * (loading it, unless another book's clips are being made, or `load` is
 * false), reloads it when it was staged again since, and asks Author Tools
 * which clips exist every CLIP_CHECK_MS (now, with refresh).
 * @returns {Promise<{ ok: boolean, state?: "ready" | "other-book", bookTitle?: string, running?: boolean,
 *   manager?: any, voicewave?: boolean, narration?: any, error?: string }>}
 */
function pageHello(tab, refresh, load) {
  const run = helloRun.then(() => helloFor(tab, refresh, load));
  helloRun = run.catch(() => {});
  return run;
}

async function helloFor(tab, refresh, load) {
  if (!tab?.id || !/^https:\/\/[^/]+\.github\.io\//.test(tab.url || "")) {
    return { ok: false, error: "Page Narration works on a staged book (<owner>.github.io/<repo>/)." };
  }
  const [manager, voicewave] = await Promise.all([managerStatus(), voicewaveOpen()]);
  let job = await getJob();
  if (!jobHasPage(job, tab.url)) {
    if (job && (job.running || !load)) {
      return { ok: true, state: "other-book", bookTitle: job.bookTitle, running: Boolean(job.running), manager, voicewave };
    }
    const loaded = await loadBook(tab);
    if (!loaded.ok) return { ok: false, error: loaded.error, manager, voicewave };
    job = loaded.job;
    if (!jobHasPage(job, tab.url)) return { ok: true, state: "other-book", bookTitle: job.bookTitle, running: false, manager, voicewave };
  } else if (!job.running) {
    const builtAt = await siteBuiltAt(job);
    if (builtAt && builtAt !== job.siteBuiltAt) {
      const loaded = await loadBook(tab);
      if (!loaded.ok) return { ok: false, error: loaded.error, manager, voicewave };
      job = loaded.job;
    } else if (job.repository && manager.signedIn && (refresh || !job.clipsChecked || Date.now() - (job.lastClipCheck || 0) > CLIP_CHECK_MS)) {
      await refreshClips(job).catch(() => {});
    }
  }
  // The worker was stopped mid-run (Chrome suspends idle workers): carry on.
  if (job.running && !processing) startLoop();
  const narration = await narrationFor(await getJob()).catch(() => null);
  return { ok: true, state: "ready", manager, voicewave, narration };
}

/** Makes the clips asked for on the page, ahead of the rest of the queue. */
async function pageGenerate(ids) {
  if (!Array.isArray(ids) || ids.length === 0) return { ok: false, error: "Nothing to make." };
  const result = await updateJob((job) => askForClips(job, ids, Date.now()));
  if (!result.ok) return result;
  return startRun();
}

// ---------------------------------------------------------------------------
// Voices
// ---------------------------------------------------------------------------

const BRANCH_NARRATION_MAX_AGE_MS = 60000;
let branchNarration = { repo: null, data: null, at: 0 };

/**
 * The voices and speed to narrate with (voices.js): config.json's, as
 * staged, and for a role it leaves out, narration.json's on the audio branch.
 */
async function narrationFor(job) {
  if (!job) return null;
  let fromBranch = null;
  if (!configIsComplete(job.narration) && job.repository) {
    const fresh = branchNarration.repo === job.repository && Date.now() - branchNarration.at < BRANCH_NARRATION_MAX_AGE_MS;
    if (!fresh) {
      try {
        const { data } = await managerCall("readJson", { repo: job.repository, name: "narration.json" });
        branchNarration = { repo: job.repository, data: data || null, at: Date.now() };
      } catch {
        // Author Tools isn't open: config.json's voices only.
        branchNarration = { repo: job.repository, data: null, at: 0 };
      }
    }
    fromBranch = branchNarration.data;
  }
  return chooseNarration(job.narration, fromBranch);
}

async function voicewaveTab() {
  const job = await getJob();
  const { origin } = await getSettings();
  const tabId = await findVoicewaveTab(origin, job?.voicewaveTabId);
  if (job && job.voicewaveTabId !== tabId) await updateJob((current) => ({ ...current, voicewaveTabId: tabId }));
  return tabId;
}

// ---------------------------------------------------------------------------
// The run
// ---------------------------------------------------------------------------

let processing = false;

/** Starts (or resumes) making the queued clips, after checking it can. */
async function startRun() {
  const job = await getJob();
  if (!job) return { ok: false, error: "No book is loaded. Open a page of the staged book." };
  if (!job.repository) return { ok: false, error: "This book's repository isn't known. Stage it again from Author Tools." };
  const queued = job.chapters.flatMap((chapter) => chapter.items).filter((item) => item.selected && item.status === "pending");
  if (queued.length === 0) return { ok: true, job };
  try {
    // Fails early, with the reason, when Author Tools isn't open or signed in.
    await managerCall("listClips", { repo: job.repository });
    await voicewaveTab();
  } catch (err) {
    return { ok: false, error: err.message };
  }
  if (!job.clipsChecked) await refreshClips(job).catch(() => {});
  const narration = await narrationFor(job);
  for (const role of ["heading", "body"]) {
    if (!narration.voices[role] && queued.some((item) => item.role === role)) {
      return {
        ok: false,
        error: `This book has no ${role} voice. Set "narration": { "voices": { "heading": "…", "body": "…" } } in config.json and stage the book again.`,
      };
    }
  }
  const result = await updateJob((current) =>
    current.running ? current : { ...current, running: true, error: null, runStartedAt: Date.now() },
  );
  if (!processing) startLoop();
  return result;
}

function startLoop() {
  processing = true;
  runLoop().finally(() => {
    processing = false;
  });
}

async function runLoop() {
  // Chrome suspends an idle service worker after ~30 s; an extension API call counts as activity.
  const keepAlive = setInterval(() => chrome.runtime.getPlatformInfo(), 20000);
  try {
    for (;;) {
      const job = await getJob();
      if (!job || !job.running) return;
      const next = nextItem(job);
      if (!next) {
        await updateJob((current) => ({ ...current, running: false }));
        return;
      }
      const { chapterIndex, item } = next;
      if (!item.text) {
        await setItemStatus(chapterIndex, item.id, "failed", "No text on the page for this item.");
        continue;
      }

      // The same text elsewhere in the book is the same clip: reuse one made in this run.
      const twin = job.chapters
        .flatMap((chapter) => chapter.items)
        .find((other) => other.id === item.id && other.status === "done" && other.audioVersion >= job.runStartedAt);
      if (twin) {
        await setItemStatus(chapterIndex, item.id, "done", null, { audioVersion: twin.audioVersion, hasExistingAudio: true });
        continue;
      }

      let narration;
      try {
        narration = await narrationFor(job);
      } catch (err) {
        await stopRun(err.message);
        return;
      }
      const voice = narration.voices[item.role];
      if (!voice) {
        await stopRun(`This book has no ${item.role} voice. Set it in config.json ("narration.voices.${item.role}") and stage the book again.`);
        return;
      }

      await setItemStatus(chapterIndex, item.id, "generating");
      let audioBase64;
      try {
        audioBase64 = await generateClip(await voicewaveTab(), item.text, voice, {
          midParagraph: item.midParagraph,
          pronunciations: await currentPronunciations(job.repository, job.audioSlug).catch(() => []),
          speed: narration.speed,
        });
      } catch (err) {
        await setItemStatus(chapterIndex, item.id, "failed", err.message);
        if (err.fatal) {
          await stopRun(err.message);
          return;
        }
        await sleep(1000);
        continue;
      }

      await setItemStatus(chapterIndex, item.id, "uploading");
      try {
        await managerCall("queueClip", {
          repo: job.repository,
          id: item.id,
          base64: audioBase64,
          ms: mp3DurationMs(audioBase64),
          voice,
          role: item.role,
          speed: narration.speed,
        });
      } catch (err) {
        await setItemStatus(chapterIndex, item.id, "failed", err.message);
        if (err.fatal) {
          await stopRun(err.message);
          return;
        }
        await sleep(1000);
        continue;
      }

      await setItemStatus(chapterIndex, item.id, "done", null, { audioVersion: Date.now(), hasExistingAudio: true });
      const settings = await getSettings();
      await sleep(settings.delayMs);
    }
  } finally {
    clearInterval(keepAlive);
  }
}

function stopRun(error) {
  return updateJob((job) => ({ ...job, running: false, error }));
}

function setItemStatus(chapterIndex, id, status, error = null, extra = {}) {
  if (status === "failed") console.warn(`Narration failed for ${id}: ${error}`);
  // Made or failed: no longer queued.
  const finished = status === "done" || status === "failed" ? { selected: false, priority: null } : {};
  return updateItems((item, index) => (index === chapterIndex && item.id === id ? { ...item, status, error, ...finished, ...extra } : item));
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
