// Availabooks Author Tools: the page, as screens (js/views.js). Sign in
// (Use My Cloud, or a GitHub token), Your books (the shelf and New book), and
// one book, in tabs: Overview (js/views/book-home.js), Chapters, Preview
// (js/views/preview.js), Publish (js/views/publish.js), Narration
// (js/audio/panel.js), Settings (js/views/settings.js) and, from Settings,
// Book details (js/views/book-details.js). Some tabs still hold the old
// numbered steps (js/steps-ui.js): Chapters edits chapter files, Publish's
// technical details merge, stage and publish one at a time, and Settings'
// Advanced edits config.json and AGENTS.md as text. The activity log is at
// the foot of every screen.

import { createGitHub, MANUSCRIPT_BRANCH, PUBLISHED_BRANCH, SITE_BRANCH } from "./github.js";
import { createVault, pictureKey, vaultMessage } from "./vault.js";
import { createAudioPanel } from "./audio/panel.js";
import { createSteps } from "./steps-ui.js";
import { BOOK_TABS, createViews, routeHash } from "./views.js";
import { createBookHome, forgetDrafts } from "./views/book-home.js";
import { createPreviewView } from "./views/preview.js";
import { createPublishView } from "./views/publish.js";
import { createSettings, SEPARATE_STEPS_KEY } from "./views/settings.js";
import { createBookDetails } from "./views/book-details.js";
import { ghost, ghostBookCard } from "./skeleton.js";
import { scopeSentence, tokenScope } from "./token-scope.js";
import { NOT_DRAFTS, bookTitle, coverColor, draftBranches, editedAgo, shelfStatus, whereLine } from "./book-status.js";
import { createFileEditor } from "./file-editor.js";
import { createChapterDialog } from "./chapters.js";
import { checkConfigText, isBookConfig } from "./book-config.js";
import { fetchCatalog, forgetOldPreviews, loadAudio, pagesUrl, publishTarget } from "./preview/host.js";
import { buildInfo, mergeIntoManuscript, publishStaged, PublishError, stage, withNarrationOn } from "./publish.js";
import { stepList } from "./steps.js";
import { requestDeploy, watchLive } from "./live-watch.js";
import { readDeepLink, withoutDeepLink } from "./deep-link.js";
import { answerPreviewRequests, channelNamesFor } from "./assistant-channel.js";
import { createAiConnect } from "./views/ai-connect.js";
import { AI_EDITED, AI_FOCUS, announce as announceAi, aiHeardAt, bus as aiBus, cleanAiName, connectedAiName, describeAiMessage } from "./ai-presence.js";
import { PAGES_WORKFLOW, installedVersion, managedBlock, newBookFiles, slugify } from "./instructions.js";

const TOKEN_KEY = "author-tools.token";
// JSON: repo -> { pushedAt, isBook }. Checked again when the repository is pushed to.
const BOOK_CACHE_KEY = "author-tools.books.v2";
const LAST_REPO_KEY = "author-tools.lastRepo";
const LAST_BRANCH_KEY = "author-tools.lastBranch"; // JSON: repo -> branch
// The hub this browser connected with the "channel" scope. Connecting to it again asks for that scope
// again, because a connection without it closes the page's channels.
const CHANNEL_HUB_KEY = "author-tools.channelHub";
const OPEN_STEPS_KEY = "author-tools.openSteps";
// The steps that need a chosen book.
const BOOK_STEPS = ["configure", "publish", "audio"];
const REPO_NAME = /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/;
// Show the shelf's search box once there are more books than this.
const FILTER_FROM = 8;

const $ = (id) => document.getElementById(id);

// A link that names a book and branch (js/deep-link.js), used at the first sign-in and then dropped.
let deepLink = readDeepLink(location.search);
if (deepLink) history.replaceState(null, "", withoutDeepLink(location.href));

const state = {
  gh: null,
  user: null,
  token: null,
  tokenSource: null, // "cloud" once signed in
  repos: [],
  books: readBookCache(),
  signingIn: false, // signing in with a saved token, showing the screen it leads to meanwhile
  loadingRepos: false, // the list of repositories is on its way from GitHub
  checkingBooks: 0, // repositories still being checked for a config.json
  shelf: new Map(), // repo -> { pushedAt, status, where } | "loading", for the shelf's cards
  access: new Map(), // repo -> true | error message
  repo: null, // the open book's full name
  branch: null, // the branch Configure, Chapters, Preview and Merge work on
  branchChosen: false, // the author chose that branch for this book; else Preview picks the newest draft
  loaded: new Map(), // step -> what it last loaded for ("repo@branch"), so opening it again doesn't reload
  busy: false,
  bundle: null,
};

function readBookCache() {
  try {
    return JSON.parse(localStorage.getItem(BOOK_CACHE_KEY) || "{}") || {};
  } catch {
    return {};
  }
}

// ---------------------------------------------------------------------------
// Steps
// ---------------------------------------------------------------------------

const sections = createSteps({
  storageKey: OPEN_STEPS_KEY,
  remembered: [...BOOK_STEPS, "log"],
  onOpen: (name) => {
    if (name === "log") {
      logErrors = 0;
      renderLogSummary();
    }
    loadStep(name).catch((err) => log(err.message, "err"));
  },
});

// ---------------------------------------------------------------------------
// Screens
// ---------------------------------------------------------------------------

// A screen asked for before signing in (a bookmarked book), shown once signed in.
let wanted = null;
// The book openRepo is opening, so the screen change it makes doesn't open it again.
let opening = null;

const views = createViews({
  // Signed out, every screen but sign-in waits until signing in; the screen asked for opens after.
  redirect(route) {
    if (state.gh || state.signingIn || route.view === "sign-in") return null;
    wanted = route;
    return { view: "sign-in" };
  },
  onChange(route) {
    if (route.view !== "book") {
      preview.hide();
      publishView.hide();
      settingsView.hide();
      detailsView.hide();
    }
    if (route.view === "books") renderRepos();
    // While signing in, the book opens once signed in (signIn), not now.
    if (route.view !== "book" || !state.gh || !route.repo || route.repo === opening) return;
    if (route.repo !== state.repo) showBook(route.repo, route.tab);
    else showTab(route.tab);
  },
});

/** Opens a book; openRepo has already said why when it can't. */
function showBook(repo, tab) {
  // Until it opens, the screen shows placeholders rather than the last book.
  if (repo !== state.repo) clearBookScreen();
  openRepo(repo, { tab }).catch((err) => console.info(`Didn't open ${repo}: ${err.message}`));
}

// The steps that used to be numbered, by the tab that holds each now.
// Chapters are edited from the overview now (js/chapters.js): an old Chapters address opens the overview.
const STEP_TABS = { configure: "settings", chapters: "overview", preview: "preview", audio: "narration" };
// Tabs that work on the branch picked in the branch bar: none now. Preview picks its own (js/views/preview.js);
// Settings and Book details work on manuscript, but Settings' Advanced has the branch too.
const BRANCH_TABS = new Set();
// Screens reached from a tab, which light that tab.
const UNDER_TAB = { publish: "preview", details: "settings" };

/** Shows one of the open book's tabs: its panel, its steps opened, and the overview loaded. */
function showTab(tab) {
  const name = BOOK_TABS.includes(tab) ? tab : STEP_TABS[tab] || BOOK_TABS[0];
  for (const panel of document.querySelectorAll(".tab-panel")) panel.hidden = panel.dataset.panel !== name;
  // Publish is reached from Preview, and Book details from Settings, under the same tab.
  const lit = UNDER_TAB[name] || name;
  for (const link of document.querySelectorAll(".book-tabs a")) {
    if (link.dataset.tab === lit) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
  $("book-bar").hidden = !BRANCH_TABS.has(name);
  // Publish's separate steps stay folded under Technical details, and Settings' raw files under Advanced, until asked for.
  if (name === "publish" && localStorage.getItem(SEPARATE_STEPS_KEY) === "1") sections.open("publish");
  if (name !== "publish" && name !== "settings") {
    for (const step of document.querySelectorAll(`.tab-panel[data-panel="${name}"] details.step`)) sections.open(step.dataset.step);
  }
  if (name === "settings" && state.repo) settingsView.show();
  else settingsView.hide();
  if (name === "details" && state.repo) detailsView.show();
  else detailsView.hide();
  if (name === "overview" && state.repo) home.show(state.repo);
  if (name === "publish" && state.repo) publishView.show();
  else publishView.hide();
  if (name === "preview" && state.repo) preview.show().catch((err) => log(`Couldn't show the preview: ${err.message}`, "err"));
  else preview.hide();
}

/** The book screen's header and overview as placeholders, while another book opens. */
function clearBookScreen() {
  $("repo-title").replaceChildren(ghost("ghost-title"));
  renderTargetChip("", "");
  $("repo-staged").hidden = true;
  $("repo-site").hidden = true;
  home.clear();
}

/** Goes to a tab of the open book, by its address, so Back returns. */
function goTab(tab) {
  views.go({ view: "book", repo: state.repo, tab });
}

/**
 * Makes a branch the one Chapters, Preview and Settings work on; false if the author keeps unsaved edits.
 * chosen: the author chose it (rather than Preview picking the newest draft), so Preview keeps to it.
 */
function useBranch(branch, { chosen = true } = {}) {
  if (chosen) state.branchChosen = true;
  if (branch === state.branch) return true;
  if (!confirmDiscard()) return false;
  const select = $("branch-select");
  if (![...select.options].some((o) => o.value === branch)) select.add(new Option(branch, branch));
  select.value = branch;
  state.branch = branch;
  mirrorBranches();
  rememberBranch(state.repo, branch);
  renderBranchSummaries();
  reloadSteps();
  return true;
}

const home = createBookHome({
  gh: () => state.gh,
  log,
  preview(branch) {
    if (!useBranch(branch)) return;
    goTab("preview");
  },
  publish() {
    if (!useBranch(MANUSCRIPT_BRANCH)) return;
    goTab("publish");
  },
  editChapter(path, branch, title) {
    chapters.open(state.repo, branch, path, title);
  },
  addChapter(branch) {
    chapters.add(state.repo, branch);
  },
  tab: goTab,
  onFacts(facts) {
    if (facts.repo !== state.repo) return;
    if (facts.config?.title) $("repo-title").textContent = facts.config.title;
    // A book that has never been built isn't anywhere for readers yet.
    const online = !["start", "no-manuscript"].includes(facts.step.kind);
    $("repo-site").hidden = !online;
    if (!online) renderTargetChip("Not online yet", "");
  },
});

const preview = createPreviewView({
  // The picture the author chose for the AI, for the preview's AI card.
  aiPicture: (name) => aiPicture(name),
  gh: () => state.gh,
  log,
  repo: () => state.repo,
  branch: () => state.branch,
  branchChosen: () => state.branchChosen,
  useBranch,
  isBusy: () => state.busy,
  busy,
  editChapter(path, branch) {
    chapters.open(state.repo, branch, path);
  },
  // Publish what's previewed.
  publish: () => goTab("publish"),
  login: () => state.user?.login || null,
});

const publishView = createPublishView({
  gh: () => state.gh,
  log,
  repo: () => state.repo,
  branch: () => state.branch,
  isBusy: () => state.busy,
  busy,
  bundle: loadBundle,
  tab: goTab,
  onPublished() {
    state.loaded.delete("publish");
    loadStep("publish").catch((err) => log(err.message, "err"));
  },
});

const settingsView = createSettings({
  gh: () => state.gh,
  log,
  repo: () => state.repo,
  target: () => state.target,
  bundle: loadBundle,
  isBusy: () => state.busy,
  busy,
  onInstructions() {
    checkSetup().catch((err) => log(err.message, "err"));
    if (state.branch === MANUSCRIPT_BRANCH && !agentsEditor.isDirty()) {
      agentsEditor.load(state.repo, MANUSCRIPT_BRANCH, "AGENTS.md").catch((err) => log(err.message, "err"));
    }
  },
});

const detailsView = createBookDetails({
  gh: () => state.gh,
  log,
  repo: () => state.repo,
  target: () => state.target,
  go: goTab,
  onSaved(details) {
    settingsView.detailsSaved(details);
    // What was loaded from config.json is out of date now.
    if (state.branch === MANUSCRIPT_BRANCH && !configEditor.isDirty()) state.loaded.delete("configure");
  },
});

// The address the page was opened at, before signing in redirects anywhere.
if (views.requested().view && views.requested().view !== "sign-in") wanted = views.requested();

/** The screen to show once signed in: the one asked for, else the last book, else the shelf. */
function firstScreen({ keep = false } = {}) {
  const asked = wanted ?? views.requested();
  if (!keep) wanted = null;
  if (asked.view === "book" || asked.view === "books") return asked;
  const last = localStorage.getItem(LAST_REPO_KEY);
  return last ? { view: "book", repo: last } : { view: "books" };
}

/** What a step's content depends on: the book, and for most the branch. */
function stepKey(name) {
  if (!state.repo) return null;
  if (name === "audio") return state.repo;
  if (["configure", "publish"].includes(name)) return state.branch ? `${state.repo}@${state.branch}` : null;
  return null; // Preview builds only when asked
}

/** Loads an open step's content, unless it already shows this book and branch (or force). */
async function loadStep(name, { force = false } = {}) {
  const key = stepKey(name);
  if (!key || !sections.isOpen(name)) return;
  if (!force && state.loaded.get(name) === key) return;
  state.loaded.set(name, key);
  try {
    if (name === "configure") await renderConfigure();
    if (name === "publish") await Promise.all([renderPublishTab(), renderRuns()]);
    if (name === "audio") await audio.show(state.repo);
  } catch (err) {
    state.loaded.delete(name);
    throw err;
  }
}

/** Reloads every open step (a new book or branch, or Refresh); closed ones load when opened. */
function reloadSteps() {
  state.loaded.clear();
  for (const name of BOOK_STEPS) loadStep(name).catch((err) => log(err.message, "err"));
}

/** Unsaved edits in Configure or Chapters: true when there are none, or the author lets them go. */
function confirmDiscard() {
  // Book details and Settings save themselves: what's waiting saves now.
  detailsView.flush();
  settingsView.hide();
  const dirty = [configEditor, agentsEditor].filter((editor) => editor.isDirty()).map((editor) => editor.path);
  if (chapters.isDirty()) dirty.push("a chapter");
  return !dirty.length || confirm(`You have unsaved changes (${dirty.join(", ")}). Throw them away?`);
}

window.addEventListener("beforeunload", (event) => {
  if (configEditor.isDirty() || agentsEditor.isDirty() || chapters.isDirty() || detailsView.isDirty() || settingsView.isDirty() || preview.isDirty()) {
    // Still saving, or not saved yet: the browser asks before leaving.
    detailsView.flush();
    event.preventDefault();
  }
});

// ---------------------------------------------------------------------------
// Activity log
// ---------------------------------------------------------------------------

let logErrors = 0; // errors since the log was last opened

function log(text, kind = "") {
  const li = document.createElement("li");
  li.textContent = `${new Date().toLocaleTimeString()} ${text}`;
  if (kind) li.className = kind;
  $("log").prepend(li);
  while ($("log").children.length > 200) $("log").lastChild.remove();
  if (kind === "err") {
    console.warn(text);
    if (!document.querySelector('details.step[data-step="log"]').open) logErrors++;
  }
  renderLogSummary();
}

function renderLogSummary() {
  const count = $("log").children.length;
  const text = `${count} ${count === 1 ? "entry" : "entries"}${logErrors ? `, ${logErrors} new problem${logErrors === 1 ? "" : "s"}` : ""}`;
  sections.summary("log", text, logErrors ? "err" : "");
}

// ---------------------------------------------------------------------------
// Signing in
//
// Authors sign in with their own UseMyCloud hub (vault.js). The GitHub token is
// kept there, encrypted, and read on each visit; nothing is written to this
// browser's storage. A hub with no token yet asks for it once, after it
// connects. A token an earlier version kept in this browser (pasted with
// "Remember on this device") moves to the hub the first time it connects.
// ---------------------------------------------------------------------------

const vault = createVault();

/** A token an earlier version kept in this browser, or null. */
function storedToken() {
  const local = localStorage.getItem(TOKEN_KEY);
  if (local) return { token: local, store: "local" };
  const session = sessionStorage.getItem(TOKEN_KEY);
  return session ? { token: session, store: "session" } : null;
}

function clearStoredToken() {
  localStorage.removeItem(TOKEN_KEY);
  sessionStorage.removeItem(TOKEN_KEY);
}

const SOURCE_LABELS = { cloud: "token from your cloud" };

/** Rejects with message if the promise hasn't settled within ms. */
function withTimeout(promise, ms, message) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

const STARTUP_WAIT_MS = 20000;

/**
 * Signing in with a saved token or the author's cloud: the screen it leads to
 * shows straight away, with placeholders, so a reload doesn't flash the sign-in
 * screen. text says what it's waiting for, to screen readers; empty ends the wait.
 */
function connectStatus(text) {
  $("connect-status").textContent = text;
  state.signingIn = Boolean(text);
  if (!text) return;
  const next = firstScreen({ keep: true });
  if (next.view === "book") {
    $("repo-title").replaceChildren(ghost("ghost-title"));
  } else {
    state.loadingRepos = true;
    renderRepos();
  }
  views.go(next, { replace: true });
}

async function signIn(token, { store }) {
  const gh = createGitHub(token);
  const user = await withTimeout(
    gh.user(),
    STARTUP_WAIT_MS,
    "GitHub didn't answer within 20 seconds. Check your connection, or githubstatus.com, then reload the page.",
  );
  connectStatus("");
  state.gh = gh;
  state.user = user;
  state.token = token;
  state.tokenSource = store;
  $("user-login").textContent = user.login;
  $("user-avatar").src = user.avatar_url;
  $("user-avatar").alt = user.login;
  $("user-box").hidden = false;
  $("sign-in").hidden = true;
  $("cloud-replace-note").hidden = true;
  renderTokenSource();
  renderSignOutMenu();
  renderHubLine();
  log(`Signed in to GitHub as ${user.login} (${SOURCE_LABELS[store]}).`, "ok");
  loadAiContact();
  loadAiPictures();
  const reposLoaded = loadRepos();
  // A link that names a book (js/deep-link.js) opens it; otherwise the screen the address or the last visit names.
  const link = deepLink;
  deepLink = null;
  const first = firstScreen();
  if (link) {
    openLinked(link).catch((err) => {
      console.info(`Didn't open ${link.repo} from a link: ${err.message}`);
      views.go({ view: "books" }, { replace: true });
    });
  } else if (first.view === "book") {
    openRepo(first.repo, { tab: first.tab }).catch((err) => {
      console.info(`Didn't reopen ${first.repo}: ${err.message}`);
      views.go({ view: "books" }, { replace: true });
    });
  } else {
    views.go(first, { replace: true });
  }
  startAssistant();
  await reposLoaded;
  audio.scheduleCommit(true);
}

function renderTokenSource() {
  $("token-source").textContent = SOURCE_LABELS[state.tokenSource] || "";
  $("adv-user").textContent = state.user?.login || "";
  $("adv-source").textContent = state.tokenSource ? `· with the ${SOURCE_LABELS[state.tokenSource]}` : "";
  // Which accounts the token works on shows once its repositories are known.
  const scopeLine = $("token-scope");
  if (!state.user) scopeLine.replaceChildren();
  else if (state.loadingRepos) scopeLine.replaceChildren(ghost("ghost-line", { width: "80%" }));
  else scopeLine.textContent = scopeSentence(currentScope(), state.user.login);
}

/** The accounts the signed-in token works on (js/token-scope.js). */
function currentScope() {
  return tokenScope({ token: state.token || "", login: state.user?.login || "", repos: state.repos });
}

function showSignIn() {
  connectStatus("");
  state.loadingRepos = false;
  $("cloud-hub").value = vault.lastHub;
  $("user-box").hidden = true;
  $("user-box").open = false;
  $("sign-in").hidden = false;
  sections.enable(BOOK_STEPS, false);
  renderTokenSource();
  renderTokenBox();
  views.go({ view: "sign-in" }, { replace: true });
}

/**
 * The sign-in screen asks for the cloud first. Only once a cloud is connected
 * that has no token yet does it show the GitHub token step, which saves one there.
 */
function renderTokenBox({ note = "" } = {}) {
  const connected = vault.connected;
  $("cloud-sign-in").hidden = connected;
  $("token-box").hidden = !connected;
  $("cloud-replace-note").textContent = note;
  $("cloud-replace-note").hidden = !note;
}

/** The header's pill naming the connected cloud ("alice"), on every screen. */
/** The cloud this page is connected to, in the menu under the author's picture. */
function renderHubLine() {
  const name = vault.hubName;
  $("hub-line").hidden = !name;
  $("hub-name").textContent = name;
  $("hub-address").textContent = name ? vault.mcpUrl.replace(/\/mcp$/, "").replace(/^https:\/\//, "") : "";
}

/**
 * Signs out here. The hub connection is dropped too, or the next visit would
 * sign straight back in; with forget, the token is deleted from the hub first.
 */
async function signOut({ forget = false } = {}) {
  if (!confirmDiscard()) return;
  if (forget && vault.connected) {
    try {
      await vault.forgetToken();
      log("Deleted the token from your cloud.", "ok");
    } catch (err) {
      log(`Couldn't delete the token from your cloud: ${vaultMessage(err)}`, "err");
      return;
    }
  }
  if (vault.connected) await vault.disconnect();
  clearStoredToken();
  Object.assign(state, { gh: null, user: null, token: null, tokenSource: null, repo: null, branch: null, repos: [] });
  aiContact = null;
  aiPictures = {};
  aiActivity.length = 0;
  tabHeardAt = 0;
  aiConnect.render();
  state.access.clear();
  state.shelf.clear();
  state.loaded.clear();
  configEditor.clear();
  agentsEditor.clear();
  chapters.clear();
  settingsView.clear();
  detailsView.clear();
  renderRepos();
  showSignIn();
  log("Signed out.");
}

function renderSignOutMenu() {
  $("sign-out-forget").hidden = !vault.connected;
}

async function saveTokenToCloud() {
  await vault.saveToken(state.token, state.user?.login);
  clearStoredToken();
  state.tokenSource = "cloud";
  renderTokenSource();
  renderSignOutMenu();
  log("Saved your GitHub token to your cloud. Any browser that connects your cloud now signs straight in.", "ok");
}

/** Signs in with the hub's token; false when there's nothing saved there yet. */
async function signInFromCloud() {
  const saved = await withTimeout(
    vault.loadToken(),
    STARTUP_WAIT_MS,
    `Your cloud (${vault.lastHub || "UseMyCloud"}) didn't answer within 20 seconds. Reload the page to try again.`,
  );
  if (!saved) return false;
  try {
    await signIn(saved.token, { store: "cloud" });
  } catch (err) {
    if (err.status !== 401) throw err;
    showSignIn();
    renderTokenBox({
      note: "The GitHub token saved in your cloud no longer works (it may have expired or been revoked). Paste a new one; it replaces the old one in your cloud.",
    });
  }
  return true;
}

/**
 * The cloud is connected but has no token: a token an earlier version kept in this browser moves there.
 * False when there is none, or it no longer works (it's dropped).
 */
async function signInWithOldToken() {
  const stored = storedToken();
  if (!stored) return false;
  try {
    await signIn(stored.token, { store: "cloud" });
  } catch (err) {
    if (state.gh) throw err; // signed in; something after that failed and has said so
    log(`The GitHub token this browser kept from before didn't work, so it's been dropped: ${err.message}`, "err");
    if (err.status === 401) clearStoredToken();
    return false;
  }
  await saveTokenToCloud();
  return true;
}

/** After the cloud connects: its token, else one this browser kept from before, else the one-time token step. */
async function signInAfterConnect() {
  renderSignOutMenu();
  renderHubLine();
  connectStatus(`Getting your GitHub token from your cloud (${vault.hubName || "UseMyCloud"})…`);
  if ((await signInFromCloud()) || (await signInWithOldToken())) return;
  showSignIn();
  $("token-input").focus();
}

/** A problem with the cloud, where the sign-in screen shows it: under the cloud's name, or in the token step once connected. */
function showCloudError(message) {
  if (vault.connected) renderTokenBox({ note: message });
  else $("cloud-error").textContent = message;
}

$("sign-in-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  $("sign-in-error").textContent = "";
  const token = $("token-input").value.trim();
  try {
    if (!vault.connected) throw new Error("Connect your cloud first, then paste the token.");
    await signIn(token, { store: "cloud" });
    await saveTokenToCloud();
    $("token-input").value = "";
  } catch (err) {
    $("sign-in-error").textContent = err.message;
  }
});

$("cloud-form").addEventListener("submit", (event) => {
  event.preventDefault();
  $("cloud-error").textContent = "";
  // connect() opens a pop-up, so it runs first, straight from the click.
  const hub = $("cloud-hub").value.trim();
  vault
    .connect(hub, { channels: wantChannels(hub) })
    .then(signInAfterConnect)
    .catch((err) => {
      if (state.gh) return; // signed in; something after that failed and has said so
      showSignIn();
      showCloudError(vaultMessage(err));
    });
});

// The token step's way back: connect a different cloud instead.
$("token-box-other-cloud").addEventListener("click", async () => {
  await vault.disconnect();
  renderTokenBox();
  $("cloud-hub").value = "";
  $("cloud-hub").focus();
});

$("sign-out").addEventListener("click", () => signOut());
$("adv-sign-out").addEventListener("click", () => signOut());
// Book details' "Edit config.json as text": Settings, with Advanced and the files open.
$("bd-raw").addEventListener("click", () => {
  $("settings-advanced").open = true;
  sections.open("configure", { scroll: true });
});
$("adv-history").addEventListener("click", () => {
  sections.open("log", { scroll: true });
});
$("sign-out-forget").addEventListener("click", () => {
  if (confirm("Delete your GitHub token from your cloud too? You'll need to paste it again on every device.")) signOut({ forget: true });
});

vault.onChange(() => {
  renderSignOutMenu();
  renderHubLine();
  if (!vault.connected && !state.gh) renderTokenBox();
  if (!vault.connected && state.tokenSource === "cloud") {
    log("Your cloud disconnected this page. You stay signed in until you reload.", "err");
  }
  if (vault.connected) startAssistant();
  else stopAssistantNow();
});

// ---------------------------------------------------------------------------
// The book list
// ---------------------------------------------------------------------------

async function loadRepos() {
  state.loadingRepos = true;
  renderRepos();
  renderTokenSource();
  try {
    state.repos = await state.gh.pushableRepos();
  } catch (err) {
    state.loadingRepos = false;
    renderRepos();
    $("repo-status").textContent = err.message;
    return;
  } finally {
    state.loadingRepos = false;
    renderTokenSource();
  }
  renderRepos();
  await checkWhichAreBooks();
}

const isBook = (repo) => state.books[repo.fullName]?.isBook === true;

/**
 * Reads config.json on each repository's default branch, a few at a time, to
 * see which are books (js/book-config.js). Answers are cached until the
 * repository is pushed to again.
 */
async function checkWhichAreBooks() {
  const unchecked = state.repos.filter((repo) => state.books[repo.fullName]?.pushedAt !== repo.pushedAt);
  if (!unchecked.length) return;
  const gh = state.gh;
  state.checkingBooks = unchecked.length;
  renderRepos();
  let next = 0;
  async function worker() {
    while (next < unchecked.length) {
      const repo = unchecked[next++];
      try {
        const config = await gh.fileAt(repo.fullName, "config.json");
        state.books[repo.fullName] = { pushedAt: repo.pushedAt, isBook: Boolean(config && isBookConfig(config.text)) };
      } catch {
        // Unknown for now; checked again next time.
      }
      state.checkingBooks--;
      if (state.checkingBooks % 10 === 0) renderRepos();
    }
  }
  await Promise.all(Array.from({ length: 6 }, worker));
  if (state.gh !== gh) return;
  state.checkingBooks = 0;
  localStorage.setItem(BOOK_CACHE_KEY, JSON.stringify(state.books));
  renderRepos();
}

/** The shelf: a card per book, then one to start a new book. */
function renderRepos() {
  const books = state.repos.filter(isBook);
  $("repo-filter").hidden = books.length <= FILTER_FROM;
  const filter = $("repo-filter").hidden ? "" : $("repo-filter").value.trim().toLowerCase();
  const shown = books.filter((repo) => !filter || repo.fullName.toLowerCase().includes(filter) || repo.description.toLowerCase().includes(filter));
  const list = $("repo-list");
  list.innerHTML = "";
  for (const repo of shown) list.appendChild(bookCard(repo));
  // While the list or the book check is on its way, placeholder cards hold the shelf's shape.
  const waiting = state.loadingRepos || state.checkingBooks > 0;
  if (waiting && !filter) {
    const expected = Object.values(state.books).filter((book) => book.isBook).length;
    const ghosts = shown.length ? 1 : Math.min(Math.max(expected, 3), 8);
    for (let i = 0; i < ghosts; i++) list.appendChild(ghostBookCard());
  }
  if (state.gh && !state.loadingRepos) list.appendChild(newBookCard());
  list.setAttribute("aria-busy", String(waiting));
  $("repo-status").textContent = !state.gh
    ? ""
    : state.loadingRepos
      ? "Loading your books…"
      : state.checkingBooks
      ? `Looking for your books (${state.checkingBooks} repositories left to check)…`
      : !shown.length && books.length
        ? "No book matches that."
        : !books.length && state.repos.length
          ? "You don't have a book yet. Start one: all it needs is a title."
          : "";
  loadShelfStatus(shown);
}

function bookCard(repo) {
  const li = document.createElement("li");
  const link = document.createElement("a");
  link.className = "book-card";
  link.href = `#/book/${repo.fullName}`;
  if (repo.fullName === state.repo) link.setAttribute("aria-current", "true");
  const cover = document.createElement("span");
  cover.className = "cover";
  cover.style.background = coverColor(repo.fullName);
  const title = document.createElement("span");
  title.className = "cover-title";
  title.textContent = bookTitle(repo);
  cover.appendChild(title);
  const body = document.createElement("span");
  body.className = "card-body";
  const known = state.shelf.get(repo.fullName);
  const chip = document.createElement("span");
  const where = document.createElement("span");
  where.className = "muted";
  if (known && known !== "loading") {
    chip.className = `chip chip-${known.status.kind}`;
    chip.textContent = known.status.label;
    where.textContent = `${known.where} · ${editedAgo(repo.pushedAt)}`;
    body.append(chip, where);
  } else {
    // The status is still being worked out: placeholders where it will go.
    body.append(ghost("ghost-chip"), ghost("ghost-line", { width: "85%" }));
    link.setAttribute("aria-busy", "true");
  }
  if (repo.private) {
    const tag = document.createElement("span");
    tag.className = "muted small";
    tag.textContent = "Private files";
    body.appendChild(tag);
  }
  link.append(cover, body);
  li.appendChild(link);
  return li;
}

function newBookCard() {
  const li = document.createElement("li");
  li.className = "new-book-card";
  const button = document.createElement("button");
  button.type = "button";
  button.className = "primary";
  button.textContent = "Start a new book";
  button.addEventListener("click", openNewBook);
  const hint = document.createElement("span");
  hint.className = "muted";
  hint.textContent = "All it needs is a title";
  li.append(button, hint);
  return li;
}

/**
 * Works out each shown book's status for its card, a few books at a time:
 * its branches, whether any draft has writing manuscript doesn't, and whether
 * availabooks.org lists it. Kept until the repository is pushed to again.
 */
async function loadShelfStatus(repos) {
  const gh = state.gh;
  const todo = repos.filter((repo) => {
    const known = state.shelf.get(repo.fullName);
    return !known || (known !== "loading" && known.pushedAt !== repo.pushedAt);
  });
  if (!gh || !todo.length) return;
  for (const repo of todo) state.shelf.set(repo.fullName, "loading");
  let next = 0;
  let changed = false;
  async function worker() {
    while (next < todo.length) {
      const repo = todo[next++];
      try {
        const [branches, where] = await Promise.all([gh.listBranches(repo.fullName), publishTarget(repo.fullName, {})]);
        const names = new Set(branches.map((b) => b.name));
        const manuscript = branches.find((b) => b.name === MANUSCRIPT_BRANCH);
        let newWriting = false;
        if (manuscript) {
          // Most books have a handful of drafts; the newest are checked first and a dozen is plenty.
          for (const draft of draftBranches(branches).filter((b) => b.sha !== manuscript.sha).slice(0, 12)) {
            const comparison = await gh.compare(repo.fullName, MANUSCRIPT_BRANCH, draft.name);
            if (comparison.aheadBy > 0) {
              newWriting = true;
              break;
            }
          }
        }
        const facts = { listed: where.target === "availabooks", newWriting, staged: names.has(SITE_BRANCH), published: names.has(PUBLISHED_BRANCH) };
        state.shelf.set(repo.fullName, { pushedAt: repo.pushedAt, status: shelfStatus(facts), where: whereLine(facts) });
      } catch (err) {
        state.shelf.delete(repo.fullName);
        log(`Couldn't check ${repo.fullName}'s status: ${err.message}`, "err");
      }
      changed = true;
    }
  }
  await Promise.all(Array.from({ length: 4 }, worker));
  if (state.gh === gh && changed && views.current.view === "books") renderRepos();
}

$("repo-filter").addEventListener("input", renderRepos);
$("repo-manual").addEventListener("submit", (event) => {
  event.preventDefault();
  const name = $("repo-manual-input").value.trim().replace(/^https:\/\/github\.com\//, "").replace(/\.git$/, "").replace(/\/$/, "");
  if (!REPO_NAME.test(name)) {
    $("repo-status").textContent = `"${name}" isn't a GitHub name such as owner/book.`;
    return;
  }
  showBook(name);
});

// ---------------------------------------------------------------------------
// One book
// ---------------------------------------------------------------------------

/** Throws unless signed in with push access to the repository. */
async function requireAccess(repo) {
  if (!state.gh) {
    const err = new Error("Author Tools isn't signed in to GitHub. Sign in there, then try again.");
    err.code = "signed_out";
    throw err;
  }
  if (!REPO_NAME.test(repo || "")) throw new Error(`"${repo}" isn't a repository name (owner/repo).`);
  if (!state.access.has(repo)) {
    try {
      const info = await state.gh.repo(repo);
      state.access.set(repo, info.permissions?.push ? true : `You (${state.user.login}) can't push to ${repo}.`);
    } catch (err) {
      if (err.status !== 404) throw err;
      state.access.set(repo, `${repo} doesn't exist, or this token can't see it. Check the token's repository access.`);
    }
  }
  const access = state.access.get(repo);
  if (access !== true) {
    const err = new Error(access);
    err.code = "no_access";
    throw err;
  }
}

/** Opens a book on its screen (from the shelf, the address, New book or the narration extensions). */
async function openRepo(repo, { tab, branch } = {}) {
  opening = repo;
  try {
    await requireAccess(repo);
  } catch (err) {
    log(err.message, "err");
    if (err.code !== "signed_out") {
      views.go({ view: "books" }, { replace: true });
      $("repo-status").textContent = err.message;
    }
    throw err;
  } finally {
    opening = null;
  }
  const changed = state.repo !== repo;
  if (changed && !confirmDiscard()) {
    if (state.repo) views.go({ view: "book", repo: state.repo }, { replace: true });
    throw new Error(`Kept ${state.repo} open, with its unsaved changes.`);
  }
  state.repo = repo;
  localStorage.setItem(LAST_REPO_KEY, repo);
  const known = state.repos.find((r) => r.fullName === repo);
  $("repo-title").textContent = known ? bookTitle(known) : repo.split("/")[1];
  $("repo-github-link").href = `https://github.com/${repo}`;
  for (const link of document.querySelectorAll('[data-view="book"] a[data-tab]:not(#listen-go)')) {
    link.href = routeHash({ view: "book", repo, tab: link.dataset.tab });
  }
  if ($("new-book").open) $("new-book").close();
  const showing = views.current.view === "book" && views.current.repo === repo ? views.current.tab : null;
  const toTab = BOOK_TABS.includes(tab) ? tab : STEP_TABS[tab] || showing || BOOK_TABS[0];
  opening = repo;
  views.go({ view: "book", repo, tab: toTab }, { replace: views.current.view === "book" && views.current.repo === repo });
  opening = null;
  if (changed) {
    preview.clear();
    publishView.clear();
    $("stage-status").textContent = "";
    $("publish-status").textContent = "";
    for (const id of ["stage-steps", "publish-steps"]) {
      $(id).innerHTML = "";
      $(id).hidden = true;
    }
    $("stage-problems").hidden = true;
    settingsView.clear();
    detailsView.clear();
    $("setup-notes").innerHTML = "";
    $("setup-notes").hidden = true;
    sections.summary("configure", "");
    configEditor.clear();
    agentsEditor.clear();
    chapters.clear();
    home.clear();
    state.branch = null;
    state.branchChosen = false;
    state.loaded.clear();
  }
  await Promise.all([loadBranches(branch), renderTarget()]);
  if (state.repo !== repo) return;
  if (changed) sections.enable(BOOK_STEPS);
  checkSetup().catch((err) => log(err.message, "err"));
  showTab(toTab);
  if (BOOK_STEPS.includes(tab) && tab !== "publish") sections.open(tab, { scroll: true });
  reloadSteps();
}

/** Opens the book and branch a link names (js/deep-link.js), and builds its preview if asked. */
async function openLinked({ repo, branch, step, build }) {
  log(`Opening ${repo}${branch ? ` on ${branch}` : ""} from a link.`);
  await openRepo(repo, { branch, tab: step || (build ? "preview" : null) });
  if (state.repo !== repo) return;
  if (branch && state.branch !== branch) {
    log(`${repo} has no branch ${branch}, so ${state.branch} is open instead.`, "err");
    return;
  }
  // The Preview tab builds the branch when it opens; naming the branch keeps it from picking the newest draft instead.
  if (branch) useBranch(branch);
}

function rememberedBranch(repo) {
  return JSON.parse(localStorage.getItem(LAST_BRANCH_KEY) || "{}")[repo];
}

function rememberBranch(repo, branch) {
  const all = JSON.parse(localStorage.getItem(LAST_BRANCH_KEY) || "{}");
  all[repo] = branch;
  localStorage.setItem(LAST_BRANCH_KEY, JSON.stringify(all));
}

async function loadBranches(wanted) {
  const repo = state.repo;
  let branches;
  try {
    branches = (await state.gh.listBranches(repo)).map((b) => b.name).filter((name) => !NOT_DRAFTS.has(name));
  } catch (err) {
    log(err.message, "err");
    return;
  }
  if (state.repo !== repo) return;
  branches.sort((a, b) => (a === MANUSCRIPT_BRANCH ? -1 : b === MANUSCRIPT_BRANCH ? 1 : a.localeCompare(b)));
  const choice = [wanted, rememberedBranch(repo), MANUSCRIPT_BRANCH].find((name) => name && branches.includes(name)) || branches[0] || null;
  const select = $("branch-select");
  select.innerHTML = "";
  for (const name of branches) {
    const option = document.createElement("option");
    option.value = name;
    option.textContent = name === MANUSCRIPT_BRANCH ? `${name} (the book)` : name;
    select.appendChild(option);
  }
  state.branch = choice;
  if (choice) select.value = choice;
  mirrorBranches();
  renderBranchSummaries();
  renderPublishExplain();
}

$("branch-select").addEventListener("change", () => {
  if (!confirmDiscard()) {
    $("branch-select").value = state.branch;
    return;
  }
  state.branch = $("branch-select").value;
  state.branchChosen = true;
  mirrorBranches();
  rememberBranch(state.repo, state.branch);
  renderBranchSummaries();
  reloadSteps();
});

/** Settings' Advanced has the same branch choice as the branch bar. */
function mirrorBranches() {
  const from = $("branch-select");
  const to = $("adv-branch");
  to.replaceChildren(...[...from.options].map((option) => new Option(option.textContent, option.value)));
  to.value = from.value;
}

$("adv-branch").addEventListener("change", () => {
  if (!useBranch($("adv-branch").value)) $("adv-branch").value = state.branch;
});


/** The branch, in the summaries of the steps that work on it: none now that chapters are edited from the overview. */
function renderBranchSummaries() {}

$("repo-refresh").addEventListener("click", () => {
  if (!confirmDiscard()) return;
  openRepo(state.repo, { branch: state.branch }).catch(() => {});
});

/** Where the book publishes, shown in the header. */
async function renderTarget() {
  const repo = state.repo;
  const where = await publishTarget(repo, {});
  if (state.repo !== repo) return;
  state.target = where;
  renderTargetChip(where.target === "availabooks" ? "On availabooks.org" : "At its own web address", where.target === "availabooks" ? "ok" : "");
  $("repo-target").title = where.known ? "Where readers find this book" : "availabooks.org's catalog couldn't be read; Stage checks again";
  $("repo-site-link").href = where.url;
  // A listed book's GitHub Pages copy is its staged copy; any other book's is the book.
  $("repo-staged").hidden = where.target !== "availabooks";
  $("repo-staged-link").href = pagesUrl(repo);
  renderPublishExplain();
}

/** The chip by the book's title saying where readers find it. */
function renderTargetChip(text, kind) {
  $("repo-target").textContent = text;
  $("repo-target").className = `chip${kind ? ` chip-${kind}` : ""}`;
}

/** Things to set up or fix, listed under the header. */
async function checkSetup() {
  const repo = state.repo;
  const notes = [];
  const [bundle, manuscript, pages] = await Promise.all([
    loadBundle(),
    state.gh.branchFiles(repo, MANUSCRIPT_BRANCH),
    state.gh.pages(repo).catch(() => undefined),
  ]);
  if (state.repo !== repo) return;
  if (!manuscript.commitSha) {
    notes.push({ text: `This repository has no ${MANUSCRIPT_BRANCH} branch. Merging and staging both use ${MANUSCRIPT_BRANCH}, so make one first (ask your AI assistant, or create it on GitHub from your main branch).` });
  } else {
    const readText = (path) => state.gh.blobText(repo, manuscript.files[path].sha);
    const version = await installedVersion(manuscript.files, readText);
    // The same one click as Your AI's button, below.
    const fix = () => settingsView.updateHouseStyle();
    if (!version) notes.push({ text: "This book doesn't carry the house style AI assistants follow yet.", fix, action: "Add it", doing: "Adding…" });
    else if (version !== bundle.version) notes.push({ text: "A newer house style is ready for your book's AI.", fix, action: "Update it", doing: "Updating…" });
  }
  if (state.target) {
    if (pages === null) notes.push({ text: "GitHub Pages is off for this repository. Staging turns it on." });
    else if (pages && pages.build_type !== "workflow") {
      notes.push({
        text: "GitHub Pages deploys from a branch here, so the book there would have no search. Switch it to GitHub Actions.",
        fix: async () => {
          await state.gh.enablePages(repo);
          log(`Set ${repo}'s Pages to deploy with GitHub Actions.`, "ok");
        },
        action: "Switch it",
      });
    }
  }
  renderSetupNotes(notes);
}

function renderSetupNotes(notes) {
  const list = $("setup-notes");
  list.innerHTML = "";
  list.hidden = !notes.length;
  for (const note of notes) {
    const li = document.createElement("li");
    li.textContent = `${note.text} `;
    if (note.to || note.fix) {
      const button = document.createElement("button");
      button.className = "small-btn";
      button.textContent = note.action;
      button.addEventListener("click", async () => {
        if (note.to) {
          if (views.current.tab !== "settings") goTab("settings");
          requestAnimationFrame(() => $("ai-settings").scrollIntoView({ behavior: "smooth", block: "start" }));
          return;
        }
        button.disabled = true;
        if (note.doing) button.textContent = note.doing;
        try {
          await note.fix();
          await checkSetup();
        } catch (err) {
          log(err.message, "err");
          button.disabled = false;
          button.textContent = note.action;
        }
      });
      li.appendChild(button);
    }
    list.appendChild(li);
  }
}

// ---------------------------------------------------------------------------
// Preview
// ---------------------------------------------------------------------------

function busy(on) {
  state.busy = on;
  $("preview-build").disabled = on;
  $("stage-go").disabled = on;
  $("stage-anyway").disabled = on;
  $("publish-go").disabled = on;
  $("merge-go").disabled = on;
  settingsView.busy(on);
  $("narration-on").disabled = on;
}

// ---------------------------------------------------------------------------
// Previews the AI assistant asks for
//
// The Availabooks authoring package (author-hub/) in the author's cloud asks this tab, over a
// useMyCloud channel, to build a branch and send back the check's results (js/assistant-channel.js).
// Only builds: merging, staging and publishing stay buttons the author presses.
// ---------------------------------------------------------------------------

let stopAssistant = null;
let assistantStarting = false;

/** A build the assistant asked for: shown in Preview when it's the open book and branch. */
async function buildForAssistant(repo, branch) {
  if (!state.gh) throw new Error("Author Tools is open but not signed in to GitHub. The author needs to sign in there.");
  if (state.busy) throw new Error("Author Tools is busy with another build or a publish. Ask again in a minute.");
  if (state.repo !== repo || state.branch !== branch) return preview.checkQuietly(repo, branch);
  // The open book and branch: built in the Preview tab, which the author is taken to once it's showing. (Naming the
  // branch keeps Preview from picking the newest draft instead.)
  useBranch(branch);
  const outcome = await preview.buildNow();
  if (outcome && state.repo === repo) goTab("preview");
  return outcome;
}

// When the author's AI last reached this page through the authoring package (a preview it asked for, a paragraph it
// focused on, a file it saved). It's kept in the author's cloud, beside the token, so the overview can say so on any
// browser and any later visit; the package's channel messages last an hour at most. Saved at most once a minute.
let aiContact = null; // { at, ai }
let tabHeardAt = 0; // when an AI last reached this tab (ms): the header pill turns green
const aiActivity = []; // { at, what }, newest first: what the AI did here, for the pill's details
let aiContactSaved = 0;
let aiContactTimer = null;
const AI_CONTACT_SAVE_MS = 60_000;

/**
 * The AI just reached this page: what it did, and sentAt, when its message was sent if known (seconds, ms or a date
 * string).
 */
function noteAiContact(what, ai, sentAt) {
  const sent = typeof sentAt === "number" ? sentAt * (sentAt < 1e12 ? 1000 : 1) : Date.parse(sentAt);
  const at = Number.isFinite(sent) ? Math.min(sent, Date.now()) : Date.now();
  if (aiContact && Date.parse(aiContact.at) >= at) return; // a message a reconnect replayed
  aiContact = { at: new Date(at).toISOString(), ai: cleanAiName(ai) || aiContact?.ai || null };
  tabHeardAt = Math.max(tabHeardAt, at);
  aiActivity.unshift({ at, what });
  // The activity log is the full record of what the AI did here; the pill's details show the last few.
  log(`${cleanAiName(ai) || connectedAiName() || aiContact.ai || "Your AI"}: ${what}.`, "ai");
  aiActivity.length = Math.min(aiActivity.length, 20);
  aiConnect.render();
  if (aiContactTimer) return; // the save already waiting takes the newest
  aiContactTimer = setTimeout(() => {
    aiContactTimer = null;
    aiContactSaved = Date.now();
    if (!vault.connected) return;
    vault.saveAiContact(aiContact).catch((err) => console.warn(`Couldn't save when your AI last reached this page: ${vaultMessage(err)}`));
  }, Math.max(0, aiContactSaved + AI_CONTACT_SAVE_MS - Date.now()));
}

// The pictures the author chose for their AIs, kept in their cloud by the AI's name (js/vault.js): shown in the header
// pill, its window and the preview's AI card whenever that AI is the one connected.
let aiPictures = {}; // { [pictureKey]: { ai, image } }

async function loadAiPictures() {
  try {
    aiPictures = await vault.loadAiPictures();
    aiConnect.render();
  } catch (err) {
    console.warn(`Couldn't read your AIs' pictures: ${vaultMessage(err)}`);
  }
}

/** The picture for an AI by its name, or null. */
function aiPicture(name) {
  const key = pictureKey(name);
  return (key && aiPictures[key]?.image) || null;
}

/** Reads when the AI last reached this page from the author's cloud, for the overview. */
async function loadAiContact() {
  try {
    const saved = await vault.loadAiContact();
    if (saved && !(aiContact && Date.parse(aiContact.at) >= Date.parse(saved.at))) {
      aiContact = saved;
      aiConnect.render();
    }
  } catch (err) {
    console.warn(`Couldn't read when your AI last reached this page: ${vaultMessage(err)}`);
  }
}

/**
 * What this tab shows, for the AI's current_view: the screen, book, branch and tab, and on Chapters the file open (with its
 * selection) or on Preview the paragraphs on screen (with the words selected). It leaves this page only when the AI asks.
 */
async function describeView() {
  const { view, tab } = views.current;
  const out = { screen: view || "unknown" };
  if (view !== "book" || !state.repo) return out;
  Object.assign(out, { repo: state.repo, branch: state.branch, tab });
  // The chapter open in the editor dialog, over whichever tab.
  const file = chapters.describe();
  if (file) out.file = file;
  if (tab === "preview") {
    const shown = await preview.describe();
    if (shown) out.preview = shown;
  }
  return out;
}

/** Starts answering the assistant when this connection allows it; otherwise offers to allow it. */
async function startAssistant() {
  if (stopAssistant || assistantStarting || !vault.connected) return renderAssistant();
  if (!vault.canUseChannels) return renderAssistant();
  assistantStarting = true;
  try {
    // The package as CODE installs it, then the owner's own build of it (channelNamesFor): the first this cloud has.
    for (const name of channelNamesFor(location)) {
      stopAssistant = await answerPreviewRequests({
        channel: vault.channel(name),
        build: (repo, branch, ai) => {
          noteAiContact(`Asked for a preview of ${repo} (${branch})`, ai);
          return buildForAssistant(repo, branch);
        },
        log,
        // What the author is viewing, when the AI asks (its current_view tool).
        describe: (ai) => {
          noteAiContact("Looked at what you're viewing", ai);
          return describeView();
        },
        // What the assistant is looking at and has saved (its focus tool, write_file): shown in the preview.
        otherTypes: [AI_FOCUS, AI_EDITED],
        onOther: (msg) => {
          noteAiContact(describeAiMessage(msg), msg.body?.ai, msg.createdAt);
          announceAi(msg, log);
        },
      });
      if (stopAssistant) break;
    }
    if (stopAssistant) log("Your AI assistant can build previews in this tab (the Availabooks author app in your cloud).", "ok");
  } catch (err) {
    log(`Couldn't listen for your AI assistant: ${vaultMessage(err)}`, "err");
  } finally {
    assistantStarting = false;
  }
  renderAssistant();
}

function stopAssistantNow() {
  if (stopAssistant) stopAssistant();
  stopAssistant = null;
  renderAssistant();
}

/** How the AI reaches this page: "ready", "connect", "allow", "install" or "unknown" (not signed in). */
function aiConnection() {
  if (stopAssistant) return "ready";
  if (!state.user) return "unknown";
  if (!vault.connected) return "connect";
  if (!vault.canUseChannels) return "allow";
  return "install";
}

// The header pill: the one place to connect the AI and to see that it is (js/views/ai-connect.js).
const aiConnect = createAiConnect({
  connection: aiConnection,
  heardAt: () => tabHeardAt,
  aiName: () => connectedAiName() || aiContact?.ai || "",
  lastContact: () => aiContact,
  activity: () => aiActivity,
  hubName: () => vault.hubName,
  mcpUrl: () => vault.mcpUrl,
  picture: aiPicture,
  async savePicture(name, image) {
    if (!vault.connected) throw new Error("Connect to your cloud first: pictures are kept there.");
    await vault.saveAiPicture(name, image);
    const key = pictureKey(name);
    if (image) aiPictures[key] = { ai: name, image };
    else delete aiPictures[key];
  },
  // The activity log, opened and in view: the full record of what the AI did.
  showLog: () => {
    const step = document.querySelector('details.step[data-step="log"]');
    step.open = true;
    step.scrollIntoView({ behavior: "smooth", block: "start" });
  },
  place: () => {
    const built = preview.built();
    return {
      repo: built?.repo || state.repo || null,
      branch: built?.branch || state.branch || null,
      chapter: built ? preview.chapterShown() : null,
    };
  },
  log,
});
aiBus.addEventListener("name", () => aiConnect.render());
aiBus.addEventListener("heard", () => aiConnect.render());

async function renderAssistant() {
  if (!vault.connected && !$("watch-hub").value) $("watch-hub").value = vault.lastHub || "";
  aiConnect.render();
}

/** Whether connecting to this hub should ask for the "channel" scope (see CHANNEL_HUB_KEY). */
function wantChannels(hubInput) {
  const hub = localStorage.getItem(CHANNEL_HUB_KEY);
  if (!hub) return false;
  const name = String(hubInput || "").trim().replace(/\/+$/, "");
  if (!name) return hub === vault.lastHub;
  return hub === name || hub === `https://${name}` || hub.includes(`.${name}.`);
}

/** Connects again with the channel scope, so the author's AI can reach this page; errors show in `errorEl`. */
function allowAssistant(errorEl) {
  errorEl.textContent = "";
  vault
    .connect(vault.lastHub, { channels: true })
    .then(() => {
      localStorage.setItem(CHANNEL_HUB_KEY, vault.lastHub);
      return startAssistant();
    })
    .catch((err) => {
      errorEl.textContent = vaultMessage(err);
    });
}
$("watch-allow").addEventListener("click", () => allowAssistant($("watch-allow-error")));
// A page signed in with a pasted token isn't connected to a cloud: connecting asks for the channel scope at once.
$("watch-connect-form").addEventListener("submit", (event) => {
  event.preventDefault();
  $("watch-connect-error").textContent = "";
  vault
    .connect($("watch-hub").value.trim(), { channels: true })
    .then(async () => {
      localStorage.setItem(CHANNEL_HUB_KEY, vault.lastHub);
      return startAssistant();
    })
    .catch((err) => {
      $("watch-connect-error").textContent = vaultMessage(err);
    });
});

// ---------------------------------------------------------------------------
// Publish
// ---------------------------------------------------------------------------

function renderPublishExplain() {
  const listed = state.target?.target === "availabooks";
  $("stage-explain").textContent =
    `Builds ${MANUSCRIPT_BRANCH} as it is now, saves the build to the ${SITE_BRANCH} branch, and puts it on the book's ` +
    `GitHub Pages (with search) a minute or two later, at ${pagesUrl(state.repo)}. ` +
    (listed
      ? "That's a staged copy to review and share; readers on availabooks.org don't see it until you publish it below. "
      : "That's where readers find this book. ") +
    `To stage an assistant's work, merge its branch into ${MANUSCRIPT_BRANCH} first.`;
  $("publish-card").hidden = !listed;
  $("publish-explain").textContent =
    `Puts the staged copy on availabooks.org (${state.target?.url || ""}), exactly as it is: nothing is built again. ` +
    "It's usually live 2 to 3 minutes later.";
}

/** When a build was made from which manuscript commit, for the Stage and Publish cards. */
function describeBuild(info) {
  return `${MANUSCRIPT_BRANCH} ${info.commit ? info.commit.slice(0, 7) : "?"}, built ${info.builtAt ? new Date(info.builtAt).toLocaleString() : "at an unknown time"}`;
}

/** The Publish step: what the chosen branch would merge, what's staged, and what's published. */
async function renderPublishTab() {
  const { repo, branch } = state;
  renderPublishExplain();
  const showMerge = Boolean(branch) && branch !== MANUSCRIPT_BRANCH;
  $("merge-card").hidden = !showMerge;
  if (showMerge) {
    $("merge-branch-name").textContent = branch;
    $("merge-summary").textContent = "Comparing…";
    $("merge-files").innerHTML = "";
    $("merge-go").disabled = true;
  }
  $("stage-state").textContent = "";
  $("publish-state").textContent = "";
  $("narration-off").hidden = true;
  const listed = state.target?.target === "availabooks";
  const [comparison, staged, published, head, offClips] = await Promise.all([
    showMerge ? state.gh.compare(repo, MANUSCRIPT_BRANCH, branch).catch((err) => ({ error: err.message })) : null,
    buildInfo(state.gh, repo, SITE_BRANCH).catch(() => null),
    listed ? buildInfo(state.gh, repo, PUBLISHED_BRANCH).catch(() => null) : null,
    state.gh.headSha(repo, MANUSCRIPT_BRANCH).catch(() => null),
    clipsWithNarrationOff(repo).catch(() => 0),
  ]);
  if (state.repo !== repo || state.branch !== branch) return;

  if (offClips) {
    $("narration-off-text").textContent =
      `The audio branch has ${offClips} narration clip(s), but narration is off for this book ("audioEnabled" in ` +
      `${MANUSCRIPT_BRANCH}'s config.json), so the book has no player. Turn it on, then stage it.`;
    $("narration-on-status").textContent = "";
    $("narration-off").hidden = false;
  }

  if (showMerge) {
    if (comparison.error) {
      $("merge-summary").textContent = comparison.error;
    } else if (comparison.aheadBy === 0) {
      $("merge-summary").textContent = `Nothing to merge: ${MANUSCRIPT_BRANCH} already has everything on ${branch}.`;
    } else {
      const files = comparison.files;
      $("merge-summary").textContent =
        `${branch} has ${comparison.aheadBy} commit(s) that ${MANUSCRIPT_BRANCH} doesn't, changing ${files.length} file(s)` +
        (comparison.behindBy ? `. ${MANUSCRIPT_BRANCH} also has ${comparison.behindBy} commit(s) this branch doesn't; merging keeps both.` : ".");
      for (const path of files.slice(0, 30)) addLine($("merge-files"), path);
      if (files.length > 30) addLine($("merge-files"), `… and ${files.length - 30} more`);
      $("merge-go").disabled = state.busy;
    }
  }

  if (!head) {
    $("stage-state").textContent = `This repository has no ${MANUSCRIPT_BRANCH} branch yet.`;
  } else if (!staged) {
    $("stage-state").textContent = "Nothing staged yet.";
  } else if (staged.commit === head) {
    $("stage-state").textContent = `The staged copy is up to date with ${MANUSCRIPT_BRANCH} (${describeBuild(staged)}).`;
  } else {
    $("stage-state").textContent =
      `${MANUSCRIPT_BRANCH} has changed since it was last staged (staged: ${describeBuild(staged)}; ${MANUSCRIPT_BRANCH} is now ${head.slice(0, 7)}).`;
  }

  if (listed) {
    const upToDate = Boolean(staged && published && staged.sha === published.sha);
    if (!staged) $("publish-state").textContent = "Stage the book first; Publish puts the staged copy on availabooks.org.";
    else if (!published) $("publish-state").textContent = "Not published on availabooks.org yet.";
    else if (upToDate) $("publish-state").textContent = `availabooks.org has the staged copy (${describeBuild(published)}).`;
    else $("publish-state").textContent = `availabooks.org has an earlier build (${describeBuild(published)}). The staged copy is newer: ${describeBuild(staged)}.`;
    $("publish-go").disabled = state.busy || !staged || upToDate;
  }
}

/** How many clips the audio branch has when narration is off in manuscript; 0 otherwise. */
async function clipsWithNarrationOff(repo) {
  const [book, audio] = await Promise.all([state.gh.branchFiles(repo, MANUSCRIPT_BRANCH), loadAudio(state.gh, repo)]);
  const clips = Object.keys(audio.clips).length;
  if (!clips || !book.files["config.json"]) return 0;
  return withNarrationOn(await state.gh.blobText(repo, book.files["config.json"].sha)) ? clips : 0;
}

$("narration-on").addEventListener("click", async () => {
  if (state.busy) return;
  const repo = state.repo;
  busy(true);
  $("narration-on-status").textContent = "Saving…";
  try {
    const result = await state.gh.commitToBranch(repo, MANUSCRIPT_BRANCH, async ({ readText }) => {
      const text = withNarrationOn(await readText("config.json"));
      return text ? { message: "Turn narration on (Author Tools)", putText: { "config.json": text } } : null;
    });
    log(`Turned narration on in ${repo}${result ? ` (${result.commitSha.slice(0, 7)})` : ""}.`, "ok");
  } catch (err) {
    $("narration-on-status").textContent = err.message;
    log(err.message, "err");
    return;
  } finally {
    busy(false);
  }
  renderPublishTab().catch((err) => log(err.message, "err"));
});

function addLine(list, text) {
  const li = document.createElement("li");
  const code = document.createElement("code");
  code.textContent = text;
  li.appendChild(code);
  list.appendChild(li);
}

$("merge-go").addEventListener("click", async () => {
  if (state.busy || !state.branch || state.branch === MANUSCRIPT_BRANCH) return;
  const { repo, branch } = state;
  busy(true);
  $("merge-status").textContent = `Merging ${branch} into ${MANUSCRIPT_BRANCH}…`;
  try {
    const result = await mergeIntoManuscript(state.gh, repo, branch);
    $("merge-status").textContent = result.upToDate
      ? `Nothing to merge: ${MANUSCRIPT_BRANCH} already had it.`
      : `Merged into ${MANUSCRIPT_BRANCH} (${result.sha.slice(0, 7)}). Publish ${MANUSCRIPT_BRANCH} below when you're ready. ` +
        `Start your next AI session from ${MANUSCRIPT_BRANCH} so it has this work.`;
    log(`Merged ${branch} into ${MANUSCRIPT_BRANCH} in ${repo}.`, "ok");
  } catch (err) {
    $("merge-status").textContent = err.message;
    log(`Merge failed: ${err.message}`, "err");
  } finally {
    busy(false);
    renderPublishTab().catch((err) => log(err.message, "err"));
  }
});

/** Stages manuscript; ignoreProblems after the author has seen the check's problems and chosen to go on. */
async function runStage({ ignoreProblems = false } = {}) {
  if (state.busy) return;
  const { repo } = state;
  const steps = stepList($("stage-steps"));
  $("stage-status").textContent = "";
  busy(true);
  $("stage-problems").hidden = true;
  try {
    const result = await stage({
      gh: state.gh,
      repo,
      bundle: await loadBundle(),
      ignoreProblems,
      progress: steps.progress,
    });
    steps.done();
    const saved = `Staged ${MANUSCRIPT_BRANCH} ${result.commit.slice(0, 7)} (${result.uploaded} changed file(s)). `;
    $("stage-status").textContent =
      saved +
      (result.stagedUrl
        ? `GitHub is putting it on ${result.stagedUrl}; it usually takes a minute or two (the runs below show when it's done). `
        : "") +
      (result.listed ? "Publish it below when it looks right." : "");
    log(`Staged ${repo} from ${MANUSCRIPT_BRANCH} ${result.commit.slice(0, 7)}${result.stagedUrl ? ` at ${result.stagedUrl}` : ""}.`, "ok");
    for (const warning of result.warnings) log(`Warning: ${warning}`);
    setTimeout(() => renderRuns(), 4000);
  } catch (err) {
    steps.fail(err.message);
    log(`Staging failed: ${err.message}`, "err");
    if (err instanceof PublishError && err.report) {
      const box = $("stage-problems");
      box.hidden = false;
      // Only the check's problems can be staged past; a book that didn't build can't.
      $("stage-anyway-note").hidden = !err.problems;
      $("stage-anyway").hidden = !err.problems;
      const list = $("stage-problem-list");
      list.innerHTML = "";
      for (const problem of err.report.problems.filter((p) => p.severity === "error")) {
        const li = document.createElement("li");
        li.className = "error";
        li.textContent = `${problem.file}${problem.line ? `:${problem.line}` : ""} ${problem.message}`;
        list.appendChild(li);
      }
    }
  } finally {
    busy(false);
    if (state.repo === repo) renderPublishTab().catch(() => {});
  }
}

$("stage-go").addEventListener("click", () => runStage());
$("stage-anyway").addEventListener("click", () => runStage({ ignoreProblems: true }));

/** Stops watching for the last publish to go live on availabooks.org, if it still is. */
let stopLiveWatch = () => {};

$("publish-go").addEventListener("click", async () => {
  if (state.busy) return;
  const { repo } = state;
  const steps = stepList($("publish-steps"));
  const { progress } = steps;
  stopLiveWatch();
  $("publish-status").textContent = "";
  busy(true);
  try {
    const result = await publishStaged({ gh: state.gh, repo, progress });
    progress("Asking availabooks.org to deploy it…");
    const deploy = await requestDeploy(repo);
    steps.done();
    const what = `Published the staged copy (${describeBuild(result)}). `;
    $("publish-status").textContent =
      what +
      (deploy === "deploying" || deploy === "live"
        ? "availabooks.org is deploying it now; it's usually live in 2 to 3 minutes. "
        : "availabooks.org will pick it up at its next check, within 30 minutes. ") +
      `This page will say when it's live at ${result.url} (keep it open, or just check later).`;
    if (deploy !== "deploying" && deploy !== "live") log(`availabooks.org's publisher answered "${deploy}"; the scheduled check will deploy the book instead.`);
    log(`Published ${repo} (${describeBuild(result)}).`, "ok");
    stopLiveWatch = watchLive({
      slug: result.slug,
      siteCommit: result.siteCommit,
      onLive: () => {
        // The author may have opened another book meanwhile; the log still says so.
        if (state.repo === repo) $("publish-status").textContent = `${what}Live on availabooks.org now: ${result.url}`;
        log(`${repo} is live at ${result.url}.`, "ok");
      },
      onGiveUp: () =>
        log(
          `${repo} isn't live on availabooks.org after 45 minutes. If it still isn't there later, ask AvailaBooks to look at the Deploy availabooks.org workflow.`,
          "err",
        ),
    });
  } catch (err) {
    steps.fail(err.message);
    log(`Publishing failed: ${err.message}`, "err");
  } finally {
    busy(false);
    if (state.repo === repo) renderPublishTab().catch(() => {});
  }
});

async function renderRuns() {
  const repo = state.repo;
  const workflow = PAGES_WORKFLOW;
  const list = $("runs-list");
  let runs = [];
  try {
    runs = await state.gh.workflowRuns(repo, workflow, 5);
  } catch (err) {
    log(err.message, "err");
  }
  if (state.repo !== repo) return;
  list.innerHTML = "";
  if (!runs.length) {
    const li = document.createElement("li");
    li.className = "muted";
    li.textContent = "No runs yet. Staging starts one.";
    list.appendChild(li);
  }
  for (const run of runs) {
    const li = document.createElement("li");
    const outcome = (run.status === "completed" ? run.conclusion : run.status) || "unknown";
    li.className = outcome === "success" ? "ok" : outcome === "failure" ? "err" : "";
    const link = document.createElement("a");
    link.href = run.url;
    link.target = "_blank";
    link.rel = "noopener";
    link.textContent = `${new Date(run.createdAt).toLocaleString()}: ${outcome.replace("_", " ")}`;
    li.appendChild(link);
    list.appendChild(li);
  }
  if (runs[0]?.status === "completed" && runs[0].conclusion === "failure") {
    const li = document.createElement("li");
    li.className = "muted";
    li.textContent =
      "The latest run failed, so GitHub Pages still has the copy from before. Open the run to see why; " +
      "often re-running it (Re-run jobs, then Re-run failed jobs) or staging again is enough.";
    list.appendChild(li);
  }
  // Keep watching while a run is going.
  if (runs.some((run) => run.status !== "completed") && sections.isOpen("publish")) {
    setTimeout(() => {
      if (state.repo === repo && sections.isOpen("publish")) renderRuns();
    }, 10000);
  }
}

$("runs-refresh").addEventListener("click", () => renderRuns());

// ---------------------------------------------------------------------------
// Configure
// ---------------------------------------------------------------------------

// The Configure step: config.json and AGENTS.md on the chosen branch, the AI
// instructions on manuscript, and the setup notes (checkSetup).

const configEditor = createFileEditor($("config-editor"), {
  gh: () => state.gh,
  log,
  rows: 22,
  validate(text, before) {
    const { config, problems } = checkConfigText(text);
    if (problems.length) throw new Error(`Not saved. ${problems.join(" ")}`);
    let old = null;
    try {
      old = JSON.parse(before);
    } catch {
      // It wasn't valid before either.
    }
    if (old?.appSlug && config.appSlug !== old.appSlug) {
      return confirm(
        `Change appSlug from "${old.appSlug}" to "${config.appSlug}"? That's the book's address on availabooks.org, and its ` +
          "narration clips' namespace, so links to the old address stop working once it's published.",
      );
    }
  },
  onSaved: () => {
    renderTarget().catch(() => {});
  },
});

const agentsEditor = createFileEditor($("agents-editor"), {
  gh: () => state.gh,
  log,
  spellcheck: true,
  validate(text, before) {
    if (managedBlock(text) !== managedBlock(before)) {
      throw new Error(
        "Not saved: the part between the availabooks:start and availabooks:end markers is kept by this page " +
          "(the house style, under Your AI). Change only what's outside it, or press Reload.",
      );
    }
  },
});

async function renderConfigure() {
  const { repo, branch } = state;
  await Promise.all([
    configEditor.load(repo, branch, "config.json"),
    agentsEditor.load(repo, branch, "AGENTS.md"),
  ]);
}

// ---------------------------------------------------------------------------
// Chapters
// ---------------------------------------------------------------------------

// Edit and Add new chapter on the overview, and Edit in the preview, open a chapter in a dialog.
const chapters = createChapterDialog({
  gh: () => state.gh,
  log,
  onSaved({ repo }) {
    // What the overview says (new writing, the chapter list) may have changed: it loads again when it's showing.
    forgetDrafts(repo);
    if (repo === state.repo && views.current.tab === "overview") home.show(repo);
  },
});

// ---------------------------------------------------------------------------
// AI instructions
// ---------------------------------------------------------------------------

let bundlePromise = null;

/** gen/instructions.json: the skill, AGENTS.md block, starter files and workflows. */
function loadBundle() {
  bundlePromise ??= fetch(new URL("../gen/instructions.json", import.meta.url)).then((response) => {
    if (!response.ok) throw new Error("Couldn't load this app's instructions bundle (gen/instructions.json). Run npm run bundle.");
    return response.json();
  });
  bundlePromise.catch(() => {
    bundlePromise = null;
  });
  return bundlePromise;
}

// ---------------------------------------------------------------------------
// New book
// ---------------------------------------------------------------------------

/** Opens the Start a new book dialog. */
function openNewBook() {
  $("new-book-form").hidden = false;
  $("nb-done").hidden = true;
  $("nb-status").textContent = "";
  $("nb-steps").innerHTML = "";
  $("nb-steps").hidden = true;
  if (!$("nb-author").value) $("nb-author").value = state.user?.name || "";
  renderOwners();
  $("new-book").showModal();
  $("nb-title").focus();
}

/** You, then each organization owning a repository you can push to. */
/**
 * The accounts a new book can belong to, from what the token works on: a
 * fine-grained token's one owner, or for a classic token you and your
 * organizations, you first.
 */
function renderOwners() {
  const select = $("nb-owner");
  const current = select.value;
  const me = state.user.login;
  const scope = currentScope();
  select.innerHTML = "";
  for (const owner of scope.owners) {
    const option = document.createElement("option");
    option.value = owner;
    option.textContent = owner === me ? `${owner} (you)` : owner;
    select.appendChild(option);
  }
  if (scope.owners.includes(current)) select.value = current;
  select.disabled = scope.owners.length === 1;
  $("nb-owner-summary").textContent = `The book will belong to ${select.value}.`;
  $("nb-owner-note").textContent =
    scope.kind === "fine-grained"
      ? scope.owner
        ? `Your token only works on ${scope.owner}'s repositories, so the book goes there. To make a book for another account, sign in with a token made for it. ` +
          "Making books needs the token to have All repositories and Administration: Read and write."
        : scope.owners.length > 1
          ? "GitHub doesn't say which account your token was made for, and a fine-grained token can only make books for that one. " +
            "Pick it here. Making books also needs the token to have All repositories and Administration: Read and write."
          : "Your token can't see any repositories yet, so this assumes it's for your own account. Making books needs a token with All repositories and Administration: Read and write."
      : "A private repository still publishes a public book, but needs a paid GitHub plan for GitHub Pages.";
}

let repoNameEdited = false;
$("nb-repo").addEventListener("input", () => {
  repoNameEdited = true;
});
$("nb-title").addEventListener("input", () => {
  if (!repoNameEdited) $("nb-repo").value = slugify($("nb-title").value);
});
for (const id of ["nb-cancel", "nb-close"]) $(id).addEventListener("click", () => $("new-book").close());

$("new-book-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const title = $("nb-title").value.trim();
  const author = $("nb-author").value.trim();
  const name = $("nb-repo").value.trim();
  const owner = $("nb-owner").value || state.user.login;
  const form = $("new-book-form");
  const steps = stepList($("nb-steps"));
  $("nb-status").textContent = "";
  for (const el of form.elements) el.disabled = true;
  try {
    const bundle = await loadBundle();

    steps.progress(`Making the repository ${owner}/${name}`);
    let made;
    try {
      made = await state.gh.createRepo({
        name,
        description: title,
        isPrivate: $("nb-private").checked,
        org: owner === state.user.login ? null : owner,
      });
    } catch (err) {
      if (err.status === 403 || err.status === 404) {
        err.message =
          `GitHub didn't let this token make a repository for ${owner}. A fine-grained token can only make repositories for the ` +
          "owner it was made for (its Resource owner), only with access to All repositories, and needs Administration: " +
          `Read and write. Pick that owner above, or make a token that fits. (GitHub said: ${err.message})`;
      }
      throw err;
    }
    const repo = made.full_name;
    state.access.set(repo, true);
    state.books[repo] = { pushedAt: made.pushed_at, isBook: true };
    log(`Made ${repo}.`, "ok");

    steps.progress("Adding the starter book and the AI instructions");
    const files = newBookFiles(bundle, { title, slug: slugify(name), author });
    // GitHub may take a moment before a brand-new repository accepts commits.
    for (let attempt = 1; ; attempt++) {
      try {
        await state.gh.commitToBranch(repo, MANUSCRIPT_BRANCH, async () => ({ message: `Start “${title}” (Author Tools)`, putText: files }));
        break;
      } catch (err) {
        if (attempt >= 5) throw err;
        await new Promise((resolve) => setTimeout(resolve, 1500 * attempt));
      }
    }
    steps.progress(`Making ${MANUSCRIPT_BRANCH} the main branch`);
    await state.gh.setDefaultBranch(repo, MANUSCRIPT_BRANCH);
    const defaultBranch = made.default_branch || "main";
    if (defaultBranch !== MANUSCRIPT_BRANCH) await state.gh.deleteBranch(repo, defaultBranch).catch(() => {});
    steps.progress("Turning on GitHub Pages");
    try {
      await state.gh.enablePages(repo);
      steps.done();
    } catch (err) {
      steps.warn(`Not yet (${err.message}). Staging tries again.`);
      log(`Couldn't turn on GitHub Pages yet (${err.message}). Staging tries again.`, "err");
    }

    form.hidden = true;
    $("nb-done-repo").textContent = repo;
    $("nb-done").hidden = false;
    $("nb-done-open").onclick = () => {
      $("new-book").close();
      showBook(repo);
    };
    state.repos.unshift({ fullName: repo, private: made.private, pushedAt: made.pushed_at, description: title, defaultBranch: MANUSCRIPT_BRANCH });
    renderRepos();
  } catch (err) {
    steps.fail(err.message);
    log(`New book failed: ${err.message}`, "err");
  } finally {
    for (const el of form.elements) el.disabled = false;
  }
});

// ---------------------------------------------------------------------------
// Narration
// ---------------------------------------------------------------------------

const audio = createAudioPanel({
  gh: () => state.gh,
  user: () => state.user,
  repo: () => state.repo,
  requireAccess,
  openRepo,
  bookUrl: async (repo) => (await publishTarget(repo, {})).url || pagesUrl(repo),
  log,
});

// ---------------------------------------------------------------------------
// Start
// ---------------------------------------------------------------------------

(async () => {
  renderLogSummary();
  audio.start();
  forgetOldPreviews().catch((err) => console.warn("Couldn't remove previews an earlier version left:", err));
  fetchCatalog();
  renderHubLine();
  if (vault.connected) {
    connectStatus(`Getting your GitHub token from your cloud (${vault.lastHub || "UseMyCloud"})…`);
    try {
      if ((await signInFromCloud()) || (await signInWithOldToken())) return;
    } catch (err) {
      if (state.gh) return;
      log(`Couldn't get the token from your cloud: ${vaultMessage(err)}`, "err");
      showSignIn();
      showCloudError(vaultMessage(err));
      return;
    }
  }
  showSignIn();
})().catch((err) => {
  // Anything unexpected: say so, and leave a way in.
  log(`Author Tools couldn't start: ${err.message}`, "err");
  console.error(err);
  if (!state.gh) showSignIn();
});
