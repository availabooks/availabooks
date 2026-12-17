// The Narration Helper on Author Tools' pages.
//
// 1. The bridge for author/js/audio/helper.js: it says hello (on load, and whenever the page pings) and relays the
//    page's calls to the service worker, posting each reply back. Messages go both ways on window.postMessage, on
//    the "availabooks-narration-helper" channel.
// 2. The helper's card: when the toolbar button is clicked on a book's Narration tab (popup/popup.js), a card is
//    added at the top of the tab's Audio section, saying whether each voice service (VoiceWave, Revoicer, HyperVoice) can be used and with buttons to open
//    it, check again, reconnect and open the settings.

(() => {
  // The popup loads this file again into a page that predates the extension; once per extension instance is enough.
  if (window.__availabooksNarrationHelper) return;
  window.__availabooksNarrationHelper = true;

  const CHANNEL = "availabooks-narration-helper";
  const CARD_ID = "narration-helper-card";

  /** False once the extension is reloaded or removed: this copy is then stale and must stay quiet. */
  const alive = () => Boolean(chrome.runtime?.id);

  function post(message) {
    window.postMessage({ channel: CHANNEL, from: "helper", ...message }, window.location.origin);
  }

  function sayHello() {
    if (!alive()) return;
    chrome.runtime.sendMessage({ type: "hello" }).then(
      (hello) => post({ type: "hello", ...hello }),
      () => {},
    );
  }

  window.addEventListener("message", (event) => {
    if (event.source !== window || event.origin !== window.location.origin) return;
    const message = event.data;
    if (!message || message.channel !== CHANNEL || message.from !== "page") return;
    if (!alive()) return; // a newer copy of the bridge answers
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

  // ----- The card ---------------------------------------------------------------------------------------------

  chrome.runtime.onMessage.addListener((message, _sender, reply) => {
    if (message?.type !== "show-card") return false;
    try {
      showCard();
      reply({ ok: true });
    } catch (err) {
      reply({ ok: false, error: err.message });
    }
    return false;
  });

  function el(tag, props = {}, ...children) {
    const node = document.createElement(tag);
    Object.assign(node, props);
    node.append(...children);
    return node;
  }

  function ask(message) {
    return chrome.runtime.sendMessage(message).then((reply) => {
      if (!reply?.ok) throw new Error(reply?.error || "The Narration Helper didn't answer.");
      return reply.result;
    });
  }

  function showCard() {
    const existing = document.getElementById(CARD_ID);
    if (existing) {
      existing.scrollIntoView({ behavior: "smooth", block: "nearest" });
      refresh();
      return;
    }
    const section = document.querySelector('details[data-step="audio"]');
    if (!section) throw new Error("This page has no Audio section.");
    section.open = true;
    const body = section.querySelector(".step-body") || section;

    const card = el("div", { id: CARD_ID, className: "sub-card" });
    card.style.borderLeft = "4px solid #b42318";
    const close = el("button", { type: "button", textContent: "Hide", title: "Hide the Narration Helper's card" });
    close.addEventListener("click", () => card.remove());
    const version = el("span", { className: "muted", textContent: `version ${chrome.runtime.getManifest().version}` });
    version.dataset.part = "version";
    card.append(
      el(
        "div",
        { className: "row-between" },
        el("h3", {}, "Narration Helper ", version),
        close,
      ),
    );
    const providers = el("div");
    providers.dataset.part = "providers";
    card.append(providers);

    const actions = el("div", { className: "row" });
    actions.style.cssText = "display:flex;gap:8px;flex-wrap:wrap;margin-top:8px";
    const check = el("button", { type: "button", textContent: "Check again" });
    check.addEventListener("click", refresh);
    const reconnect = el("button", {
      type: "button",
      textContent: "Reconnect to this page",
      title: "Tell this page again that the helper is here, if Voices or Make went missing",
    });
    reconnect.addEventListener("click", () => {
      sayHello();
      note("Reconnected: this page knows the helper is here.");
    });
    const settings = el("button", { type: "button", textContent: "Settings", title: "VoiceWave's requests, speed and timeout; access to other sites" });
    settings.addEventListener("click", () => ask({ type: "openOptions" }).catch((err) => note(err.message)));
    actions.append(check, reconnect, settings);
    card.append(actions);

    const status = el("p", { className: "hint" });
    status.dataset.part = "note";
    card.append(status);
    card.append(el("p", { className: "hint", textContent: "Choose a voice and clips below, then press Make. Clips are made through your own logged-in tab on the voice's service." }));

    body.prepend(card);
    card.scrollIntoView({ behavior: "smooth", block: "nearest" });
    refresh();
  }

  function note(text) {
    const node = document.querySelector(`#${CARD_ID} [data-part="note"]`);
    if (node) node.textContent = text;
  }

  async function refresh() {
    const card = document.getElementById(CARD_ID);
    if (!card) return;
    const list = card.querySelector('[data-part="providers"]');
    note("");
    if (!list.childElementCount) list.append(el("p", { className: "muted", textContent: "Checking…" }));
    let status;
    try {
      // The worker gives up on a service after 15 s; this covers a worker that doesn't answer at all.
      status = await Promise.race([
        ask({ type: "status" }),
        new Promise((_, reject) => setTimeout(() => reject(new Error("no answer in 30 s")), 30000)),
      ]);
    } catch (err) {
      list.replaceChildren(el("p", { textContent: `The helper isn't answering (${err.message}). Reload this page.` }));
      return;
    }
    card.querySelector('[data-part="version"]').textContent = `version ${status.extension}`;
    list.replaceChildren(...status.providers.map(providerRow));
  }

  function providerRow(provider) {
    let text;
    if (provider.signedIn) {
      text = `Logged in${typeof provider.voices === "number" ? ` · ${provider.voices} voices` : ""}. Ready to make clips.`;
    } else if (provider.code === "no_tab") {
      text = provider.error || `No ${provider.name} tab is open. Open it and log in; clips are made through it.`;
    } else if (provider.code === "logged_out") {
      text = `Not logged in. Open ${provider.name} and log in, then check again.`;
    } else {
      text = provider.error || "Couldn't tell whether it can be used.";
    }
    const open = el("button", { type: "button", textContent: `Open ${provider.name}` });
    if (!provider.signedIn) open.className = "primary";
    open.addEventListener("click", () => ask({ type: "showProvider", provider: provider.id }).catch((err) => note(err.message)));
    const row = el("div", { className: "row-between" }, el("p", {}, el("strong", {}, `${provider.name}: `), text), open);
    row.style.cssText = "align-items:center;gap:12px";
    return row;
  }

  // Back from logging in on a service's tab: check again.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && alive() && document.getElementById(CARD_ID)) refresh();
  });

  sayHello();
})();
