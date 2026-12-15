// Tests js/vault.js against a stand-in for the UseMyCloud SDK.
//   node --test tests/

import test from "node:test";
import assert from "node:assert/strict";
import { createVault, vaultMessage } from "../js/vault.js";
import { CloudError } from "../js/vendor/usemycloud.js";

const APP = "thegove/availabooks-author";

function fakeCloud({ connected = true, answer = null, fail = null } = {}) {
  const data = new Map();
  const calls = [];
  const requests = [];
  const cloud = new EventTarget();
  Object.assign(cloud, {
    connected,
    lastHub: "https://cloud-hub.alice.workers.dev",
    connect: async (hub) => {
      calls.push(["connect", hub]);
      cloud.connected = true;
    },
    disconnect: async () => {
      calls.push(["disconnect"]);
      cloud.connected = false;
    },
    request: async (path) => {
      requests.push(path);
      if (fail) throw fail;
      return answer;
    },
  });
  return { cloud, data, calls, requests };
}

test("status says whether the authoring app in the cloud has a token", async () => {
  const { cloud, requests } = fakeCloud({ answer: { tokenSet: true } });
  assert.equal(await createVault(APP, cloud).githubStatus(), "ok");
  assert.match(requests[0], /thegove%2Favailabooks-author\/github\/status$/);
  for (const answer of [{ tokenSet: false }, {}, null]) {
    assert.equal(await createVault(APP, fakeCloud({ answer }).cloud).githubStatus(), "not_set");
  }
});

test("a PR preview talks to that PR's copy of the app", async () => {
  const { cloud, requests } = fakeCloud({ answer: { tokenSet: true } });
  await createVault("thegove/availabooks-author-pr-30", cloud).githubStatus();
  assert.match(requests[0], /availabooks-author-pr-30\/github\/status$/);
});

test("an app that isn't installed answers no_app; other failures reject plainly", async () => {
  const missing = fakeCloud({ fail: new CloudError("not_found", "nope", 404) });
  assert.equal(await createVault(APP, missing.cloud).githubStatus(), "no_app");
  const down = fakeCloud({ fail: new CloudError("network", "x") });
  await assert.rejects(createVault(APP, down.cloud).githubStatus(), (err) => {
    assert.match(vaultMessage(err), /Couldn't reach your cloud/);
    return true;
  });
});

test("githubFetch sends the call to the app, with no token, and rebuilds GitHub's answer", async () => {
  const sent = [];
  const { cloud } = fakeCloud();
  cloud.request = async (path, options) => {
    sent.push([path, options]);
    return { status: 201, contentType: "application/json", body: btoa('{"sha":"abc"}') };
  };
  const res = await createVault(APP, cloud).githubFetch("https://api.github.com/repos/a/b/git/blobs", {
    method: "POST",
    headers: { Accept: "application/vnd.github+json", Authorization: "Bearer nope", "Content-Type": "application/json" },
    body: '{"content":"x"}',
    cache: "no-store",
  });
  assert.equal(res.status, 201);
  assert.deepEqual(await res.json(), { sha: "abc" });
  const [path, options] = sent[0];
  assert.match(path, /\/github$/);
  assert.equal(options.method, "POST");
  assert.deepEqual(Object.keys(options.json.headers).sort(), ["Accept", "Content-Type"]);
  assert.equal(options.json.body, '{"content":"x"}');
});

test("githubFetch gives an empty body for 204 and 404 answers", async () => {
  const { cloud } = fakeCloud();
  cloud.request = async () => ({ status: 204, contentType: "", body: "" });
  const res = await createVault(APP, cloud).githubFetch("https://api.github.com/x", { method: "DELETE" });
  assert.equal(res.status, 204);
  assert.equal(await res.text(), "");
});

test("the vault has no way to read, save or forget a token", () => {
  const vault = createVault(APP, fakeCloud().cloud);
  for (const name of ["githubToken", "loadToken", "saveToken", "forgetToken"]) assert.equal(vault[name], undefined);
});

test("connect, disconnect and connected pass through to the SDK", async () => {
  const { cloud, calls } = fakeCloud({ connected: false });
  const vault = createVault(APP, cloud);
  assert.equal(vault.connected, false);
  await vault.connect("alice");
  assert.equal(vault.connected, true);
  await vault.disconnect();
  assert.deepEqual(calls, [["connect", "alice"], ["disconnect"]]);
  assert.equal(vault.lastHub, "https://cloud-hub.alice.workers.dev");
});

test("error messages are plain for the codes the SDK uses", () => {
  assert.match(vaultMessage(new CloudError("popup_blocked")), /pop-ups/);
  assert.match(vaultMessage(new CloudError("hub_not_found")), /Couldn't find a cloud/);
  assert.match(vaultMessage(new CloudError("whatever", "", 401)), /Connect it again/);
  assert.equal(vaultMessage(new CloudError("hub_old_address", "Your cloud uses its full address: x")), "Your cloud uses its full address: x");
  assert.equal(vaultMessage(new Error("plain")), "plain");
});

test("connect asks only for data unless channels are wanted", async () => {
  const { cloud } = fakeCloud({ connected: false });
  const asked = [];
  const connect = cloud.connect;
  cloud.connect = async (hub) => {
    asked.push([...cloud.scopes]);
    return connect(hub);
  };
  const vault = createVault(APP, cloud);
  await vault.connect("alice");
  await vault.connect("alice", { channels: true });
  assert.deepEqual(asked, [["data"], ["data", "channel"]]);
});

test("channels: granted scope, hub support and the channel itself come from the SDK", async () => {
  const { cloud } = fakeCloud();
  cloud.grantedScopes = ["data"];
  cloud.me = async () => ({ features: { channel: true } });
  cloud.channel = (app) => ({ app });
  const vault = createVault(APP, cloud);
  assert.equal(vault.canUseChannels, false);
  cloud.grantedScopes = ["data", "channel"];
  assert.equal(vault.canUseChannels, true);
  assert.equal(await vault.supportsChannels(), true);
  cloud.me = async () => ({ features: { data: true } }); // a hub before 0.27.0
  assert.equal(await vault.supportsChannels(), false);
  assert.deepEqual(vault.channel("thegove/availabooks-author"), { app: "thegove/availabooks-author" });
});
