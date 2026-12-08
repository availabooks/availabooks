// Which VoiceWave voices narrate the book. The book says, in config.json:
//
//   "narration": { "voices": { "heading": "<voice id>", "body": "<voice id>" }, "speed": 1 }
//
// (build/narration-config.js checks it). The staged copy's book.json carries
// config.json, so it is read from there. A role config.json leaves out falls
// back to narration.json on the book's audio branch, where the VoiceWave
// Narration extension's side panel saves its choices.
//
// The pure functions are tested in Node (tests/voices.test.mjs).

/**
 * config.json's (book.json's) narration, cleaned: blank for anything missing
 * or not text.
 * @param {any} config
 * @returns {{ voices: { heading: string, body: string }, speed: number | null }}
 */
export function narrationFromConfig(config) {
  const narration = config?.narration && typeof config.narration === "object" ? config.narration : {};
  const voices = narration.voices && typeof narration.voices === "object" ? narration.voices : {};
  const text = (value) => (typeof value === "string" ? value.trim() : "");
  const speed = typeof narration.speed === "number" && narration.speed >= 0.5 && narration.speed <= 2 ? narration.speed : null;
  return { voices: { heading: text(voices.heading), body: text(voices.body) }, speed };
}

/**
 * The voices to narrate with: config.json's, each role it leaves out from
 * narration.json, with where each came from.
 * @param {ReturnType<typeof narrationFromConfig> | null} fromConfig
 * @param {{ voices?: { heading?: string, body?: string }, speed?: number | null } | null} fromBranch - narration.json.
 */
export function chooseNarration(fromConfig, fromBranch) {
  const result = { voices: { heading: "", body: "" }, sources: { heading: null, body: null }, speed: null };
  for (const role of ["heading", "body"]) {
    if (fromConfig?.voices?.[role]) {
      result.voices[role] = fromConfig.voices[role];
      result.sources[role] = "config.json";
    } else if (fromBranch?.voices?.[role]) {
      result.voices[role] = fromBranch.voices[role];
      result.sources[role] = "narration.json";
    }
  }
  result.speed = fromConfig?.speed ?? (typeof fromBranch?.speed === "number" ? fromBranch.speed : null);
  return result;
}

/** Both roles from config.json: no need to read narration.json. */
export function configIsComplete(fromConfig) {
  return Boolean(fromConfig?.voices?.heading && fromConfig?.voices?.body);
}
