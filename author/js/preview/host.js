// The page's side of building and previewing: runs the build worker, fetches
// the page template, works out where a book publishes, and shows a build in the
// preview frame (frame.js), on the preview site.

import { AUDIO_BRANCH, CLIPS_FILE, parseClips } from "../github.js";
import { bookSlug } from "../book-source.js";
import { cachedBlob } from "../blob-cache.js";
import { createPreviewFrame } from "./frame.js";

const SYSTEM_ORIGIN = "https://availabooks.org";
// Which repositories publish to availabooks.org: site/catalog.json's and those an AvailaBooks admin
// authorized (publisher/ in availabooks/availabooks). The source catalog.json alone is the fallback.
const LISTED_CATALOG = "https://publish.availabooks.org/catalog";
const SOURCE_CATALOG = "https://raw.githubusercontent.com/availabooks/availabooks/main/site/catalog.json";

const appBase = new URL("../../", import.meta.url);

// ----- The build worker -----------------------------------------------------------

const CONVERTER_KEY = "author-tools.converter";

/**
 * Which converter turns chapters into HTML: "pandoc", or "remark" for the trial of
 * docs/remark-plan.md's Phase 3. `?converter=remark` in the address turns it on in this
 * browser, and `?converter=pandoc` turns it off. It's remembered (app.js reads the address
 * when the app loads), because signing in comes back to an address without it.
 */
export function converterName() {
  try {
    const asked = new URLSearchParams(location.search).get("converter");
    if (asked === "remark") localStorage.setItem(CONVERTER_KEY, asked);
    else if (asked === "pandoc") localStorage.removeItem(CONVERTER_KEY);
    return localStorage.getItem(CONVERTER_KEY) === "remark" ? "remark" : "pandoc";
  } catch {
    return "pandoc";
  }
}

let worker = null;
let nextId = 1;
const calls = new Map();

function buildWorker() {
  if (worker) return worker;
  worker = new Worker(new URL("gen/worker.js", appBase), { type: "module" });
  worker.addEventListener("message", (event) => {
    const { id, type } = event.data;
    const call = calls.get(id);
    if (!call) return;
    if (type === "progress") call.progress(event.data.text);
    else {
      calls.delete(id);
      if (type === "done") call.resolve(event.data);
      else call.reject(new Error(event.data.message));
    }
  });
  worker.addEventListener("error", (event) => {
    for (const call of calls.values()) call.reject(new Error(event.message || "The build worker stopped."));
    calls.clear();
    worker = null;
  });
  return worker;
}

/**
 * Checks and builds a book in the worker.
 * @param {{ source: import("../book-source.js").BookSource, config: object, template: string, slug: string,
 *   target: "pages" | "availabooks", clips?: object }} request
 * @param {(text: string) => void} [progress]
 * @returns {Promise<{ site: object | null, report: object, buildError: string | null }>}
 *   site.files etc. are [key, value] lists, as the worker sends them.
 */
export function runBuild({ source, template, slug, target, clips, buildTexts }, progress = () => {}) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    calls.set(id, { resolve, reject, progress });
    buildWorker().postMessage({
      type: "build",
      id,
      texts: source.texts,
      images: Object.keys(source.images),
      template,
      slug,
      target,
      clips: clips || {},
      source: { repository: source.repo, commit: source.commitSha },
      converter: converterName(),
      ...(buildTexts ? { buildTexts } : {}),
    });
  });
}

/**
 * One pandoc conversion in the worker, for editing in the preview: edited HTML to markdown (to: "markdown"),
 * or markdown to HTML (to: "html").
 * @returns {Promise<string>}
 */
export function convertText(to, text) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    calls.set(id, { resolve: (data) => resolve(data.text), reject, progress: () => {} });
    buildWorker().postMessage({ type: "convert", id, from: to === "markdown" ? "html" : "markdown", to, text, converter: converterName() });
  });
}

// ----- Template and catalog -------------------------------------------------------

const templates = new Map();

/** availabooks.org's page template for the book's system version (dev or stable). */
export async function fetchTemplate(config) {
  const version = config.system === "stable" ? "stable" : "dev";
  if (templates.has(version)) return templates.get(version);
  let text = null;
  try {
    const response = await fetch(`${SYSTEM_ORIGIN}/${version}/template.html`, { cache: "no-store" });
    if (response.ok) text = await response.text();
  } catch {
    // No CORS header yet, or offline: use the copy made when this app was deployed.
  }
  if (!text) {
    const response = await fetch(new URL(`gen/templates/${version}.html`, appBase));
    if (!response.ok) throw new Error(`Couldn't load the ${version} page template from availabooks.org.`);
    text = await response.text();
  }
  templates.set(version, text);
  return text;
}

let catalogPromise = null;

/** One catalog's books, or null when it can't be read. */
async function readCatalog(url) {
  try {
    const response = await fetch(url, { cache: "no-store" });
    if (!response.ok) return null;
    const data = await response.json();
    return Array.isArray(data.books) ? data.books : null;
  } catch {
    return null; // offline, or no CORS header
  }
}

/**
 * availabooks.org's catalog: [{ slug, repository }], or null when none can be read: every listed book
 * from publish.availabooks.org, else the source in availabooks/availabooks (site/catalog.json), else the
 * published one (which lists repositories too).
 */
export function fetchCatalog() {
  catalogPromise ??= (async () => {
    const books =
      (await readCatalog(LISTED_CATALOG)) || (await readCatalog(SOURCE_CATALOG)) || (await readCatalog(`${SYSTEM_ORIGIN}/catalog.json`));
    if (!books) catalogPromise = null; // try again next time
    return books;
  })();
  return catalogPromise;
}

/**
 * Where a book publishes: availabooks.org when the catalog lists its
 * repository, its own GitHub Pages otherwise.
 * @param {{ strict?: boolean }} [options] - strict: throw when the catalog
 *   can't be read, rather than guess GitHub Pages (publishing must not guess).
 * @returns {Promise<{ target: "pages" | "availabooks", slug: string, url: string, known: boolean }>}
 */
export async function publishTarget(repo, config, { strict = false } = {}) {
  const books = await fetchCatalog();
  if (!books && strict) {
    throw new Error("Couldn't read availabooks.org's catalog, so it isn't known where this book publishes. Check your connection and try again.");
  }
  const entry = (books || []).find((book) => (book.repository || "").toLowerCase() === repo.toLowerCase());
  if (entry) return { target: "availabooks", slug: entry.slug, url: `${SYSTEM_ORIGIN}/${entry.slug}/`, known: true };
  return { target: "pages", slug: bookSlug(config, repo), url: pagesUrl(repo), known: Boolean(books) };
}

/** A repository's GitHub Pages address (without a custom domain). */
export function pagesUrl(repo) {
  const [owner, name] = repo.split("/");
  if (name.toLowerCase() === `${owner.toLowerCase()}.github.io`) return `https://${name.toLowerCase()}/`;
  return `https://${owner.toLowerCase()}.github.io/${name}/`;
}

/**
 * The audio branch's clips.json, files and root tree (a staged build reuses that tree as its audio/
 * folder); empty when there's no branch.
 */
export async function loadAudio(gh, repo) {
  const { files, treeSha } = await gh.branchFiles(repo, AUDIO_BRANCH);
  const clips = files[CLIPS_FILE] ? parseClips(await gh.blobText(repo, files[CLIPS_FILE].sha)) : {};
  return { files, clips, treeSha };
}

// ----- Showing a preview ----------------------------------------------------------

/**
 * Previews, by id, and how to fetch the files each one didn't send up front.
 * Only the latest few are kept.
 * @type {Map<string, (path: string) => Promise<Uint8Array | null>>}
 */
const lazyFiles = new Map();
const KEEP_PREVIEWS = 2;

let frame = null;

/** The preview frame (js/preview/frame.js), made the first time a preview shows. */
function previewFrame(iframe) {
  frame ??= createPreviewFrame(iframe, async (previewId, path) => {
    const fetchFile = lazyFiles.get(previewId);
    return fetchFile ? fetchFile(path) : null;
  });
  return frame;
}

/** A new preview's id: when it was made (base 36 milliseconds, 8 letters until 2059), then 4 random letters. */
export function newPreviewId(now = Date.now()) {
  return `${now.toString(36).padStart(8, "0")}${Math.random().toString(36).slice(2, 6).padEnd(4, "0")}`;
}

/** When a preview was made, from its id: later previews have larger numbers. NaN for an id that isn't one. */
export function previewMadeAt(id) {
  return /^[0-9a-z]{12}$/.test(String(id)) ? parseInt(id.slice(0, 8), 36) : NaN;
}

/**
 * Shows a build in the preview frame, on the preview site (preview-host/). Images and clips are
 * fetched from GitHub, here, when a page first asks for them.
 * @param {object} options
 * @param {HTMLIFrameElement} options.iframe
 * @param {ReturnType<import("../github.js").createGitHub>} options.gh
 * @param {import("../book-source.js").BookSource} options.source
 * @param {object} options.site - The worker's site (lists of [key, value]).
 * @param {{ files: Record<string, { sha: string }> }} [options.audio]
 * @param {string | null} [options.open] - The page to open on, such as "full/1.html" (else the first page).
 * @returns {Promise<string>} The preview's address, to open in a new tab.
 */
export async function showPreview({ iframe, gh, source, site, audio, open = null }) {
  const id = newPreviewId();
  const keep = [...lazyFiles.keys()].slice(-(KEEP_PREVIEWS - 1));
  for (const old of [...lazyFiles.keys()]) if (!keep.includes(old)) lazyFiles.delete(old);

  const copies = new Map(site.copies);
  const clips = new Map(site.clips);
  lazyFiles.set(id, async (path) => {
    const download = (sha) => gh.blobBytes(source.repo, sha);
    if (copies.has(path)) {
      const sha = source.images[copies.get(path)];
      return sha ? cachedBlob(sha, download) : null;
    }
    if (clips.has(path) && audio) {
      const file = audio.files[`${clips.get(path)}.mp3`];
      return file ? cachedBlob(file.sha, download) : null;
    }
    return null;
  });
  return previewFrame(iframe).show({ id, files: site.files.map(withEditor), keep, open });
}

// Every page of a preview gets the preview site's editor, which does nothing until Edit is turned on
// (preview-host/public/book-editor.js), and with it book-ai.js, which shows the author's AI at work. Pages
// without marked blocks (the front page, the contents) have nothing to edit, but they still say hello, so
// Author Tools can take the author from them to the chapter the AI is on.
const EDITOR_TAG = '<script type="module" src="/book-editor.js"></script>';

function withEditor([path, data]) {
  if (typeof data !== "string" || !path.endsWith(".html")) return [path, data];
  const at = data.lastIndexOf("</body>");
  return [path, at < 0 ? data + EDITOR_TAG : `${data.slice(0, at)}${EDITOR_TAG}\n${data.slice(at)}`];
}

/** Opens the last preview in a tab of its own; call it straight from a click. */
export function openPreviewTab() {
  if (!frame) return Promise.reject(new Error("Build a preview first."));
  return frame.openTab();
}

/**
 * Previews used to be served from this origin by a service worker (sw.js) and Cache Storage; they now
 * run on the preview site. Removes what an earlier version of Author Tools left in this browser.
 */
export async function forgetOldPreviews() {
  const registrations = (await navigator.serviceWorker?.getRegistrations()) || [];
  await Promise.all(registrations.filter((r) => /\/sw\.js$/.test(r.active?.scriptURL || r.installing?.scriptURL || "")).map((r) => r.unregister()));
  if ("caches" in window) await caches.delete("author-tools-preview");
}
