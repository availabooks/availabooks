// sql.js + assessment.js as ungraded practice: the reader's drafts and checks
// are kept in synced storage (faked here), never sent to an app.
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { loadSystemFiles } from "./harness.mjs";

const ASSESSMENT_ID = "a1b2";
const KEY = `practice:sqlbook:${ASSESSMENT_ID}`;
const plain = (value) => JSON.parse(JSON.stringify(value));

/** Stand-in for a pglite query studio: just an editor holding text. */
function fakeStudio(sql) {
  let text = sql;
  return {
    ready: Promise.resolve(),
    getQuery: () => text,
    setQuery: (next) => {
      text = next;
    },
  };
}

/**
 * syncedStorage stand-in whose values outlive one page load, like the
 * browser's. `remote(key, value)` is another device's change arriving.
 */
function fakeSyncedStorage() {
  const values = new Map();
  const listeners = new Map();
  const api = {
    values,
    defined: [],
    flushes: 0,
    define(key, options) {
      api.defined.push({ key, options });
      if (!values.has(key)) values.set(key, options.initial());
      return {
        get: () => structuredClone(values.get(key)),
        set: (next) => values.set(key, structuredClone(next)),
        subscribe: (fn) => {
          if (!listeners.has(key)) listeners.set(key, []);
          listeners.get(key).push(fn);
          return () => {};
        },
      };
    },
    flush() {
      api.flushes += 1;
    },
    remote(key, value) {
      values.set(key, structuredClone(value));
      for (const fn of listeners.get(key) ?? []) fn(structuredClone(value));
    },
  };
  return api;
}

/** assessment.js + sql.js with two tasks and fake studios. */
function loadSql({ user = null, storage = fakeSyncedStorage(), review = null } = {}) {
  const calls = [];
  const studios = [fakeStudio("SELECT 1"), fakeStudio("SELECT 2")];
  const refuse = (url) => {
    calls.push(String(url));
    throw new Error(`no network: ${url}`);
  };
  const page = loadSystemFiles(["assessment.js", "sql.js"], {
    stripCalls: {
      "assessment.js": ["initializeAssignments()"],
      "sql.js": ["sqlassessmentTypeInit()"],
    },
    globals: {
      globals: {
        appUrl: "https://app.test",
        user,
        bookInfo: { appSlug: "sqlbook" },
        assessment: {
          id: ASSESSMENT_ID,
          data: {
            tasks: [
              { text: "First", start: "SELECT 1", points: 1 },
              { text: "Second", start: "SELECT 2", points: 1 },
            ],
          },
        },
      },
      syncedStorage: storage,
      waitForGlobals: async () => true,
      fetch: refuse,
      courseFetch: refuse,
    },
  });
  if (review) {
    page.context.document.getElementById = (id) =>
      id === "availabooks-submission-review" ? { textContent: JSON.stringify(review) } : null;
  }
  page.window.pgliteStudios = studios;
  // Checking internals are covered elsewhere; stub the parts that need a real page.
  page.run(`
    window.sql_grader = { gradeQuery: async () => ({ full_credit: true, complexity_index: 1, path: [] }) }
    decryptTaskKey = async () => "SELECT 1"
    renderTaskFeedback = () => {}
    renderStoredTaskFeedback = () => {}
    renderAssessmentScoreSummary = () => {}
    renderSubmitStatus = (message) => { window.lastStatus = message }
  `);
  return { ...page, studios, storage, calls };
}

/** Adds the toolbar, then restores and snapshots as sqlassessmentTypeInit does. */
async function boot(page) {
  page.run("addAssessmentToolbar()");
  await page.run("restoreThenMarkSaved()");
}

const saved = (page) => plain(page.storage.values.get(KEY));
const sqls = (page) => page.studios.map((studio) => studio.getQuery());

describe("sql.js practice: drafts", () => {
  it("keeps one item per exercise under the book's practice key", async () => {
    const page = loadSql();
    await boot(page);
    assert.deepEqual(page.storage.defined.map((d) => d.key), [KEY]);
    assert.deepEqual(saved(page), { draft: null, checks: [] });
  });

  it("saves edits as a draft, then stops warning about leaving", async () => {
    const page = loadSql();
    await boot(page);
    assert.equal(page.leavePage(), false);

    page.studios[0].setQuery("SELECT id FROM customer");
    assert.equal(page.run("assessmentHasUnsavedWork()"), true, "not saved yet");
    assert.equal(page.run("saveDraft()"), true);
    assert.deepEqual(
      saved(page).draft.answers,
      [{ index: 0, studentSql: "SELECT id FROM customer" }, { index: 1, studentSql: "SELECT 2" }],
    );
    assert.equal(page.leavePage(), false);
    assert.equal(page.run("saveDraft()"), false, "nothing new to save");
  });

  it("writes nothing before the saved work is back on screen", async () => {
    const storage = fakeSyncedStorage();
    storage.values.set(KEY, { draft: { at: "2026-12-05T10:00:00.000Z", answers: [{ index: 0, studentSql: "SELECT kept" }] }, checks: [] });
    const page = loadSql({ storage });
    assert.equal(page.run("saveDraft()"), false);
    assert.equal(saved(page).draft.answers[0].studentSql, "SELECT kept");
  });

  it("brings a draft back after a reload, signed in or out", async () => {
    for (const user of [null, { id: "teather:ada@example.com" }]) {
      const storage = fakeSyncedStorage();
      const first = loadSql({ user, storage });
      await boot(first);
      first.studios[1].setQuery("SELECT name FROM customer");
      first.run("saveDraft()");

      const second = loadSql({ user, storage });
      await boot(second);
      assert.deepEqual(sqls(second), ["SELECT 1", "SELECT name FROM customer"]);
      assert.equal(second.leavePage(), false, "restored work counts as saved");
    }
  });

  it("saves and sends the work on as the leave prompt appears", async () => {
    const page = loadSql();
    await boot(page);
    page.studios[0].setQuery("SELECT last moment");
    assert.equal(page.leavePage(), true);
    assert.equal(saved(page).draft.answers[0].studentSql, "SELECT last moment");
    assert.equal(page.storage.flushes, 1);
    assert.equal(page.leavePage(), false);
  });

  it("still snapshots, so it can warn, when restoring throws", async () => {
    const page = loadSql();
    page.run("addAssessmentToolbar()");
    page.run('restoreCurrentSubmission = async () => { throw new Error("boom") }');
    await page.run("restoreThenMarkSaved()");

    assert.equal(page.leavePage(), false);
    page.studios[0].setQuery("SELECT lost");
    assert.equal(page.leavePage(), true);
  });
});

describe("sql.js practice: checks", () => {
  it("saves a check, clears the draft and says where it went", async () => {
    const page = loadSql();
    await boot(page);
    page.studios[0].setQuery("SELECT checked");
    page.run("saveDraft()");

    await page.run("gradeDocument()");
    const value = saved(page);
    assert.equal(value.draft, null);
    assert.equal(value.checks.length, 1);
    const [check] = value.checks;
    assert.equal(check.type, "sql");
    assert.equal(check.correct, 2);
    assert.equal(check.total, 2);
    assert.match(check.at, /^\d{4}-\d\d-\d\dT/);
    assert.deepEqual(check.answers.map((a) => a.studentSql), ["SELECT checked", "SELECT 2"]);
    assert.equal(page.leavePage(), false);
    assert.match(page.window.lastStatus, /saved on this device/);
  });

  it("tells a signed-in reader it's in their account", async () => {
    const page = loadSql({ user: { id: "usemycloud:ada" } });
    await boot(page);
    await page.run("gradeDocument()");
    assert.equal(page.window.lastStatus, "Checked and saved to your account.");
  });

  it("restores the checked SQL, unless a newer draft exists", async () => {
    const storage = fakeSyncedStorage();
    const check = { type: "sql", at: "2026-12-05T10:00:00.000Z", correct: 1, total: 2, answers: [{ index: 0, studentSql: "SELECT checked" }] };
    storage.values.set(KEY, { draft: { at: "2026-12-05T09:00:00.000Z", answers: [{ index: 0, studentSql: "SELECT older draft" }] }, checks: [check] });
    const older = loadSql({ storage });
    await boot(older);
    assert.equal(older.studios[0].getQuery(), "SELECT checked");

    storage.values.set(KEY, { draft: { at: "2026-12-05T11:00:00.000Z", answers: [{ index: 0, studentSql: "SELECT newer draft" }] }, checks: [check] });
    const newer = loadSql({ storage });
    await boot(newer);
    assert.equal(newer.studios[0].getQuery(), "SELECT newer draft");
  });

  it("keeps at most 10 checks, newest first", async () => {
    const page = loadSql();
    await boot(page);
    for (let i = 0; i < 12; i++) {
      await page.run("gradeDocument()");
      await new Promise((resolve) => setTimeout(resolve, 2));
    }
    const ats = saved(page).checks.map((c) => c.at);
    assert.equal(ats.length, 10);
    assert.deepEqual(ats, [...ats].sort().reverse());
  });

  it("never calls the network", async () => {
    const page = loadSql({ user: { id: "teather:ada@example.com" } });
    await boot(page);
    page.studios[0].setQuery("SELECT x");
    page.run("saveDraft()");
    await page.run("gradeDocument()");
    assert.deepEqual(page.calls, []);
  });
});

describe("sql.js practice: other devices", () => {
  it("shows another device's work when this page has no edits", async () => {
    const page = loadSql();
    await boot(page);
    page.storage.remote(KEY, { draft: { at: "2026-12-05T12:00:00.000Z", answers: [{ index: 0, studentSql: "SELECT from phone" }] }, checks: [] });
    assert.equal(page.studios[0].getQuery(), "SELECT from phone");
    assert.equal(page.leavePage(), false);
  });

  it("leaves the reader's unsaved edits alone", async () => {
    const page = loadSql();
    await boot(page);
    page.studios[0].setQuery("SELECT typing");
    page.storage.remote(KEY, { draft: { at: "2026-12-05T12:00:00.000Z", answers: [{ index: 0, studentSql: "SELECT from phone" }] }, checks: [] });
    assert.equal(page.studios[0].getQuery(), "SELECT typing");
  });
});

describe("sql.js practice: view-only review", () => {
  it("shows the embedded attempt and saves nothing", async () => {
    const review = {
      kind: "completed",
      assessmentId: ASSESSMENT_ID,
      submission: { score: 0.5, state: { type: "sql", correct: 1, total: 2, answers: [{ index: 0, studentSql: "SELECT reviewed" }] } },
    };
    const page = loadSql({ review });
    await boot(page);
    assert.equal(page.studios[0].getQuery(), "SELECT reviewed");
    page.studios[0].setQuery("SELECT edited");
    assert.equal(page.run("saveDraft()"), false);
    assert.equal(page.leavePage(), false);
  });
});

describe("mergePractice", () => {
  it("keeps the newer draft and every check once, newest first, at most 10", () => {
    const page = loadSql();
    const check = (n) => ({ at: `2026-12-05T10:${String(n).padStart(2, "0")}:00.000Z`, correct: n, total: 20, answers: [] });
    const local = { draft: { at: "2026-12-05T11:00:00.000Z", answers: [] }, checks: [check(1), check(2), check(3)] };
    const account = { draft: { at: "2026-12-05T09:00:00.000Z", answers: [] }, checks: [check(3), ...Array.from({ length: 9 }, (_, i) => check(i + 4))] };
    page.context.local = local;
    page.context.account = account;
    const merged = plain(page.run("mergePractice(local, account)"));
    assert.equal(merged.draft.at, "2026-12-05T11:00:00.000Z");
    assert.equal(merged.checks.length, 10);
    assert.equal(merged.checks[0].correct, 12);
    assert.equal(new Set(merged.checks.map((c) => c.at)).size, 10);
    assert.deepEqual(plain(page.run("mergePractice(null, null)")), { draft: null, checks: [] });
  });
});
