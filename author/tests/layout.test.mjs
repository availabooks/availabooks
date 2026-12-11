import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { splitFile } from "../scripts/layout.mjs";

test("splitFile stores a file in parts that join back to it, with a manifest", () => {
  const dir = mkdtempSync(join(tmpdir(), "layout-"));
  const bytes = Buffer.from(Array.from({ length: 25 }, (_, i) => i));
  writeFileSync(join(dir, "pandoc.wasm"), bytes);
  splitFile(join(dir, "pandoc.wasm"), 10);
  const manifest = JSON.parse(readFileSync(join(dir, "pandoc.wasm.parts.json"), "utf8"));
  assert.deepEqual(manifest, {
    size: 25,
    parts: [
      { name: "pandoc.wasm.0", size: 10 },
      { name: "pandoc.wasm.1", size: 10 },
      { name: "pandoc.wasm.2", size: 5 },
    ],
  });
  assert.ok(!readdirSync(dir).includes("pandoc.wasm"));
  assert.deepEqual(Buffer.concat(manifest.parts.map((part) => readFileSync(join(dir, part.name)))), bytes);
});
