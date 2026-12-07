// The page's side of building and previewing: runs the build worker, fetches
// the page template, works out where a book publishes, and shows a build in an
// iframe through the service worker (sw.js).

import { AUDIO_BRANCH, CLIPS_FILE, parseClips } from "../github.js";
import { bookSlug } from "../book-source.js";
import { cachedBlob } from "../blob-cache.js";

const PREVIEW_CACHE = "author-tools-preview";
const SYSTEM_ORIGIN = "https://availabooks.org";
// The catalog availabooks.org is assembled from: which repositories publish there.
const SOURCE_CATALOG = "https://raw.githubusercontent.com/availabooks/availabooks/main/site/catalog.json";

const appBase = new URL("../../", import.meta.url);

// ----- The build worker -----------------------------------------------------------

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
export function runBuild({ source, template, slug, target, clips }, progress = () => {}) {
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
    });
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
 * availabooks.org's catalog: [{ slug, repository }], or null when neither copy
 * can be read: the source in availabooks/availabooks (site/catalog.json), or the published one (which
 * lists repositories too).
 */
export function fetchCatalog() {
  catalogPromise ??= (async () => {
    const books = (await readCatalog(SOURCE_CATALOG)) || (await readCatalog(`${SYSTEM_ORIGIN}/catalog.json`));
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

let serviceWorkerReady = null;

/** Registers sw.js; resolves once it controls new frames. */
export function startServiceWorker() {
  if (!("serviceWorker" in navigator)) return Promise.reject(new Error("This browser can't show previews (no service workers)."));
  serviceWorkerReady ??= navigator.serviceWorker.register(new URL("sw.js", appBase), { scope: appBase.pathname }).then(() => navigator.serviceWorker.ready);
  return serviceWorkerReady;
}

/**
 * Previews, by id, and how to fetch the files each one didn't store up front.
 * Only the latest few are kept.
 * @type {Map<string, (path: string) => Promise<Uint8Array | null>>}
 */
const lazyFiles = new Map();
const KEEP_PREVIEWS = 2;

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.addEventListener("message", async (event) => {
    if (event.data?.type !== "preview-miss" || !event.ports[0]) return;
    const fetchFile = lazyFiles.get(event.data.previewId);
    let bytes = null;
    try {
      bytes = fetchFile ? await fetchFile(event.data.path) : null;
    } catch {
      bytes = null;
    }
    event.ports[0].postMessage(bytes ? { bytes } : { notFound: true });
  });
  // Messages from the service worker otherwise wait until the page has loaded.
  navigator.serviceWorker.startMessages();
}

/**
 * Stores a build for the service worker to serve, and returns its address.
 * Images and clips are fetched from GitHub when a page first asks for them.
 * @param {object} options
 * @param {ReturnType<import("../github.js").createGitHub>} options.gh
 * @param {import("../book-source.js").BookSource} options.source
 * @param {object} options.site - The worker's site (lists of [key, value]).
 * @param {{ files: Record<string, { sha: string }> }} [options.audio]
 * @returns {Promise<string>} The preview's index.html address.
 */
export async function storePreview({ gh, source, site, audio }) {
  await startServiceWorker();
  const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const root = new URL(`preview/${id}/`, appBase);
  const cache = await caches.open(PREVIEW_CACHE);

  // Drop old previews.
  const keep = [...lazyFiles.keys()].slice(-(KEEP_PREVIEWS - 1));
  for (const old of [...lazyFiles.keys()]) if (!keep.includes(old)) lazyFiles.delete(old);
  for (const request of await cache.keys()) {
    const previewId = new URL(request.url).pathname.slice(new URL("preview/", appBase).pathname.length).split("/")[0];
    if (!keep.includes(previewId)) await cache.delete(request);
  }

  await Promise.all(
    site.files.map(([path, data]) =>
      cache.put(new URL(path, root).href, new Response(data, { headers: { "Content-Type": contentType(path) } })),
    ),
  );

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
  return new URL("index.html", root).href;
}

function contentType(path) {
  if (path.endsWith(".html")) return "text/html; charset=utf-8";
  if (path.endsWith(".json")) return "application/json; charset=utf-8";
  if (path.endsWith(".js")) return "text/javascript; charset=utf-8";
  if (path.endsWith(".css")) return "text/css; charset=utf-8";
  return "application/octet-stream";
}
