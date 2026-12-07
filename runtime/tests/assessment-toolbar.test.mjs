import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";

import { loadSystemFiles, toolbarParts } from "./harness.mjs";

/** assessment.js with a stand-in render engine whose work is `doc.answer`. */
function loadToolbar({ reviewPayload = null } = {}) {
  const doc = { answer: "SELECT 1" };
  const graded = [];
  let finishGrading = () => {};
  const page = loadSystemFiles(["assessment.js"], {
    stripCalls: { "assessment.js": ["initializeAssignments()"] },
    globals: {
      getDocument: () => ({ ...doc }),
      gradeDocument: () => {
        graded.push({ ...doc });
        return new Promise((resolve) => {
          finishGrading = resolve;
        });
      },
    },
  });
  if (reviewPayload) {
    page.context.document.getElementById = (id) =>
      id === "availabooks-submission-review"
        ? { textContent: JSON.stringify(reviewPayload) }
        : null;
  }
  page.run("addAssessmentToolbar()");
  return { ...page, doc, graded, finishGrading: () => finishGrading() };
}

describe("toolbar Check my work", () => {
  it("checks on one click, with nothing graded or limited", async () => {
    const page = loadToolbar();
    const { submit, hint } = toolbarParts(page.body);
    assert.equal(submit.textContent, "task_altCheck my work");
    assert.equal(hint, null, "no attempts warning");

    const checking = submit.onclick();
    assert.equal(page.graded.length, 1);
    assert.equal(submit.disabled, true, "busy while checking");

    page.finishGrading();
    await checking;
    assert.equal(submit.disabled, false);
  });

  it("ignores clicks while a check is still running", async () => {
    const page = loadToolbar();
    const { submit } = toolbarParts(page.body);
    const checking = submit.onclick();

    await submit.onclick();
    await submit.onclick();
    assert.equal(page.graded.length, 1);

    page.finishGrading();
    await checking;
  });

  it("re-enables the button when checking throws", async () => {
    const page = loadToolbar();
    page.context.gradeDocument = () => Promise.reject(new Error("boom"));
    const { submit } = toolbarParts(page.body);

    await assert.rejects(submit.onclick(), /boom/);
    assert.equal(submit.disabled, false);
  });
});

describe("leave-page warning", () => {
  it("does not warn before the engine marks a saved snapshot", () => {
    const page = loadToolbar();
    page.doc.answer = "SELECT 2";
    assert.equal(page.leavePage(), false);
  });

  it("warns only when the work differs from the saved snapshot", () => {
    const page = loadToolbar();
    page.run("markAssessmentWorkSaved()");
    assert.equal(page.leavePage(), false, "nothing changed yet");

    page.doc.answer = "SELECT 2";
    assert.equal(page.leavePage(), true);

    page.run("markAssessmentWorkSaved()");
    assert.equal(page.leavePage(), false, "saved again");
  });

  it("compares against the document the engine says was saved", () => {
    const page = loadToolbar();
    page.run('markAssessmentWorkSaved({answer: "SELECT 9"})');
    assert.equal(page.leavePage(), true);
    page.doc.answer = "SELECT 9";
    assert.equal(page.leavePage(), false);
  });

  it("asks the engine to save a draft as the prompt appears", () => {
    const page = loadToolbar();
    const saves = mock.fn();
    page.context.saveDraftBeforeLeaving = saves;
    page.run("markAssessmentWorkSaved()");

    page.leavePage();
    assert.equal(saves.mock.callCount(), 0, "nothing to save");

    page.doc.answer = "SELECT 2";
    page.leavePage();
    assert.equal(saves.mock.callCount(), 1);
  });

  it("installs one listener however often the toolbar is added", () => {
    const page = loadToolbar();
    page.run("addAssessmentToolbar()");
    assert.equal(page.listenerCount("beforeunload"), 1);
  });

  it("adds no toolbar and never warns on an instructor's view-only page", () => {
    const page = loadToolbar({
      reviewPayload: { kind: "completed", submission: { score: 1, state: {} } },
    });
    assert.equal(toolbarParts(page.body).submit, null);
    page.run("markAssessmentWorkSaved()");
    page.doc.answer = "SELECT 2";
    assert.equal(page.leavePage(), false);
  });
});
