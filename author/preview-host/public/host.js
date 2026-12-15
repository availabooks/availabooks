// The preview site's page: takes built books from the one Author Tools allowed to send them
// (origins.js), stores them for sw.js under /p/<id>/, and shows them in its frame. Files a book didn't
// send up front (images and narration clips) are fetched by Author Tools, which holds the GitHub token:
// sw.js asks this page, and this page passes the question, and sw.js's reply port, to Author Tools.
//
// Two ways in:
// - In Author Tools' preview frame: Author Tools is window.parent. The frame is sandboxed without
//   top navigation, so the book can't move Author Tools elsewhere.
// - In a tab Author Tools opened ("Open in a new tab"): Author Tools is window.opener until it sends the
//   book with a MessagePort. This page then forgets the opener before the book loads, so the book
//   (same origin as this page) can't reach it; the port can only carry messages. Browsers keep a frame's
//   storage apart from a tab's (Safari even on the same site), so the tab gets its own copy of the book.
// - Reloaded tab (#p=<id>): shows the copy this tab stored, if the browser still has it.

import { appOriginFor } from "./origins.js";

const CACHE = "book-previews";
const app = appOriginFor(location);
const book = document.getElementById("book");

// Where Author Tools is: the parent frame, or (until the book arrives) the tab's opener.
let parentApp = window.parent !== window ? window.parent : null;
let openerApp = parentApp ? null : window.opener;
let port = null; // the tab's line to Author Tools, once it has sent the book

/** Tells Author Tools something; only ever to its own origin. */
function tell(message, transfer = []) {
  if (port) port.postMessage(message, transfer);
  else (parentApp || openerApp)?.postMessage(message, app, transfer);
}

const TYPES = {
  html: "text/html; charset=utf-8",
  json: "application/json; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  css: "text/css; charset=utf-8",
  txt: "text/plain; charset=utf-8",
  svg: "image/svg+xml",
};

function typeFor(path) {
  const ext = /\.([a-z0-9]+)$/i.exec(path)?.[1]?.toLowerCase();
  return TYPES[ext] || "application/octet-stream";
}

const pageAddress = (id) => new URL(`/p/${id}/index.html`, location.origin).href;

/** Stores a book's files under /p/<id>/, dropping stored previews Author Tools no longer keeps. */
async function store({ id, files, keep }) {
  const cache = await caches.open(CACHE);
  const kept = new Set([...keep, id]);
  for (const request of await cache.keys()) {
    const stored = new URL(request.url).pathname.split("/")[2];
    if (!kept.has(stored)) await cache.delete(request);
  }
  const root = new URL(`/p/${id}/`, location.origin);
  await Promise.all(
    files.map(([path, data]) =>
      cache.put(new URL(path, root).href, new Response(data, { headers: { "Content-Type": typeFor(path) } })),
    ),
  );
}

/**
 * The page of this build that `open` names, as the build has it, or null. `open` is an address from the book's last page
 * (percent-encoded: "Appendix%20C.html"); the build lists pages by their file names ("Appendix C.html"). Either spelling
 * matches, and a page that is only in another case does too.
 */
export function pageIn(files, open) {
  if (typeof open !== "string" || !open) return null;
  let decoded = open;
  try {
    decoded = decodeURIComponent(open);
  } catch {
    // Not valid encoding: tried as it is.
  }
  const paths = files.map(([path]) => path).filter((path) => /\.html$/i.test(path));
  const wanted = [open, decoded];
  return (
    paths.find((path) => wanted.includes(path)) ||
    paths.find((path) => wanted.some((w) => w.toLowerCase() === path.toLowerCase())) ||
    null
  );
}

/** The page a preview opens on: the one the author was on (after an undo, or the AI's new writing), if this build has it; else its first. */
function showBook(id, open = null, files = []) {
  book.hidden = false;
  const found = pageIn(files, open);
  if (open && !found) {
    // Say what was asked for and what there was, so a page that goes missing can be traced.
    const pages = files.map(([path]) => path).filter((path) => /\.html$/i.test(path));
    console.warn(`The page ${JSON.stringify(open)} isn't in this preview, so it opens on its first page. This build's pages: ${pages.slice(0, 40).join(", ")}`);
  }
  const page = found && !found.split("/").includes("..") ? found : "index.html";
  book.src = new URL(`/p/${id}/${page.split("/").map(encodeURIComponent).join("/")}`, location.origin).href;
}

async function show(data) {
  const { id } = data;
  try {
    await store(data);
    if (!parentApp) history.replaceState(null, "", `#p=${encodeURIComponent(id)}`);
    showBook(id, data.open, data.files);
    tell({ type: "preview-shown", id });
  } catch (err) {
    console.error(`Couldn't store preview ${id}:`, err);
    tell({ type: "preview-error", id, message: `Couldn't store the preview in this browser: ${err.message}` });
  }
}

/** A reloaded tab: the book it stored, if the browser kept it. */
async function showStored() {
  const id = new URLSearchParams(location.hash.slice(1)).get("p");
  if (!id || !(await (await caches.open(CACHE)).match(pageAddress(id)))) return false;
  showBook(id);
  return true;
}

async function start() {
  if (!app) {
    document.getElementById("about").hidden = false;
    return;
  }
  if (!("serviceWorker" in navigator) || !("caches" in window)) {
    tell({
      type: "preview-error",
      message: "This browser can't show previews: it has no service workers here. Try another browser, or leave private browsing.",
    });
    return;
  }

  // sw.js asks for files it doesn't have; pass the question and its reply port on to Author Tools.
  navigator.serviceWorker.addEventListener("message", (event) => {
    if (event.data?.type === "preview-miss" && event.ports[0]) {
      tell({ type: "preview-miss", previewId: event.data.previewId, path: event.data.path }, [event.ports[0]]);
    }
  });
  navigator.serviceWorker.startMessages();

  window.addEventListener("message", (event) => {
    const from = parentApp || openerApp;
    if (!from || event.origin !== app || event.source !== from || event.data?.type !== "preview-show") return;
    if (openerApp) {
      // A tab: keep only the port, and forget the opener before the book can load.
      if (!event.ports[0]) return;
      port = event.ports[0];
      openerApp = null;
      window.opener = null;
    }
    show(event.data);
  });

  try {
    await navigator.serviceWorker.register("/sw.js", { scope: "/" });
    await navigator.serviceWorker.ready;
  } catch (err) {
    console.error("Couldn't start the preview service worker:", err);
    tell({ type: "preview-error", message: `This browser didn't let the preview start: ${err.message}` });
    return;
  }
  if (parentApp || openerApp) tell({ type: "preview-ready" });
  else if (!(await showStored())) document.getElementById("about").hidden = false;
}

start();
