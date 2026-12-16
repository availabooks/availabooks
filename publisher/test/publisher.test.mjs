import assert from "node:assert/strict";
import { test } from "node:test";
import { handle } from "../src/index.js";
import { checkCode, dayOf, issueCode, normalizeCode } from "../src/codes.js";

const SECRET = "test-secret";
const SITE = "a".repeat(40);
const PUBLISHED = "b".repeat(40);
const catalog = { books: [{ slug: "fithian", repository: "availabooks/fithian" }] };

/** A stand-in for Workers KV: put with metadata, list by prefix. */
function fakeKv() {
  const store = new Map();
  return {
    store,
    async put(key, value, { metadata } = {}) {
      store.set(key, { value, metadata });
    },
    async list({ prefix = "" } = {}) {
      const keys = [...store].filter(([k]) => k.startsWith(prefix)).map(([name, { metadata }]) => ({ name, metadata }));
      return { keys, list_complete: true };
    },
  };
}

const makeEnv = (overrides = {}) => ({ GITHUB_TOKEN: "test-token", PUBLISH_CODE_SECRET: SECRET, APPROVALS: fakeKv(), ...overrides });

/** A fetch that answers the URLs the Worker uses, and records what it was asked. */
function fakeFetch({ site = SITE, published = PUBLISHED, live = "old", dispatchStatus = 204 } = {}) {
  const calls = [];
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
  const ref = (sha) => (sha ? json({ object: { sha } }) : json({ message: "Not Found" }, 404));
  const impl = async (url, init = {}) => {
    calls.push({ url, init });
    if (url.endsWith("/site/catalog.json")) return json(catalog);
    if (url.includes("/git/ref/heads/site")) return ref(site);
    if (url.includes("/git/ref/heads/published")) return ref(published);
    if (url === "https://availabooks.org/deploy.json") return json({ books: { fithian: { published: live } } });
    if (url.endsWith("/dispatches")) return new Response(null, { status: dispatchStatus });
    throw new Error(`unexpected ${url}`);
  };
  impl.calls = calls;
  return impl;
}

const today = dayOf(Date.now());
const goodCode = () => issueCode(SECRET, "availabooks/fithian", today + 5);

const post = (body, origin = "https://author.availabooks.org") =>
  new Request("https://publish.availabooks.org/", { method: "POST", headers: { Origin: origin }, body: JSON.stringify(body) });

const dispatched = (fetchImpl) => fetchImpl.calls.some((call) => call.url.endsWith("/dispatches"));

// ----- Codes ------------------------------------------------------------------

test("a code works for its own book until the end of its last day, and for no other book", async () => {
  const code = await issueCode(SECRET, "availabooks/Fithian", today);
  assert.match(code, /^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){3}$/);
  const ok = await checkCode(SECRET, "AvailaBooks/fithian", code);
  assert.equal(ok.ok, true);
  assert.ok(Date.parse(ok.expires) > Date.now());
  assert.deepEqual(await checkCode(SECRET, "availabooks/other", code), { ok: false, reason: "wrong" });
  assert.deepEqual(await checkCode("another-secret", "availabooks/fithian", code), { ok: false, reason: "wrong" });
  assert.deepEqual(await checkCode(SECRET, "availabooks/fithian", code, Date.now() + 2 * 86_400_000), { ok: false, reason: "expired" });
});

test("typing a code is forgiving, but a changed character is wrong", async () => {
  const code = await issueCode(SECRET, "availabooks/fithian", today + 1);
  const sloppy = ` ${code.toLowerCase().replace(/-/g, " ")} `;
  assert.equal((await checkCode(SECRET, "availabooks/fithian", sloppy)).ok, true);
  assert.equal(normalizeCode("o1il-0000-0000-0000"), "0111000000000000");
  const last = code.at(-1) === "0" ? "1" : "0";
  assert.deepEqual(await checkCode(SECRET, "availabooks/fithian", code.slice(0, -1) + last), { ok: false, reason: "wrong" });
  assert.deepEqual(await checkCode(SECRET, "availabooks/fithian", "not a code"), { ok: false, reason: "wrong" });
  assert.deepEqual(await checkCode(SECRET, "availabooks/fithian", "  "), { ok: false, reason: "missing" });
});

// ----- Approving a build --------------------------------------------------------

test("a good code approves the staged build and starts a checked deploy", async () => {
  const env = makeEnv();
  const fetchImpl = fakeFetch();
  const response = await handle(post({ repository: "availabooks/Fithian", commit: SITE, code: await goodCode() }), env, fetchImpl);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.status, "deploying");
  assert.equal(body.slug, "fithian");
  assert.ok(body.expires);
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), "https://author.availabooks.org");
  const dispatch = fetchImpl.calls.find((call) => call.url.endsWith("/dispatches"));
  assert.match(dispatch.url, /repos\/availabooks\/availabooks\/actions\/workflows\/deploy-site\.yml\/dispatches$/);
  assert.deepEqual(JSON.parse(dispatch.init.body), { ref: "main", inputs: { check: "true" } });
  assert.equal(dispatch.init.headers.Authorization, "Bearer test-token");
  const saved = env.APPROVALS.store.get("book:availabooks/fithian");
  assert.equal(saved.metadata.commit, SITE);
  assert.equal(saved.metadata.repository, "availabooks/fithian");
});

test("the published branch's build can be approved too, and one already live starts nothing", async () => {
  const fetchImpl = fakeFetch({ live: PUBLISHED });
  const response = await handle(post({ repository: "availabooks/fithian", commit: PUBLISHED, code: await goodCode() }), makeEnv(), fetchImpl);
  assert.equal((await response.json()).status, "live");
  assert.ok(!dispatched(fetchImpl));
});

test("no code, a wrong code or an expired one approves nothing", async () => {
  const expired = await issueCode(SECRET, "availabooks/fithian", today - 1);
  const otherBook = await issueCode(SECRET, "availabooks/other", today + 5);
  for (const [code, status] of [
    [undefined, "code-missing"],
    [otherBook, "code-wrong"],
    ["0000-0000-0000-0000", "code-wrong"],
    [expired, "code-expired"],
  ]) {
    const env = makeEnv();
    const fetchImpl = fakeFetch();
    const response = await handle(post({ repository: "availabooks/fithian", commit: SITE, code }), env, fetchImpl);
    assert.equal(response.status, 403, String(code));
    assert.equal((await response.json()).status, status);
    assert.equal(env.APPROVALS.store.size, 0);
    assert.ok(!dispatched(fetchImpl));
  }
});

test("a commit the book's site and published branches don't hold is refused", async () => {
  const env = makeEnv();
  const fetchImpl = fakeFetch();
  const response = await handle(post({ repository: "availabooks/fithian", commit: "c".repeat(40), code: await goodCode() }), env, fetchImpl);
  assert.equal(response.status, 409);
  assert.equal((await response.json()).status, "not-staged");
  assert.equal(env.APPROVALS.store.size, 0);
  assert.equal((await handle(post({ repository: "availabooks/fithian", commit: "main", code: await goodCode() }), env, fetchImpl)).status, 400);
});

test("unlisted and malformed requests approve nothing", async () => {
  for (const [body, status] of [
    [{ repository: "someone/else", commit: SITE, code: "x" }, 404],
    [{ repository: "../../etc" }, 400],
    [{}, 400],
  ]) {
    const env = makeEnv();
    const fetchImpl = fakeFetch();
    const response = await handle(post(body), env, fetchImpl);
    assert.equal(response.status, status, JSON.stringify(body));
    assert.equal(env.APPROVALS.store.size, 0);
    assert.ok(!dispatched(fetchImpl));
  }
});

test("without the secret nothing can be approved", async () => {
  const response = await handle(post({ repository: "availabooks/fithian", commit: SITE, code: await goodCode() }), makeEnv({ PUBLISH_CODE_SECRET: undefined }), fakeFetch());
  assert.equal(response.status, 503);
  assert.equal((await response.json()).status, "codes-off");
});

test("a dispatch GitHub refuses still leaves the build approved, for the scheduled check", async () => {
  const env = makeEnv();
  const response = await handle(post({ repository: "availabooks/fithian", commit: SITE, code: await goodCode() }), env, fakeFetch({ dispatchStatus: 403 }));
  assert.equal((await response.json()).status, "approved");
  assert.equal(env.APPROVALS.store.size, 1);
});

// ----- Reading approvals ----------------------------------------------------------

test("GET /approved lists every approved build, readable from anywhere", async () => {
  const env = makeEnv();
  await handle(post({ repository: "availabooks/fithian", commit: SITE, code: await goodCode() }), env, fakeFetch());
  const response = await handle(new Request("https://publish.availabooks.org/approved"), env, fakeFetch());
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), "*");
  const { books } = await response.json();
  assert.equal(books["availabooks/fithian"].commit, SITE);
});

test("only the documented methods and paths are answered", async () => {
  const env = makeEnv();
  const preflight = await handle(new Request("https://publish.availabooks.org/", { method: "OPTIONS", headers: { Origin: "http://localhost:8080" } }), env, fakeFetch());
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get("Access-Control-Allow-Origin"), "http://localhost:8080");
  assert.equal((await handle(new Request("https://publish.availabooks.org/"), env, fakeFetch())).status, 405);
  assert.equal((await handle(new Request("https://publish.availabooks.org/approved", { method: "POST" }), env, fakeFetch())).status, 405);
  assert.equal((await handle(new Request("https://publish.availabooks.org/other"), env, fakeFetch())).status, 404);
});
