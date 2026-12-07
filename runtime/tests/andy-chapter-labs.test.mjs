import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { loadSystemFiles } from "./harness.mjs";

describe("andy.js chapter circuit labs", () => {
  it("does not wipe the chapter or require loadCss when assessment data is missing", () => {
    const page = loadSystemFiles(["andy.js"], {
      globals: {
        globals: { assessment: {} },
      },
    });
    assert.equal(page.body.childNodes.length, 0);
    assert.equal(page.body.querySelector("p.andy-assessment-status"), null);
  });

  it("treats globals.assessment.data as an assignment page", () => {
    const page = loadSystemFiles(["andy.js"], {
      stripCalls: { "andy.js": ["andyassessmentTypeInit()"] },
      globals: {
        loadCss: () => {},
        globals: { assessment: { data: { lab: "title: x" } } },
      },
    });
    assert.equal(page.run("isAndyAssessmentPage()"), true);
  });

  it("loads the Andy library when a chapter contains a circuit-lab block", async () => {
    const page = loadSystemFiles(["andy.js"], {
      stripCalls: { "andy.js": ["andyassessmentTypeInit()"] },
      globals: {
        globals: { assessment: {} },
      },
    });
    page.context.__labPre = { tagName: "PRE" };
    page.run(`
      const orig = document.querySelector;
      document.querySelector = function (sel) {
        if (String(sel).includes("circuit-lab")) return __labPre;
        return orig.call(this, sel);
      };
      loadAndyLibrary = async function () { globalThis.__andyLibLoaded = true; };
    `);
    await page.run("bootInlineCircuitLabs()");
    assert.equal(page.context.__andyLibLoaded, true);
  });

  it("does not load the Andy library on chapter pages without a lab", async () => {
    const page = loadSystemFiles(["andy.js"], {
      stripCalls: { "andy.js": ["andyassessmentTypeInit()"] },
      globals: {
        globals: { assessment: {} },
      },
    });
    page.run(`
      loadAndyLibrary = async function () { globalThis.__andyLibLoaded = true; };
    `);
    await page.run("bootInlineCircuitLabs()");
    assert.equal(page.context.__andyLibLoaded, undefined);
  });
});
