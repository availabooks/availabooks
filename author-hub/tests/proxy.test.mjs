// Tests server/proxy.js: Author Tools' GitHub calls, made with the owner's token.
//   node --test tests/

import test from "node:test";
import assert from "node:assert/strict";
import { proxyGitHub } from "../server/proxy.js";

const ask = (call) => new Request("https://hub/api/github", { method: "POST", body: JSON.stringify(call) });

test("sends the call to api.github.com with the token, and returns the answer in base64", async () => {
  let seen;
  const fetchImpl = async (url, init) => {
    seen = { url, init };
    return new Response('{"login":"gove"}', { status: 200, headers: { "Content-Type": "application/json" } });
  };
  const res = await proxyGitHub(
    ask({ method: "get", url: "https://api.github.com/user", headers: { Accept: "application/vnd.github+json", Authorization: "Bearer evil", Cookie: "x" } }),
    { GITHUB_TOKEN: "ghp_secret" },
    fetchImpl,
  );
  const out = await res.json();
  assert.equal(seen.url, "https://api.github.com/user");
  assert.equal(seen.init.headers.Authorization, "Bearer ghp_secret");
  assert.equal(seen.init.headers.Cookie, undefined);
  assert.equal(out.status, 200);
  assert.equal(atob(out.body), '{"login":"gove"}');
  assert.ok(!JSON.stringify(out).includes("ghp_secret"));
});

test("passes errors and request bodies through", async () => {
  let body;
  const fetchImpl = async (url, init) => {
    body = init.body;
    return new Response('{"message":"Not Found"}', { status: 404 });
  };
  const out = await (await proxyGitHub(ask({ method: "POST", url: "https://api.github.com/repos/a/b/git/blobs", body: '{"x":1}' }), { GITHUB_TOKEN: "t" }, fetchImpl)).json();
  assert.equal(body, '{"x":1}');
  assert.equal(out.status, 404);
});

test("refuses other hosts, lookalikes and odd methods", async () => {
  const never = async () => assert.fail("must not be called");
  for (const call of [
    { url: "https://evil.example/user" },
    { url: "https://api.github.com.evil.example/user" },
    { url: "http://api.github.com/user" },
    { url: "https://api.github.com@evil.example/user" },
    { method: "TRACE", url: "https://api.github.com/user" },
    {},
  ]) {
    const res = await proxyGitHub(ask(call), { GITHUB_TOKEN: "t" }, never);
    assert.equal(res.status, 400, JSON.stringify(call));
  }
});

test("says so when no token is set", async () => {
  const res = await proxyGitHub(ask({ url: "https://api.github.com/user" }), {}, async () => assert.fail("no"));
  assert.equal(res.status, 409);
});
