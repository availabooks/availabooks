// The toolbar button. On a book's Narration tab in Author Tools, it adds the helper's card to the tab's Audio
// section (content/bridge.js draws it) and closes. Anywhere else it says the helper works on the Narration tab and
// links there.

import { whereIs } from "./where.js";

const $ = (id) => document.getElementById(id);

const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
const where = whereIs(tab?.url);

if (where.kind === "narration") {
  try {
    await showCard(tab.id);
    window.close();
  } catch (err) {
    $("message").textContent = `Couldn't add the helper to this page: ${err.message} Reload the page and try again.`;
  }
} else {
  $("message").textContent =
    where.kind === "author" && where.repo
      ? `The Narration Helper works on a book's Narration tab. This is another part of ${where.repo}.`
      : "The Narration Helper works on a book's Narration tab in Author Tools. Open it there, then click this button again.";
  const go = $("go");
  go.textContent = where.repo ? `Go to ${where.repo}'s Narration tab` : "Open Author Tools";
  go.href = where.link;
  go.hidden = false;
  if (!where.repo) {
    $("hint").textContent = "Choose a book, then its Narration tab.";
    $("hint").hidden = false;
  }
  go.addEventListener("click", async (event) => {
    event.preventDefault();
    // In Author Tools already: go there in this tab. Elsewhere: a new tab.
    if (where.kind === "author") await chrome.tabs.update(tab.id, { url: where.link });
    else await chrome.tabs.create({ url: where.link });
    window.close();
  });
}

/** Asks the page's bridge to show the card; loads the bridge first when the page predates the extension. */
async function showCard(tabId) {
  try {
    const reply = await chrome.tabs.sendMessage(tabId, { type: "show-card" });
    if (reply?.ok) return;
  } catch {
    // no bridge on the page yet: the extension was installed or reloaded after it opened
  }
  await chrome.scripting.executeScript({ target: { tabId }, files: ["content/bridge.js"] });
  const reply = await chrome.tabs.sendMessage(tabId, { type: "show-card" });
  if (!reply?.ok) throw new Error(reply?.error || "The page didn't answer.");
}
