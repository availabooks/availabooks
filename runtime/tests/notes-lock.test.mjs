// Locked notes (docs/notes-lock-plan.md): several pages over one reader's cloud, kept in memory. Made-up notes only.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { loadSystemFiles } from "./harness.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CURRENT = readFileSync(path.join(HERE, "../system/notes-store.js"), "utf8");
// The version readers had before locked notes, as pages left open still run it.
const BEFORE = readFileSync(path.join(HERE, "fixtures/notes-store-before-locking.js"), "utf8");

const plain = (value) => JSON.parse(JSON.stringify(value));
const coded = (code) => Object.assign(new Error(code), { code });
const BOOK = "interpretation";
const EMPTY_LIST = { format: "availabooks-note-sets", version: 1, sets: [] };

/** One reader's cloud: path -> { text, version, locked }. */
function cloud() {
  const files = new Map();
  let version = 0;
  return {
    files,
    write(p, text, locked) {
      files.set(p, { text, locked, version: `v${++version}` });
      return { version: `v${version}` };
    },
    json: (p) => (files.has(p) ? JSON.parse(files.get(p).text) : null),
    paths: (start) => [...files.keys()].filter((p) => p.startsWith(start)).sort(),
  };
}

/** A page. `step(op, path)` runs before and after every request, and may throw or change the cloud. */
function open(server, { source = CURRENT, key = true, canStart = true, unlock = async () => {}, step = () => {}, user = { id: "usemycloud:ada" } } = {}) {
  const page = loadSystemFiles([], { globals: { crypto: globalThis.crypto, console: { ...console, warn() {} } } });
  const request = async (op, p, run) => {
    await step(op, p, "before");
    const out = run();
    await step(op, p, "after");
    return out;
  };
  const access = (locking) => ({
    get: (p) => request("get", p, () => {
      const f = server.files.get(p);
      if (!f) return null;
      if (f.locked === "other key" && locking) throw coded("decrypt_failed");
      if (f.locked && !locking) throw new SyntaxError("Unexpected token U");
      return { data: JSON.parse(f.text), version: f.version };
    }),
    put: (p, data, { ifMatch } = {}) => request("put", p, () => {
      const f = server.files.get(p);
      if (ifMatch === null ? f : ifMatch && f?.version !== ifMatch) throw coded("conflict");
      return server.write(p, JSON.stringify(data), locking);
    }),
    remove: (p) => request("remove", p, () => { server.files.delete(p); }),
    list: (dir) => request("list", dir, () => {
      const rest = server.paths(`${dir}/`).map((p) => p.slice(dir.length + 1));
      return {
        files: rest.filter((r) => !r.includes("/")).map((r) => ({ path: `${dir}/${r}`, version: server.files.get(`${dir}/${r}`).version })),
        folders: [...new Set(rest.filter((r) => r.includes("/")).map((r) => r.split("/")[0]))],
      };
    }),
  });
  const locked = access(true);
  const withKey = (run) => (...args) => (page.key ? run(...args) : Promise.reject(coded("locked")));
  page.key = key;
  page.window.readerStore = {
    user,
    files: access(false),
    locked: {
      get open() { return page.key; },
      canStart,
      unlock: async () => { await unlock(); page.key = true; },
      files: {
        get: withKey(locked.get),
        put: withKey(locked.put),
        remove: withKey(locked.remove),
        all: (prefix) => request("list", prefix, () => server.paths(prefix).map((p) => ({ path: p, version: server.files.get(p).version, size: server.files.get(p).text.length }))),
      },
    },
    whenWritten: async () => {},
    onAuthChange(fn) { page.signedInAs = (next) => { page.window.readerStore.user = next; fn(next); }; },
  };
  page.run(source);
  page.notes = page.window.notesStore;
  return page;
}

const note = (set, chapterId, body, extra = {}) => ({
  setId: set.id, bookSlug: BOOK, chapterId, kind: "note", color: "green", body, quote: `quote ${body}`,
  anchor: { blockId: "b1", start: 0, end: 5, prefix: "", suffix: "" }, ...extra,
});

/** Another device converts: this release never does it itself, only carries on once the locked folder is there. */
const convert = (server) => server.write("notes-locked/sets.json", JSON.stringify(EMPTY_LIST), true);

/** Every note a fresh page shows, as sorted text. */
async function shown(server, options) {
  const { notes } = open(server, options);
  const file = JSON.parse(await notes.exportBook({ bookSlug: BOOK, chapters: [1, 2, 3, 4].map((n) => ({ id: String(n), href: `${n}.html` })) }));
  return file.notes.map((n) => `${n.set}/${n.chapter}/${n.text}/${n.color}`).sort();
}

/** Lets the background moves finish: until no unlocked notes file but markers is left, or `tries` runs out. */
async function settled(server, tries = 2000) {
  const left = () => server.paths("notes/").filter((p) => !server.files.get(p).text.includes('"moved"'));
  while (left().length > 0 && tries-- > 0) await new Promise((r) => setImmediate(r));
  for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
  return left();
}

async function withNotes(server = cloud(), source = CURRENT) {
  const page = open(server, { source });
  const first = await page.notes.createSet({ bookSlug: BOOK, title: "First" });
  const second = await page.notes.createSet({ bookSlug: BOOK, title: "Second" });
  const made = [];
  for (const [set, chapter, body] of [[first, "1", "one"], [first, "1", "two"], [first, "2", "three"], [second, "1", "four"], [second, "3", "дві ноти 📚"]]) {
    made.push(plain(await page.notes.createAnnotation(note(set, chapter, body))));
  }
  return { server, page, first, second, made, all: await shown(server) };
}

/** Waits for a page's background moves to end. */
async function moved(page) {
  for (let i = 0; i < 3000 && page.notes.lockStatus().moving; i++) await new Promise((r) => setImmediate(r));
  return plain(page.notes.lockStatus());
}

describe("locking, when the reader asks", () => {
  it("gets the key, moves every note, and says how it went", async () => {
    const { server, all } = await withNotes();
    const page = open(server, { key: false });
    await page.notes.listSets(BOOK);
    assert.deepEqual(plain(page.notes.lockStatus()), { canLock: true, locked: false, left: 0, moving: false, stopped: null });
    let told = 0;
    page.notes.onMoving(() => { told++; });
    await page.notes.lock();
    assert.equal(page.notes.lockStatus().locked, true);
    assert.deepEqual(await moved(page), { canLock: false, locked: true, left: 0, moving: false, stopped: null });
    assert.ok(told > 3);
    assert.deepEqual(await settled(server), []);
    assert.deepEqual(await shown(server), all);
    // from here every page keeps them there, without being asked
    assert.equal((await open(server).notes.listSets(BOOK)).length, 2);
  });

  it("works for a reader with no notes yet", async () => {
    const server = cloud();
    const page = open(server);
    await page.notes.lock();
    const set = await page.notes.createSet({ bookSlug: BOOK, title: "First" });
    await page.notes.createAnnotation(note(set, "1", "one"));
    assert.deepEqual(server.paths("notes/"), []);
    assert.deepEqual(await shown(server), ["First/1/one/green"]);
  });

  it("changes nothing if the key isn't given, can't be used here, or doesn't open what it locked", async () => {
    const { server, all } = await withNotes();
    const before = plain([...server.files]);
    await assert.rejects(open(server, { key: false, unlock: async () => { throw coded("cancelled"); } }).notes.lock(), { code: "cancelled" });
    await assert.rejects(open(server, { canStart: false }).notes.lock(), { code: "cannot_lock" });
    const step = (op, p, when) => {
      if (op === "put" && when === "after" && p === "notes-locked/sets.json") server.files.get(p).locked = "other key";
    };
    await assert.rejects(open(server, { step }).notes.lock(), { code: "decrypt_failed" });
    assert.deepEqual(plain([...server.files]), before);
    assert.deepEqual(await shown(server), all);
  });

  it("loses nothing wherever it is stopped", async () => {
    let stops = 0;
    for (let at = 1; ; at++) {
      const { server, all } = await withNotes();
      let count = 0;
      let dead = false;
      const page = open(server, { step() {
        if (dead || ++count === at) {
          dead = true;
          throw coded("network");
        }
      } });
      await page.notes.lock().catch(() => {});
      await moved(page);
      if (!dead) break;
      stops++;
      assert.deepEqual(await shown(server), all, `stopped at step ${at}`);
      await settled(server, 60);
      assert.deepEqual(await shown(server), all, `carried on after step ${at}`);
    }
    assert.ok(stops > 60, `only ${stops} steps`);
  });

  it("two devices can start at the same moment", async () => {
    for (let round = 0; round < 20; round++) {
      const { server, all } = await withNotes();
      const step = () => new Promise((r) => (Math.random() < 0.5 ? setImmediate(r) : r()));
      const pages = [open(server, { step }), open(server, { step })];
      await Promise.all(pages.map((page) => page.notes.lock()));
      await Promise.all(pages.map(moved));
      assert.deepEqual(await settled(server), []);
      assert.deepEqual(await shown(server), all, `round ${round}`);
    }
  });

  it("says why it stopped, and carries on when asked", async () => {
    const { server, all } = await withNotes();
    let full = true;
    const step = (op, p, when) => {
      if (full && op === "put" && when === "before" && p.includes("chapter-") && p.startsWith("notes-locked/")) throw coded("files_full");
    };
    const page = open(server, { step });
    await page.notes.lock();
    const stuck = await moved(page);
    assert.equal(stuck.stopped, "files_full");
    assert.ok(stuck.left >= 4);
    assert.deepEqual(await shown(server, { step }), all);
    full = false;
    await page.notes.keepLocking();
    assert.deepEqual(await moved(page), { canLock: false, locked: true, left: 0, moving: false, stopped: null });
    assert.deepEqual(await shown(server), all);
  });

  it("a list of sets that can't be opened stops everything, and is left as it is", async () => {
    for (const folder of ["notes", "notes-locked"]) {
      const { server, first } = await withNotes();
      if (folder === "notes-locked") server.write("notes-locked/sets.json", "x", "other key");
      else Object.assign(server.files.get("notes/sets.json"), { locked: "not JSON" });
      const before = plain([...server.files]);
      const page = open(server);
      await assert.rejects(page.notes.listSets(BOOK), { code: "unreadable" });
      await assert.rejects(page.notes.createAnnotation(note(first, "1", "new")), { code: "unreadable" });
      assert.deepEqual(plain([...server.files]), before);
    }
  });
});

describe("notes that aren't locked", () => {
  it("stay where they are until the reader asks", async () => {
    const { server, all } = await withNotes();
    assert.equal(all.length, 5);
    await settled(server, 5);
    assert.deepEqual(server.paths("notes-locked"), []);
    assert.ok([...server.files.values()].every((f) => !f.locked));
  });

  it("an edit to a note that has gone is an error, not a save that did nothing", async () => {
    const { page, made, server } = await withNotes();
    await page.notes.removeAnnotation(made[0]);
    const before = server.json(`notes/${BOOK}/${made[0].setId}/chapter-1.json`);
    await assert.rejects(page.notes.editAnnotation(made[0], { body: "changed" }), { code: "note_gone" });
    assert.deepEqual(server.json(`notes/${BOOK}/${made[0].setId}/chapter-1.json`), before);
  });
});

describe("locked notes", () => {
  it("without the key, say they are locked, and nothing is read as empty or saved", async () => {
    const { server, first, made } = await withNotes();
    convert(server);
    await shown(server);
    assert.deepEqual(await settled(server), []);
    const before = plain([...server.files]);
    const page = open(server, { key: false });
    for (const tried of [
      page.notes.listSets(BOOK),
      page.notes.createSet({ bookSlug: BOOK, title: "New" }),
      page.notes.createAnnotation(note(first, "1", "new")),
      page.notes.removeAnnotation(made[0]),
      page.notes.exportBook({ bookSlug: BOOK, chapters: [] }),
    ]) await assert.rejects(tried, { code: "locked" });
    assert.deepEqual(plain([...server.files]), before);
    await page.notes.unlock();
    assert.equal((await page.notes.listSets(BOOK)).length, 2);
  });

  it("are all moved, every field the same, and only markers stay behind", async () => {
    const { server, all, made, first } = await withNotes();
    const old = new Map(server.paths("notes/").map((p) => [p, server.json(p)]));
    convert(server);
    assert.deepEqual(await shown(server), all);
    assert.deepEqual(await settled(server), []);
    for (const [p, data] of old) {
      const now = server.files.get(p.replace("notes/", "notes-locked/"));
      assert.equal(now.locked, true);
      if (p.includes("chapter-")) assert.deepEqual(JSON.parse(now.text), data);
      assert.doesNotMatch(server.files.get(p).text, /quote|First|Second/);
    }
    assert.deepEqual(await shown(server), all);
    const { notes } = open(server);
    assert.deepEqual(plain(await notes.listSets(BOOK)).map((s) => [s.title, s.annotationCount]).sort(), [["First", 3], ["Second", 2]]);

    // and from then on everything is saved there
    const added = await notes.createAnnotation(note(first, "4", "five"));
    await notes.editAnnotation(made[1], { body: "two, edited" });
    await notes.removeAnnotation(made[0]);
    assert.equal(server.files.get(`notes/${BOOK}/${first.id}/chapter-4.json`), undefined);
    const after = await shown(server);
    assert.ok(after.includes("First/4/five/green") && after.includes("First/1/two, edited/green"));
    assert.equal(after.length, 5);
    assert.equal((await notes.search({ bookSlug: BOOK, query: "five" }))[0].id, added.id);
  });

  it("nothing is missing at any point the conversion can stop, before or after a request is carried out", async () => {
    let stops = 0;
    for (let at = 1; ; at++) {
      const { server, all } = await withNotes();
      convert(server);
      let count = 0;
      let dead = false;
      const step = () => {
        if (dead || ++count === at) {
          dead = true;
          throw coded("network");
        }
      };
      await shown(server, { step }).catch(() => {});
      await settled(server, 20);
      if (!dead) break;
      stops++;
      assert.deepEqual(await shown(server), all, `stopped at step ${at}`);
      assert.deepEqual(await settled(server), [], `carried on after step ${at}`);
      assert.deepEqual(await shown(server), all, `finished after step ${at}`);
    }
    assert.ok(stops > 60, `only ${stops} steps`);
  });

  it("two devices converting, while one adds, edits and deletes, lose nothing", async () => {
    for (let round = 0; round < 40; round++) {
      const { server, first, made } = await withNotes();
      convert(server);
      const pause = () => new Promise((r) => (Math.random() < 0.5 ? setImmediate(r) : r()));
      const a = open(server, { step: pause });
      const b = open(server, { step: pause });
      const save = async (run) => {
        for (let i = 0; ; i++) {
          try { return await run(); } catch (error) { if (error.code !== "conflict" || i > 20) throw error; }
        }
      };
      await Promise.all([
        a.notes.listSets(BOOK),
        save(() => b.notes.editAnnotation({ ...made[2] }, { body: "three, edited" })),
        save(() => a.notes.createAnnotation(note(first, "1", "added on a"))),
        save(() => b.notes.createAnnotation(note(first, "2", "added on b"))),
      ]);
      assert.deepEqual(await settled(server), []);
      const now = await shown(server);
      for (const text of ["one", "two", "three, edited", "four", "дві ноти 📚", "added on a", "added on b"]) {
        assert.ok(now.some((n) => n.includes(`/${text}/`)), `round ${round}: "${text}" is missing from ${now}`);
      }
    }
  });

  for (const [when, root] of [["the old file, just before its marker is left", "notes"], ["the locked file, just before it is saved", "notes-locked"]]) {
    it(`keeps a note another device saves in ${when}`, async () => {
      const { server, first, all } = await withNotes();
      convert(server);
      const rest = `${BOOK}/${first.id}/chapter-1.json`;
      const theirs = plain({ ...server.json(`notes/${rest}`) });
      const late = { ...theirs.annotations[0], id: "late", body: "just in time" };
      let raced = false;
      const step = (op, p, at) => {
        if (raced || op !== "put" || at !== "before" || p !== `${root}/${rest}`) return;
        raced = true;
        const list = root === "notes" ? [...theirs.annotations, late] : [late];
        server.write(p, JSON.stringify({ ...theirs, annotations: list }), root !== "notes");
      };
      await shown(server, { step });
      await settled(server);
      assert.ok(raced);
      assert.deepEqual(await shown(server), [...all, "First/1/just in time/green"].sort());
    });
  }

  it("a file that can't be read stays as it is, in either folder, and the others still move", async () => {
    const { server, first, second, all } = await withNotes();
    const oldPath = `notes/${BOOK}/${first.id}/chapter-2.json`;
    server.write(oldPath, "{ not json");
    server.files.get(oldPath).locked = true;       // the page's plain read fails as it does for text that isn't JSON
    const badLocked = `notes-locked/${BOOK}/${second.id}/chapter-3.json`;
    server.write(badLocked, "whatever", "other key");
    convert(server);
    const page = open(server);
    await page.notes.exportBook({ bookSlug: BOOK, chapters: [] });
    assert.deepEqual(plain(page.notes.damagedChapters(BOOK)).sort(), ["2", "3"]);
    await settled(server, 30);
    assert.equal(server.files.get(oldPath).text, "{ not json");
    assert.equal(server.files.get(badLocked).text, "whatever");
    await assert.rejects(page.notes.createAnnotation(note(second, "3", "over it?")), { code: "damaged" });
    assert.equal(server.files.get(badLocked).text, "whatever");
    // the unlocked copy of chapter 3 is still there, and still shows
    assert.ok(server.json(`notes/${BOOK}/${second.id}/chapter-3.json`).annotations.length === 1);
    assert.deepEqual(await shown(server), all.filter((n) => !n.includes("/three/")));
    assert.equal(server.json(`notes/${BOOK}/${first.id}/chapter-1.json`).moved, "notes-locked");
  });

  it("a full cloud stops the move, keeps the old file, and says so when saving", async () => {
    const { server, first, all } = await withNotes();
    convert(server);
    const step = (op, p, when) => {
      if (op === "put" && when === "before" && p.startsWith("notes-locked/")) throw coded("site_quota_exceeded");
    };
    assert.deepEqual(await shown(server, { step }), all);
    await assert.rejects(open(server, { step }).notes.createAnnotation(note(first, "1", "no room")), { code: "site_quota_exceeded" });
    assert.ok(server.paths("notes/").every((p) => !server.json(p).moved));
    assert.deepEqual(await shown(server), all);
  });

  it("never puts one reader's notes in another's cloud when they switch in the middle", async () => {
    const { server } = await withNotes();
    convert(server);
    let page;
    const writes = [];
    page = open(server, {
      step(op, p, when) {
        if (op === "get" && when === "after" && p.includes("chapter-")) page.window.readerStore.user = { id: "usemycloud:bob" };
        if (op === "put" && when === "before" && page.window.readerStore.user.id === "usemycloud:bob") writes.push(p);
      },
    });
    await page.notes.listSets(BOOK).catch(() => {});
    await settled(server, 20);
    assert.deepEqual(writes, []);
  });
});

describe("a page opened before locked notes existed", () => {
  it("can't change what was moved, and what it adds elsewhere is moved in later", async () => {
    const { server, all } = await withNotes();
    const old = open(server, { source: BEFORE });
    const [first] = (await old.notes.listSets(BOOK)).filter((s) => s.title === "First");
    const [one] = (await old.notes.listAnnotations({ bookSlug: BOOK, chapterId: "1", setIds: [first.id] })).filter((n) => n.body === "one");
    convert(server);
    await shown(server);
    assert.deepEqual(await settled(server), []);

    await assert.rejects(old.notes.editAnnotation(one, { body: "lost?" }), { code: "damaged" });
    await assert.rejects(old.notes.createAnnotation(note(first, "1", "lost?")), { code: "damaged" });
    assert.deepEqual(await shown(server), all);

    await old.notes.createAnnotation(note(first, "4", "from the old page"));
    assert.deepEqual(await shown(server), [...all, "First/4/from the old page/green"].sort());
    assert.deepEqual(await settled(server), []);
    assert.equal((await shown(server)).length, 6);
  });

  it("this version, open since before, follows the notes to the locked folder", async () => {
    const { server, page, first, made, all } = await withNotes();
    convert(server);
    await shown(server);
    assert.deepEqual(await settled(server), []);
    await page.notes.createAnnotation(note(first, "1", "after"));
    await page.notes.editAnnotation(made[0], { body: "one, edited" });
    const now = await shown(server);
    assert.equal(now.length, all.length + 1);
    assert.ok(now.includes("First/1/after/green") && now.includes("First/1/one, edited/green"));
  });
});
