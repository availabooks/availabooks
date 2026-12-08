// Runs on the Author Tools page (author.availabooks.org, or served locally).
// Relays the worker's calls (listClips, queueClip, readJson, status) to the
// page with window.postMessage and sends back its answers. The page holds the
// GitHub sign-in and does the committing; the extension never sees the token.
//
// A smaller copy of ../../extension/content/managerBridge.js, on the same
// protocol (see author/js/audio/panel.js, "The extension bridge"). Both
// extensions may be installed and talk to the same page, so this one:
//   - prefixes its call ids with "page-narration-", so neither takes the other's answers;
//   - never answers the page's own calls (Open the book belongs to the side panel extension);
//   - doesn't say hello (the page would log it as the other extension connecting).

(() => {
  if (window.__availabooksPageNarrationBridge) return;
  window.__availabooksPageNarrationBridge = true;

  const CHANNEL = "availabooks-audio";
  const CALL_TIMEOUT_MS = 120000; // a JSON write is a whole commit; give it time
  const isManager = () => Boolean(document.querySelector('meta[name="availabooks-audio-manager"]'));

  const waiting = new Map();
  let nextId = 1;

  function callPage(call, args) {
    return new Promise((resolve) => {
      const id = `page-narration-${Date.now()}-${nextId++}`;
      const timer = setTimeout(() => {
        waiting.delete(id);
        resolve({ ok: false, error: "Author Tools didn't answer. Reload it and try again." });
      }, CALL_TIMEOUT_MS);
      waiting.set(id, (reply) => {
        clearTimeout(timer);
        resolve(reply);
      });
      window.postMessage({ channel: CHANNEL, direction: "to-page", id, call, args }, location.origin);
    });
  }

  window.addEventListener("message", (event) => {
    if (event.source !== window || event.origin !== location.origin) return;
    const message = event.data;
    if (!message || message.channel !== CHANNEL || message.direction !== "to-extension" || message.type) return;
    const done = waiting.get(message.id);
    if (done) {
      waiting.delete(message.id);
      done({ ok: message.ok, result: message.result, error: message.error, code: message.code });
    }
  });

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type !== "AUDIO_MANAGER_CALL") return undefined;
    if (!isManager()) {
      sendResponse({ ok: false, notManager: true, error: "Not the Author Tools page." });
      return undefined;
    }
    callPage(message.call, message.args).then(sendResponse);
    return true;
  });
})();
