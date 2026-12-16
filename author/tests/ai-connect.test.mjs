import test from "node:test";
import assert from "node:assert/strict";
import { agoText, CONNECTED_MS, pillState } from "../js/views/ai-connect.js";
import { connectPrompt } from "../js/ai-presence.js";

test("pillState: hidden signed out, setup until the tab can hear an AI, ready while listening", () => {
  assert.equal(pillState({ connection: "unknown", heardAt: 0 }), "hidden");
  for (const connection of ["connect", "allow", "install"]) assert.equal(pillState({ connection, heardAt: 0 }), "setup");
  assert.equal(pillState({ connection: "ready", heardAt: 0 }), "ready");
});

test("pillState: connected once an AI reached the tab, until CONNECTED_MS passes", () => {
  const now = 10 * CONNECTED_MS;
  assert.equal(pillState({ connection: "ready", heardAt: now - 1000, now }), "connected");
  assert.equal(pillState({ connection: "ready", heardAt: now - CONNECTED_MS - 1, now }), "ready");
  // Heard, but the tab stopped listening: it says how to connect again.
  assert.equal(pillState({ connection: "allow", heardAt: now - 1000, now }), "setup");
});

test("agoText says how long ago in plain words", () => {
  const now = Date.parse("2026-12-16T12:00:00Z");
  assert.equal(agoText(now - 10_000, now), "just now");
  assert.equal(agoText(now - 4 * 60_000, now), "4 min ago");
  assert.equal(agoText(now - 2 * 3600_000, now), "2 h ago");
  assert.match(agoText(now - 3 * 86_400_000, now), /2026/);
});

test("connectPrompt with no book open asks the AI for current_view", () => {
  const text = connectPrompt({ repo: null, branch: null, chapter: null });
  assert.match(text, /current_view/);
  assert.ok(!text.includes("null"));
});
