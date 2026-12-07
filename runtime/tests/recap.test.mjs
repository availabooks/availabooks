import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { describe, it } from "node:test";

const require = createRequire(import.meta.url);
const recap = require("../../system-files/dev/recap.js");

const CONFIG = {
  bookTitle: "Introduction to JavaScript",
  chapterTitle: "Chapter 3: Closures",
  chapterText: "A closure remembers the variables around it.\n\nLoops with var share one variable.",
  questions: 4,
  focus: "Probe the loop bug with var and setTimeout.",
};

describe("buildRecapPrompt", () => {
  const prompt = recap.buildRecapPrompt(CONFIG, "K7Q2-M9XA");

  it("walks through the five RECAP steps and carries the chapter", () => {
    for (const text of [
      "RECAP stands for Reflect, Explain, Check, Apply, Progress",
      "- Book: Introduction to JavaScript",
      "- Chapter: Chapter 3: Closures",
      "1. Reflect:",
      "2. Explain:",
      "3. Check: ask 4 questions",
      "4. Apply:",
      "5. Progress:",
      "I think you're ready to progress. Exit voice mode and type Feedback to get your results.",
      "It might be a good idea to review this chapter before you progress.",
      "Probe the loop bug with var and setTimeout.",
      "CHAPTER TEXT\nA closure remembers the variables around it.",
      "session: K7Q2-M9XA",
      "check: <right>/<asked> | <comment>",
      recap.CARD_START,
      recap.CARD_END,
    ]) {
      assert.ok(prompt.includes(text), `prompt should include ${JSON.stringify(text)}`);
    }
  });

  it("asks for voice mode first and keeps the card out of voice", () => {
    assert.ok(prompt.includes("YOUR FIRST REPLY\nDon't start the recap yet."));
    assert.ok(prompt.includes(`voice mode now`));
    assert.ok(prompt.includes(`then say "${recap.START_COMMAND}"`));
    assert.ok(prompt.includes(`"${recap.END_COMMAND}": go straight to step 5`));
    assert.ok(prompt.includes(`Exit voice mode and type ${recap.FEEDBACK_COMMAND} to get your results."`));
    assert.ok(prompt.includes("speech recognition"));
    assert.ok(prompt.endsWith("Now give me your first reply."));
  });

  it("leaves out the focus when there is none and clamps the question count", () => {
    const bare = recap.buildRecapPrompt({ chapterText: "x", questions: 99 }, "AAAA-BBBB");
    assert.ok(!bare.includes("The author of the book asks"));
    assert.ok(!bare.includes("- Book:"));
    assert.ok(bare.includes("3. Check: ask 12 questions"));
    assert.equal(recap.clampQuestions(undefined), 6);
    assert.equal(recap.clampQuestions("0"), 6);
    assert.equal(recap.clampQuestions(3.7), 3);
  });

  it("speaks of the section, not the chapter, when the block covers one section", () => {
    const section = recap.buildRecapPrompt({ ...CONFIG, sectionTitle: "Loops", chapterText: "Loops with var share one variable." }, "K7Q2-M9XA")
    for (const text of [
      "what I learned from a section of a chapter I just read",
      "THE SECTION\n- Book: Introduction to JavaScript\n- Chapter: Chapter 3: Closures\n- Section: Loops",
      "under SECTION TEXT",
      `RECAP of the section "Loops" of "Chapter 3: Closures"`,
      "stood out to me, from the section.",
      "SECTION TEXT\nLoops with var share one variable.",
      "That's the end of the section text.",
    ]) {
      assert.ok(section.includes(text), `prompt should include ${JSON.stringify(text)}`)
    }
    assert.ok(!section.includes("CHAPTER TEXT"))
    assert.ok(!prompt.includes("- Section:"))
  });

  it("maps a block's scope to the heading level it stops at", () => {
    assert.equal(recap.scopeLevel("section"), 2);
    assert.equal(recap.scopeLevel("subsection"), 3);
    assert.equal(recap.scopeLevel(undefined), 0);
    assert.equal(recap.scopeLevel("chapter"), 0);
  });

  it("cuts a very long chapter and says so", () => {
    const long = recap.buildRecapPrompt({ chapterText: "word ".repeat(recap.MAX_CHAPTER_CHARS) }, "AAAA-BBBB");
    assert.ok(long.includes("[The rest of the chapter was cut"));
    assert.ok(long.length < recap.MAX_CHAPTER_CHARS + 10000);
  });
});

const CARD = `Here are your results!

\`\`\`
=== AVAILABOOKS RECAP v1 ===
session: K7Q2-M9XA
reflect: 4/5 | You named the main ideas.
explain: 3/5 | Clear, but you skipped why var is shared.
check: 3/4 | Missed the setTimeout timing question.
apply: skipped
overall: 3.5/5 | Solid start.
strength: You explained closures plainly: "it keeps a backpack of variables"
review: Reread the part on var in loops.
review: Look again at block scope.
next: Why does let fix the loop bug?
=== END ===
\`\`\``;

describe("parseRecapCard", () => {
  it("reads every field of a pasted card, with chat text and fences around it", () => {
    const parsed = recap.parseRecapCard(CARD);
    assert.equal(parsed.ok, true);
    const { card } = parsed;
    assert.equal(card.session, "K7Q2-M9XA");
    assert.deepEqual(card.stages.reflect, { score: 4, comment: "You named the main ideas." });
    assert.equal(card.stages.explain.score, 3);
    assert.deepEqual(card.stages.check, { right: 3, asked: 4, score: 3.8, comment: "Missed the setTimeout timing question." });
    assert.equal(card.stages.apply.score, null);
    assert.equal(card.stages.apply.skipped, true);
    assert.equal(card.overall.score, 3.5);
    assert.equal(card.strengths.length, 1);
    assert.deepEqual(card.review, ["Reread the part on var in loops.", "Look again at block scope."]);
    assert.deepEqual(card.next, ["Why does let fix the loop bug?"]);
  });

  it("survives markdown and lost line breaks", () => {
    const flat = CARD.replace(/\n/g, " ").replace("reflect:", "**Reflect:**");
    const parsed = recap.parseRecapCard(flat);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.card.stages.reflect.score, 4);
    assert.equal(parsed.card.stages.check.right, 3);
    assert.equal(parsed.card.session, "K7Q2-M9XA");
  });

  it("uses the last card when the paste also holds the prompt's blank one", () => {
    const prompt = recap.buildRecapPrompt(CONFIG, "K7Q2-M9XA");
    const parsed = recap.parseRecapCard(`${prompt}\n\n${CARD}`);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.card.stages.reflect.score, 4);
  });

  it("refuses the blank card and text that isn't a card", () => {
    const blank = recap.parseRecapCard(recap.buildRecapPrompt(CONFIG, "K7Q2-M9XA"));
    assert.equal(blank.ok, false);
    assert.match(blank.error, /blank card/);
    const other = recap.parseRecapCard("Great job today!");
    assert.equal(other.ok, false);
    assert.match(other.error, /doesn't look like a results card/);
  });
});

describe("helpers", () => {
  it("makes readable session codes and compares them loosely", () => {
    const code = recap.newSessionCode(() => new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7]));
    assert.match(code, /^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    assert.ok(recap.sameSession("k7q2 m9xa", "K7Q2-M9XA"));
    assert.ok(!recap.sameSession("", ""));
  });

  it("builds the phone link: the chapter with ?recap=<id> and no hash", () => {
    assert.equal(
      recap.recapPhoneUrl("https://availabooks.org/js/3.html#loops", "ch3-recap"),
      "https://availabooks.org/js/3.html?recap=ch3-recap",
    );
    assert.equal(
      recap.recapPhoneUrl("https://availabooks.org/js/3.html?v=2", "ch3-recap"),
      "https://availabooks.org/js/3.html?v=2&recap=ch3-recap",
    );
  });

  it("merges two devices' attempts and keeps the newest pending prompt", () => {
    const local = { attempts: [{ session: "A", at: "2026-11-20T10:00:00Z" }], pending: { session: "P1", at: "2026-11-20T09:00:00Z" } };
    const account = { attempts: [{ session: "B", at: "2026-11-19T10:00:00Z" }, { session: "A", at: "2026-11-20T10:00:00Z" }], pending: { session: "P2", at: "2026-11-20T11:00:00Z" } };
    const merged = recap.mergeAttempts(local, account);
    assert.deepEqual(merged.attempts.map((attempt) => attempt.session), ["B", "A"]);
    assert.equal(merged.pending.session, "P2");
  });

  it("keeps cleared attempts cleared when another device still has them", () => {
    const cleared = { attempts: [{ session: "C", at: "2026-11-20T12:00:00Z" }], pending: null, clearedAt: "2026-11-20T11:00:00Z" };
    const otherDevice = { attempts: [{ session: "A", at: "2026-11-20T10:00:00Z" }, { session: "B", at: "2026-11-19T10:00:00Z" }], pending: null };
    for (const merged of [recap.mergeAttempts(cleared, otherDevice), recap.mergeAttempts(otherDevice, cleared)]) {
      assert.deepEqual(merged.attempts.map((attempt) => attempt.session), ["C"]);
      assert.equal(merged.clearedAt, "2026-11-20T11:00:00Z");
    }
  });
});
