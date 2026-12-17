// Making clips with a narration provider, one at a time, for the Narration tab. No DOM: everything it needs is
// passed in, so it is tested in Node.
//
// Clips are asked for in a selection; the newest request is made first, then the rest in reading order. A run
// stops by itself on an error the next clip would hit too (signed out, no helper, a provider's limit reached)
// and keeps what is queued; any other failure marks that clip failed and goes on. Each clip's words are said as
// speech.js says them (pronunciations, years as words, closing punctuation); a clip far too short for its words
// was cut off, so it is made once more. Silence is added at the end so players don't clip the last word.
//
// Moved from the narration extensions' background (queue.js, worker.js and voicewave.js's generateClip).

import { FATAL_CODES } from "./providers.js";
import { spokenText } from "./speech.js";
import { looksLikeMp3, mp3DurationMs, padMp3 } from "./mp3.js";
import { partOf } from "./selection.js";

// Faster than anyone reads aloud, so a clip this short is missing words.
const MAX_WORDS_PER_SECOND = 5;
// Silence after the last word, so players don't clip it.
const END_SILENCE_MS = 500;
// After one part of a long paragraph when another follows: the length of a pause between sentences.
const MID_PARAGRAPH_SILENCE_MS = 250;
export const DEFAULT_DELAY_MS = 1500;

/**
 * @param {object} deps
 * @param {(request: { voice: string, text: string, speed: number | null }) => Promise<Uint8Array>} deps.synthesize
 * @param {(clip: { id: string, bytes: Uint8Array, ms: number, voice: string, role: string, speed: number | null }) => Promise<void>} deps.save
 *   Hands a made clip to the commit queue.
 * @param {() => { heading?: string, body?: string, speed?: number | null }} deps.voices - The book's voices now.
 * @param {() => { written: string, spoken: string }[]} [deps.pronunciations]
 * @param {() => number} [deps.delayMs] - The pause between clips.
 * @param {(state: object) => void} [deps.onChange]
 * @param {(ms: number) => Promise<void>} [deps.sleep]
 * @param {() => number} [deps.now]
 */
export function createGenerator({
  synthesize,
  save,
  voices,
  pronunciations = () => [],
  delayMs = () => DEFAULT_DELAY_MS,
  onChange = () => {},
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now = () => Date.now(),
}) {
  /** id -> { id, say, part, mid, order, priority, status: "queued" | "making" | "done" | "failed", error } */
  const items = new Map();
  let running = false;
  let paused = false;
  let stopped = null; // why the last run stopped by itself
  let order = 0;
  let lastPriority = 0;
  let epoch = 0; // reset() moves it on, so a clip made for the book before isn't saved

  function state() {
    const counts = { queued: 0, making: 0, done: 0, failed: 0 };
    for (const item of items.values()) counts[item.status]++;
    return { running, paused, stopped, counts, items };
  }

  function changed() {
    onChange(state());
  }

  /**
   * Queues clips (from selectClips), ahead of what was queued before; a clip made already is made again.
   * @param {{ id: string, say?: string, text?: string, voice?: string, mid?: boolean }[]} clips
   */
  function ask(clips) {
    // Strictly newer than any earlier request, even within the same millisecond.
    const priority = Math.max(now(), lastPriority + 1);
    lastPriority = priority;
    for (const clip of clips) {
      const current = items.get(clip.id);
      if (current?.status === "making") continue;
      items.set(clip.id, {
        id: clip.id,
        say: clip.say || clip.text || "",
        part: partOf(clip),
        mid: Boolean(clip.mid),
        order: order++,
        priority,
        status: "queued",
        error: null,
      });
    }
    stopped = null;
    paused = false;
    changed();
    start();
  }

  /** The next clip to make: the newest request first, then reading order. */
  function next() {
    let best = null;
    for (const item of items.values()) {
      if (item.status !== "queued") continue;
      if (!best || item.priority > best.priority || (item.priority === best.priority && item.order < best.order)) best = item;
    }
    return best;
  }

  function start() {
    if (running || paused) return;
    running = true;
    changed();
    run().finally(() => {
      running = false;
      changed();
    });
  }

  function stop(reason) {
    stopped = reason;
    paused = true;
  }

  async function run() {
    for (;;) {
      if (paused) return;
      const item = next();
      if (!item) return;
      const set = voices() || {};
      const voice = set[item.part];
      if (!voice) {
        stop(`This book has no ${item.part === "heading" ? "heading" : "body"} voice yet. Choose one under Voices.`);
        return;
      }
      if (!item.say.trim()) {
        Object.assign(item, { status: "failed", error: "This clip has no words." });
        changed();
        continue;
      }
      item.status = "making";
      changed();
      const speed = typeof set.speed === "number" ? set.speed : null;
      const started = epoch;
      try {
        const bytes = await makeClip(item, voice, speed);
        if (started !== epoch) continue;
        await save({ id: item.id, bytes, ms: mp3DurationMs(bytes), voice, role: item.part, speed });
        Object.assign(item, { status: "done", error: null });
        changed();
      } catch (err) {
        if (started !== epoch) continue;
        if (err.code && FATAL_CODES.has(err.code)) {
          // Not this clip's fault: keep it queued for when the run carries on.
          Object.assign(item, { status: "queued", error: null });
          stop(err.message);
          changed();
          return;
        }
        Object.assign(item, { status: "failed", error: err.message });
        changed();
      }
      if (next() && !paused) await sleep(delayMs());
    }
  }

  async function makeClip(item, voice, speed) {
    const text = spokenText(item.say, pronunciations());
    const words = text.split(/\s+/).filter(Boolean).length;
    for (let attempt = 0; ; attempt++) {
      const raw = new Uint8Array(await synthesize({ voice, text, speed }));
      if (!looksLikeMp3(raw)) throw new Error("The voice service didn't send an MP3, so the clip wasn't saved.");
      const seconds = mp3DurationMs(raw) / 1000;
      const tooShort = seconds > 0 && words >= 6 && words / seconds > MAX_WORDS_PER_SECOND * (speed || 1);
      if (!tooShort) return padMp3(raw, item.mid ? MID_PARAGRAPH_SILENCE_MS : END_SILENCE_MS);
      if (attempt >= 1) throw new Error(`The clip looks cut off (${seconds.toFixed(1)} s for ${words} words).`);
    }
  }

  return {
    ask,
    state,
    /** Stops after the clip being made; what is queued stays. */
    pause() {
      paused = true;
      changed();
    },
    /** Carries on with what is queued. */
    resume() {
      paused = false;
      stopped = null;
      changed();
      start();
    },
    /** Forgets what is queued (the clip being made finishes). */
    clear() {
      for (const [id, item] of items) if (item.status === "queued") items.delete(id);
      changed();
    },
    /** Queues every failed clip again. */
    retryFailed() {
      const failed = [...items.values()].filter((item) => item.status === "failed");
      ask(failed.map((item) => ({ id: item.id, say: item.say, voice: item.part, mid: item.mid })));
    },
    /** Forgets everything (another book was opened). */
    reset() {
      epoch++;
      items.clear();
      stopped = null;
      paused = false;
      changed();
    },
    /** A clip's status, or null when it hasn't been asked for. */
    statusOf(id) {
      const item = items.get(id);
      return item ? { status: item.status, error: item.error } : null;
    },
  };
}
