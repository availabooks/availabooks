import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

// tools/author/shared/components.json tells AI authors (the authoring
// connector, `availabooks components`) which components a chapter can use.
// These checks keep it in step with the files it describes, so a new file in
// dev/ can't ship without someone deciding whether authors should see it.

const systemFiles = fileURLToPath(new URL("../../system-files/", import.meta.url));
const { components } = JSON.parse(fs.readFileSync(new URL("../../author/shared/components.json", import.meta.url), "utf8"));
const guide = fs.readFileSync(path.join(systemFiles, "authoring-chapters.md"), "utf8");
const STATUSES = ["public", "automatic", "internal", "deprecated"];

describe("components.json", () => {
  it("lists every file in dev/ exactly once (source maps aside)", () => {
    const files = fs.readdirSync(path.join(systemFiles, "dev")).filter((name) => !name.endsWith(".map")).map((name) => `dev/${name}`).sort();
    const listed = components.map((component) => component.file).sort();
    assert.deepEqual(listed, files);
  });

  it("has unique ids and a known status, title and summary for each", () => {
    assert.equal(new Set(components.map((component) => component.id)).size, components.length);
    for (const component of components) {
      assert.ok(STATUSES.includes(component.status), `${component.id}: status ${component.status}`);
      assert.ok(component.title && component.summary, `${component.id}: title and summary`);
    }
  });

  it("tells authors how to use each public component, with an example", () => {
    for (const component of components.filter((entry) => entry.status === "public")) {
      assert.ok("import" in component, `${component.id}: import (null when the build adds it)`);
      assert.ok(component.usage && component.example, `${component.id}: usage and example`);
      if (component.import) {
        assert.ok(fs.existsSync(path.join(systemFiles, "dev", `${component.import}.js`)), `${component.id}: dev/${component.import}.js`);
      }
    }
  });

  it("points only at guide sections and components that exist", () => {
    const headings = new Set([...guide.matchAll(/^## (.+)$/gm)].map((match) => match[1].trim()));
    for (const component of components) {
      if (component.guide) assert.ok(headings.has(component.guide), `${component.id}: no "## ${component.guide}" in authoring-chapters.md`);
      if (component.replacedBy) assert.ok(components.some((entry) => entry.id === component.replacedBy), `${component.id}: replacedBy`);
    }
  });
});
