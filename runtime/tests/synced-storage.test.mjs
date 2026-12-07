import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { loadSystemFiles } from "./harness.mjs";

const SYNCED_STORAGE = readFileSync(
  path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../system-files/dev/synced-storage.js"),
  "utf8",
);

const KEY = "recap:book:ch3:ch3-recap";
const ATTEMPT = { session: "K7Q2-M9XA", at: "2026-11-20T10:00:00.000Z", overall: { score: 4 } };
const LATER = { session: "P3RT-2KQB", at: "2026-11-21T10:00:00.000Z", overall: { score: 5 } };

// values come from the script's own realm, so compare them as JSON
const plain = (value) => JSON.parse(JSON.stringify(value));
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/**
 * A reader store (reader-store.js's interface) over an in-memory account. `account` maps keys to
 * { value, updatedAt, etag }; set `offline` to make it unreachable, or `conflictOnce` to have the next
 * write of a key find a newer copy there.
 */
function fakeReaderStore({ user = null } = {}) {
  const auth = new Set();
  const changes = new Set();
  const fake = {
    user,
    account: new Map(),
    calls: [],
    offline: false,
    conflictOnce: new Map(),
    etag: 0,
    ready: Promise.resolve(user),
    onAuthChange(fn) {
      auth.add(fn);
      return () => auth.delete(fn);
    },
    state: {
      async getMany(keys, options) {
        fake.calls.push({ op: "getMany", keys: [...keys], fresh: options.fresh });
        if (fake.offline) throw new Error("offline");
        return Object.fromEntries(keys.filter((key) => fake.account.has(key)).map((key) => [key, structuredClone(fake.account.get(key))]));
      },
      async setMany(items) {
        fake.calls.push({ op: "setMany", items: plain(items) });
        if (fake.offline) throw new Error("offline");
        return items.map((item) => {
          const newer = fake.conflictOnce.get(item.key);
          if (newer) {
            fake.conflictOnce.delete(item.key);
            fake.account.set(item.key, newer);
            return { key: item.key, conflict: true, current: structuredClone(newer) };
          }
          const saved = { value: plain(item.value), updatedAt: item.updatedAt, etag: `e${++fake.etag}` };
          fake.account.set(item.key, saved);
          return { key: item.key, ok: true, etag: saved.etag };
        });
      },
      onChange(fn) {
        changes.add(fn);
        return () => changes.delete(fn);
      },
    },
    signIn(next) {
      fake.user = next;
      auth.forEach((fn) => fn(next));
    },
    remoteChange(key, item) {
      if (item) fake.account.set(key, item);
      else fake.account.delete(key);
      changes.forEach((fn) => fn({ key, item }));
    },
  };
  return fake;
}

/** synced-storage.js on a page whose reader store is `readerStore`, and one store defined on it. */
function load(readerStore, { storage } = {}) {
  const page = loadSystemFiles([], {
    globals: {
      queueMicrotask,
      document: { addEventListener() {}, body: null, documentElement: null },
      ...(storage ? { localStorage: storage } : {}),
    },
  });
  page.window.readerStore = readerStore;
  page.run(SYNCED_STORAGE);
  const store = page.window.syncedStorage.define(KEY, {
    initial: () => ({ attempts: [], pending: null }),
    merge: (local, account) => ({ attempts: [...account.attempts, ...local.attempts], pending: null }),
    validate: (value) => value && Array.isArray(value.attempts),
    debounceMs: 0,
  });
  return { page, store };
}

const ada = { id: "teather:ada@example.com", provider: "teather", label: "Ada" };

describe("syncedStorage refresh()", () => {
  it("pulls the account copy again, past any cache, and tells subscribers", async () => {
    const readerStore = fakeReaderStore({ user: ada });
    const { store } = load(readerStore);
    await store.ready;
    assert.equal(store.get().attempts.length, 0);

    // another device saved an attempt
    readerStore.account.set(KEY, { value: { attempts: [ATTEMPT], pending: null }, updatedAt: "2026-11-20T10:00:01.000Z", etag: "e1" });
    const seen = [];
    store.subscribe((value) => seen.push(plain(value)));
    const result = await store.refresh();

    assert.equal(result.fromAccount, true);
    assert.deepEqual(plain(result.value.attempts), [ATTEMPT]);
    assert.deepEqual(seen, [{ attempts: [ATTEMPT], pending: null }]);
    assert.deepEqual(readerStore.calls.at(-1), { op: "getMany", keys: [KEY], fresh: true });
  });

  it("rejects when the account copy can't be reached", async () => {
    const readerStore = fakeReaderStore({ user: ada });
    const { store } = load(readerStore);
    await store.ready;
    readerStore.offline = true;
    await assert.rejects(store.refresh(), /couldn't reach the account copy/);
  });

  it("signed out, rereads this browser's copy without asking the reader store", async () => {
    const readerStore = fakeReaderStore();
    const { page, store } = load(readerStore);
    await store.ready;
    // another tab on this device saved an attempt
    page.window.localStorage.setItem(KEY, JSON.stringify({ attempts: [ATTEMPT], pending: null }));

    const result = await store.refresh();
    assert.equal(result.fromAccount, false);
    assert.deepEqual(plain(result.value.attempts), [ATTEMPT]);
    assert.deepEqual(readerStore.calls, []);
  });
});

describe("syncedStorage with the reader store", () => {
  it("on sign-in, merges work done while signed out into the account and saves it there", async () => {
    const readerStore = fakeReaderStore();
    readerStore.account.set(KEY, { value: { attempts: [ATTEMPT], pending: null }, updatedAt: "2026-11-20T10:00:00.000Z", etag: "e0" });
    const { store } = load(readerStore);
    await store.ready;
    store.set({ attempts: [LATER], pending: null });

    readerStore.signIn(ada);
    await settle();
    await settle();

    assert.deepEqual(plain(store.get().attempts), [ATTEMPT, LATER]);
    const write = readerStore.calls.find((call) => call.op === "setMany");
    assert.equal(write.items[0].key, KEY);
    assert.equal(write.items[0].ifMatch, "e0");
    assert.deepEqual(plain(readerStore.account.get(KEY).value.attempts), [ATTEMPT, LATER]);
  });

  it("merges with a newer copy the account reports, and sends the merge", async () => {
    const readerStore = fakeReaderStore({ user: ada });
    const { store } = load(readerStore);
    await store.ready;
    readerStore.conflictOnce.set(KEY, { value: { attempts: [ATTEMPT], pending: null }, updatedAt: "2026-11-20T10:00:05.000Z", etag: "e9" });
    store.set({ attempts: [LATER], pending: null });
    await settle();
    await settle();

    assert.deepEqual(plain(store.get().attempts), [ATTEMPT, LATER]);
    const writes = readerStore.calls.filter((call) => call.op === "setMany");
    assert.equal(writes.length, 2);
    assert.equal(writes[1].items[0].ifMatch, "e9");
    assert.deepEqual(plain(readerStore.account.get(KEY).value.attempts), [ATTEMPT, LATER]);
  });

  it("shows another device's change", async () => {
    const readerStore = fakeReaderStore({ user: ada });
    const { store } = load(readerStore);
    await store.ready;
    const seen = [];
    store.subscribe((value) => seen.push(plain(value)));
    readerStore.remoteChange(KEY, { value: { attempts: [ATTEMPT], pending: null }, updatedAt: "2026-11-20T10:00:01.000Z", etag: "e1" });
    assert.deepEqual(seen, [{ attempts: [ATTEMPT], pending: null }]);
  });

  it("on sign-out, drops the account's copy from this browser and goes back to the signed-out one", async () => {
    const storage = new Map();
    const localStorage = {
      getItem: (key) => (storage.has(key) ? storage.get(key) : null),
      setItem: (key, value) => storage.set(key, String(value)),
      removeItem: (key) => storage.delete(key),
      get length() {
        return storage.size;
      },
      key: (i) => [...storage.keys()][i] ?? null,
    };
    const readerStore = fakeReaderStore({ user: ada });
    readerStore.account.set(KEY, { value: { attempts: [ATTEMPT], pending: null }, updatedAt: "2026-11-20T10:00:00.000Z", etag: "e0" });
    const { store } = load(readerStore, { storage: localStorage });
    await store.ready;
    await settle();
    assert.deepEqual(plain(store.get().attempts), [ATTEMPT]);
    assert.ok([...storage.keys()].some((key) => key.startsWith(`u:${ada.id}:`)));

    readerStore.signIn(null);
    assert.deepEqual(plain(store.get().attempts), []);
    assert.ok(![...storage.keys()].some((key) => key.startsWith("u:")));
  });
});

describe("syncedStorage saving status", () => {
  it("counts keys not yet in the account, and tells listeners as that changes", async () => {
    const readerStore = fakeReaderStore({ user: ada });
    const { page, store } = load(readerStore);
    await store.ready;
    await settle();
    const seen = [];
    page.window.syncedStorage.onPending((status) => seen.push(plain(status)));

    store.set({ attempts: [ATTEMPT], pending: null });
    assert.equal(page.window.syncedStorage.pending(), 1);
    await settle();
    await settle();
    assert.equal(page.window.syncedStorage.pending(), 0);
    assert.deepEqual(seen, [{ pending: 1, failed: false }, { pending: 0, failed: false }]);
  });

  it("counts nothing signed out: nothing leaves the browser", async () => {
    const readerStore = fakeReaderStore();
    const { page, store } = load(readerStore);
    await store.ready;
    store.set({ attempts: [ATTEMPT], pending: null });
    assert.equal(page.window.syncedStorage.pending(), 0);
  });

  it("whenSaved() sends at once and resolves true when the account has it", async () => {
    const readerStore = fakeReaderStore({ user: ada });
    const { page, store } = load(readerStore);
    await store.ready;
    await settle();
    page.window.syncedStorage.define("zoom", { initial: 1 }).set(2);   // default 2 s wait before sending
    assert.equal(page.window.syncedStorage.pending(), 1);
    assert.equal(await page.window.syncedStorage.whenSaved(), true);
    assert.equal(readerStore.account.get("zoom").value, 2);
  });

  it("whenSaved() resolves false offline, keeps the change, and reports the failure", async () => {
    const readerStore = fakeReaderStore({ user: ada });
    const { page, store } = load(readerStore);
    await store.ready;
    await settle();
    const seen = [];
    page.window.syncedStorage.onPending((status) => seen.push(plain(status)));
    readerStore.offline = true;
    store.set({ attempts: [ATTEMPT], pending: null });
    assert.equal(await page.window.syncedStorage.whenSaved(), false);
    await settle();
    assert.equal(page.window.syncedStorage.pending(), 1);
    assert.deepEqual(seen.at(-1), { pending: 1, failed: true });

    readerStore.offline = false;
    assert.equal(await page.window.syncedStorage.whenSaved(), true);
    await settle();
    assert.deepEqual(seen.at(-1), { pending: 0, failed: false });
  });

  it("sends one write at a time, so a forced save never repeats one already out", async () => {
    const readerStore = fakeReaderStore({ user: ada });
    const { page, store } = load(readerStore);
    await store.ready;
    await settle();
    store.set({ attempts: [ATTEMPT], pending: null });
    const first = page.window.syncedStorage.flush();
    const second = page.window.syncedStorage.whenSaved();
    await Promise.all([first, second]);
    const writes = readerStore.calls.filter((call) => call.op === "setMany");
    assert.equal(writes.length, 1, "the second found nothing left to send");
  });

  it("doesn't count a key waiting on a conflict only another book's page can merge", async () => {
    const readerStore = fakeReaderStore({ user: ada });
    const { page, store } = load(readerStore);
    await store.ready;
    await settle();
    // a change made on another book's page, never sent
    page.window.localStorage.setItem(`u:${ada.id}:recap:other:ch1:r`, JSON.stringify({ attempts: [] }));
    const metaName = `u:${ada.id}:synced-storage:meta`;
    const meta = JSON.parse(page.window.localStorage.getItem(metaName) || "{}");
    meta["recap:other:ch1:r"] = { updatedAt: "2026-12-05T10:00:00.000Z", dirty: true, etag: "old" };
    page.window.localStorage.setItem(metaName, JSON.stringify(meta));
    readerStore.conflictOnce.set("recap:other:ch1:r", { value: { attempts: [LATER] }, updatedAt: "2026-12-05T11:00:00.000Z", etag: "e5" });
    assert.equal(page.window.syncedStorage.pending(), 1);

    assert.equal(await page.window.syncedStorage.whenSaved(), true);
    assert.equal(page.window.syncedStorage.pending(), 0);
  });
});
