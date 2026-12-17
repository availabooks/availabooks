// Tests js/vault.js against a stand-in for the UseMyCloud SDK.
//   node --test tests/

import test from "node:test";
import assert from "node:assert/strict";
import { bookKey, createVault, hubName, vaultMessage } from "../js/vault.js";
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

// ----- Websites: publishing books in the author's cloud --------------------------

test("connecting again keeps the scopes the hub already granted, and adds websites when asked", async () => {
  const { cloud } = fakeCloud();
  cloud.grantedScopes = ["data", "channel"];
  const vault = createVault(cloud);
  await vault.connect(undefined, { websites: true });
  assert.deepEqual(cloud.scopes.sort(), ["channel", "data", "websites"]);
  cloud.grantedScopes = ["data", "websites"];
  await vault.connect(undefined, { channels: true });
  assert.deepEqual(cloud.scopes.sort(), ["channel", "data", "websites"], "allowing channels doesn't drop websites");
  cloud.connected = false;
  await vault.connect("bob");
  assert.deepEqual(cloud.scopes, ["data"], "a fresh connection asks only for what it's told to");
});

test("websiteSupport: ready with the scope; allow, unsupported or update from /version's features.websites", async () => {
  const { cloud } = fakeCloud();
  cloud.hub = "https://cloud-hub.alice.workers.dev";
  cloud.grantedScopes = ["data"];
  const answer = (body) => async (url) => {
    assert.equal(url, "https://cloud-hub.alice.workers.dev/version");
    return new Response(JSON.stringify(body));
  };
  assert.deepEqual(await createVault(cloud, { fetchImpl: answer({ version: "0.50.0", features: { websites: true } }) }).websiteSupport(), { state: "allow" });
  assert.deepEqual(await createVault(cloud, { fetchImpl: answer({ version: "0.50.0", features: { websites: false } }) }).websiteSupport(), { state: "unsupported" });
  assert.deepEqual(await createVault(cloud, { fetchImpl: answer({ version: "0.49.0", features: { data: true } }) }).websiteSupport(), { state: "update" }, "the version alone doesn't count");
  assert.deepEqual(await createVault(cloud, { fetchImpl: async () => { throw new Error("offline"); } }).websiteSupport(), { state: "unknown" });

  cloud.grantedScopes = ["data", "websites"];
  cloud.me = async () => ({ capabilities: { websites: { available: true, storage: "d1", maxFileBytes: 5, quota: 100, used: 5 } } });
  assert.deepEqual(await createVault(cloud).websiteSupport(), { state: "ready", storage: "d1", maxFileBytes: 5, quota: 100, used: 5 });
  assert.equal((await createVault(cloud).websiteLimits()).storage, "d1");
  cloud.me = async () => ({ capabilities: { websites: { available: false, reason: "hosting_not_connected" } } });
  assert.deepEqual(await createVault(cloud).websiteSupport(), { state: "hosting", reason: "hosting_not_connected" });
  cloud.me = async () => ({ capabilities: { websites: { available: false, reason: "not_supported" } } });
  assert.deepEqual(await createVault(cloud).websiteSupport(), { state: "unsupported", reason: "not_supported" });
  cloud.me = async () => { throw new Error("offline"); };
  assert.equal(await createVault(cloud).websiteLimits(), null);
  assert.equal(createVault(cloud).canPublishWebsites, true);
});

test("a book's website record is kept by repository, and a malformed one reads as none", async () => {
  const { cloud, data } = fakeCloud();
  const vault = createVault(cloud);
  assert.equal(await vault.loadBookSite("alice/my-book"), null);
  const record = { name: "my-book", url: "https://site-my-book.alice.workers.dev", commit: "m1", siteCommit: "s1" };
  await vault.saveBookSite("alice/my-book", record);
  assert.deepEqual([...data.keys()], ["author-tools/book-site.alice~my-book"]);
  assert.deepEqual(await vault.loadBookSite("alice/my-book"), record);
  data.set("author-tools/book-site.alice~other", { name: 3 });
  assert.equal(await vault.loadBookSite("alice/other"), null);
  assert.equal(bookKey("a.b/c_d-e"), "a.b~c_d-e");
});

test("hubHasChannels asks a hub's /version before connecting: features.channel, or null when it can't", async () => {
  const { cloud } = fakeCloud({ connected: false });
  const answer = (body, init) => async (url) => {
    assert.equal(url, "https://cloud-hub.alice.workers.dev/version");
    return new Response(JSON.stringify(body), init);
  };
  const ask = (fetchImpl) => createVault(cloud, { fetchImpl }).hubHasChannels("https://cloud-hub.alice.workers.dev/");
  assert.equal(await ask(answer({ version: "0.50.0", features: { channel: true } })), true);
  assert.equal(await ask(answer({ version: "0.26.0", features: { data: true } })), false);
  assert.equal(await ask(answer({}, { status: 500 })), null);
  assert.equal(await ask(async () => { throw new Error("offline"); }), null);
});

test("the author's answers to the app offer are kept in the cloud", async () => {
  const { cloud, data } = fakeCloud();
  const vault = createVault(cloud);
  assert.equal(await vault.loadAppOffer(), null);
  await vault.saveAppOffer({ notNow: true, later: "0.9.0" });
  assert.deepEqual(data.get("author-tools/app-offer"), { notNow: true, later: "0.9.0" });
  assert.deepEqual(await vault.loadAppOffer(), { notNow: true, later: "0.9.0" });
  await vault.saveAppOffer({ notNow: false });
  assert.deepEqual(await vault.loadAppOffer(), { notNow: false });
});
