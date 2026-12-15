// The author's AI: which one they write with (chosen on the book's Overview
// and remembered in this browser), and where each starts a session on a
// GitHub repository. The Overview and Preview both link to it.

const AI_KEY = "author-tools.ai";

export const AIS = [
  { id: "claude", name: "Claude", url: "https://claude.ai/code", how: (repo) => `Start a Claude Code session on ${repo}.` },
  { id: "chatgpt", name: "ChatGPT", url: "https://chatgpt.com/codex", how: (repo) => `Start a Codex task on ${repo}.` },
  { id: "copilot", name: "GitHub Copilot", url: "https://github.com/copilot/agents", how: (repo) => `Start a Copilot agent session on ${repo}.` },
  { id: "cursor", name: "Cursor", url: "https://cursor.com/agents", how: (repo) => `Start a background agent on ${repo}.` },
  { id: "other", name: "Another assistant", url: null, how: (repo) => `Open ${repo} in your assistant. Its AGENTS.md tells it how to write the book.` },
];

/** The AI the author chose, Claude until they choose. */
export function chosenAi() {
  const id = localStorage.getItem(AI_KEY);
  return AIS.find((ai) => ai.id === id) || AIS[0];
}

export function chooseAi(id) {
  localStorage.setItem(AI_KEY, id);
}

/** Where to open the book in the AI ("Open Claude ↗"), and what to call the AI in a sentence. */
export function aiLink(ai, repo) {
  return ai.url
    ? { href: ai.url, text: `Open ${ai.name} ↗`, name: ai.name }
    : { href: `https://github.com/${repo}`, text: "Open your book on GitHub ↗", name: "your assistant" };
}
