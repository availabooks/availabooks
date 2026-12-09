// Page Narration's service worker. The staged book's pages (content/onPage.js)
// ask it to load the book (PAGE_HELLO) and to make clips (PAGE_GENERATE); it
// makes each with VoiceWave, through the open VoiceWave tab (voicewave.js),
// and hands it to Author Tools (manager.js), which commits it to the book's
// audio branch. The job (state.js) is in storage, where the pages read it.

import { getJob, setJob, setLoadProgress } from "./state.js";
import { askForClips, clearQueue, nextItem } from "./queue.js";
import { chooseNarration, configIsComplete, narrationFromConfig } from "./voices.js";
import { generateClip, findVoicewaveTab } from "./voicewave.js";
import { managerCall, openManager, findManagerTab } from "./manager.js";
import { mp3DurationMs } from "./audio.js";
import { getSettings } from "./settings.js";
import { currentPronunciations } from "./pronunciations.js";
import { fetchVoiceLibrary } from "./voiceLibrary.js";
import { rememberClip } from "./clipCache.js";

// The toolbar button's popup (popup/) shows or hides the tools on a book's
// page, or says to open one.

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
    case "OPEN_OPTIONS":
      await chrome.runtime.openOptionsPage();
      return { ok: true };
    case "VOICE_LIBRARY":
      return { ok: true, voices: await fetchVoiceLibrary(await ensureVoicewave(), await getSettings()) };
    case "SET_VOICE":
      return setVoice(message.role, message.voice);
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

// ---------------------------------------------------------------------------
// Opening Author Tools and VoiceWave when they're needed and not open
// ---------------------------------------------------------------------------

// A tab the user closed isn't opened again by itself for this long (a
// button press still opens it).
const AUTO_OPEN_GAP_MS = 5 * 60 * 1000;
const lastAutoOpen = { manager: 0, voicewave: 0 };

/** Resolves once the tab has loaded (or after timeoutMs). */
function tabLoaded(tabId, timeoutMs = 30000) {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(onUpdated);
      resolve();
    };
    const onUpdated = (id, info) => {
      if (id === tabId && info.status === "complete") done();
    };
    const timer = setTimeout(done, timeoutMs);
    chrome.tabs.onUpdated.addListener(onUpdated);
    chrome.tabs.get(tabId).then((tab) => tab.status === "complete" && done(), done);
  });
}

/**
 * Author Tools' status, opening it in a background tab first when it isn't
 * open (at most every AUTO_OPEN_GAP_MS unless `force`), and waiting for it to
 * sign in with its saved token.
 */
async function ensureManager(force = false) {
  let status = await managerStatus();
  if (status.open && status.signedIn) return status;
  if (!status.open) {
    if (!force && Date.now() - lastAutoOpen.manager < AUTO_OPEN_GAP_MS) return status;
    lastAutoOpen.manager = Date.now();
    await setLoadProgress("Opening Author Tools…");
    const { managerUrl } = await getSettings();
    const tab = await chrome.tabs.create({ url: managerUrl, active: false });
    await tabLoaded(tab.id);
  } else if (!force) {
    return status; // open but signed out: the page says so
  }
  await setLoadProgress("Waiting for Author Tools to sign in…");
  for (let waited = 0; waited < 20000; waited += 1000) {
    status = await managerStatus();
    if (status.open && status.signedIn) break;
    await sleep(1000);
  }
  await setLoadProgress(null);
  return status;
}

/** The VoiceWave tab, opening one in the background when none is. */
async function ensureVoicewave() {
  try {
    return await voicewaveTab();
  } catch {
    lastAutoOpen.voicewave = Date.now();
    const { origin } = await getSettings();
    const tab = await chrome.tabs.create({ url: origin, active: false });
    await tabLoaded(tab.id);
    await sleep(1000); // its own scripts set the XSRF cookie
    await updateJob((current) => ({ ...current, voicewaveTabId: tab.id })).catch(() => {});
    return tab.id;
  }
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
  // Opened when the page is opened or returned to (load), not on the timed checks.
  const manager = load ? await ensureManager() : await managerStatus();
  const voicewave = await voicewaveOpen();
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

const NARRATION_MAX_AGE_MS = 60000;
let branchNarration = { repo: null, data: null, at: 0 };
let configNarration = { repo: null, data: null, at: 0 };

/**
 * config.json's narration on manuscript (what Stage builds), through Author
 * Tools, so a voice set there is used at once; null when Author Tools can't
 * say (the staged copy's is used then).
 */
async function manuscriptNarration(repo) {
  const fresh = configNarration.repo === repo && Date.now() - configNarration.at < NARRATION_MAX_AGE_MS;
  if (!fresh) {
    try {
      const { narration } = await managerCall("readConfigNarration", { repo });
      configNarration = { repo, data: narrationFromConfig({ narration }), at: Date.now() };
    } catch {
      configNarration = { repo, data: null, at: 0 };
    }
  }
  return configNarration.data;
}

/**
 * The voices and speed to narrate with (voices.js): config.json's (on
 * manuscript, else as staged), and for a role it leaves out, narration.json's
 * on the audio branch.
 */
async function narrationFor(job) {
  if (!job) return null;
  const fromConfig = (job.repository && (await manuscriptNarration(job.repository))) || job.narration;
  let fromBranch = null;
  if (!configIsComplete(fromConfig) && job.repository) {
    const fresh = branchNarration.repo === job.repository && Date.now() - branchNarration.at < NARRATION_MAX_AGE_MS;
    if (!fresh) {
      try {
        const { data } = await managerCall("readJson", { repo: job.repository, name: "narration.json" });
        branchNarration = { repo: job.repository, data: data || null, at: Date.now() };
      } catch {
        branchNarration = { repo: job.repository, data: null, at: 0 };
      }
    }
    fromBranch = branchNarration.data;
  }
  return chooseNarration(fromConfig, fromBranch);
}

/** Sets a voice in config.json on manuscript, through Author Tools; returns the narration now. */
async function setVoice(role, voice) {
  const job = await getJob();
  if (!job?.repository) return { ok: false, error: "No book is loaded. Open a page of the staged book." };
  const status = await ensureManager(true);
  if (!status.signedIn) return { ok: false, error: "Author Tools isn't signed in, so config.json can't be changed. Sign in there and try again." };
  try {
    const { narration, branch } = await managerCall("setNarrationVoice", { repo: job.repository, role, voice });
    configNarration = { repo: job.repository, data: narrationFromConfig({ narration }), at: Date.now() };
    await updateJob((current) => ({ ...current, narration: configNarration.data }));
    return { ok: true, branch, narration: await narrationFor(await getJob()) };
  } catch (err) {
    // An Author Tools tab opened before the deploy that added the call.
    if (/^Unknown call/.test(err.message)) {
      return {
        ok: false,
        error: "The Author Tools tab is running an older version that can't save voices. Reload it with Ctrl+Shift+R (Cmd+Shift+R on a Mac), then try again.",
      };
    }
    return { ok: false, error: err.message };
  }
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
    // Opens Author Tools and VoiceWave when they aren't, then fails early,
    // with the reason, when Author Tools isn't signed in.
    await ensureManager(true);
    await managerCall("listClips", { repo: job.repository });
    await ensureVoicewave();
  } catch (err) {
    return { ok: false, error: err.message };
  }
  if (!job.clipsChecked) await refreshClips(job).catch(() => {});
  const narration = await narrationFor(job);
  for (const role of ["heading", "body"]) {
    if (!narration.voices[role] && queued.some((item) => item.role === role)) {
      return {
        ok: false,
        error: `This book has no ${role} voice. Choose one with Voices, then Set as ${role} voice.`,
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
        await stopRun(`This book has no ${item.role} voice. Choose one with Voices, then Set as ${item.role} voice.`);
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

      // A copy for the page's Play, which then plays it at once (Author Tools commits it a little later).
      const audioVersion = Date.now();
      await rememberClip(job.repository, item.id, audioBase64, audioVersion);
      await setItemStatus(chapterIndex, item.id, "done", null, { audioVersion, hasExistingAudio: true });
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
