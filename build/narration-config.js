// config.json's "narration": the voices (and optionally the speed) the book
// is narrated with, so they travel with the book:
//
//   "narration": {
//     "voices": { "heading": "voicewave:<id>", "body": "revoicer:<id>" },
//     "speed": 1
//   }
//
// Each voice is named with its provider; a bare id (saved before providers
// had names) is VoiceWave's.
//
// "heading" reads headings, callouts and learning objectives; "body" reads
// everything else. Both are optional; "speed" (0.5 to 2) is too. The build
// copies config.json into book.json, which is where the Page Narration
// extension (page-narration/) reads them from the staged copy.

/**
 * What's wrong with config.json's "narration", one sentence each; empty
 * when it's fine or absent.
 * @param {object} config - Parsed config.json.
 * @returns {string[]}
 */
export function narrationProblems(config) {
  const narration = config?.narration;
  if (narration === undefined) return [];
  if (!narration || typeof narration !== "object" || Array.isArray(narration)) {
    return ['"narration" must be an object, such as { "voices": { "heading": "…", "body": "…" } }.'];
  }
  const problems = [];
  const { voices, speed } = narration;
  if (voices !== undefined) {
    if (!voices || typeof voices !== "object" || Array.isArray(voices)) {
      problems.push('"narration.voices" must be an object with "heading" and "body" voice ids.');
    } else {
      for (const role of ["heading", "body"]) {
        if (voices[role] !== undefined && (typeof voices[role] !== "string" || !voices[role].trim())) {
          problems.push(`"narration.voices.${role}" must be a voice id (text, such as "voicewave:123").`);
        }
      }
      const unknown = Object.keys(voices).filter((key) => key !== "heading" && key !== "body");
      if (unknown.length) problems.push(`"narration.voices" has only "heading" and "body", not ${unknown.map((key) => `"${key}"`).join(", ")}.`);
    }
  }
  if (speed !== undefined && speed !== null && !(typeof speed === "number" && speed >= 0.5 && speed <= 2)) {
    problems.push('"narration.speed" must be a number from 0.5 to 2.');
  }
  return problems;
}
