import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { describe, it } from "node:test";

const require = createRequire(import.meta.url);
const interview = require("../../system-files/dev/interview.js");

const CONFIG = {
  interviewee: "Dale Pruitt, owner of a landscaping company",
  learnerRole: "A business student interning at a law office",
  place: "A law office conference room",
  date: "October 28, 2026",
  situation: "Dale signed a bar napkin agreeing to sell his lot.",
  persona: "You are Dale Pruitt, fifty-four.",
  reveal: "- You both laughed when you signed.\n- Gary texted that his loan was approved.",
  record: "Lucy v. Zehmer, 196 Va. 493 (1954).",
  debrief: "Give most attention to fact-gathering.",
  criteria: [
    { name: "Fact-gathering", focus: "questions that drew out the facts" },
    { name: "Plain language", focus: "no jargon" },
  ],
};

describe("buildPrompt", () => {
  const prompt = interview.buildPrompt(CONFIG, "K7Q2-M9XA");

  it("includes every section the AI needs, and the session code", () => {
    for (const text of [
      "- You play: Dale Pruitt",
      "- I play: A business student",
      "WHO YOU ARE\nYou are Dale Pruitt",
      "WHAT YOU SHARE ONLY WHEN ASKED",
      "- You both laughed when you signed.",
      "THE RECORD",
      "Lucy v. Zehmer",
      "Debrief focus for this interview",
      "criterion: Fact-gathering | <score>/5 | <comment>",
      "session: K7Q2-M9XA",
      interview.END_COMMAND,
      interview.FEEDBACK_COMMAND,
    ]) {
      assert.ok(prompt.includes(text), `prompt should include ${JSON.stringify(text)}`);
    }
  });

  it("opens with voice-mode instructions instead of starting the scene", () => {
    assert.ok(prompt.includes("YOUR FIRST REPLY\nDon't start the scene yet."));
    assert.ok(prompt.includes(`voice mode now`));
    assert.ok(prompt.includes(`say "${interview.START_COMMAND}" to start`));
    assert.ok(prompt.includes(`Say "${interview.END_COMMAND}" when I'm finished`));
    assert.ok(prompt.includes(`Once you've left voice mode, type ${interview.FEEDBACK_COMMAND} to get your results. You can copy the feedback and paste it back in your book to see how you did.`));
    assert.ok(prompt.includes(`"Ready for your feedback? Type yes or ${interview.FEEDBACK_COMMAND}."`), "fallback for any other message");
    assert.ok(prompt.includes(`Never give the card in reply to "${interview.END_COMMAND}"`));
    assert.ok(prompt.includes(interview.START_ALTERNATE) && prompt.includes(interview.END_ALTERNATE));
    assert.ok(prompt.includes(interview.TYPED_DEBRIEF_COMMAND), "the typed command still works");
    assert.ok(prompt.endsWith("Now give me your first reply."));
  });

  it("leaves out empty sections and falls back to general criteria", () => {
    const bare = interview.buildPrompt({ interviewee: "A witness" }, "AAAA-BBBB");
    assert.ok(!bare.includes("THE RECORD"));
    assert.ok(!bare.includes("WHAT YOU SHARE ONLY WHEN ASKED"));
    assert.ok(!bare.includes("null"));
    assert.ok(bare.includes("criterion: Questioning |"));
  });
});

describe("epicInterviewUrl", () => {
  it("points at the book's interview page on EPIC", () => {
    assert.equal(interview.epicInterviewUrl("blaw", "napkin-deal"), "https://epic.availabooks.org/interviews/blaw/napkin-deal/");
  });
});

describe("parseDebrief", () => {
  const card = [
    "Here's your debrief:",
    "```",
    interview.CARD_START,
    "session: k7q2 m9xa",
    "criterion: Fact-gathering | 4/5 | You asked about the texts.",
    "criterion: Plain language | 8/10 | Mostly clear.",
    "overall: 3.5/5 | A solid first interview.",
    "strength: You asked who wrote which words.",
    "strength: You summed up Dale's story.",
    "improve: Say you're not the lawyer only once.",
    "missed: That both men laughed.",
    "correction: none",
    "practice: What if Gary knew it was a joke?",
    'quote: "So Gary asked you to add the closing date?"',
    interview.CARD_END,
    "```",
  ].join("\n");

  it("reads scores, notes, and quotes from a fenced card", () => {
    const parsed = interview.parseDebrief(card);
    assert.equal(parsed.ok, true);
    const { card: read } = parsed;
    assert.equal(read.session, "K7Q2-M9XA");
    assert.deepEqual(read.criteria.map((row) => [row.name, row.score]), [["Fact-gathering", 4], ["Plain language", 4]]);
    assert.deepEqual(read.overall, { score: 3.5, comment: "A solid first interview." });
    assert.equal(read.strengths.length, 2);
    assert.deepEqual(read.improvements, ["Say you're not the lawyer only once."]);
    assert.deepEqual(read.missed, ["That both men laughed."]);
    assert.deepEqual(read.corrections, [], "\"none\" is not a correction");
    assert.deepEqual(read.practice, ["What if Gary knew it was a joke?"]);
    assert.deepEqual(read.quotes, ["So Gary asked you to add the closing date?"]);
  });

  it("still reads a card whose line breaks were lost, with plural labels", () => {
    const flat = card.replace(/\n/g, " ").replace("strength:", "Strengths:").replace("improve:", "Improvements:");
    const parsed = interview.parseDebrief(flat);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.card.criteria.length, 2);
    assert.equal(parsed.card.strengths.length, 2);
    assert.equal(parsed.card.improvements.length, 1);
    assert.equal(parsed.card.overall.score, 3.5);
  });

  it("reads the last card when the paste also holds the prompt's blank one", () => {
    const prompt = interview.buildPrompt(CONFIG, "K7Q2-M9XA");
    const parsed = interview.parseDebrief(prompt + "\n\n" + card);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.card.criteria[0].score, 4);
  });

  it("rejects the blank card and text that isn't a card", () => {
    const blank = interview.parseDebrief(interview.buildPrompt(CONFIG, "K7Q2-M9XA"));
    assert.equal(blank.ok, false);
    assert.match(blank.error, /blank card/);
    const chat = interview.parseDebrief("Great interview! You did well.");
    assert.equal(chat.ok, false);
    assert.match(chat.error, /doesn't look like a debrief card/);
  });

  it("finds criterion scores written without labels", () => {
    const parsed = interview.parseDebrief("Fact-gathering: 3/5 - missed the texts\nPlain language - 5/5", CONFIG.criteria);
    assert.equal(parsed.ok, true);
    assert.deepEqual(parsed.card.criteria.map((row) => row.score), [3, 5]);
  });
});

describe("matchCriteria", () => {
  it("lines scores up with the block's criteria and keeps extras last", () => {
    const rows = interview.matchCriteria(CONFIG.criteria, [
      { name: "Plain Language", score: 5, comment: "" },
      { name: "Rapport", score: 2, comment: "" },
    ]);
    assert.deepEqual(rows.map((row) => [row.name, row.score]), [["Fact-gathering", null], ["Plain language", 5], ["Rapport", 2]]);
  });
});

describe("mergeAttempts", () => {
  it("merges two devices' debriefs, but keeps cleared ones cleared", () => {
    const local = { attempts: [{ session: "A", at: "2026-11-20T10:00:00Z" }], pending: null };
    const account = { attempts: [{ session: "B", at: "2026-11-19T10:00:00Z" }], pending: null };
    assert.deepEqual(interview.mergeAttempts(local, account).attempts.map((attempt) => attempt.session), ["B", "A"]);

    const cleared = { attempts: [], pending: null, clearedAt: "2026-11-20T11:00:00Z" };
    const merged = interview.mergeAttempts(account, cleared);
    assert.deepEqual(merged.attempts, []);
    assert.equal(merged.clearedAt, "2026-11-20T11:00:00Z");
  });
});
