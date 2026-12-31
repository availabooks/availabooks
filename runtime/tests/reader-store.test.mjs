// reader-store.js against both providers, each faked at its public API:
// Teather (teather.js) and useMyCloud (usemycloud.js). The same contract runs
// against both; what differs (conflicts on state, AI) is tested per provider.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { loadSystemFiles } from "./harness.mjs";

const STORE_FILE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../system/reader-store.js");

const plain = (value) => JSON.parse(JSON.stringify(value));

class CodedError extends Error {
  constructor(code, status = 0) {
    super(code);
    this.code = code;
    this.status = status;
  }
}

/** One reader's Drive folder, shared by every "device" (page) in a test. */
function teatherServer() {
  return { state: new Map(), files: new Map(), version: 0, signedIn: false };
}

/** teather.js's public API over `server`, keeping its local copy in the page's localStorage like the real one. */
function fakeTeather(server, storage) {
  const listeners = { change: new Set(), auth: new Set() };
  const emit = (type, value) => listeners[type].forEach((fn) => fn(value));
  const local = (key) => JSON.parse(storage().getItem(`teather:i:${key}`) || "null");
  const writeLocal = (key, item) => storage().setItem(`teather:i:${key}`, JSON.stringify(item));
  let user = server.signedIn ? { email: "Ada@Example.com", name: "Ada", picture: null, host: "availabooks.org" } : null;
  const pull = () => {
    for (const [key, item] of server.state) {
      const mine = local(key);
      if (!mine || item.updatedAt > mine.updatedAt) writeLocal(key, item);
    }
  };
  const files = {
    async listDir(dir) {
      const prefix = dir ? `${dir}/` : "";
      const out = { files: [], folders: new Set() };
      for (const [path, file] of server.files) {
        if (!path.startsWith(prefix)) continue;
        const rest = path.slice(prefix.length);
        if (rest.includes("/")) out.folders.add(rest.split("/")[0]);
        else out.files.push({ name: rest, version: file.version, modifiedTime: file.modifiedTime });
      }
      return { files: out.files, folders: [...out.folders].sort() };
    },
    async get(path) {
      const file = server.files.get(path);
      if (!file) throw new CodedError("not_found", 404);
      return new Blob([file.body]);
    },
    async put(path, body, opts = {}) {
      const file = server.files.get(path);
      if (opts.ifNoneMatch === "*" && file) throw new CodedError("precondition_failed", 412);
      if (opts.ifMatch && (!file || file.version !== opts.ifMatch)) throw new CodedError("precondition_failed", 412);
      const next = { body, version: String(++server.version), modifiedTime: "2026-12-05T10:00:00.000Z" };
      server.files.set(path, next);
      return { name: path.split("/").pop(), version: next.version };
    },
    async remove(path) {
      if (!server.files.delete(path)) throw new CodedError("not_found", 404);
    },
  };
  return {
    calls: [],
    init() {
      if (user) pull();
      return this;
    },
    ready: async () => {},
    isSignedIn: () => Boolean(user),
    user: () => user,
    pictureUrl: (size) => (user ? `data:image/svg+xml;${size}` : null),
    async sync() {
      if (server.offline) throw new CodedError("offline");
      pull();
    },
    set(key, value) {
      const item = { value, updatedAt: Date.now() };
      writeLocal(key, item);
      server.state.set(key, item);
      emit("change", { key, value, source: "local" });
    },
    onChange(fn) {
      listeners.change.add(fn);
      return () => listeners.change.delete(fn);
    },
    onAuthChange(fn) {
      listeners.auth.add(fn);
      return () => listeners.auth.delete(fn);
    },
    async signIn() {
      server.signedIn = true;
      user = { email: "Ada@Example.com", name: "Ada", picture: null, host: "availabooks.org" };
      pull();
      emit("auth", user);
      return user;
    },
    async signOut() {
      this.calls.push("signOut");
      user = null;
      emit("auth", null);
    },
    files,
    /** Another device saved `key`; Teather's pull brought it here. */
    remoteChange(key, value) {
      const item = { value, updatedAt: Date.now() + 1000 };
      server.state.set(key, item);
      writeLocal(key, item);
      emit("change", { key, value, source: "remote" });
    },
    /** Signed out in another tab. */
    signedOutElsewhere() {
      user = null;
      emit("auth", null);
    },
  };
}

/** One reader's hub, shared by every page in a test. */
function hubServer({ ai = true } = {}) {
  return { docs: new Map(), files: new Map(), etag: 0, connected: false, ai, requests: 0, keyCount: 0 };
}

/** usemycloud.js's public API over `server`. */
function fakeUseMyCloud(server) {
  return class UseMyCloud extends EventTarget {
    constructor({ scopes, encrypt = false }) {
      super();
      this.scopes = scopes;
      this.encrypt = encrypt;
      this.token = server.token;
      this.sharedComputer = server.shared === true;
      if (server.newSdk) this.offers = {};
      this.chats = [];
      const cloud = this;
      const count = () => {
        if (!server.connected) throw new CodedError("not_connected");
        server.requests += 1;
      };
      this.db = {
        newKey: () => `k${++server.keyCount}`,
        collection: (name) => ({
          async all() {
            count();
            return [...server.docs]
              .filter(([key]) => key.startsWith(`${name}/`))
              .map(([key, doc]) => ({ key: key.slice(name.length + 1), value: structuredClone(doc.value), updatedAt: doc.updatedAt }));
          },
          async put(key, value) {
            count();
            if (!/^[A-Za-z0-9._~-]{1,128}$/.test(key)) throw new CodedError("bad_key", 400);
            if (JSON.stringify(value).length > 2000) throw new CodedError("value_too_large", 413);
            server.docs.set(`${name}/${key}`, { value: structuredClone(value), updatedAt: Date.now() });
            return { key, updatedAt: Date.now() };
          },
        }),
      };
      this.files = {
        async list({ prefix = "" } = {}) {
          count();
          const files = [...server.files]
            .filter(([path]) => path.startsWith(prefix))
            .map(([path, f]) => ({ path, size: f.body.length, uploaded: "2026-12-05T10:00:00.000Z", etag: f.etag }));
          return { files, cursor: null };
        },
        async download(path) {
          count();
          const f = server.files.get(path);
          if (!f) throw new CodedError("not_found", 404);
          if (f.locked && !cloud.encrypt) return new Blob([`UMCE1${f.body}`]);
          return new Blob([f.body]);
        },
        async upload(path, body, opts = {}) {
          count();
          const f = server.files.get(path);
          if (opts.ifNoneMatch === "*" && f) throw new CodedError("precondition_failed", 412);
          if (opts.ifMatch && (!f || f.etag !== opts.ifMatch)) throw new CodedError("precondition_failed", 412);
          const next = { body, etag: `e${++server.etag}`, locked: cloud.encrypt };
          server.files.set(path, next);
          return { path, size: body.length, etag: next.etag };
        },
        async delete(path) {
          count();
          if (!server.files.delete(path)) throw new CodedError("not_found", 404);
        },
      };
      this.ai = {
        async chat(messages, options) {
          count();
          cloud.chats.push({ messages, options });
          return "a reply";
        },
      };
    }
    get connected() {
      return server.connected && (!this.encrypt || server.keyInBrowser === true);
    }
    get encrypted() {
      return this.encrypt && this.connected;
    }
    get hub() {
      return server.connected ? "https://cloud-hub.ada.workers.dev" : null;
    }
    get grantedScopes() {
      return server.connected ? this.scopes.filter((s) => s !== "ai" || server.ai) : [];
    }
    async connect(hub) {
      if (server.connectFails) throw new CodedError(server.connectFails);
      server.connected = true;
      server.connectedWith = hub;
      server.keyInBrowser = this.encrypt;
      server.token = this.token = `t${++server.keyCount}`;
      this.dispatchEvent(new Event("change"));
      return { hub: this.hub, scopes: this.grantedScopes };
    }
    async setUp(options) {
      server.setUpWith = options;
      if (server.setupFails) throw new CodedError(server.setupFails);
      server.connected = true;
      this.dispatchEvent(new Event("change"));
      return { hub: this.hub, scopes: this.grantedScopes };
    }
    disconnect() {
      server.connected = false;
      this.dispatchEvent(new Event("change"));
    }
    /** The owner removed this site's access in their hub. */
    revoke() {
      server.connected = false;
      this.dispatchEvent(new Event("change"));
    }
  };
}

/** A clock the page reads, so tests can move time past the focus throttle. */
let now = Date.parse("2026-12-05T10:00:00.000Z");
class TestDate extends Date {
  constructor(...args) {
    super(...(args.length ? args : [now]));
  }
  static now() {
    return now;
  }
}

/**
 * One page (a "device" when given its own storage). `storage` is the page's localStorage Map, shared to
 * simulate a reload in the same browser.
 */
function openPage({ provider, server, storage = new Map() }) {
  const listeners = new Map();
  const loads = [];
  let teather = null;
  let UseMyCloud = null;
  const instances = [];
  const localStorage = {
    getItem: (key) => (storage.has(key) ? storage.get(key) : null),
    setItem: (key, value) => storage.set(key, String(value)),
    removeItem: (key) => storage.delete(key),
  };
  if (provider === "teather") teather = fakeTeather(server, () => localStorage);
  if (provider === "usemycloud") {
    const Base = fakeUseMyCloud(server);
    UseMyCloud = class extends Base {
      constructor(options) {
        super(options);
        instances.push(this);
      }
    };
  }
  const page = loadSystemFiles([], {
    globals: {
      Date: TestDate,
      URL,
      localStorage,
      // unref'd, so a page left signed in doesn't keep the test run alive
      setInterval: (...args) => setInterval(...args).unref(),
      clearInterval: (id) => clearInterval(id),
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type).add(fn);
      },
      removeEventListener(type, fn) {
        listeners.get(type)?.delete(fn);
      },
      document: {
        visibilityState: "visible",
        head: {
          appendChild(script) {
            loads.push(script.src);
            // the script "loads": teather.js defines window.Teather
            page.window.Teather = teather;
            queueMicrotask(() => script.onload());
          },
        },
        createElement: () => ({}),
      },
    },
  });
  // the SDK is an ES module; the page imports it, so a test stands it in as a global
  if (UseMyCloud) page.window.UseMyCloud = UseMyCloud;
  page.run(readFileSync(STORE_FILE, "utf8"));
  return {
    store: page.window.readerStore,
    window: page.window,
    loads,
    storage,
    teather: () => page.window.Teather,
    cloud: () => instances[0],
    fire: (type) => [...(listeners.get(type) ?? [])].forEach((fn) => fn({})),
  };
}

const PROVIDERS = {
  teather: { server: teatherServer, signInOptions: {} },
  usemycloud: { server: hubServer, signInOptions: { hub: "ada" } },
};

for (const [provider, { server: makeServer, signInOptions }] of Object.entries(PROVIDERS)) {
  describe(`reader store with ${provider}`, () => {
    let server;
    beforeEach(() => {
      server = makeServer();
    });

    async function signedIn(storage) {
      const page = openPage({ provider, server, storage });
      await page.store.signIn(provider, signInOptions);
      return page;
    }

    it("signed out, loads nothing and refuses to save", async () => {
      const page = openPage({ provider, server });
      assert.equal(await page.store.ready, null);
      assert.equal(page.store.provider, null);
      assert.equal(page.store.user, null);
      assert.equal(page.store.ai, null);
      assert.deepEqual(page.loads, []);
      assert.equal(page.cloud(), undefined);
      await assert.rejects(page.store.state.getMany(["a"]), { code: "signed_out" });
      await assert.rejects(page.store.files.get("notes/a.json"), { code: "signed_out" });
    });

    it("signs in from a click, tells listeners, and remembers the provider for the next page", async () => {
      const storage = new Map();
      const page = openPage({ provider, server, storage });
      const seen = [];
      page.store.onAuthChange((user) => seen.push(plain(user)));
      const user = plain(await page.store.signIn(provider, signInOptions));

      assert.equal(page.store.provider, provider);
      assert.equal(user.provider, provider);
      assert.ok(user.id.startsWith(`${provider}:`));
      assert.equal(user.label, provider === "teather" ? "Ada" : "ada");
      assert.deepEqual(seen, [user]);
      if (provider === "usemycloud") assert.equal(server.connectedWith, "ada");

      const next = openPage({ provider, server, storage });
      assert.deepEqual(plain(await next.store.ready), user);
      assert.equal(next.store.provider, provider);
    });

    it("keeps state, readable from another device", async () => {
      const page = await signedIn();
      const results = await page.store.state.setMany([
        { key: "font-zoom", value: 1.25, updatedAt: "2026-12-05T10:00:00.000Z", ifMatch: null },
        { key: "learner-known:js", value: ["closures"], updatedAt: "2026-12-05T10:00:00.000Z", ifMatch: null },
      ]);
      assert.deepEqual(plain(results).map((r) => [r.key, r.ok]), [["font-zoom", true], ["learner-known:js", true]]);

      const other = openPage({ provider, server }); // its own browser storage
      await other.store.signIn(provider, signInOptions);
      const items = plain(await other.store.state.getMany(["font-zoom", "learner-known:js", "missing"], { fresh: true }));
      assert.equal(items["font-zoom"].value, 1.25);
      assert.deepEqual(items["learner-known:js"].value, ["closures"]);
      assert.ok(!("missing" in items));
      assert.match(items["font-zoom"].updatedAt, /^\d{4}-\d\d-\d\dT/);
    });

    it("tells the page when another device changed a key", async () => {
      const page = await signedIn();
      await page.store.state.getMany(["font-zoom"]);
      const changes = [];
      page.store.state.onChange((change) => changes.push(plain(change)));

      if (provider === "teather") {
        page.teather().remoteChange("font-zoom", 2);
      } else {
        const other = await signedIn();
        await other.store.state.setMany([{ key: "font-zoom", value: 2, updatedAt: "2026-12-05T10:01:00.000Z", ifMatch: null }]);
        now += 2 * 60 * 1000; // past the focus throttle
        page.fire("focus");
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      assert.equal(changes.length, 1);
      assert.equal(changes[0].key, "font-zoom");
      assert.equal(changes[0].item.value, 2);
    });

    it("saves files, lists a folder, and refuses to overwrite a newer copy", async () => {
      const page = await signedIn();
      const first = await page.store.files.put("notes/book/set1/chapter-1.json", { notes: [1] }, { ifMatch: null });
      await page.store.files.put("notes/book/set1/set.json", { name: "Mine" });
      await page.store.files.put("notes/book/set2/set.json", { name: "Other" });

      const read = plain(await page.store.files.get("notes/book/set1/chapter-1.json"));
      assert.deepEqual(read, { data: { notes: [1] }, version: first.version });
      assert.equal(await page.store.files.get("notes/book/set1/chapter-9.json"), null);

      const listing = plain(await page.store.files.list("notes/book/set1"));
      assert.deepEqual(listing.files.map((f) => f.path).sort(), ["notes/book/set1/chapter-1.json", "notes/book/set1/set.json"]);
      assert.deepEqual(plain(await page.store.files.list("notes/book")).folders, ["set1", "set2"]);
      assert.deepEqual(plain(await page.store.files.list("notes/nothing")), { files: [], folders: [] });

      // another device saved it meanwhile
      const second = await page.store.files.put("notes/book/set1/chapter-1.json", { notes: [1, 2] }, { ifMatch: first.version });
      await assert.rejects(page.store.files.put("notes/book/set1/chapter-1.json", { notes: [3] }, { ifMatch: first.version }), { code: "conflict" });
      await assert.rejects(page.store.files.put("notes/book/set1/chapter-1.json", { notes: [3] }, { ifMatch: null }), { code: "conflict" });
      assert.deepEqual(plain(await page.store.files.get("notes/book/set1/chapter-1.json")).data, { notes: [1, 2] });
      assert.notEqual(second.version, first.version);

      await page.store.files.remove("notes/book/set1/chapter-1.json");
      await page.store.files.remove("notes/book/set1/chapter-1.json"); // already gone: fine
      assert.equal(await page.store.files.get("notes/book/set1/chapter-1.json"), null);
    });

    it("signs out, forgets the provider, and stops saving", async () => {
      const storage = new Map();
      const page = await signedIn(storage);
      const seen = [];
      page.store.onAuthChange((user) => seen.push(user));
      await page.store.signOut();
      assert.deepEqual(seen, [null]);
      assert.equal(page.store.provider, null);
      await assert.rejects(page.store.state.getMany(["a"]), { code: "signed_out" });
      const next = openPage({ provider, server, storage });
      assert.equal(await next.store.ready, null);
      assert.deepEqual(next.loads, []);
    });

    it("notices being signed out elsewhere", async () => {
      const page = await signedIn();
      const seen = [];
      page.store.onAuthChange((user) => seen.push(user));
      if (provider === "teather") page.teather().signedOutElsewhere();
      else page.cloud().revoke();
      assert.deepEqual(seen, [null]);
      assert.equal(page.store.user, null);
    });
  });
}

describe("reader store: what differs between providers", () => {
  it("Teather has no AI; useMyCloud's runs on the reader's hub when they allowed it", async () => {
    const teather = openPage({ provider: "teather", server: teatherServer() });
    await teather.store.signIn("teather");
    assert.equal(teather.store.ai, null);

    const page = openPage({ provider: "usemycloud", server: hubServer() });
    await page.store.signIn("usemycloud", { hub: "ada" });
    assert.equal(await page.store.ai.chat([{ role: "user", content: "hi" }], { maxTokens: 50 }), "a reply");
    assert.deepEqual(plain(page.cloud().chats[0].options), { maxTokens: 50 });

    const noAi = openPage({ provider: "usemycloud", server: hubServer({ ai: false }) });
    await noAi.store.signIn("usemycloud", { hub: "ada" });
    assert.equal(noAi.store.ai, null);
  });

  it("useMyCloud sets up a new cloud inside the page, fitted to AvailaBooks, and signs in to it", async () => {
    const server = hubServer();
    const page = openPage({ provider: "usemycloud", server });
    const slot = { id: "setup-slot" };
    await page.store.signIn("usemycloud", { setupInto: slot });
    assert.equal(server.setUpWith.into, slot);
    assert.deepEqual(plain({ ...server.setUpWith, into: undefined }), { accent: "#1b2a4a", appHosting: false });
    assert.equal(server.connectedWith, undefined);
    assert.equal(page.store.provider, "usemycloud");
    assert.equal(page.storage.get("reader-store:provider"), "usemycloud");
    // the account menu's "Manage my cloud" link
    assert.equal(page.store.user.hub, page.cloud().hub);
    assert.match(page.store.user.hub, /^https:\/\//);

    const closed = hubServer();
    closed.setupFails = "setup_cancelled";
    const other = openPage({ provider: "usemycloud", server: closed });
    await assert.rejects(other.store.signIn("usemycloud", { setupInto: slot }), { code: "setup_cancelled" });
    assert.equal(other.store.provider, null);
  });

  it("useMyCloud locks only what is saved through `locked`, once this browser has the key", async () => {
    const server = hubServer();
    const page = openPage({ provider: "usemycloud", server });
    assert.equal(page.store.locked, null);
    await page.store.signIn("usemycloud", { hub: "ada" });
    const seen = [];
    page.store.onAuthChange((user) => seen.push(user));

    await page.store.files.put("notes/a.json", { a: 1 });
    assert.equal(page.store.locked.open, false);
    await assert.rejects(page.store.locked.files.put("notes-locked/a.json", { a: 1 }), { code: "locked" });
    await assert.rejects(page.store.locked.files.get("notes-locked/a.json"), { code: "locked" });
    assert.equal(server.files.size, 1);

    server.connectFails = "cancelled";
    await assert.rejects(page.store.locked.unlock(), { code: "cancelled" });
    assert.equal(page.store.locked.open, false);
    assert.equal(page.store.user.provider, "usemycloud");
    delete server.connectFails;

    await page.store.locked.unlock();
    assert.equal(server.connectedWith, "https://cloud-hub.ada.workers.dev");
    assert.equal(page.store.locked.open, true);
    await page.store.locked.files.put("notes-locked/a.json", { a: 2 });
    await page.store.files.put("notes/b.json", { b: 1 });
    await page.store.state.setMany([{ key: "k", value: 1, ifMatch: null }]);
    assert.deepEqual([...server.files].map(([p, f]) => [p, f.locked]), [["notes/a.json", false], ["notes-locked/a.json", true], ["notes/b.json", false]]);
    assert.deepEqual(plain((await page.store.locked.files.get("notes-locked/a.json")).data), { a: 2 });
    await assert.rejects(page.store.files.get("notes-locked/a.json"), { name: "SyntaxError" });
    assert.deepEqual(plain(await page.store.locked.files.all("notes")).map((f) => [f.path, f.size]), [["notes/a.json", 7], ["notes-locked/a.json", 7], ["notes/b.json", 7]]);
    assert.deepEqual(seen, [], "unlocking isn't a sign-in or sign-out");

    // a reload in the same browser has the key; signing out drops it
    const again = openPage({ provider: "usemycloud", server, storage: page.storage });
    await again.store.ready;
    assert.equal(again.store.locked.open, true);
    await again.store.signOut();
    assert.equal(again.store.locked, null);
  });

  it("useMyCloud offers locking only with an SDK other tabs can follow, and not on a shared computer", async () => {
    for (const [options, expected] of [[{}, false], [{ newSdk: true }, true], [{ newSdk: true, shared: true }, false]]) {
      const page = openPage({ provider: "usemycloud", server: Object.assign(hubServer(), options) });
      await page.store.signIn("usemycloud", { hub: "ada" });
      assert.equal(page.store.locked.canStart, expected, JSON.stringify(options));
    }
  });

  it("Teather has no locked files", async () => {
    const page = openPage({ provider: "teather", server: teatherServer() });
    await page.store.signIn("teather");
    assert.equal(page.store.locked, null);
  });

  it("useMyCloud reports a state write over a newer copy as a conflict, with that copy", async () => {
    const server = hubServer();
    const page = openPage({ provider: "usemycloud", server });
    await page.store.signIn("usemycloud", { hub: "ada" });
    const [saved] = plain(await page.store.state.setMany([{ key: "recap:book:ch1", value: { a: 1 }, updatedAt: "2026-12-05T10:00:00.000Z", ifMatch: null }]));
    assert.equal(saved.ok, true);

    const [stale] = plain(await page.store.state.setMany([{ key: "recap:book:ch1", value: { a: 2 }, updatedAt: "2026-12-05T10:01:00.000Z", ifMatch: null }]));
    assert.equal(stale.conflict, true);
    assert.deepEqual(stale.current.value, { a: 1 });
    assert.equal(stale.current.etag, saved.etag);

    const [next] = plain(await page.store.state.setMany([{ key: "recap:book:ch1", value: { a: 2 }, updatedAt: "2026-12-05T10:01:00.000Z", ifMatch: saved.etag }]));
    assert.equal(next.ok, true);
    // ":" isn't allowed in collection keys
    assert.ok(server.docs.has("state/recap~book~ch1"));
  });

  it("useMyCloud reports a value the hub refuses without failing the batch", async () => {
    const page = openPage({ provider: "usemycloud", server: hubServer() });
    await page.store.signIn("usemycloud", { hub: "ada" });
    const results = plain(await page.store.state.setMany([
      { key: "big", value: "x".repeat(5000), updatedAt: "2026-12-05T10:00:00.000Z", ifMatch: null },
      { key: "small", value: 1, updatedAt: "2026-12-05T10:00:00.000Z", ifMatch: null },
    ]));
    assert.deepEqual(results.map((r) => [r.key, r.ok ?? r.error]), [["big", "value_too_large"], ["small", true]]);
  });

  it("Teather loads its script only when chosen, and keeps no conflicts (newest wins)", async () => {
    const page = openPage({ provider: "teather", server: teatherServer() });
    await page.store.prepare("teather");
    assert.deepEqual(page.loads, ["https://teather.technologylearningcompany.com/v1/teather.js"]);
    await page.store.signIn("teather");
    const results = plain(await page.store.state.setMany([{ key: "a", value: 1, updatedAt: "x", ifMatch: "old" }]));
    assert.deepEqual(results, [{ key: "a", ok: true, etag: null }]);
  });

  it("with a Teather that can't list folders yet, reads and saves files without versions", async () => {
    const page = openPage({ provider: "teather", server: teatherServer() });
    await page.store.signIn("teather");
    delete page.teather().files.listDir;
    assert.deepEqual(plain(await page.store.files.list("notes")), { files: [], folders: [] });
    assert.equal(await page.store.files.get("notes/sets.json"), null);
    await page.store.files.put("notes/sets.json", { sets: [1] }, { ifMatch: null });
    assert.deepEqual(plain(await page.store.files.get("notes/sets.json")), { data: { sets: [1] } });
    await page.store.files.put("notes/sets.json", { sets: [2] }, { ifMatch: undefined });
    assert.deepEqual(plain(await page.store.files.get("notes/sets.json")).data, { sets: [2] });
  });

  it("signing in to one provider signs out of the other", async () => {
    const storage = new Map();
    const page = openPage({ provider: "teather", server: teatherServer(), storage });
    const hub = hubServer();
    page.window.UseMyCloud = fakeUseMyCloud(hub);
    await page.store.signIn("teather");
    await page.store.signIn("usemycloud", { hub: "ada" });
    assert.equal(page.store.provider, "usemycloud");
    assert.deepEqual(page.teather().calls, ["signOut"]);
    assert.equal(storage.get("reader-store:provider"), "usemycloud");
  });
});

describe("reader store: writes still out", () => {
  it("counts account writes while they're out, and says when none is left", async () => {
    const page = openPage({ provider: "teather", server: teatherServer() });
    await page.store.signIn("teather");
    const seen = [];
    page.store.onWrites((writes) => seen.push(writes));

    const put = page.store.files.put("notes/a.json", { a: 1 }, { ifMatch: null });
    const save = page.store.state.setMany([{ key: "zoom", value: 2, updatedAt: "2026-12-05T10:00:00.000Z", ifMatch: null }]);
    assert.equal(page.store.writes, 2);
    let idle = false;
    const whenWritten = page.store.whenWritten().then(() => { idle = true; });
    await Promise.all([put, save, whenWritten]);
    assert.equal(page.store.writes, 0);
    assert.equal(idle, true);
    assert.deepEqual(seen, [1, 2, 1, 0]);
  });

  it("stops counting a write that fails", async () => {
    const page = openPage({ provider: "teather", server: teatherServer() });
    await page.store.signIn("teather");
    await page.store.files.put("notes/a.json", { a: 1 }, { ifMatch: null });
    await assert.rejects(page.store.files.put("notes/a.json", { a: 2 }, { ifMatch: null }));
    assert.equal(page.store.writes, 0);
  });
});
