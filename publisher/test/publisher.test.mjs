import assert from "node:assert/strict";
import { test } from "node:test";
import { ADMIN_ORIGIN, adminHubs, handle } from "../src/index.js";

const SITE = "a".repeat(40);
const PUBLISHED = "b".repeat(40);
const ADMIN_HUB = "https://cloud-hub.thegove.workers.dev";
const ADMIN_TOKEN = "admin-token";
const catalog = { books: [{ slug: "fithian", repository: "availabooks/fithian" }] };

/** A stand-in for Workers KV: put with metadata, delete, list by prefix. */
function fakeKv() {
  const store = new Map();
  return {
    store,
    async put(key, value, { metadata } = {}) {
      store.set(key, { value, metadata });
    },
    async delete(key) {
      store.delete(key);
    },
    async list({ prefix = "" } = {}) {
      const keys = [...store].filter(([k]) => k.startsWith(prefix)).map(([name, { metadata }]) => ({ name, metadata }));
      return { keys, list_complete: true };
    },
  };
}

const makeEnv = (overrides = {}) => ({ GITHUB_TOKEN: "test-token", ADMIN_HUBS: ADMIN_HUB, APPROVALS: fakeKv(), ...overrides });

/** A fetch that answers the URLs the Worker uses, and records what it was asked. */
const SOURCE = "d".repeat(40);
const buildJson = (commit) => ({ content: btoa(JSON.stringify({ commit, builtAt: "2026-12-16T00:00:00Z" })) });

/**
 * A fetch that answers the URLs the Worker uses, and records what it was asked. builds: a build commit's source
 * commit (its build.json); onManuscript: the source commits the manuscript branch has.
 */
function fakeFetch({
  site = SITE,
  published = SITE,
  live = "old",
  dispatchStatus = 204,
  repos = ["alice/my-book"],
  meOrigin = ADMIN_ORIGIN,
  builds = { [SITE]: SOURCE, [PUBLISHED]: SOURCE },
  onManuscript = [SOURCE],
} = {}) {
  const calls = [];
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
  const ref = (sha) => (sha ? json({ object: { sha } }) : json({ message: "Not Found" }, 404));
  const impl = async (url, init = {}) => {
    calls.push({ url, init });
    if (url.endsWith("/site/catalog.json")) return json(catalog);
    if (url.includes("/git/ref/heads/site")) return ref(site);
    if (url.includes("/git/ref/heads/published")) return ref(published);
    const build = url.match(/\/contents\/build\.json\?ref=([0-9a-f]{40})$/);
    if (build) return builds[build[1]] === undefined ? json({ message: "Not Found" }, 404) : json(buildJson(builds[build[1]]));
    const compare = url.match(/\/compare\/([0-9a-f]{40})\.\.\.manuscript$/);
    if (compare) return json({ status: onManuscript.includes(compare[1]) ? "ahead" : "diverged" });
    if (url === "https://availabooks.org/deploy.json") return json({ books: { fithian: { published: live } } });
    if (url.endsWith("/dispatches")) return new Response(null, { status: dispatchStatus });
    if (url === `${ADMIN_HUB}/api/v1/me`) {
      const ok = init.headers?.Authorization === `Bearer ${ADMIN_TOKEN}` && init.headers?.Origin === ADMIN_ORIGIN;
      return ok ? json({ origin: meOrigin, scopes: ["data"] }) : json({ error: "token_revoked" }, 401);
    }
    const repo = url.match(/^https:\/\/api\.github\.com\/repos\/([^/]+\/[^/]+)$/);
    if (repo) {
      const found = repos.find((name) => name.toLowerCase() === repo[1].toLowerCase());
      return found ? json({ full_name: found }) : json({ message: "Not Found" }, 404);
    }
    throw new Error(`unexpected ${url}`);
  };
  impl.calls = calls;
  return impl;
}

const post = (body, origin = "https://author.availabooks.org") =>
  new Request("https://publish.availabooks.org/", { method: "POST", headers: { Origin: origin }, body: JSON.stringify(body) });

const dispatched = (fetchImpl) => fetchImpl.calls.some((call) => call.url.endsWith("/dispatches"));

/** A call to the admin API, signed in as the admin unless told otherwise. */
function admin(path, { method = "GET", json, hub = ADMIN_HUB, token = ADMIN_TOKEN } = {}) {
  const headers = {};
  if (hub) headers["X-Hub"] = hub;
  if (token) headers.Authorization = `Bearer ${token}`;
  return new Request(`${ADMIN_ORIGIN}${path}`, { method, headers, body: json ? JSON.stringify(json) : undefined });
}

// ----- Publishing a listed book --------------------------------------------------

test("publishing a listed book approves the saved build and starts a checked deploy", async () => {
  const env = makeEnv();
  const fetchImpl = fakeFetch();
  const response = await handle(post({ repository: "AvailaBooks/Fithian", commit: SITE }), env, fetchImpl);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { status: "deploying", slug: "fithian" });
  const saved = env.APPROVALS.store.get("book:availabooks/fithian");
  assert.equal(saved.metadata.commit, SITE);
  assert.equal(saved.metadata.repository, "availabooks/fithian");
  const dispatch = fetchImpl.calls.find((call) => call.url.endsWith("/dispatches"));
  assert.deepEqual(JSON.parse(dispatch.init.body), { ref: "main", inputs: { check: "true" } });
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), "https://author.availabooks.org");
});

test("without a commit it approves the published branch, as Author Tools before 16 Dec sent", async () => {
  const env = makeEnv();
  const response = await handle(post({ repository: "availabooks/fithian" }), env, fakeFetch({ published: PUBLISHED }));
  assert.equal((await response.json()).status, "deploying");
  assert.equal(env.APPROVALS.store.get("book:availabooks/fithian").metadata.commit, PUBLISHED);
});

test("only a build of the manuscript is approved, not one of a draft", async () => {
  for (const builds of [{ [SITE]: "e".repeat(40) }, { [SITE]: null }, {}]) {
    const env = makeEnv();
    const fetchImpl = fakeFetch({ builds });
    const response = await handle(post({ repository: "availabooks/fithian", commit: SITE }), env, fetchImpl);
    assert.equal(response.status, 409);
    assert.deepEqual(await response.json(), { status: "not-manuscript", slug: "fithian" });
    assert.equal(env.APPROVALS.store.size, 0);
    assert.equal(dispatched(fetchImpl), false);
  }
});

test("a book nobody authorized can't be published", async () => {
  const env = makeEnv();
  const response = await handle(post({ repository: "someone/else", commit: SITE }), env, fakeFetch());
  assert.equal(response.status, 404);
  assert.deepEqual(await response.json(), { status: "not-listed" });
  assert.equal(env.APPROVALS.store.size, 0);
});

test("only the published branch's build is approved: a staged one, which anyone can name, isn't", async () => {
  for (const [commit, published] of [[SITE, PUBLISHED], [SITE, null], ["c".repeat(40), PUBLISHED], [undefined, null]]) {
    const env = makeEnv();
    const fetchImpl = fakeFetch({ published });
    const response = await handle(post({ repository: "availabooks/fithian", commit }), env, fetchImpl);
    assert.equal(response.status, 409);
    assert.deepEqual(await response.json(), { status: "not-published", slug: "fithian" });
    assert.equal(env.APPROVALS.store.size, 0);
    assert.equal(dispatched(fetchImpl), false);
  }
});

test("a build that's already live is approved without another deploy", async () => {
  const env = makeEnv();
  const fetchImpl = fakeFetch({ live: SITE });
  const response = await handle(post({ repository: "availabooks/fithian", commit: SITE }), env, fetchImpl);
  assert.deepEqual(await response.json(), { status: "live", slug: "fithian" });
  assert.equal(dispatched(fetchImpl), false);
  assert.ok(env.APPROVALS.store.has("book:availabooks/fithian"));
});

test("when GitHub won't start the deploy, the approval stands for the scheduled check", async () => {
  const env = makeEnv();
  const response = await handle(post({ repository: "availabooks/fithian", commit: SITE }), env, fakeFetch({ dispatchStatus: 500 }));
  assert.equal(response.status, 200);
  assert.equal((await response.json()).status, "approved");
  assert.ok(env.APPROVALS.store.has("book:availabooks/fithian"));
});

test("without its approvals store the publisher approves nothing", async () => {
  const response = await handle(post({ repository: "availabooks/fithian", commit: SITE }), makeEnv({ APPROVALS: undefined }), fakeFetch());
  assert.equal(response.status, 503);
  assert.equal((await response.json()).status, "not-ready");
});

test("bad requests are refused before anything is looked up", async () => {
  for (const body of [{ repository: "nope", commit: SITE }, { repository: "availabooks/fithian", commit: "short" }]) {
    const fetchImpl = fakeFetch();
    const response = await handle(post(body), makeEnv(), fetchImpl);
    assert.equal(response.status, 400);
    assert.equal(fetchImpl.calls.length, 0);
  }
});

// ----- Admins --------------------------------------------------------------------

test("ADMIN_HUBS takes hub addresses, separated by commas or spaces", () => {
  assert.deepEqual(adminHubs({ ADMIN_HUBS: " https://cloud-hub.a.workers.dev/, https://cloud-hub.b.workers.dev  http://insecure.example nonsense" }), [
    "https://cloud-hub.a.workers.dev",
    "https://cloud-hub.b.workers.dev",
  ]);
  assert.deepEqual(adminHubs({}), []);
});

test("an admin authorizes a book, which lists it and lets its author publish", async () => {
  const env = makeEnv();
  const response = await handle(admin("/api/books", { method: "POST", json: { repository: "Alice/My-Book", slug: "my-book" } }), env, fakeFetch());
  assert.equal(response.status, 200);
  const { status, book } = await response.json();
  assert.equal(status, "authorized");
  assert.equal(book.repository, "alice/my-book", "GitHub's spelling of the name");
  assert.equal(book.slug, "my-book");
  assert.equal(book.by, ADMIN_HUB);

  // It's listed for everyone, and for the deploy.
  const catalogReply = await handle(new Request("https://publish.availabooks.org/catalog"), env, fakeFetch());
  assert.deepEqual((await catalogReply.json()).books, [
    { slug: "fithian", repository: "availabooks/fithian" },
    { slug: "my-book", repository: "alice/my-book" },
  ]);
  const approved = await (await handle(new Request("https://publish.availabooks.org/approved"), env, fakeFetch())).json();
  assert.deepEqual(approved.listed, [{ slug: "my-book", repository: "alice/my-book" }]);

  // Its author can publish it now.
  const published = await handle(post({ repository: "alice/my-book", commit: SITE }), env, fakeFetch());
  assert.deepEqual(await published.json(), { status: "deploying", slug: "my-book" });
});

test("the admin's list shows each book, who authorized it and what's live", async () => {
  const env = makeEnv();
  await handle(admin("/api/books", { method: "POST", json: { repository: "alice/my-book", slug: "my-book" } }), env, fakeFetch());
  await handle(post({ repository: "availabooks/fithian", commit: SITE }), env, fakeFetch());
  const response = await handle(admin("/api/books"), env, fakeFetch());
  assert.equal(response.status, 200);
  const { admin: who, books } = await response.json();
  assert.equal(who, ADMIN_HUB);
  assert.deepEqual(
    books.map((b) => [b.slug, b.source, b.approved?.commit || null, b.live]),
    [
      ["fithian", "catalog", SITE, "old"],
      ["my-book", "admin", null, null],
    ],
  );
});

test("only an admin's hub, accepting the token for admin.availabooks.org, gets in", async () => {
  const env = makeEnv();
  const cases = [
    [{ token: null }, 401, "sign-in"],
    [{ hub: "https://cloud-hub.someone.workers.dev" }, 403, "not-admin"],
    [{ token: "stolen-or-stale" }, 401, "not-connected"],
  ];
  for (const [who, status, answer] of cases) {
    const fetchImpl = fakeFetch();
    const response = await handle(admin("/api/books", { method: "POST", json: { repository: "alice/my-book", slug: "my-book" }, ...who }), env, fetchImpl);
    assert.equal(response.status, status, answer);
    assert.equal((await response.json()).status, answer);
    if (answer === "not-admin") assert.equal(fetchImpl.calls.length, 0, "a hub that isn't an admin's isn't even asked");
  }
  // A token the hub gave another site doesn't count either.
  const other = await handle(admin("/api/books"), env, fakeFetch({ meOrigin: "https://elsewhere.example" }));
  assert.equal(other.status, 401);
  assert.equal(env.APPROVALS.store.size, 0);
});

test("the hub is asked about the token as admin.availabooks.org's", async () => {
  const fetchImpl = fakeFetch();
  await handle(admin("/api/books"), makeEnv(), fetchImpl);
  const me = fetchImpl.calls.find((call) => call.url.endsWith("/api/v1/me"));
  assert.equal(me.init.headers.Origin, ADMIN_ORIGIN);
  assert.equal(me.init.headers.Authorization, `Bearer ${ADMIN_TOKEN}`);
});

test("authorizing refuses bad names, taken addresses, listed books and missing repositories", async () => {
  const env = makeEnv();
  const cases = [
    [{ repository: "nope", slug: "x" }, 400, "bad-repository"],
    [{ repository: "alice/my-book", slug: "Not A Slug" }, 400, "bad-slug"],
    [{ repository: "alice/my-book", slug: "dev" }, 400, "bad-slug"],
    [{ repository: "availabooks/Fithian", slug: "fithian-2" }, 409, "already-listed"],
    [{ repository: "alice/my-book", slug: "fithian" }, 409, "slug-taken"],
    [{ repository: "alice/nothing-here", slug: "nothing" }, 404, "no-repository"],
  ];
  for (const [json, status, answer] of cases) {
    const response = await handle(admin("/api/books", { method: "POST", json }), env, fakeFetch());
    assert.equal(response.status, status, answer);
    assert.equal((await response.json()).status, answer);
  }
  assert.equal(env.APPROVALS.store.size, 0);
});

test("taking a book off removes its listing and approval and starts a deploy", async () => {
  const env = makeEnv();
  await handle(admin("/api/books", { method: "POST", json: { repository: "alice/my-book", slug: "my-book" } }), env, fakeFetch());
  await handle(post({ repository: "alice/my-book", commit: SITE }), env, fakeFetch());
  assert.equal(env.APPROVALS.store.size, 2);
  const fetchImpl = fakeFetch();
  const response = await handle(admin("/api/books", { method: "DELETE", json: { repository: "alice/my-book" } }), env, fetchImpl);
  assert.equal((await response.json()).status, "deploying");
  assert.equal(env.APPROVALS.store.size, 0);
  assert.ok(dispatched(fetchImpl));
  const after = await handle(post({ repository: "alice/my-book", commit: SITE }), env, fakeFetch());
  assert.equal(after.status, 404);
});

test("a book in catalog.json can't be taken off from the admin page", async () => {
  const response = await handle(admin("/api/books", { method: "DELETE", json: { repository: "availabooks/fithian" } }), makeEnv(), fakeFetch());
  assert.equal(response.status, 409);
  assert.equal((await response.json()).status, "in-catalog");
});

test("an admin can start a deploy", async () => {
  const fetchImpl = fakeFetch();
  const response = await handle(admin("/api/deploy", { method: "POST" }), makeEnv(), fetchImpl);
  assert.deepEqual(await response.json(), { status: "deploying" });
  assert.ok(dispatched(fetchImpl));
});

test("admin.availabooks.org serves the admin page; publish.availabooks.org doesn't", async () => {
  const served = [];
  const env = makeEnv({ ASSETS: { fetch: async (request) => (served.push(new URL(request.url).pathname), new Response("page")) } });
  assert.equal(await (await handle(new Request(`${ADMIN_ORIGIN}/`), env, fakeFetch())).text(), "page");
  assert.deepEqual(served, ["/"]);
  const publishHost = await handle(new Request("https://publish.availabooks.org/index.html"), env, fakeFetch());
  assert.equal(publishHost.status, 404);
  assert.deepEqual(served, ["/"]);
});

// ----- Public reads ----------------------------------------------------------------

test("GET /approved lists every approval and the admins' books, for the deploy", async () => {
  const env = makeEnv();
  await handle(post({ repository: "availabooks/fithian", commit: SITE }), env, fakeFetch());
  const response = await handle(new Request("https://publish.availabooks.org/approved"), env, fakeFetch());
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), "*");
  const body = await response.json();
  assert.equal(body.books["availabooks/fithian"].commit, SITE);
  assert.deepEqual(body.listed, []);
});

test("other paths and methods are refused", async () => {
  const env = makeEnv();
  assert.equal((await handle(new Request("https://publish.availabooks.org/"), env, fakeFetch())).status, 405);
  assert.equal((await handle(new Request("https://publish.availabooks.org/elsewhere"), env, fakeFetch())).status, 404);
  assert.equal((await handle(new Request("https://publish.availabooks.org/approved", { method: "POST" }), env, fakeFetch())).status, 405);
  assert.equal((await handle(new Request("https://publish.availabooks.org/", { method: "OPTIONS" }), env, fakeFetch())).status, 204);
  assert.equal((await handle(admin("/api/books", { method: "PUT" }), env, fakeFetch())).status, 405);
});
