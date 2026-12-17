// The Narration Helper's side of author/js/audio/helper.js: on Author Tools' pages, it says hello (on load, and
// whenever the page pings) and relays the page's calls to the service worker, posting each reply back. Messages
// go both ways on window.postMessage, on the "availabooks-narration-helper" channel.

(() => {
  const CHANNEL = "availabooks-narration-helper";

  function post(message) {
    window.postMessage({ channel: CHANNEL, from: "helper", ...message }, window.location.origin);
  }

  function sayHello() {
    chrome.runtime.sendMessage({ type: "hello" }).then(
      (hello) => post({ type: "hello", ...hello }),
      () => {
        // The extension was reloaded or removed: this page's bridge is stale and stays quiet.
      },
    );
  }

  window.addEventListener("message", (event) => {
    if (event.source !== window || event.origin !== window.location.origin) return;
    const message = event.data;
    if (!message || message.channel !== CHANNEL || message.from !== "page") return;
    if (message.type === "ping") {
      sayHello();
      return;
    }
    if (message.type !== "call") return;
    chrome.runtime.sendMessage({ type: "call", call: message.call, args: message.args }).then(
      (reply) => post({ type: "reply", id: message.id, ...(reply || { ok: false, error: "The Narration Helper didn't answer." }) }),
      (err) =>
        post({
          type: "reply",
          id: message.id,
          ok: false,
          error: `The Narration Helper stopped (${err?.message || err}). Reload this page.`,
          code: "no_helper",
        }),
    );
  });

  sayHello();
})();
