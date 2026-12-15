// Tests scripts/bundle.mjs (the fingerprint) and scripts/build.mjs's copy for a pull request.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canonicalJson, hashBundle, makeBundle } from "../scripts/bundle.mjs";
import { build, forCopy } from "../scripts/build.mjs";

const bundle = { id: "a/b", version: "1.0.0", files: { "z.txt": "last\n", "a.txt": "first\n" } };

test("a bundle's fingerprint doesn't depend on key order or line endings", async () => {
  const reordered = { version: "1.0.0", files: { "a.txt": "first\r\n", "z.txt": "last\r\n" }, id: "a/b" };
  assert.equal(await hashBundle(bundle), await hashBundle(reordered));
  assert.match(await hashBundle(bundle), /^[0-9a-f]{64}$/);
  assert.notEqual(await hashBundle(bundle), await hashBundle({ ...bundle, version: "1.0.1" }));
});

test("the canonical form sorts keys at every level and leaves out undefined", () => {
  assert.equal(canonicalJson({ b: [{ d: 1, c: 2 }], a: undefined, e: "x" }), '{"b":[{"c":2,"d":1}],"e":"x"}');
  assert.deepEqual(Object.keys(makeBundle(bundle).files), ["a.txt", "z.txt"]);
});

test("the fingerprint of a recorded bundle stays the same", async () => {
  // Recorded from this algorithm, which is the hub's (useMyCloud's code-hash.js): a change here would change every
  // fingerprint the hub checks. The hub itself refuses an install whose fingerprint doesn't match.
  assert.equal(await hashBundle(bundle), "a0e25e8cedb02367900fc7a046c8a5674f6d3e912a6c4cbbdee9d9e7d23a340a");
});

test("a copy for a pull request has its own id and version, and talks to that PR's Author Tools", () => {
  const copy = { id: "thegove/availabooks-author-pr-7", version: "0.3.9", origin: "https://pr-7-availabooks-author.acct.workers.dev" };
  const manifest = JSON.parse(forCopy("code.json", '{"id":"thegove/availabooks-author","name":"Availabooks author","version":"0.3.0","description":"d","usemycloud":{"companions":[{"origin":"https://author.availabooks.org","purpose":"p"}]}}', copy));
  assert.equal(manifest.id, copy.id);
  assert.equal(manifest.version, "0.3.9");
  assert.match(manifest.name, /pr-7/);
  assert.equal(manifest.usemycloud.companions[0].origin, copy.origin);
  const withNetwork = JSON.parse(
    forCopy("code.json", '{"id":"thegove/availabooks-author","name":"A","version":"1","description":"d","permissions":{"network":["https://api.github.com","https://author.availabooks.org"]},"usemycloud":{"companions":[{"origin":"https://author.availabooks.org","purpose":"p"}]}}', copy),
  );
  assert.deepEqual(withNetwork.permissions.network, ["https://api.github.com", copy.origin], "create_book's bundle comes from the copy's Author Tools");
  const tools = forCopy("server/tools.js", 'export const AUTHOR_TOOLS = "https://author.availabooks.org/";\nexport const AUTHOR_TOOLS_ORIGIN = "https://author.availabooks.org";', copy);
  assert.ok(!tools.includes("author.availabooks.org"));
  assert.throws(() => forCopy("server/tools.js", "nothing to change", copy), /expected to find/);
  assert.throws(() => forCopy("code.json", '{"usemycloud":{"companions":[]}}', copy), /no companion/);
});

test("building a copy writes a bundle whose fingerprint is the one reported, with nothing of the real app's address", async () => {
  const dist = await mkdtemp(join(tmpdir(), "hub-copy-"));
  try {
    const copy = { id: "thegove/availabooks-author-pr-7", version: "0.3.9", origin: "https://pr-7-availabooks-author.acct.workers.dev" };
    const { bundleName, sha256 } = await build({ dist, copy });
    assert.equal(bundleName, "availabooks-author-pr-7-0.3.9.bundle.json");
    const written = JSON.parse(await readFile(join(dist, bundleName), "utf8"));
    assert.equal(written.format, "code-bundle/1");
    assert.equal(written.id, copy.id);
    assert.equal(await hashBundle(written), sha256);
    for (const [path, text] of Object.entries(written.files)) {
      if (path === "index.html" || path.endsWith("SKILL.md")) continue; // links in the app's page and the skill
      assert.ok(!text.includes("https://author.availabooks.org"), `${path} still names the real Author Tools`);
    }
    assert.match(written.files["server/tools.js"], /pr-7-availabooks-author\.acct\.workers\.dev/);
  } finally {
    await rm(dist, { recursive: true, force: true });
  }
});
