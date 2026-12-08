// The toolbar button. On a book's page (content/onPage.js answers), it shows
// or hides the narration tools on every book page, then closes. Anywhere
// else it says to open a book preview first.

const SHOWN_KEY = "pageNarrationShown"; // false hides the tools; missing or true shows them

const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
const answer = tab?.id != null ? await chrome.tabs.sendMessage(tab.id, { type: "PAGE_NARRATION_PING" }).catch(() => null) : null;

if (answer?.book) {
  const { [SHOWN_KEY]: shown } = await chrome.storage.local.get(SHOWN_KEY);
  await chrome.storage.local.set({ [SHOWN_KEY]: shown === false });
  window.close();
} else {
  document.getElementById("no-book").hidden = false;
  // A staged-looking address with no answer: the page predates the extension.
  document.getElementById("reload-hint").hidden = !/^https:\/\/[^/]+\.github\.io\/[^/]+/.test(tab?.url || "");
  document.getElementById("open-author").addEventListener("click", async () => {
    await chrome.runtime.sendMessage({ type: "OPEN_MANAGER" });
    window.close();
  });
  document.getElementById("settings").addEventListener("click", () => {
    chrome.runtime.openOptionsPage();
    window.close();
  });
}
