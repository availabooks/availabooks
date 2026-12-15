// Tests js/vault.js against a stand-in for the UseMyCloud SDK.
//   node --test tests/

import test from "node:test";
import assert from "node:assert/strict";
import { createVault, hubName, vaultMessage } from "../js/vault.js";
import { CloudError } from "../js/vendor/usemycloud.js";

function fakeCloud({ connected = true, failGet = null } = {}) {
  const data = new Map();
  const calls = [];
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
    db: {
      collection: (name) => ({
        get: async (key) => {
          if (failGet) throw failGet;
          return data.has(`${name}/${key}`) ? structuredClone(data.get(`${name}/${key}`)) : null;
        },
        put: async (key, value) => {
          data.set(`${name}/${key}`, structuredClone(value));
          return { key };
        },
        delete: async (key) => {
          if (!data.delete(`${name}/${key}`)) throw new CloudError("not_found", "nothing there", 404);
        },
      }),
    },
  });
  return { cloud, data, calls };
}

test("nothing saved yet loads as null", async () => {
  const { cloud } = fakeCloud();
  assert.equal(await createVault(cloud).loadToken(), null);
});

test("a saved token loads back with who it belongs to", async () => {
  const { cloud, data } = fakeCloud();
  const vault = createVault(cloud);
  await vault.saveToken("github_pat_123", "gove");
  assert.deepEqual([...data.keys()], ["author-tools/github-token"]);
  const loaded = await vault.loadToken();
  assert.equal(loaded.token, "github_pat_123");
  assert.equal(loaded.login, "gove");
  assert.match(loaded.savedAt, /^\d{4}-\d{2}-\d{2}T/);
});

test("saving again replaces the old token", async () => {
  const { cloud } = fakeCloud();
  const vault = createVault(cloud);
  await vault.saveToken("old", "gove");
  await vault.saveToken("new", "gove");
  assert.equal((await vault.loadToken()).token, "new");
});

test("forgetting deletes the token, and forgetting twice isn't an error", async () => {
  const { cloud } = fakeCloud();
  const vault = createVault(cloud);
  await vault.saveToken("github_pat_123", "gove");
  await vault.forgetToken();
  await vault.forgetToken();
  assert.equal(await vault.loadToken(), null);
});

test("a value without a token loads as null", async () => {
  const { cloud, data } = fakeCloud();
  data.set("author-tools/github-token", { login: "gove" });
  assert.equal(await createVault(cloud).loadToken(), null);
});

test("a token that can't be unlocked rejects with a message that says what to do", async () => {
  const { cloud } = fakeCloud({ failGet: new CloudError("decrypt_failed", "x") });
  await assert.rejects(createVault(cloud).loadToken(), (err) => {
    assert.match(vaultMessage(err), /Paste your token again/);
    return true;
  });
});

test("connect, disconnect and connected pass through to the SDK", async () => {
  const { cloud, calls } = fakeCloud({ connected: false });
  const vault = createVault(cloud);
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
  const vault = createVault(cloud);
  await vault.connect("alice");
  await vault.connect("alice", { channels: true });
  assert.deepEqual(asked, [["data"], ["data", "channel"]]);
});

test("channels: granted scope, hub support and the channel itself come from the SDK", async () => {
  const { cloud } = fakeCloud();
  cloud.grantedScopes = ["data"];
  cloud.me = async () => ({ features: { channel: true } });
  cloud.channel = (app) => ({ app });
  const vault = createVault(cloud);
  assert.equal(vault.canUseChannels, false);
  cloud.grantedScopes = ["data", "channel"];
  assert.equal(vault.canUseChannels, true);
  assert.equal(await vault.supportsChannels(), true);
  cloud.me = async () => ({ features: { data: true } }); // a hub before 0.27.0
  assert.equal(await vault.supportsChannels(), false);
  assert.deepEqual(vault.channel("thegove/availabooks-author"), { app: "thegove/availabooks-author" });
});

test("mcpUrl is the connected cloud's address, else the remembered one, plus /mcp", () => {
  assert.equal(createVault({ hub: "https://cloud-hub.cotc.workers.dev" }).mcpUrl, "https://cloud-hub.cotc.workers.dev/mcp");
  assert.equal(createVault({ hub: "https://cloud-hub.cotc.workers.dev/" }).mcpUrl, "https://cloud-hub.cotc.workers.dev/mcp");
  assert.equal(createVault({ hub: null, lastHub: "cotc" }).mcpUrl, "https://cloud-hub.cotc.workers.dev/mcp");
  assert.equal(createVault({ hub: null, lastHub: "https://usemycloud-hub.old.workers.dev" }).mcpUrl, "https://usemycloud-hub.old.workers.dev/mcp");
  assert.equal(createVault({ hub: null, lastHub: "" }).mcpUrl, "");
});

test("hubName is the cloud's own part of its address", () => {
  assert.equal(hubName("https://cloud-hub.alice.workers.dev"), "alice");
  assert.equal(hubName("alice"), "alice");
  assert.equal(hubName("cloud.example.org"), "cloud.example.org");
  assert.equal(hubName(""), "");
  assert.equal(hubName("http://example.org"), "");
});

test("the vault names its hub only while connected", () => {
  const { cloud } = fakeCloud({ connected: true });
  const vault = createVault(cloud);
  assert.equal(vault.hubName, "alice");
  cloud.connected = false;
  assert.equal(vault.hubName, "");
});

test("the vault keeps when the AI last reached the page", async () => {
  const { cloud, data } = fakeCloud();
  const vault = createVault(cloud);
  assert.equal(await vault.loadAiContact(), null);
  await vault.saveAiContact({ at: "2026-12-15T20:42:00.000Z", ai: "Claude" });
  assert.deepEqual(await vault.loadAiContact(), { at: "2026-12-15T20:42:00.000Z", ai: "Claude" });
  data.set("author-tools/ai-contact", { at: "not a date" });
  assert.equal(await vault.loadAiContact(), null);
});
