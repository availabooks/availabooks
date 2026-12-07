import assert from "node:assert/strict";
import { test } from "node:test";
import { handle } from "../src/index.js";

const env = { GITHUB_TOKEN: "test-token" };
const catalog = { books: [{ slug: "fithian", repository: "availabooks/fithian" }] };

/** A fetch that answers the four URLs the Worker uses, and records what it was asked. */
function fakeFetch({ published = "new", live = "old", dispatchStatus = 204 } = {}) {
  const calls = [];
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
  const impl = async (url, init = {}) => {
    calls.push({ url, init });
    if (url.endsWith("/site/catalog.json")) return json(catalog);
    if (url.includes("/git/ref/heads/published")) return published ? json({ object: { sha: published } }) : json({ message: "Not Found" }, 404);
    if (url === "https://availabooks.org/deploy.json") return json({ books: { fithian: { published: live } } });
    if (url.endsWith("/dispatches")) return new Response(null, { status: dispatchStatus });
    throw new Error(`unexpected ${url}`);
  };
  impl.calls = calls;
  return impl;
}

const post = (body, origin = "https://author.availabooks.org") =>
  new Request("https://publish.availabooks.org/", { method: "POST", headers: { Origin: origin }, body: JSON.stringify(body) });

test("a listed book whose published commit isn't live starts a checked deploy", async () => {
  const fetchImpl = fakeFetch();
  const response = await handle(post({ repository: "availabooks/Fithian" }), env, fetchImpl);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { status: "deploying", slug: "fithian" });
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), "https://author.availabooks.org");
  const dispatch = fetchImpl.calls.find((call) => call.url.endsWith("/dispatches"));
  assert.match(dispatch.url, /repos\/availabooks\/availabooks\/actions\/workflows\/deploy-site\.yml\/dispatches$/);
  assert.deepEqual(JSON.parse(dispatch.init.body), { ref: "main", inputs: { check: "true" } });
  assert.equal(dispatch.init.headers.Authorization, "Bearer test-token");
});

test("a build that's already live starts nothing", async () => {
  const fetchImpl = fakeFetch({ published: "same", live: "same" });
  const response = await handle(post({ repository: "availabooks/fithian" }), env, fetchImpl);
  assert.deepEqual(await response.json(), { status: "live", slug: "fithian" });
  assert.ok(!fetchImpl.calls.some((call) => call.url.endsWith("/dispatches")));
});

test("unlisted, unpublished and malformed requests start nothing", async () => {
  for (const [body, status, fetchImpl] of [
    [{ repository: "someone/else" }, 404, fakeFetch()],
    [{ repository: "availabooks/fithian" }, 409, fakeFetch({ published: null })],
    [{ repository: "../../etc" }, 400, fakeFetch()],
    [{}, 400, fakeFetch()],
  ]) {
    const response = await handle(post(body), env, fetchImpl);
    assert.equal(response.status, status, JSON.stringify(body));
    assert.ok(!fetchImpl.calls.some((call) => call.url.endsWith("/dispatches")));
  }
});

test("only POST and the CORS preflight are answered", async () => {
  const preflight = await handle(new Request("https://publish.availabooks.org/", { method: "OPTIONS", headers: { Origin: "http://localhost:8080" } }), env, fakeFetch());
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get("Access-Control-Allow-Origin"), "http://localhost:8080");
  assert.equal((await handle(new Request("https://publish.availabooks.org/"), env, fakeFetch())).status, 405);
});

test("a dispatch GitHub refuses is an error, so the caller hears it failed", async () => {
  await assert.rejects(handle(post({ repository: "availabooks/fithian" }), env, fakeFetch({ dispatchStatus: 403 })), /HTTP 403/);
});
