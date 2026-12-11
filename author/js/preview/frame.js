// Author Tools' side of book previews. Previews run on the preview site (preview-host/), an origin of
// their own, so a previewed book's scripts can't reach this page or the GitHub token. This sends each
// build's pages to the preview page, in the preview frame or in a tab of its own, and answers its
// questions for the images and narration clips a book didn't send up front.

import { previewOriginFor } from "../../preview-host/public/origins.js";

const READY_TIMEOUT_MS = 20000;

/**
 * @param {HTMLIFrameElement} iframe - The frame that shows previews.
 * @param {(previewId: string, path: string) => Promise<Uint8Array | null>} fetchFile - A file a preview
 *   didn't send up front, or null.
 */
export function createPreviewFrame(iframe, fetchFile) {
  const previewOrigin = previewOriginFor(location);
  // Preview pages waiting to be ready (the frame, or a tab), by their window.
  const starting = new Map();
  // Builds waiting to be shown, by preview id.
  const showing = new Map();
  let frameReady = null;
  let last = null; // the last build shown, for "Open in a new tab"

  /** Answers a preview page's message: a file it's missing, or how showing a build went. */
  async function answer(data, replyPort) {
    if (data.type === "preview-miss" && replyPort) {
      let bytes = null;
      try {
        bytes = await fetchFile(String(data.previewId), String(data.path));
      } catch (err) {
        console.warn(`Couldn't fetch ${data.path} for the preview:`, err);
      }
      replyPort.postMessage(bytes ? { bytes } : { notFound: true });
    } else if (data.type === "preview-shown") showing.get(data.id)?.resolve();
    else if (data.type === "preview-error") {
      const error = new Error(data.message || "The preview didn't start.");
      showing.get(data.id)?.reject(error);
    }
  }

  window.addEventListener("message", (event) => {
    if (event.origin !== previewOrigin) return;
    const data = event.data || {};
    // Only the preview pages this page opened; a book can't pose as one for anything but a file.
    const page = starting.get(event.source);
    if (page && data.type === "preview-ready") page.resolve();
    else if (page && data.type === "preview-error" && !data.id) page.reject(new Error(data.message));
    else if (data.type === "preview-miss" || event.source === iframe.contentWindow) answer(data, event.ports[0]);
  });

  /** Waits for the preview page in a window to say it's ready. */
  function whenReady(win) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        starting.delete(win);
        reject(new Error(`The preview site (${previewOrigin}) didn't answer. Check your connection and try again.`));
      }, READY_TIMEOUT_MS);
      const done = () => (clearTimeout(timer), starting.delete(win));
      starting.set(win, {
        resolve: () => (done(), resolve()),
        reject: (err) => (done(), reject(err)),
      });
    });
  }

  /** Sends a build to a preview page (and, to a tab, the port it answers on); resolves once it shows. */
  function send(target, build, transfer = []) {
    return new Promise((resolve, reject) => {
      showing.set(build.id, { resolve, reject });
      target.postMessage({ type: "preview-show", ...build }, previewOrigin, transfer);
    }).finally(() => showing.delete(build.id));
  }

  return {
    /**
     * Shows a build in the frame.
     * @param {{ id: string, files: [string, string | Uint8Array][], keep: string[] }} build
     * @returns {Promise<string>} The preview's address on the preview site.
     */
    async show(build) {
      if (!frameReady) {
        frameReady = new Promise((resolve, reject) => {
          // The frame's window exists before its page loads; wait for that page.
          iframe.src = `${previewOrigin}/`;
          whenReady(iframe.contentWindow).then(resolve, reject);
        });
        frameReady.catch(() => (frameReady = null));
      }
      await frameReady;
      await send(iframe.contentWindow, build);
      last = build;
      return `${previewOrigin}/#p=${build.id}`;
    },

    /**
     * Opens the last build in a tab of its own. Call it straight from a click, or the browser blocks the tab.
     * The tab gets the build and a MessagePort, and keeps no other way back to this page.
     */
    async openTab() {
      if (!last) throw new Error("Build a preview first.");
      const build = last;
      const tab = window.open(`${previewOrigin}/`, "_blank");
      if (!tab) throw new Error("Your browser blocked the new tab. Allow pop-ups for this site and try again.");
      await whenReady(tab);
      const channel = new MessageChannel();
      channel.port1.onmessage = (event) => answer(event.data || {}, event.ports[0]);
      await send(tab, build, [channel.port2]);
    },
  };
}
