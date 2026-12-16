// The author's AI, from the header: one pill, on every screen, that is the only place to connect an AI and to see
// whether one is connected (js/app.js feeds it).
//
// - "Connect your AI": this tab can't hear an AI yet (it isn't allowed to, or the authoring package isn't in the
//   author's cloud). Clicking opens the connect window at the step that's missing.
// - "Ready for your AI": this tab is listening, and no AI has reached it lately. Clicking opens the connect window:
//   the address to give the AI, a prompt to paste, and when an AI last reached this page.
// - A green circle: an AI reached this tab in the last CONNECTED_MS (a preview it asked for, a paragraph it focused on,
//   a file it saved, a look at what the author is viewing). Clicking shows the connection: which AI, when it was last
//   heard, what it did, the cloud it comes through.
//
// The hub doesn't say whether an AI is attached, or which: "connected" means only that one has been heard, and the
// AI's name is the one it gave itself.

import { connectPrompt } from "../ai-presence.js";
import { shrinkPicture } from "../picture.js";

/**
 * Shows an AI in a round avatar: the picture the author chose for it, or its initial ("AI" before it has a name).
 * @param {HTMLElement} el
 * @param {string} name
 * @param {string | null} [image] - a data: URL
 */
export function paintAvatar(el, name, image) {
  if (image && image.startsWith("data:image/")) {
    const img = el.querySelector("img") || document.createElement("img");
    img.alt = "";
    if (img.src !== image) img.src = image;
    el.replaceChildren(img);
    el.classList.add("has-picture");
  } else {
    el.replaceChildren(document.createTextNode(name ? name.charAt(0).toUpperCase() : "AI"));
    el.classList.remove("has-picture");
  }
}

/** An AI heard this recently is connected; after that the pill says the page is ready for it again. */
export const CONNECTED_MS = 30 * 60_000;

/**
 * What the pill shows.
 * @param {{ connection: string, heardAt: number, now?: number }} state - connection: "ready" (listening), "connect",
 *   "allow" or "install" (not yet), "unknown" (not signed in); heardAt: when an AI last reached this tab (ms), or 0.
 * @returns {"hidden" | "setup" | "ready" | "connected"}
 */
export function pillState({ connection, heardAt, now = Date.now() }) {
  if (connection === "unknown") return "hidden";
  if (connection !== "ready") return "setup";
  return heardAt && now - heardAt < CONNECTED_MS ? "connected" : "ready";
}

/** "just now", "4 min ago", "2 h ago", or a date. */
export function agoText(at, now = Date.now()) {
  const secs = Math.max(0, Math.round((now - at) / 1000));
  if (secs < 45) return "just now";
  if (secs < 3600) return `${Math.max(1, Math.round(secs / 60))} min ago`;
  if (secs < 86_400) return `${Math.round(secs / 3600)} h ago`;
  return new Date(at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

/**
 * @param {{
 *   connection: () => string,
 *   heardAt: () => number,
 *   aiName: () => string,
 *   lastContact: () => ({ at: string, ai: string | null } | null),
 *   activity: () => { at: number, what: string }[],
 *   hubName: () => string,
 *   mcpUrl: () => string,
 *   showLog: () => void,
 *   picture: (name: string) => (string | null),
 *   savePicture: (name: string, image: string | null) => Promise<void>,
 *   place: () => ({ repo: string | null, branch: string | null, chapter: object | null }),
 *   log: (text: string, kind?: string) => void,
 * }} app
 */
export function createAiConnect(app) {
  const $ = (id) => document.getElementById(id);
  const pill = $("ai-pill");
  const dialog = $("ai-connect");
  let openedAt = 0; // when the connect window was opened, to tell an answer to its prompt from older news
  let stepsShown = false; // while connected: the steps opened from the details, to connect another AI

  function renderPill(now = Date.now()) {
    const state = pillState({ connection: app.connection(), heardAt: app.heardAt(), now });
    pill.hidden = state === "hidden";
    pill.className = `ai-pill ${state}`;
    const name = app.aiName() || "Your AI";
    // The AI's own picture, once it has reached this tab; until then, a plain avatar.
    paintAvatar($("ai-pill-avatar"), app.aiName(), state === "connected" ? app.picture(app.aiName()) : null);
    const text = state === "connected" ? `${name} is connected` : state === "ready" ? "Ready for your AI" : "Connect your AI";
    $("ai-pill-text").textContent = text;
    pill.setAttribute("aria-label", state === "connected" ? `${text}. Show the connection` : `${text}. Show how to connect`);
    pill.title = state === "connected" ? `${text} · last heard ${agoText(app.heardAt(), now)}` : text;
    return state;
  }

  function fact(term, value) {
    const row = document.createElement("div");
    row.append(Object.assign(document.createElement("dt"), { textContent: term }), Object.assign(document.createElement("dd"), { textContent: value }));
    return row;
  }

  function renderDialog(now = Date.now()) {
    if (!dialog.open) return;
    const state = pillState({ connection: app.connection(), heardAt: app.heardAt(), now });
    const connected = state === "connected";
    const name = app.aiName() || "Your AI";
    $("aic-heading").textContent = connected ? `${name} is connected` : "Connect your AI";

    // Connected: what's known about the connection.
    $("aic-details").hidden = !connected;
    if (connected) {
      const named = Boolean(app.aiName());
      const image = named ? app.picture(app.aiName()) : null;
      paintAvatar($("aic-avatar"), app.aiName(), image);
      $("aic-picture").disabled = !named;
      $("aic-picture").textContent = image ? "Change picture" : "Choose a picture";
      $("aic-picture-remove").hidden = !image;
      $("aic-picture-hint").textContent = named
        ? `Shown whenever ${app.aiName()} connects. It's made small (96 × 96) and kept in your cloud.`
        : "Your AI hasn't given its name yet, so a picture can't be kept for it. It will once it says what it's working on.";
      const facts = [fact("AI", app.aiName() || "Not named yet (it names itself when it calls focus or saves)"), fact("Last heard", agoText(app.heardAt(), now))];
      if (app.hubName()) facts.push(fact("Through", `Your cloud, ${app.hubName()} (the Availabooks author app)`));
      facts.push(fact("This tab", "Listening. Your AI can build previews here, show what it's working on, and see what you're viewing."));
      $("aic-facts").replaceChildren(...facts);
      // The last few; the activity log has them all.
      const recent = app.activity().slice(0, 3);
      $("aic-recent-title").hidden = !recent.length;
      $("aic-recent").replaceChildren(
        ...recent.map((a) => Object.assign(document.createElement("li"), { textContent: `${a.what} · ${agoText(a.at, now)}` })),
      );
      $("aic-log").hidden = !recent.length;
    }

    // Not connected (or asked for): the steps.
    const steps = !connected || stepsShown;
    $("aic-steps").hidden = !steps;
    $("aic-show-steps").hidden = !connected || stepsShown;
    const last = app.lastContact();
    $("aic-last").hidden = connected;
    $("aic-last").textContent = last
      ? `${last.ai || "Your AI"} last reached this page ${agoText(Date.parse(last.at), now)}.`
      : "No AI has reached this page yet.";
    $("aic-url").textContent = app.mcpUrl() || "https://cloud-hub.<account-name>.workers.dev/mcp";
    const connection = app.connection();
    $("watch-connect-page").hidden = !["connect", "allow", "install"].includes(connection);
    $("watch-connect-form").hidden = connection !== "connect";
    $("watch-connect-allow").hidden = connection !== "allow";
    $("watch-connect-install").hidden = connection !== "install";
    const answered = openedAt > 0 && app.heardAt() >= openedAt;
    $("aic-status").hidden = connected && !stepsShown;
    $("aic-status").classList.toggle("active", answered);
    $("aic-status-text").textContent = answered
      ? `${name} is connected.`
      : connection === "ready"
        ? "Waiting for your AI…"
        : "Finish step 1 first.";
  }

  function render() {
    renderPill();
    renderDialog();
  }

  function open() {
    stepsShown = false;
    openedAt = Date.now();
    $("aic-prompt").value = connectPrompt(app.place());
    $("aic-copied").textContent = "";
    dialog.showModal();
    renderDialog();
  }

  pill.addEventListener("click", open);
  $("aic-close").addEventListener("click", () => dialog.close());
  // A picture for the connected AI: shrunk here, then kept in the author's cloud under its name.
  $("aic-picture").addEventListener("click", () => $("aic-picture-file").click());
  $("aic-picture-file").addEventListener("change", async (event) => {
    const input = event.target;
    const file = input.files?.[0];
    input.value = "";
    const name = app.aiName();
    if (!file || !name) return;
    $("aic-picture-error").textContent = "";
    $("aic-picture").disabled = true;
    try {
      await app.savePicture(name, await shrinkPicture(file));
      app.log(`Saved a picture for ${name}.`, "ok");
    } catch (err) {
      $("aic-picture-error").textContent = err.message;
    } finally {
      $("aic-picture").disabled = false;
      render();
    }
  });
  $("aic-picture-remove").addEventListener("click", async () => {
    const name = app.aiName();
    $("aic-picture-error").textContent = "";
    try {
      await app.savePicture(name, null);
      app.log(`Removed the picture for ${name}.`, "ok");
    } catch (err) {
      $("aic-picture-error").textContent = err.message;
    }
    render();
  });
  $("aic-log").addEventListener("click", () => {
    dialog.close();
    app.showLog();
  });
  $("aic-show-steps").addEventListener("click", () => {
    stepsShown = true;
    renderDialog();
  });
  $("aic-copy").addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText($("aic-prompt").value);
      $("aic-copied").textContent = "Copied. Paste it into your AI.";
    } catch (err) {
      app.log(`Couldn't copy to the clipboard: ${err.message}`, "err");
      $("aic-copied").textContent = "Your browser didn't let this page copy. Select the words and copy them yourself.";
    }
  });
  // "Connected" runs out, and "3 min ago" moves on.
  setInterval(render, 30_000);

  return { render, open };
}
