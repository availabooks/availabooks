// The header's pill about the author's AI, on every screen (js/app.js). Two things are known, and it says only those:
// this tab is listening for the AI (its cloud can reach this page), and the AI has actually been heard (it called a tool
// that announces itself). The hub doesn't say whether an AI is attached or which, so until one is heard the pill says it's
// ready, not that it's connected. The name is the one the AI gave itself, and "Your AI" until it has.

const $ = (id) => document.getElementById(id);

/**
 * @param {boolean} listening - Whether this tab is listening for the AI.
 * @param {string} name - What the AI called itself, or "".
 * @param {number} heardAt - When the AI was last heard (ms), or 0.
 * @param {number} [now]
 */
export function renderAiPill(listening, name, heardAt = 0, now = Date.now()) {
  const who = name || "Your AI";
  const pill = $("ai-pill");
  pill.hidden = !listening;
  pill.classList.toggle("waiting", !heardAt);
  $("ai-pill-text").textContent = heardAt ? `${who} is connected` : "Ready for your AI";
  $("ai-pill-avatar").textContent = name ? name.charAt(0).toUpperCase() : "AI";
  const mins = Math.round((now - heardAt) / 60000);
  pill.title = heardAt
    ? `Last heard ${mins < 1 ? "just now" : `${mins} min ago`}.`
    : "This tab is listening. Connect your AI from the Preview tab.";
}
