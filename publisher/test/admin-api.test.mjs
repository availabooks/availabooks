import assert from "node:assert/strict";
import { test } from "node:test";
import { AdminError, createAdminApi, messageFor, slugFor, tokenOf } from "../admin/admin-api.js";

const cloud = { connected: true, hub: "https://cloud-hub.thegove.workers.dev", _session: { token: "t0k" } };

test("each call carries the admin's hub and token", async () => {
  const calls = [];
  const api = createAdminApi({
    cloud,
    fetchImpl: async (url, init) => (calls.push({ url, init }), new Response(JSON.stringify({ books: [] }))),
  });
  assert.deepEqual(await api.books(), { books: [] });
  await api.authorize("alice/my-book", "my-book");
  assert.equal(calls[0].url, "/api/books");
  assert.equal(calls[0].init.headers.Authorization, "Bearer t0k");
  assert.equal(calls[0].init.headers["X-Hub"], cloud.hub);
  assert.equal(calls[1].init.method, "POST");
  assert.deepEqual(JSON.parse(calls[1].init.body), { repository: "alice/my-book", slug: "my-book" });
});

test("a refusal comes back as an AdminError with words for the page", async () => {
  const api = createAdminApi({ cloud, fetchImpl: async () => new Response(JSON.stringify({ status: "not-admin" }), { status: 403 }) });
  await assert.rejects(api.books(), (err) => err instanceof AdminError && err.status === "not-admin");
  assert.match(messageFor(new AdminError("slug-taken")), /Another book/);
  assert.equal(messageFor(new Error("boom")), "boom");
});

test("without a connection nothing is sent", async () => {
  let called = false;
  const api = createAdminApi({ cloud: { connected: false, hub: null, _session: null }, fetchImpl: async () => ((called = true), new Response("{}")) });
  await assert.rejects(api.books(), (err) => err.status === "sign-in");
  assert.equal(called, false);
  assert.equal(tokenOf(null), null);
});

test("a repository's address on availabooks.org comes from its name", () => {
  assert.equal(slugFor("alice/My_Great Book"), "my-great-book");
  assert.equal(slugFor("alice/--x--"), "x");
  assert.equal(slugFor(""), "");
});
