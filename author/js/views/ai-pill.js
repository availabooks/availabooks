// The header's "<AI> is connected" pill: on whenever this tab is listening for the author's AI (js/app.js), whatever
// screen it's on. The hub doesn't say which AI is calling, so the name is the one the AI gave itself (js/ai-presence.js),
// and "Your AI" until it has.

const $ = (id) => document.getElementById(id);

/**
 * @param {boolean} connected - Whether this tab is listening for the AI.
 * @param {string} name - What the AI called itself, or "".
 */
export function renderAiPill(connected, name) {
  const who = name || "Your AI";
  $("ai-pill").hidden = !connected;
  $("ai-pill").title = `${who} can show you its work in the preview and ask this tab for previews.`;
  $("ai-pill-text").textContent = `${who} is connected`;
  $("ai-pill-avatar").textContent = name ? name.charAt(0).toUpperCase() : "AI";
}
