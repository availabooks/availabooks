import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { loadSystemFiles } from "./harness.mjs";

/** assessment.js + andy.js with a fake mounted circuit lab and Pro API. */
function loadAndy({ user = { id: "user_1" }, completeOk = true } = {}) {
  let wires = [{ from: "A", to: "B" }];
  const page = loadSystemFiles(["assessment.js", "andy.js"], {
    stripCalls: {
      "assessment.js": ["initializeAssignments()"],
      "andy.js": ["andyassessmentTypeInit()"],
    },
    globals: {
      loadCss: () => {},
      location: { origin: "https://app.test" },
      globals: {
        appUrl: "https://app.test",
        user,
        assessment: { id: "andy__lab", data: { tasks: [{ points: 2, text: "Wire it" }] } },
      },
      courseFetch: async () => ({
        ok: completeOk,
        status: completeOk ? 201 : 403,
        json: async () => (completeOk ? {} : { error: "attempt_limit_reached" }),
      }),
    },
  });
  page.context.labApi = {
    getWires: () => wires.map((wire) => ({ ...wire })),
    setWires: (next) => {
      wires = next;
    },
    check: () => ({ pass: true, failures: [] }),
    setViewOnly: () => {},
  };
  page.run("andyLabHost = { andy: labApi }");
  page.run("addAssessmentToolbar()");
  return {
    ...page,
    rewire: () => {
      wires = [...wires, { from: "B", to: "C" }];
    },
  };
}

describe("andy.js leave-page warning", () => {
  it("warns about rewiring after load, since Andy has no drafts", () => {
    const page = loadAndy();
    page.run("markAndyWorkSavedOnceLoaded()");
    assert.equal(page.leavePage(), false);

    page.rewire();
    assert.equal(page.leavePage(), true);
  });

  it("stops warning once the attempt is stored", async () => {
    const page = loadAndy();
    page.run("markAndyWorkSavedOnceLoaded()");
    page.rewire();

    await page.run("gradeDocument()");
    assert.equal(page.leavePage(), false);
  });

  it("keeps warning when Pro refuses the attempt", async () => {
    const page = loadAndy({ completeOk: false });
    page.run("markAndyWorkSavedOnceLoaded()");
    page.rewire();

    await page.run("gradeDocument()");
    assert.equal(page.leavePage(), true);
  });

  it("never warns signed-out readers", () => {
    const page = loadAndy({ user: {} });
    page.run("markAndyWorkSavedOnceLoaded()");
    page.rewire();
    assert.equal(page.leavePage(), false);
  });
});
