// Tests preview-host/public/origins.js: which preview site each Author Tools uses, and back.
//   node --test tests/

import test from "node:test";
import assert from "node:assert/strict";
import { appOriginFor, previewOriginFor } from "../preview-host/public/origins.js";

const at = (address) => {
  const url = new URL(address);
  return { protocol: url.protocol, hostname: url.hostname, port: url.port };
};

test("author.availabooks.org previews on preview.availabooks.org, and only it sends books there", () => {
  assert.equal(previewOriginFor(at("https://author.availabooks.org/#/books")), "https://preview.availabooks.org");
  assert.equal(appOriginFor(at("https://preview.availabooks.org/")), "https://author.availabooks.org");
});

test("a PR's Author Tools pairs with the same PR's preview site", () => {
  assert.equal(
    previewOriginFor(at("https://pr-19-availabooks-author.availabooks.workers.dev/")),
    "https://pr-19-availabooks-previews.availabooks.workers.dev",
  );
  assert.equal(
    appOriginFor(at("https://pr-19-availabooks-previews.availabooks.workers.dev/")),
    "https://pr-19-availabooks-author.availabooks.workers.dev",
  );
});

test("locally the preview site is the next port", () => {
  assert.equal(previewOriginFor(at("http://localhost:8080/")), "http://localhost:8081");
  assert.equal(appOriginFor(at("http://localhost:8081/")), "http://localhost:8080");
});

test("a preview site takes books from no one else", () => {
  assert.equal(appOriginFor(at("https://evil.example/")), null);
  assert.equal(appOriginFor(at("https://pr-19-availabooks-author.availabooks.workers.dev/")), null);
  assert.equal(appOriginFor(at("http://preview.availabooks.org/")), null);
});
