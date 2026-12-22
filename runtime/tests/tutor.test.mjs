import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { describe, it } from "node:test";

const require = createRequire(import.meta.url);
const {
  TutorEngine, makeCoordinator, locateTime, startOf, stepDuration, formatTime, clipUrl, fallbackClipUrl,
  MIN_SCALE, MAX_SCALE, splitActArgs, precedingAudioId, ChapterWalk, orbitPoints, makeActionCtx,
  heightBelowHeader,
} = require("../system/tutor.js");

const tick = () => new Promise((resolve) => setImmediate(resolve));
async function until(test, label = "condition") {
  for (let i = 0; i < 2000; i += 1) {
    if (test()) return;
    await tick();
  }
  assert.fail(`timed out waiting for ${label}`);
}

/** A tool whose whole state is a string; "add" appends to it. */
function fakeTool({ onAction } = {}) {
  const tool = {
    text: "",
    locked: false,
    calls: [],
    userCb: null,
    root: null,
    actions: {
      async add(args, ctx) {
        tool.calls.push(`add:${args}:${ctx.turbo ? "turbo" : "live"}`);
        await ctx.sleep(100);
        tool.text += args;
        if (onAction) await onAction(args, ctx);
      },
    },
    nominalMs: () => 200,
    snapshot: () => tool.text,
    restore: (state) => { tool.text = state; },
    setLocked: (locked) => { tool.locked = locked; },
    onUserChange: (cb) => { tool.userCb = cb; },
    studentTypes(chars) { tool.text += chars; tool.userCb(); },
  };
  return tool;
}

const fakeEnv = () => ({
  wait: () => tick(),
  audio: { played: [], play(src) { this.played.push(src); }, pause() {}, resume() {}, stop() {}, setRate() {}, setMuted() {} },
});

const silentSteps = (...adds) => adds.map((a) => ({ say: `Add ${a}.`, action: "add", args: a }));

async function engineFor(tool, steps, extra = {}) {
  const engine = new TutorEngine({ steps, adapter: tool, env: fakeEnv(), ...extra });
  await engine.init();
  return engine;
}

describe("timeline helpers", () => {
  it("locates a time within the steps and clamps past the end", () => {
    const d = [1000, 2000, 500];
    assert.deepEqual(locateTime(d, 0), { index: 0, offset: 0 });
    assert.deepEqual(locateTime(d, 999), { index: 0, offset: 999 });
    assert.deepEqual(locateTime(d, 1000), { index: 1, offset: 0 });
    assert.deepEqual(locateTime(d, 3200), { index: 2, offset: 200 });
    assert.deepEqual(locateTime(d, 99999), { index: 2, offset: 500 });
    assert.equal(startOf(d, 2), 3000);
  });

  it("fills the screen under the book header, leaving room for the lesson bar", () => {
    assert.equal(heightBelowHeader(56), "calc(100dvh - 56px)");
    assert.equal(heightBelowHeader(56.6), "calc(100dvh - 57px)");
    assert.equal(heightBelowHeader(0), "calc(100dvh - 0px)");
    assert.equal(heightBelowHeader(-4), "calc(100dvh - 0px)");
    assert.equal(heightBelowHeader(56, 180), "calc(100dvh - 236px)");
  });

  it("formats m:ss", () => {
    assert.equal(formatTime(0), "0:00");
    assert.equal(formatTime(65000), "1:05");
  });

  it("loads every clip from the app, where narration is stored", () => {
    assert.equal(clipUrl("/audio/js/0vrhwc.mp3"), "https://audio.availabooks.org/audio/js/0vrhwc.mp3");
    assert.equal(clipUrl("https://audio.availabooks.org/audio/js/0vrhwc.mp3"), "https://audio.availabooks.org/audio/js/0vrhwc.mp3");
  });

  it("loads clips from the book's own site when its page says they are served there", () => {
    const meta = { getAttribute: () => "../audio/" };
    globalThis.document = {
      baseURI: "https://availabooks.org/js/alpha/3.html",
      querySelector: (selector) => (selector === 'meta[name="availabooks-clip-base"]' ? meta : null),
    };
    try {
      assert.equal(clipUrl("/audio/js/0vrhwc.mp3"), "https://availabooks.org/js/audio/0vrhwc.mp3");
    } finally {
      delete globalThis.document;
    }
  });

  it("falls back to the beta's copy of a clip when the page names one", () => {
    assert.equal(fallbackClipUrl("/audio/js/0vrhwc.mp3"), "");
    const fallback = { getAttribute: () => "https://availabooks.github.io/js/audio/" };
    globalThis.document = {
      baseURI: "https://availabooks.org/js/3.html",
      querySelector: (selector) => (selector === 'meta[name="availabooks-clip-fallback"]' ? fallback : null),
    };
    try {
      assert.equal(clipUrl("/audio/js/0vrhwc.mp3"), "https://audio.availabooks.org/audio/js/0vrhwc.mp3");
      assert.equal(fallbackClipUrl("/audio/js/0vrhwc.mp3"), "https://availabooks.github.io/js/audio/0vrhwc.mp3");
    } finally {
      delete globalThis.document;
    }
  });

  it("falls back to R2 for a book that serves its own clips", () => {
    const base = { getAttribute: () => "audio/" };
    globalThis.document = {
      baseURI: "https://availabooks.github.io/js/3.html",
      querySelector: (selector) => (selector === 'meta[name="availabooks-clip-base"]' ? base : null),
    };
    try {
      assert.equal(fallbackClipUrl("/audio/js/0vrhwc.mp3"), "https://audio.availabooks.org/audio/js/0vrhwc.mp3");
    } finally {
      delete globalThis.document;
    }
  });

  it("gives every step a length with no audio at all, so the timeline always exists", async () => {
    const tool = fakeTool();
    const engine = await engineFor(tool, [{ say: "Hi." }, ...silentSteps("a", "b")]);
    assert.ok(engine.durations.every((ms) => ms >= 1500));
    assert.equal(engine.total, engine.durations.reduce((a, b) => a + b, 0));
    assert.ok(engine.total > 0);
  });

  it("uses a clip's measured length, less its padded silence, and an estimate otherwise", () => {
    const withClip = { say: "x", clip: { id: "a", src: "/a.mp3" }, ms: 4321 };
    const without = { say: "x" };
    // Clips end with 500 ms of padding; the next line starts 300 ms into it.
    assert.equal(stepDuration(withClip, null), 4021);
    assert.equal(stepDuration({ ...withClip, ms: 200 }, null), 200);
    assert.equal(stepDuration({ ...withClip, ms: 500 }, null), 300);
    assert.ok(stepDuration(without, null) >= 1500);
  });

  it("clamps the pacing scale", () => {
    assert.equal(MIN_SCALE, 0.45);
    assert.equal(MAX_SCALE, 2.5);
  });
});

describe("TutorEngine", () => {
  it("runs the steps in order, then hands the tool to the student", async () => {
    const tool = fakeTool();
    const engine = await engineFor(tool, silentSteps("a", "b", "c"));
    engine.play();
    assert.equal(tool.locked, true);
    await until(() => engine.ended, "the lesson to end");
    assert.equal(tool.text, "abc");
    assert.equal(tool.locked, false);
    assert.equal(engine.playing, false);
    assert.equal(engine.position, engine.total);
  });

  it("plays a step's clip only when the clip has a measured length", async () => {
    const tool = fakeTool();
    const steps = [
      { say: "one", clip: { id: "1", src: "/audio/b/1.mp3" }, ms: 400 },
      { say: "two" },
    ];
    const engine = await engineFor(tool, steps);
    engine.play();
    await until(() => engine.ended);
    assert.deepEqual(engine.env.audio.played, ["/audio/b/1.mp3"]);
  });

  it("runs a silent step at normal speed: no audio, no padding, no voice to fit", async () => {
    let remaining
    const tool = fakeTool({ onAction: async (args, ctx) => { remaining = ctx.remainingMs() } })
    const steps = [
      { say: "One.", clip: { id: "1", src: "/audio/b/1.mp3" }, ms: 400, action: "add", args: "a" },
      { action: "add", args: "b", silent: true },
    ]
    const engine = new TutorEngine({ steps, adapter: tool, env: fakeEnv() })
    await engine.init()
    // The silent step lasts as long as its action does, not a spoken line's 1.5 seconds.
    assert.equal(engine.durations[1], 300)
    engine.play()
    await until(() => engine.ended)
    assert.equal(tool.text, "ab")
    assert.deepEqual(engine.env.audio.played, ["/audio/b/1.mp3"])
    assert.equal(remaining, Infinity)
  });

  it("waits for a clip that started late to finish its words before the next line", async () => {
    // The voice creeps along far behind the step's clock (it loaded slowly).
    let pos = 0;
    let stoppedAt = null;
    const env = fakeEnv();
    env.audio.position = () => (pos += 5);
    env.audio.failed = () => false;
    env.audio.stop = () => { if (stoppedAt === null) stoppedAt = pos; };
    const steps = [{ say: "One.", clip: { id: "1", src: "/audio/b/1.mp3" }, ms: 1000 }, { say: "Two." }];
    const engine = new TutorEngine({ steps, adapter: fakeTool(), env });
    await engine.init();
    engine.play();
    await until(() => engine.index === 1, "the next line");
    // Stopped once the words (1000 ms less 300 ms of padding) were heard, not before.
    assert.ok(stoppedAt >= 700, `stopped at ${stoppedAt}`);
  });

  it("moves on when the clip has ended, even if its measured length says there is more", async () => {
    // A build that estimated the length from the file size can say 17 s for a 12.8 s clip.
    let calls = 0;
    const env = fakeEnv();
    env.audio.ended = () => (calls += 1) > 3;
    const steps = [{ say: "One.", clip: { id: "1", src: "/audio/b/1.mp3" }, ms: 60000 }, { say: "Two." }];
    const engine = new TutorEngine({ steps, adapter: fakeTool(), env });
    await engine.init();
    engine.play();
    await until(() => engine.index === 1, "the next line once the clip ended");
    assert.ok(engine.stepElapsed < 1000 || engine.index === 1);
  });

  it("stops waiting on a clip that stalls", async () => {
    const env = fakeEnv();
    env.audio.position = () => 100;
    env.audio.failed = () => false;
    const steps = [{ say: "One.", clip: { id: "1", src: "/audio/b/1.mp3" }, ms: 1000 }, { say: "Two." }];
    const engine = new TutorEngine({ steps, adapter: fakeTool(), env });
    await engine.init();
    engine.play();
    await until(() => engine.index === 1, "the next line");
  });

  it("does not wait on a clip that could not play", async () => {
    const env = fakeEnv();
    env.audio.position = () => 0;
    env.audio.failed = () => true;
    const steps = [{ say: "One.", clip: { id: "1", src: "/audio/b/1.mp3" }, ms: 1000 }, { say: "Two." }];
    const engine = new TutorEngine({ steps, adapter: fakeTool(), env });
    await engine.init();
    engine.play();
    await until(() => engine.ended, "the lesson to end");
  });

  it("preloads the clip the next play starts with: the first one, and the one a jump lands on", async () => {
    const env = fakeEnv();
    env.audio.primed = [];
    env.audio.prime = function (src) { this.primed.push(src); };
    const steps = [
      { say: "One.", clip: { id: "1", src: "/audio/b/1.mp3" }, ms: 400 },
      { say: "Two.", clip: { id: "2", src: "/audio/b/2.mp3" }, ms: 400 },
      { say: "Three.", clip: { id: "3", src: "/audio/b/3.mp3" }, ms: 400 },
    ];
    const engine = new TutorEngine({ steps, adapter: fakeTool(), env });
    await engine.init();
    assert.deepEqual(env.audio.primed, ["/audio/b/1.mp3"]);
    engine.seekToStep(2, { play: false });
    assert.equal(env.audio.primed.at(-1), "/audio/b/3.mp3");
  });

  it("fast-forwards to a step it has not reached yet, in turbo", async () => {
    const tool = fakeTool();
    const engine = await engineFor(tool, silentSteps("a", "b", "c", "d"));
    engine.seekToStep(2, { play: false });
    await until(() => tool.calls.length === 2 && engine.index === 2, "fast-forward");
    assert.equal(tool.text, "ab");
    assert.deepEqual(tool.calls, ["add:a:turbo", "add:b:turbo"]);
    assert.equal(engine.playing, false);
    // Playing from there runs step 2 for real and carries on.
    engine.play();
    await until(() => engine.ended);
    assert.equal(tool.text, "abcd");
    assert.equal(tool.calls[2], "add:c:live");
  });

  it("seeking back restores that step's snapshot", async () => {
    const tool = fakeTool();
    const engine = await engineFor(tool, silentSteps("a", "b", "c"));
    engine.play();
    await until(() => engine.ended);
    engine.seekToStep(1, { play: false });
    await until(() => engine.index === 1 && tool.text === "a", "rewind");
    assert.equal(tool.text, "a");
    engine.seekToStep(0, { play: false });
    await until(() => tool.text === "");
    assert.equal(tool.text, "");
  });

  it("flags the student's changes, and Undo puts the tool back to the step's start", async () => {
    const tool = fakeTool();
    const engine = await engineFor(tool, silentSteps("a", "b", "c"));
    engine.seekToStep(2, { play: false });
    await until(() => engine.index === 2 && tool.calls.length === 2);
    assert.equal(engine.dirty, false);
    tool.studentTypes("!!mess");
    assert.equal(engine.dirty, true);
    assert.equal(tool.text, "ab!!mess");
    await engine.undo();
    await until(() => tool.text === "ab", "undo");
    assert.equal(engine.dirty, false);
    assert.equal(engine.playing, false);
    // Play then does the step from its start on the clean tool.
    engine.play();
    await until(() => engine.ended);
    assert.equal(tool.text, "abc");
  });

  it("pausing stops the clock and unlocks; playing continues where it was", async () => {
    let pauseDuring;
    const tool = fakeTool({
      onAction: async (args) => { if (args === "b") pauseDuring(); },
    });
    const engine = await engineFor(tool, silentSteps("a", "b", "c"));
    pauseDuring = () => engine.pause();
    engine.play();
    await until(() => !engine.playing && tool.text === "ab", "pause after b");
    assert.equal(tool.locked, false);
    const frozenAt = engine.position;
    for (let i = 0; i < 20; i += 1) await tick();
    assert.equal(engine.position, frozenAt);
    assert.equal(tool.text, "ab");
    engine.play();
    await until(() => engine.ended);
    assert.equal(tool.text, "abc");
  });

  it("Undo after the lesson ended restores the finished result", async () => {
    const tool = fakeTool();
    const engine = await engineFor(tool, silentSteps("a", "b"));
    engine.play();
    await until(() => engine.ended);
    tool.studentTypes("zzz");
    await engine.undo();
    assert.equal(tool.text, "ab");
    assert.equal(engine.ended, true);
  });

  it("warns once and treats a step as narration when the tool lacks the action", async () => {
    const tool = fakeTool();
    const warnings = [];
    const original = console.warn;
    console.warn = (...args) => warnings.push(args.join(" "));
    try {
      const engine = await engineFor(tool, [
        { say: "a", action: "juggle", args: 1 },
        { say: "b", action: "juggle", args: 2 },
      ]);
      engine.play();
      await until(() => engine.ended);
    } finally {
      console.warn = original;
    }
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /juggle/);
  });
});

describe("act routing", () => {
  it("strips on out of a tool step and leaves a page step alone", () => {
    assert.deepEqual(splitActArgs({ on: "#greet", text: "hi" }), { on: "#greet", args: { text: "hi" } });
    assert.deepEqual(splitActArgs({ selector: "#intro" }), { on: null, args: { selector: "#intro" } });
    assert.deepEqual(splitActArgs("alone"), { on: null, args: "alone" });
  });

  it("binds an act to the nearest earlier narrated block", () => {
    const paragraph = {
      previousElementSibling: null,
      getAttribute: (name) => (name === "data-audio-id" ? "para" : null),
    };
    const code = { previousElementSibling: paragraph, getAttribute: () => null };
    const act = { previousElementSibling: code, getAttribute: () => null };
    assert.equal(precedingAudioId(act), "para");
    assert.equal(precedingAudioId(paragraph), null);
  });

  it("orbits clockwise just outside the box and closes the lap", () => {
    const box = { left: 100, top: 100, width: 200, height: 40 };
    const points = orbitPoints(box, { width: 800, height: 600 });
    const start = points[0];
    const end = points[points.length - 1];
    assert.equal(points.length, 49);
    assert.ok(Math.hypot(start.x - end.x, start.y - end.y) < 0.01);
    assert.ok(start.y < box.top);
    assert.ok(Math.abs(start.x - (box.left + box.width / 2)) < 1);
    assert.ok(points[1].x > start.x);
    const right = points.reduce((best, point) => (point.x > best.x ? point : best));
    assert.ok(right.x > box.left + box.width);
  });

  it("traces a path evenly and does not scroll the page", async () => {
    const moves = [];
    let linear = null;
    const cursor = {
      distanceTo: () => 0,
      moveTo: (point, ms, scroll) => { moves.push({ point, ms, scroll }); },
      linear: (on) => { linear = on; },
    };
    const ctx = makeActionCtx({
      turbo: false,
      scale: 1,
      cursor,
      rate: () => 1,
      check: () => {},
      sleep: async () => {},
    });
    await ctx.trace([{ x: 1, y: 2 }, { x: 3, y: 4 }], 100);
    assert.equal(linear, false);
    assert.deepEqual(moves, [
      { point: { x: 1, y: 2 }, ms: 50, scroll: false },
      { point: { x: 3, y: 4 }, ms: 50, scroll: false },
    ]);
  });
});

describe("ChapterWalk", () => {
  function editingTool() {
    const tool = {
      text: "",
      locked: false,
      received: null,
      userCb: null,
      actions: {
        async type(args, ctx) {
          tool.received = args;
          tool.text += args.text;
          await ctx.sleep(80);
        },
      },
      nominalMs: () => 100,
      snapshot: () => tool.text,
      restore: (state) => { tool.text = state; },
      setLocked: (locked) => { tool.locked = locked; },
      onUserChange: (cb) => { tool.userCb = cb; },
      studentTypes(chars) { tool.text += chars; tool.userCb(); },
    };
    return tool;
  }

  function walkFor(tool, actsById, clips) {
    const page = {
      calls: [],
      actions: {
        async scroll(args) { page.calls.push(args.selector); },
      },
      nominalMs: () => 50,
    };
    const walk = new ChapterWalk({
      clips: (clips || Object.keys(actsById)).map((id) => ({ id })),
      actsById,
      openTool: async () => tool,
      page,
      env: fakeEnv(),
    });
    return { walk, page };
  }

  it("drives the named tool and a page step while the clip plays", async () => {
    const tool = editingTool();
    const { walk, page } = walkFor(tool, {
      c0: [
        { action: "type", args: { on: "#greet", text: "hi" } },
        { action: "scroll", args: { selector: "#intro" } },
      ],
    });
    walk.onClip({ id: "c0", index: 0, playing: true, duration: 400, rate: 1 });
    await until(() => tool.text === "hi" && page.calls.length === 1 && tool.locked === false, "both steps");
    assert.deepEqual(tool.received, { text: "hi" });
    assert.deepEqual(page.calls, ["#intro"]);
    assert.equal(tool.locked, false);
  });

  it("skip forward catches the tools up, and skip backward restores the paragraph's start", async () => {
    const tool = editingTool();
    const { walk } = walkFor(tool, {
      c0: [{ action: "type", args: { on: "#greet", text: "a" } }],
      c1: [{ action: "type", args: { on: "#greet", text: "b" } }],
      c2: [{ action: "type", args: { on: "#greet", text: "c" } }],
    }, ["c0", "c1", "c2"]);
    await walk.onSkip({ id: "c2", index: 2, playing: false });
    assert.equal(tool.text, "ab");
    await walk.onSkip({ id: "c0", index: 0, playing: false });
    assert.equal(tool.text, "");
  });

  it("undo puts the tool back to the start of the paragraph", async () => {
    const tool = editingTool();
    const { walk } = walkFor(tool, {
      c0: [{ action: "type", args: { on: "#greet", text: "hi" } }],
    });
    walk.onClip({ id: "c0", index: 0, playing: true, duration: 200, rate: 1 });
    await until(() => tool.text === "hi");
    tool.studentTypes("!");
    assert.equal(walk.dirty, true);
    await walk.undo();
    assert.equal(tool.text, "");
    assert.equal(walk.dirty, false);
    assert.equal(walk.playing, false);
  });

  it("pauses mid-step and continues when the clip plays again", async () => {
    const tool = editingTool();
    tool.actions.type = async (args, ctx) => {
      tool.text += args.text;
      if (args.text === "go") walk.onPause();
      await ctx.sleep(60);
      tool.text += ".";
    };
    const { walk } = walkFor(tool, {
      c0: [{ action: "type", args: { on: "#greet", text: "go" } }],
    });
    walk.onClip({ id: "c0", index: 0, playing: true, duration: 500, rate: 1 });
    await until(() => !walk.playing && tool.text === "go", "paused before the rest");
    assert.equal(tool.locked, false);
    walk.onClip({ id: "c0", index: 0, playing: true, duration: 500, rate: 1 });
    await until(() => tool.text === "go.", "resumed");
  });
});

describe("ChapterWalk when narration moves on before a paragraph's steps finished", () => {
  /** A tool whose type action takes a moment and records when each piece of text lands. */
  function slowTool() {
    const tool = {
      text: "",
      locked: false,
      landed: [],
      actions: {
        async type(args, ctx) {
          await ctx.sleep(60);
          tool.text += args.text;
          tool.landed.push(args.text);
        },
      },
      nominalMs: () => 100,
      snapshot: () => tool.text,
      restore: (state) => { tool.text = state; },
      setLocked: (locked) => { tool.locked = locked; },
    };
    return tool;
  }
  const acts = {
    c0: [{ action: "type", args: { on: "#t", text: "a" } }, { action: "type", args: { on: "#t", text: "b" } }],
    c1: [{ action: "type", args: { on: "#t", text: "x" } }],
  };
  const walkFor = (tool, extra = {}) => new ChapterWalk({
    clips: [{ id: "c0" }, { id: "c1" }],
    actsById: acts,
    openTool: async () => tool,
    env: fakeEnv(),
    ...extra,
  });

  it("brings the tools up to the next paragraph instead of letting the old steps run alongside it", async () => {
    const tool = slowTool();
    const walk = walkFor(tool);
    walk.onClip({ id: "c0", index: 0, playing: true, duration: 600, rate: 1 });
    await until(() => walk._running, "the first paragraph's steps to be under way");
    walk.onPause(); // narration is paused (say, a knowledge check started), mid-step
    // ...and when it ends, narration carries on at the next paragraph.
    walk.onClip({ id: "c1", index: 1, playing: true, duration: 400, rate: 1 });
    await until(() => tool.text === "abx", "the tools to be caught up and the new paragraph performed");
    await walk.hold();
    assert.deepEqual(tool.landed, ["a", "b", "x"], "the old steps interleaved with the new paragraph's");
    assert.equal(walk.playing, true);
    assert.equal(tool.locked, false);
  });

  it("does the same when narration moves on and is not playing", async () => {
    const tool = slowTool();
    const walk = walkFor(tool);
    walk.onClip({ id: "c0", index: 0, playing: true, duration: 600, rate: 1 });
    await until(() => walk._running, "the first paragraph's steps to be under way");
    walk.onPause();
    walk.onClip({ id: "c1", index: 1, playing: false, duration: 400, rate: 1 });
    await until(() => tool.text === "ab", "the tools to be caught up to the start of the next paragraph");
    await tick();
    assert.equal(walk.playing, false);
    assert.deepEqual(tool.landed, ["a", "b"]);
  });

  it("leaves an ordinary advance alone: the steps finished first, so nothing is redone", async () => {
    const tool = slowTool();
    const walk = walkFor(tool);
    walk.onClip({ id: "c0", index: 0, playing: true, duration: 600, rate: 1 });
    await walk.hold();
    assert.equal(tool.text, "ab");
    walk.onClip({ id: "c1", index: 1, playing: true, duration: 400, rate: 1 });
    await until(() => tool.text === "abx");
    await walk.hold();
    assert.deepEqual(tool.landed, ["a", "b", "x"]);
  });

  it("counts a paragraph's steps as running only until they finish", async () => {
    const tool = slowTool();
    const walk = walkFor(tool);
    assert.equal(walk._running, false);
    walk.onClip({ id: "c0", index: 0, playing: true, duration: 600, rate: 1 });
    await until(() => walk._running, "steps under way");
    await walk.hold();
    await tick();
    assert.equal(walk._running, false);
  });
});

describe("ChapterWalk undo and the narration", () => {
  it("asks the narration to go back to the start of the paragraph, so the steps and the voice start together again", async () => {
    let rewinds = 0;
    const tool = {
      text: "",
      actions: { async type(args) { tool.text += args.text; } },
      nominalMs: () => 10,
      snapshot: () => tool.text,
      restore: (state) => { tool.text = state; },
    };
    const walk = new ChapterWalk({
      clips: [{ id: "c0" }],
      actsById: { c0: [{ action: "type", args: { on: "#t", text: "hi" } }] },
      openTool: async () => tool,
      env: fakeEnv(),
      rewind: () => { rewinds += 1; },
    });
    walk.onClip({ id: "c0", index: 0, playing: true, duration: 200, rate: 1 });
    await until(() => tool.text === "hi");
    await walk.undo();
    assert.equal(tool.text, "");
    assert.equal(rewinds, 1);
  });

  it("works without a rewind hook", async () => {
    const walk = new ChapterWalk({ clips: [{ id: "c0" }], actsById: {}, openTool: async () => null, env: fakeEnv() });
    await walk.undo();
    assert.equal(walk.playing, false);
  });
});

describe("coordinator", () => {
  it("pauses the other tutor when one starts, and each keeps its own state", async () => {
    const coordinator = makeCoordinator(null);
    const toolA = fakeTool();
    const toolB = fakeTool();
    const a = await engineFor(toolA, silentSteps("a1", "a2", "a3"), { coordinator });
    const b = await engineFor(toolB, silentSteps("b1", "b2"), { coordinator });

    a.play();
    await until(() => a.index >= 1);
    b.play();
    assert.equal(a.playing, false, "A is paused when B plays");
    assert.equal(b.playing, true);
    assert.equal(coordinator.active, b);
    assert.equal(toolA.locked, false);

    await until(() => b.ended);
    assert.equal(toolB.text, "b1b2");
    assert.ok(a.index < 3 && !a.ended, "A did not advance while B played");
    assert.equal(b.snapshots.length > 0 && a.snapshots !== b.snapshots, true);

    a.play();
    await until(() => a.ended);
    assert.equal(toolA.text, "a1a2a3");
    assert.equal(toolB.text, "b1b2", "B untouched by A");
  });
});
