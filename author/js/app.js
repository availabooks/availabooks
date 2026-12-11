// Availabooks Author Tools: the page, as numbered steps (js/steps-ui.js).
// 1 Connect signs in to GitHub; 2 Choose lists the author's books; for the
// chosen book, 3 Configure edits config.json and AGENTS.md and keeps its AI
// instructions current, 4 Chapters edits chapter files, 5 Preview builds any
// branch, 6 Publish merges, stages and publishes, 7 Audio manages narration
// (js/audio/panel.js), and 8 is the activity log.

import { createGitHub, MANUSCRIPT_BRANCH, PUBLISHED_BRANCH, SITE_BRANCH, AUDIO_BRANCH } from "./github.js";
import { createVault, vaultMessage } from "./vault.js";
import { createAudioPanel } from "./audio/panel.js";
import { createSteps } from "./steps-ui.js";
import { createFileEditor } from "./file-editor.js";
import { createChaptersPanel } from "./chapters.js";
import { checkConfigText, isBookConfig } from "./book-config.js";
import { loadBookSource } from "./book-source.js";
import { fetchCatalog, fetchTemplate, loadAudio, pagesUrl, publishTarget, runBuild, startServiceWorker, storePreview } from "./preview/host.js";
import { buildInfo, mergeIntoManuscript, publishStaged, PublishError, stage, withNarrationOn } from "./publish.js";
import { stepList } from "./steps.js";
import { requestDeploy, watchLive } from "./live-watch.js";
import { readDeepLink, withoutDeepLink } from "./deep-link.js";
import { answerPreviewRequests, PACKAGE_ID } from "./assistant-channel.js";
import {
  PAGES_WORKFLOW,
  installedVersion,
  instructionsChanges,
  managedBlock,
  newBookFiles,
  slugify,
  workflowState,
} from "./instructions.js";

const TOKEN_KEY = "author-tools.token";
// JSON: repo -> { pushedAt, isBook }. Checked again when the repository is pushed to.
const BOOK_CACHE_KEY = "author-tools.books.v2";
const LAST_REPO_KEY = "author-tools.lastRepo";
const LAST_BRANCH_KEY = "author-tools.lastBranch"; // JSON: repo -> branch
const OFFER_DISMISSED_KEY = "author-tools.cloudOfferDismissed";
const ASSISTANT_DISMISSED_KEY = "author-tools.assistantOfferDismissed";
// The hub this browser connected with the "channel" scope. Connecting to it again asks for that scope
// again, because a connection without it closes the page's channels.
const CHANNEL_HUB_KEY = "author-tools.channelHub";
const OPEN_STEPS_KEY = "author-tools.openSteps";
// The steps that need a chosen book.
const BOOK_STEPS = ["configure", "chapters", "preview", "publish", "audio"];
const REPO_NAME = /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/;
// Branches that hold builds or narration, never a draft of the book.
const NOT_DRAFTS = new Set([SITE_BRANCH, PUBLISHED_BRANCH, AUDIO_BRANCH, "gh-pages"]);

const $ = (id) => document.getElementById(id);

// A link that names a book and branch (js/deep-link.js), used at the first sign-in and then dropped.
let deepLink = readDeepLink(location.search);
if (deepLink) history.replaceState(null, "", withoutDeepLink(location.href));

const state = {
  gh: null,
  user: null,
  token: null,
  tokenSource: null, // "local" | "session" | "cloud"
  repos: [],
  books: readBookCache(),
  checkingBooks: 0, // repositories still being checked for a config.json
  access: new Map(), // repo -> true | error message
  repo: null, // the open book's full name
  branch: null, // the branch Configure, Chapters, Preview and Merge work on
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

/** What a step's content depends on: the book, and for most the branch. */
function stepKey(name) {
  if (!state.repo) return null;
  if (name === "audio") return state.repo;
  if (["configure", "chapters", "publish"].includes(name)) return state.branch ? `${state.repo}@${state.branch}` : null;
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
    if (name === "chapters") await chapters.show(state.repo, state.branch);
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
  const dirty = [configEditor, agentsEditor].filter((editor) => editor.isDirty()).map((editor) => editor.path);
  if (chapters.isDirty()) dirty.push("a chapter");
  return !dirty.length || confirm(`You have unsaved changes (${dirty.join(", ")}). Throw them away?`);
}

window.addEventListener("beforeunload", (event) => {
  if (configEditor.isDirty() || agentsEditor.isDirty() || chapters.isDirty()) event.preventDefault();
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
// The token comes from one of three places, remembered in state.tokenSource:
//   "local"   pasted, kept in this browser (localStorage)
//   "session" pasted, kept in this tab only (sessionStorage)
//   "cloud"   kept in the author's own UseMyCloud hub (vault.js), read on
//             each visit; nothing is written to this browser's storage.
// ---------------------------------------------------------------------------

const vault = createVault();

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

const SOURCE_LABELS = { local: "token saved in this browser", session: "token for this tab only", cloud: "token from your cloud" };

/** Rejects with message if the promise hasn't settled within ms. */
function withTimeout(promise, ms, message) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

const STARTUP_WAIT_MS = 20000;

/** What the Connect step is waiting for, while it waits; empty hides it. */
function connectStatus(text) {
  $("connect-status").textContent = text;
  $("connect-status").hidden = !text;
  if (text) sections.summary("connect", text);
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
  clearStoredToken();
  if (store === "local") localStorage.setItem(TOKEN_KEY, token);
  if (store === "session") sessionStorage.setItem(TOKEN_KEY, token);
  $("user-login").textContent = user.login;
  $("user-avatar").src = user.avatar_url;
  $("signed-in-login").textContent = user.login;
  $("user-box").hidden = false;
  $("sign-in").hidden = true;
  $("signed-in").hidden = false;
  $("cloud-replace-note").hidden = true;
  renderTokenSource();
  renderSignOutMenu();
  renderCloudOffer();
  log(`Signed in to GitHub as ${user.login} (${SOURCE_LABELS[store]}).`, "ok");
  sections.enable(["choose"]);
  sections.close("connect");
  const last = localStorage.getItem(LAST_REPO_KEY);
  const link = deepLink;
  deepLink = null;
  if (!last && !link) sections.open("choose");
  renderChooseSummary();
  const reposLoaded = loadRepos();
  if (link) {
    openLinked(link).catch(() => sections.open("choose"));
  } else if (!state.repo && last) {
    openRepo(last).catch(() => sections.open("choose"));
  }
  startAssistant();
  await reposLoaded;
  audio.scheduleCommit(true);
}

function renderTokenSource() {
  $("token-source").textContent = SOURCE_LABELS[state.tokenSource] || "";
  sections.summary("connect", state.user ? `Signed in as ${state.user.login} · ${SOURCE_LABELS[state.tokenSource]}` : "Not signed in");
}

function showSignIn() {
  connectStatus("");
  $("cloud-hub").value = vault.lastHub;
  $("user-box").hidden = true;
  $("cloud-offer").hidden = true;
  $("signed-in").hidden = true;
  $("sign-in").hidden = false;
  $("book-bar").hidden = true;
  sections.enable(["choose", ...BOOK_STEPS], false);
  sections.open("connect");
  renderTokenSource();
  renderChooseSummary();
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
  state.access.clear();
  state.loaded.clear();
  configEditor.clear();
  agentsEditor.clear();
  chapters.clear();
  renderRepos();
  showSignIn();
  log("Signed out.");
}

function renderSignOutMenu() {
  $("sign-out-forget").hidden = !vault.connected;
}

function renderCloudOffer() {
  const show = Boolean(state.gh) && state.tokenSource !== "cloud" && !vault.connected && !localStorage.getItem(OFFER_DISMISSED_KEY);
  $("cloud-offer").hidden = !show;
  if (show) $("cloud-offer-hub").value = vault.lastHub;
}

async function saveTokenToCloud() {
  await vault.saveToken(state.token, state.user?.login);
  clearStoredToken();
  state.tokenSource = "cloud";
  renderTokenSource();
  renderSignOutMenu();
  renderCloudOffer();
  log("Saved your token to your cloud. Other browsers can now sign in by connecting it.", "ok");
}

/** Signs in with the hub's token; false when there's nothing saved there yet. */
async function signInFromCloud() {
  const saved = await withTimeout(
    vault.loadToken(),
    STARTUP_WAIT_MS,
    `Your cloud (${vault.lastHub || "UseMyCloud"}) didn't answer within 20 seconds. Try Connect my cloud again, or paste your token.`,
  );
  if (!saved) return false;
  try {
    await signIn(saved.token, { store: "cloud" });
  } catch (err) {
    if (err.status !== 401) throw err;
    showSignIn();
    $("cloud-replace-note").textContent =
      "The token saved in your cloud no longer works (it may have expired or been revoked). Paste a new one; it replaces the old one in your cloud.";
    $("cloud-replace-note").hidden = false;
  }
  return true;
}

$("sign-in-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  $("sign-in-error").textContent = "";
  const token = $("token-input").value.trim();
  try {
    if (vault.connected) {
      await signIn(token, { store: "cloud" });
      await saveTokenToCloud();
    } else {
      await signIn(token, { store: $("remember-token").checked ? "local" : "session" });
    }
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
    .then(async () => {
      renderSignOutMenu();
      if (!(await signInFromCloud())) {
        $("cloud-replace-note").textContent =
          "Your cloud is connected, but no token is saved in it yet. Paste one below and it will be saved to your cloud.";
        $("cloud-replace-note").hidden = false;
        $("token-input").focus();
      }
    })
    .catch((err) => {
      $("cloud-error").textContent = vaultMessage(err);
    });
});

$("cloud-offer-form").addEventListener("submit", (event) => {
  event.preventDefault();
  $("cloud-offer-error").textContent = "";
  const hub = $("cloud-offer-hub").value.trim();
  vault
    .connect(hub, { channels: wantChannels(hub) })
    .then(saveTokenToCloud)
    .catch((err) => {
      $("cloud-offer-error").textContent = vaultMessage(err);
    });
});
$("cloud-offer-dismiss").addEventListener("click", () => {
  localStorage.setItem(OFFER_DISMISSED_KEY, "1");
  renderCloudOffer();
});

$("sign-out").addEventListener("click", () => signOut());
$("sign-out-forget").addEventListener("click", () => {
  if (confirm("Delete your GitHub token from your cloud too? You'll need to paste it again on every device.")) signOut({ forget: true });
});

vault.onChange(() => {
  renderSignOutMenu();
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
  $("repo-status").textContent = "Loading your repositories…";
  try {
    state.repos = await state.gh.pushableRepos();
  } catch (err) {
    $("repo-status").textContent = err.message;
    return;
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

function renderRepos() {
  const filter = $("repo-filter").value.trim().toLowerCase();
  const list = $("repo-list");
  list.innerHTML = "";
  const books = state.repos.filter(isBook);
  const shown = books.filter((repo) => !filter || repo.fullName.toLowerCase().includes(filter) || repo.description.toLowerCase().includes(filter));
  for (const repo of shown) {
    const li = document.createElement("li");
    li.title = repo.description || repo.fullName;
    if (repo.fullName === state.repo) li.classList.add("active");
    const name = document.createElement("span");
    name.textContent = repo.fullName;
    const tag = document.createElement("span");
    tag.className = "tag";
    tag.textContent = repo.private ? "private" : "";
    li.append(name, tag);
    li.addEventListener("click", () => chooseRepo(repo.fullName));
    list.appendChild(li);
  }
  if (!shown.length && books.length) {
    const li = document.createElement("li");
    li.className = "muted";
    li.textContent = "No matching books.";
    list.appendChild(li);
  }
  $("repo-status").textContent = !state.gh
    ? ""
    : state.checkingBooks
      ? `Looking for books among your repositories (${state.checkingBooks} left to check)…`
      : books.length
        ? `${books.length} book(s) among the ${state.repos.length} repositories you can push to.`
        : state.repos.length
          ? "None of the repositories you can push to is a book yet. Make one with New book."
          : "";
}

/** Opens a book from the list or by name (openRepo asks about unsaved edits). */
function chooseRepo(name) {
  openRepo(name).catch(() => {});
}

function renderChooseSummary() {
  sections.summary("choose", state.repo ? `${state.repo} · change` : state.gh ? "No book open" : "");
}

$("repo-filter").addEventListener("input", renderRepos);
$("repo-manual").addEventListener("submit", (event) => {
  event.preventDefault();
  const name = $("repo-manual-input").value.trim().replace(/^https:\/\/github\.com\//, "").replace(/\.git$/, "").replace(/\/$/, "");
  if (!REPO_NAME.test(name)) {
    log(`"${name}" isn't owner/repo.`, "err");
    return;
  }
  openRepo(name).catch(() => {});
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

async function openRepo(repo, { tab, branch } = {}) {
  try {
    await requireAccess(repo);
  } catch (err) {
    log(err.message, "err");
    throw err;
  }
  const changed = state.repo !== repo;
  if (changed && !confirmDiscard()) throw new Error(`Kept ${state.repo} open, with its unsaved changes.`);
  state.repo = repo;
  localStorage.setItem(LAST_REPO_KEY, repo);
  $("repo-title").textContent = repo;
  $("repo-github-link").href = `https://github.com/${repo}`;
  $("new-book").hidden = true;
  $("book-bar").hidden = false;
  renderRepos();
  renderChooseSummary();
  if (changed) {
    $("preview-card").hidden = true;
    $("check-box").hidden = true;
    $("preview-status").textContent = "Build the branch to see it as readers will.";
    sections.summary("preview", "");
    $("stage-status").textContent = "";
    $("publish-status").textContent = "";
    for (const id of ["preview-steps", "stage-steps", "publish-steps"]) {
      $(id).innerHTML = "";
      $(id).hidden = true;
    }
    $("stage-problems").hidden = true;
    $("instr-result").textContent = "";
    $("setup-notes").innerHTML = "";
    sections.summary("configure", "");
    configEditor.clear();
    agentsEditor.clear();
    chapters.clear();
    state.branch = null;
    state.loaded.clear();
  }
  await Promise.all([loadBranches(branch), renderTarget()]);
  if (state.repo !== repo) return;
  if (changed) {
    sections.enable(BOOK_STEPS);
    sections.close("connect");
    sections.close("choose");
    if (!BOOK_STEPS.some((name) => sections.isOpen(name))) sections.restore(["preview"]);
  }
  checkSetup().catch((err) => log(err.message, "err"));
  if (tab) sections.open(tab, { scroll: true });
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
  if (build && !state.busy) $("preview-build").click();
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
  renderBranchSummaries();
  renderPublishExplain();
}

$("branch-select").addEventListener("change", () => {
  if (!confirmDiscard()) {
    $("branch-select").value = state.branch;
    return;
  }
  state.branch = $("branch-select").value;
  rememberBranch(state.repo, state.branch);
  renderBranchSummaries();
  reloadSteps();
});

/** The branch, in the summaries of the steps that work on it. */
function renderBranchSummaries() {
  const on = state.branch ? `on ${state.branch}` : "";
  sections.summary("chapters", on);
}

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
  $("repo-target").textContent = where.target === "availabooks" ? "availabooks.org" : where.known ? "GitHub Pages" : "GitHub Pages?";
  $("repo-target").title = where.known ? "Where readers find this book" : "availabooks.org's catalog couldn't be read; Stage checks again";
  $("repo-target").className = `pill ${where.target === "availabooks" ? "pill-on" : ""}`;
  $("repo-site-link").href = where.url;
  // A listed book's GitHub Pages copy is its staged copy; any other book's is the book.
  $("repo-staged").hidden = where.target !== "availabooks";
  $("repo-staged-link").href = pagesUrl(repo);
  renderPublishExplain();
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
    if (!version) notes.push({ text: "This book doesn't have the instructions AI assistants follow yet.", to: "instr-card", action: "Add them" });
    else if (version !== bundle.version) notes.push({ text: `The book's AI instructions are out of date (version ${version}; current is ${bundle.version}).`, to: "instr-card", action: "Update them" });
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
  sections.summary("configure", notes.length ? `${notes.length} thing(s) to set up` : "", notes.length ? "warn" : "");
  for (const note of notes) {
    const li = document.createElement("li");
    li.textContent = `${note.text} `;
    if (note.to || note.fix) {
      const button = document.createElement("button");
      button.className = "small-btn";
      button.textContent = note.action;
      button.addEventListener("click", async () => {
        if (note.to) return sections.open("configure", { scroll: true, to: $(note.to) });
        button.disabled = true;
        try {
          await note.fix();
          await checkSetup();
        } catch (err) {
          log(err.message, "err");
          button.disabled = false;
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
  $("instr-update").disabled = on;
  $("narration-on").disabled = on;
}

$("preview-build").addEventListener("click", () => {
  if (state.busy || !state.branch) return;
  buildPreview(state.repo, state.branch).catch(() => {}); // it has said what went wrong
});

/**
 * Builds and checks a branch. With show, as the Preview step does: its progress, the check and the
 * preview. Without, only the log says so (a build the AI assistant asked for, of another branch).
 * @returns {Promise<{ repo, branch, commit, report, buildError, chapterCount?, missingClips? }>}
 */
async function buildPreview(repo, branch, { show = true } = {}) {
  const steps = show ? stepList($("preview-steps")) : null;
  const progress = steps ? steps.progress : () => {};
  if (show) $("preview-status").textContent = "";
  busy(true);
  const started = performance.now();
  try {
    const source = await loadBookSource(state.gh, repo, branch, { progress });
    const config = JSON.parse(source.texts["config.json"]);
    const where = await publishTarget(repo, config);
    progress("Loading the page template and narration…");
    const [template, narration] = await Promise.all([fetchTemplate(config), loadAudio(state.gh, repo)]);
    progress("Building and checking the book…");
    // Previews always serve narration themselves, from the audio branch.
    const result = await runBuild({ source, template, slug: where.slug, target: "pages", clips: narration.clips }, (text) =>
      progress(text, { detail: true }),
    );
    const outcome = { repo, branch, commit: source.commitSha, report: result.report, buildError: result.buildError || null };
    if (show) renderCheck($("check-box"), $("check-summary"), $("check-list"), result.report, source);
    if (result.buildError) {
      steps?.fail(`The book didn't build: ${result.buildError}`);
      log(`Preview of ${branch} failed: ${result.buildError}`, "err");
      return outcome;
    }
    outcome.chapterCount = result.site.chapterCount;
    outcome.missingClips = config.audioEnabled ? result.site.missingClips.length : 0;
    if (!show) {
      log(`Built and checked ${repo} ${branch} (${source.commitSha.slice(0, 7)}) for your AI assistant.`, "ok");
      return outcome;
    }
    progress("Showing the preview…");
    const url = await storePreview({ gh: state.gh, source, site: result.site, audio: narration });
    if (state.repo !== repo) return outcome;
    $("preview-frame").src = url;
    $("preview-open").href = url;
    $("preview-branch").textContent = branch;
    $("preview-branch").title = `As it was at commit ${source.commitSha.slice(0, 7)}`;
    $("preview-card").hidden = false;
    steps.done();
    const seconds = ((performance.now() - started) / 1000).toFixed(1);
    const missing = result.site.missingClips.length;
    $("preview-status").textContent =
      `Built ${result.site.chapterCount} chapter page(s) in ${seconds}s.` +
      (missing && config.audioEnabled ? ` ${missing} narration clip(s) aren't recorded yet.` : "");
    sections.summary("preview", branch);
    log(`Previewed ${repo} ${branch} (${source.commitSha.slice(0, 7)}).`, "ok");
    return outcome;
  } catch (err) {
    steps?.fail(err.message);
    log(`Preview failed: ${err.message}`, "err");
    throw err;
  } finally {
    busy(false);
  }
}

/** The check's problems, each linked to its line on GitHub. */
function renderCheck(box, summary, list, report, source) {
  list.innerHTML = "";
  const { errors, warnings } = report;
  summary.textContent = errors || warnings
    ? `The check found ${errors} problem(s) and ${warnings} warning(s).`
    : "The check found no problems.";
  box.hidden = false;
  box.open = errors > 0;
  box.classList.toggle("has-errors", errors > 0);
  for (const problem of report.problems) {
    const li = document.createElement("li");
    li.className = problem.severity;
    const where = document.createElement("a");
    where.target = "_blank";
    where.rel = "noopener";
    where.href = `https://github.com/${source.repo}/blob/${source.commitSha}/${problem.file}${problem.line ? `#L${problem.line}` : ""}`;
    where.textContent = `${problem.file}${problem.line ? `:${problem.line}` : ""}`;
    const text = document.createElement("span");
    text.textContent = ` ${problem.message}`;
    li.append(where, text);
    list.appendChild(li);
  }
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
  const show = state.repo === repo && state.branch === branch;
  if (show) sections.open("preview");
  return buildPreview(repo, branch, { show });
}

/** Starts answering the assistant when this connection allows it; otherwise offers to allow it. */
async function startAssistant() {
  if (stopAssistant || assistantStarting || !vault.connected) return renderAssistant();
  if (!vault.canUseChannels) return renderAssistant();
  assistantStarting = true;
  try {
    stopAssistant = await answerPreviewRequests({ channel: vault.channel(PACKAGE_ID), build: buildForAssistant, log });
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

let channelsChecked = null; // the hub whose channel support was checked, and the answer
async function renderAssistant() {
  $("assistant-status").hidden = !stopAssistant;
  const offer = $("assistant-offer");
  if (stopAssistant || !vault.connected || vault.canUseChannels || localStorage.getItem(ASSISTANT_DISMISSED_KEY)) {
    offer.hidden = true;
    return;
  }
  const hub = vault.lastHub;
  if (channelsChecked?.hub !== hub) {
    channelsChecked = { hub, supported: await vault.supportsChannels().catch(() => false) };
  }
  offer.hidden = !(channelsChecked.supported && vault.connected && !vault.canUseChannels);
}

/** Whether connecting to this hub should ask for the "channel" scope (see CHANNEL_HUB_KEY). */
function wantChannels(hubInput) {
  const hub = localStorage.getItem(CHANNEL_HUB_KEY);
  if (!hub) return false;
  const name = String(hubInput || "").trim().replace(/\/+$/, "");
  if (!name) return hub === vault.lastHub;
  return hub === name || hub === `https://${name}` || hub.includes(`.${name}.`);
}

$("assistant-connect").addEventListener("click", () => {
  $("assistant-error").textContent = "";
  vault
    .connect(vault.lastHub, { channels: true })
    .then(() => {
      localStorage.setItem(CHANNEL_HUB_KEY, vault.lastHub);
      return startAssistant();
    })
    .catch((err) => {
      $("assistant-error").textContent = vaultMessage(err);
    });
});
$("assistant-dismiss").addEventListener("click", () => {
  localStorage.setItem(ASSISTANT_DISMISSED_KEY, "1");
  renderAssistant();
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
          "(Instructions for AI assistants, above). Change only what's outside it, or press Reload.",
      );
    }
  },
});

async function renderConfigure() {
  const { repo, branch } = state;
  await Promise.all([
    configEditor.load(repo, branch, "config.json"),
    agentsEditor.load(repo, branch, "AGENTS.md"),
    renderInstructions(),
  ]);
}

// ---------------------------------------------------------------------------
// Chapters
// ---------------------------------------------------------------------------

const chapters = createChaptersPanel({ gh: () => state.gh, log });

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

async function renderInstructions() {
  const repo = state.repo;
  $("instr-status").textContent = "Checking…";
  $("instr-files").innerHTML = "";
  $("instr-update").hidden = true;
  const bundle = await loadBundle();
  const { files, commitSha } = await state.gh.branchFiles(repo, MANUSCRIPT_BRANCH);
  if (state.repo !== repo) return;
  if (!commitSha) {
    $("instr-status").textContent = `This repository has no ${MANUSCRIPT_BRANCH} branch to add the instructions to.`;
    return;
  }
  const readText = (path) => state.gh.blobText(repo, files[path].sha);
  const [version, changes] = await Promise.all([installedVersion(files, readText), instructionsChanges(bundle, files, readText)]);
  const workflow = PAGES_WORKFLOW;
  const workflowNow = await workflowState(bundle, workflow, files, readText);
  if (state.repo !== repo) return;
  $("instr-status").textContent = !changes
    ? `Up to date (version ${bundle.version}).`
    : version
      ? `Version ${version} is installed; this page has version ${bundle.version}.`
      : "Not installed yet.";
  if (workflowNow === "custom") {
    $("instr-status").textContent += ` Note: .github/workflows/${workflow} wasn't made by Author Tools, so staging won't replace it.`;
  }
  if (changes) {
    for (const path of Object.keys(changes.putText)) addFileLine(path, files[path] ? "changes" : "new");
    for (const path of changes.remove) addFileLine(path, "removed");
    $("instr-update").hidden = false;
    $("instr-update").textContent = version ? "Update the instructions" : "Add the instructions";
  }
}

function addFileLine(path, what) {
  const li = document.createElement("li");
  const code = document.createElement("code");
  code.textContent = path;
  li.append(code, ` (${what})`);
  $("instr-files").appendChild(li);
}

$("instr-update").addEventListener("click", async () => {
  if (state.busy) return;
  const repo = state.repo;
  busy(true);
  try {
    const bundle = await loadBundle();
    const result = await state.gh.commitToBranch(repo, MANUSCRIPT_BRANCH, ({ files, readText }) => instructionsChanges(bundle, files, readText));
    $("instr-result").textContent = result
      ? `Committed to ${MANUSCRIPT_BRANCH} (${result.commitSha.slice(0, 7)}). AI sessions started from ${MANUSCRIPT_BRANCH} now follow them; an open session picks them up once it merges ${MANUSCRIPT_BRANCH}.`
      : "Nothing to change.";
    log(`Updated the AI instructions in ${repo}.`, "ok");
    if (state.branch === MANUSCRIPT_BRANCH && !agentsEditor.isDirty()) agentsEditor.load(repo, MANUSCRIPT_BRANCH, "AGENTS.md");
    await renderInstructions();
    checkSetup().catch(() => {});
  } catch (err) {
    $("instr-result").textContent = err.message;
    log(err.message, "err");
  } finally {
    busy(false);
  }
});

// ---------------------------------------------------------------------------
// New book
// ---------------------------------------------------------------------------

$("new-book-open").addEventListener("click", () => {
  $("new-book").hidden = false;
  $("new-book-form").hidden = false;
  $("nb-done").hidden = true;
  $("nb-status").textContent = "";
  $("nb-steps").innerHTML = "";
  if (!$("nb-author").value) $("nb-author").value = state.user?.name || "";
  renderOwners();
  $("nb-title").focus();
});

/** You, then each organization owning a repository you can push to. */
function renderOwners() {
  const select = $("nb-owner");
  const current = select.value;
  const me = state.user.login;
  const orgs = [...new Set(state.repos.map((repo) => repo.fullName.split("/")[0]))].filter((owner) => owner !== me).sort();
  select.innerHTML = "";
  for (const owner of [me, ...orgs]) {
    const option = document.createElement("option");
    option.value = owner;
    option.textContent = owner === me ? `${owner} (you)` : owner;
    select.appendChild(option);
  }
  if ([me, ...orgs].includes(current)) select.value = current;
}

let repoNameEdited = false;
$("nb-repo").addEventListener("input", () => {
  repoNameEdited = true;
});
$("nb-title").addEventListener("input", () => {
  if (!repoNameEdited) $("nb-repo").value = slugify($("nb-title").value);
});
$("nb-cancel").addEventListener("click", () => {
  $("new-book").hidden = true;
});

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
    $("nb-done-open").onclick = () => openRepo(repo).catch(() => {});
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
  startServiceWorker().catch((err) => log(err.message, "err"));
  fetchCatalog();
  const stored = storedToken();
  if (stored) {
    connectStatus(`Signing in to GitHub with the ${SOURCE_LABELS[stored.store]}…`);
    try {
      await signIn(stored.token, { store: stored.store });
    } catch (err) {
      if (state.gh) return; // signed in; something after that failed and has said so
      log(`Couldn't sign in with the saved token: ${err.message}`, "err");
      showSignIn();
      $("sign-in-error").textContent = `Couldn't sign in with the saved token: ${err.message}`;
    }
    return;
  }
  if (vault.connected) {
    connectStatus(`Getting your GitHub token from your cloud (${vault.lastHub || "UseMyCloud"})…`);
    try {
      if (await signInFromCloud()) return;
    } catch (err) {
      if (state.gh) return;
      log(`Couldn't get the token from your cloud: ${vaultMessage(err)}`, "err");
      showSignIn();
      $("cloud-error").textContent = vaultMessage(err);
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
