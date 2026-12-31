// notes-store.js over a reader store (reader-store.js's files interface) kept in memory.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { loadSystemFiles } from "./harness.mjs";

const NOTES_STORE = readFileSync(
  path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../system/notes-store.js"),
  "utf8",
);
const plain = (value) => JSON.parse(JSON.stringify(value));
const ada = { id: "teather:ada@example.com", provider: "teather", label: "Ada" };
const ANCHOR = { blockId: "b1", start: 0, end: 5, chapterHash: "h1" };

class CodedError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

/** The reader's folder: path -> { data, version }. `raceOnce` lets another device save a path just before our next write. */
function fakeFiles() {
  const files = new Map();
  let version = 0;
  const api = {
    files,
    writes: [],
    raceOnce: new Map(),
    async get(p) {
      const file = files.get(p);
      return file ? { data: structuredClone(file.data), version: file.version } : null;
    },
    async put(p, data, { ifMatch } = {}) {
      const race = api.raceOnce.get(p);
      if (race) {
        api.raceOnce.delete(p);
        files.set(p, { data: race(structuredClone(files.get(p)?.data)), version: `v${++version}` });
      }
      const current = files.get(p);
      if (ifMatch === null && current) throw new CodedError("conflict");
      if (ifMatch && (!current || current.version !== ifMatch)) throw new CodedError("conflict");
      api.writes.push(p);
      files.set(p, { data: structuredClone(data), version: `v${++version}` });
      return { version: files.get(p).version };
    },
    async list(dir) {
      const prefix = dir ? `${dir}/` : "";
      const out = { files: [], folders: new Set() };
      for (const [p, file] of files) {
        if (!p.startsWith(prefix)) continue;
        const rest = p.slice(prefix.length);
        if (rest.includes("/")) out.folders.add(rest.split("/")[0]);
        else out.files.push({ path: p, version: file.version, updatedAt: "2026-12-05T10:00:00.000Z" });
      }
      return { files: out.files, folders: [...out.folders].sort() };
    },
    async remove(p) {
      files.delete(p);
    },
  };
  return api;
}

function load({ user = ada, files = fakeFiles() } = {}) {
  const page = loadSystemFiles([], { globals: { crypto: globalThis.crypto } });
  page.window.readerStore = { user, files, onAuthChange() {} };
  page.run(NOTES_STORE);
  return { notes: page.window.notesStore, files };
}

const newNote = (setId, extra = {}) => ({
  setId,
  bookSlug: "interpretation",
  bookVersion: "alpha",
  chapterId: "3",
  kind: "highlight",
  color: "green",
  body: "",
  quote: "Hello there, world",
  anchor: ANCHOR,
  ...extra,
});

describe("notesStore", () => {
  describe("a chapter file it can't read", () => {
    const damage = {
      "isn't JSON": (file) => Object.defineProperty(file, "data", { get() { throw new SyntaxError("Unexpected token"); } }),
      "belongs to another set": (file) => { file.data = { ...file.data, setId: "someone-else" }; },
      "has no list of notes": (file) => { file.data = { ...file.data, annotations: "gone" }; },
      "is empty JSON": (file) => { file.data = null; },
    };
    for (const [how, breakIt] of Object.entries(damage)) {
      it(`is never saved over or removed when it ${how}`, async () => {
        const { notes, files } = load();
        const set = await notes.createSet({ bookSlug: "interpretation", title: "My notes" });
        const old = await notes.createAnnotation(newNote(set.id));
        const other = await notes.createAnnotation(newNote(set.id, { chapterId: "4" }));
        const p = `notes/interpretation/${set.id}/chapter-3.json`;
        breakIt(files.files.get(p));
        const before = files.files.get(p);
        files.writes.length = 0;

        assert.deepEqual(plain(await notes.listAnnotations({ bookSlug: "interpretation", chapterId: "3", setIds: [set.id] })), []);
        await assert.rejects(notes.createAnnotation(newNote(set.id)), { code: "damaged" });
        await assert.rejects(notes.editAnnotation(old, { body: "new" }), { code: "damaged" });
        await assert.rejects(notes.removeAnnotation(old), { code: "damaged" });
        await assert.rejects(notes.reanchor(other, { anchor: ANCHOR, quote: "x", chapterId: "3" }), { code: "damaged" });
        assert.equal(files.files.get(p), before);
        assert.deepEqual(files.writes, []);

        // other chapters carry on, and the note that couldn't move is still where it was
        await notes.createAnnotation(newNote(set.id, { chapterId: "4" }));
        assert.equal((await notes.listAnnotations({ bookSlug: "interpretation", chapterId: "4", setIds: [set.id] })).length, 2);
      });
    }

    it("keeps entries it doesn't understand when it saves or removes the others", async () => {
      const { notes, files } = load();
      const set = await notes.createSet({ bookSlug: "interpretation", title: "My notes" });
      const note = await notes.createAnnotation(newNote(set.id));
      const p = `notes/interpretation/${set.id}/chapter-3.json`;
      const drawing = { id: "d1", kind: "drawing", strokes: [1, 2] };
      files.files.get(p).data.annotations.push(drawing);
      await notes.editAnnotation(note, { body: "hi" });
      assert.deepEqual(files.files.get(p).data.annotations.map((e) => e.id), [note.id, "d1"]);
      await notes.removeAnnotation(note);
      assert.deepEqual(files.files.get(p).data.annotations, [drawing]);
    });
  });

  it("refuses everything when nobody is signed in", async () => {
    const { notes } = load({ user: null });
    await assert.rejects(notes.listSets("interpretation"), { code: "signed_out" });
  });

  it("creates a set, saves notes in the app's chapter-file format, and reads them back", async () => {
    const { notes, files } = load();
    assert.deepEqual(plain(await notes.listSets("interpretation")), []);
    const set = plain(await notes.createSet({ bookSlug: "interpretation", title: "My notes" }));
    assert.equal(set.role, "owner");
    assert.equal(set.ownerId, ada.id);
    assert.equal(set.annotationCount, 0);

    const note = plain(await notes.createAnnotation(newNote(set.id)));
    assert.equal(note.authorId, ada.id);
    assert.equal(note.anchorStatus, "anchored");

    const chapterPath = `notes/interpretation/${set.id}/chapter-3.json`;
    const file = files.files.get(chapterPath).data;
    assert.equal(file.format, "availabooks-notes");
    assert.equal(file.setId, set.id);
    assert.equal(file.chapterId, "3");
    assert.deepEqual(file.annotations.map((e) => e.id), [note.id]);
    assert.ok(files.files.has(`notes/interpretation/${set.id}/set.json`));

    const listed = plain(await notes.listAnnotations({ bookSlug: "interpretation", chapterId: "3", setIds: [set.id] }));
    assert.deepEqual(listed, [note]);
    assert.equal(plain(await notes.listSets("interpretation"))[0].annotationCount, 1);
    assert.deepEqual(plain(await notes.listSets("another-book")), []);
  });

  it("edits, re-anchors into another chapter, moves between sets and deletes", async () => {
    const { notes, files } = load();
    const mine = await notes.createSet({ bookSlug: "interpretation", title: "Mine" });
    const other = await notes.createSet({ bookSlug: "interpretation", title: "Other" });
    let note = await notes.createAnnotation(newNote(mine.id));

    note = await notes.editAnnotation(note, { body: "A thought" });
    assert.equal(note.kind, "note");
    assert.equal(files.files.get(`notes/interpretation/${mine.id}/chapter-3.json`).data.annotations[0].body, "A thought");

    note = await notes.reanchor(note, { status: "reanchored", quote: "Hello", chapterId: "4", anchor: ANCHOR });
    assert.equal(note.chapterId, "4");
    assert.ok(!files.files.has(`notes/interpretation/${mine.id}/chapter-3.json`), "an emptied chapter file is removed");
    assert.equal(files.files.get(`notes/interpretation/${mine.id}/chapter-4.json`).data.annotations[0].anchorStatus, "reanchored");

    note = await notes.moveAnnotation(note, other.id);
    assert.equal(note.setId, other.id);
    const counts = Object.fromEntries(plain(await notes.listSets()).map((set) => [set.title, set.annotationCount]));
    assert.deepEqual(counts, { Mine: 0, Other: 1 });

    await notes.removeAnnotation(note);
    assert.ok(!files.files.has(`notes/interpretation/${other.id}/chapter-4.json`));
    assert.equal(plain(await notes.getSet(other.id)).annotationCount, 0);
    await assert.rejects(notes.getSet("missing"), { code: "not_found" });
  });

  it("keeps another device's note saved to the same chapter meanwhile", async () => {
    const { notes, files } = load();
    const set = await notes.createSet({ bookSlug: "interpretation", title: "Mine" });
    const first = await notes.createAnnotation(newNote(set.id));
    const chapterPath = `notes/interpretation/${set.id}/chapter-3.json`;
    const theirs = { ...files.files.get(chapterPath).data.annotations[0], id: "from-the-phone" };
    files.raceOnce.set(chapterPath, (data) => ({ ...data, annotations: [...data.annotations, theirs] }));

    const second = await notes.createAnnotation(newNote(set.id, { quote: "Another passage" }));
    const ids = files.files.get(chapterPath).data.annotations.map((e) => e.id);
    assert.deepEqual(ids, [first.id, "from-the-phone", second.id]);
  });

  it("finds notes by words starting in the note or its quote", async () => {
    const { notes } = load();
    const set = await notes.createSet({ bookSlug: "interpretation", title: "Mine" });
    await notes.createAnnotation(newNote(set.id, { kind: "note", body: "Remember the interpreter's role", quote: "Hello there, world" }));
    await notes.createAnnotation(newNote(set.id, { chapterId: "5", quote: "Nothing to see" }));

    const hits = plain(await notes.search({ bookSlug: "interpretation", query: "interp rem" }));
    assert.equal(hits.length, 1);
    assert.equal(hits[0].chapterId, "3");
    assert.match(hits[0].bodySnippet, /\u0002Remember\u0003/);
    assert.deepEqual(plain(await notes.search({ bookSlug: "interpretation", query: "  " })), []);
  });

  it("finds sets the app saved before, from their folders, and writes the index", async () => {
    const files = fakeFiles();
    const setId = "6f1c0d2a-1111-4222-8333-944455556666";
    files.files.set(`notes/interpretation/${setId}/set.json`, {
      version: "a1",
      data: { format: "availabooks-note-set", id: setId, bookSlug: "interpretation", books: ["interpretation", "muse"], title: "Field notes", createdAt: 5, updatedAt: 9 },
    });
    const entry = { id: "n1", kind: "note", color: "blue", body: "x", quote: "y", anchor: ANCHOR, createdAt: 1, updatedAt: 1 };
    files.files.set(`notes/interpretation/${setId}/chapter-2.json`, {
      version: "a2",
      data: { format: "availabooks-notes", setId, chapterId: "2", annotations: [entry, { ...entry, id: "n2" }] },
    });
    files.files.set(`notes/muse/${setId}/chapter-1.json`, {
      version: "a3",
      data: { format: "availabooks-notes", setId, chapterId: "1", annotations: [{ ...entry, id: "n3" }] },
    });
    const { notes } = load({ files });

    const [set] = plain(await notes.listSets("interpretation"));
    assert.equal(set.title, "Field notes");
    assert.deepEqual(set.bookSlugs, ["interpretation", "muse"]);
    assert.equal(set.annotationCount, 3);
    assert.equal(plain(await notes.listSets("muse")).length, 1);

    const listed = plain(await notes.listAnnotations({ bookSlug: "interpretation", chapterId: "2", setIds: [setId] }));
    assert.deepEqual(listed.map((a) => [a.id, a.authorId]), [["n1", ada.id], ["n2", ada.id]]);

    // the index is written with the next change
    await notes.createSet({ bookSlug: "interpretation", title: "New" });
    const index = files.files.get("notes/sets.json").data;
    assert.deepEqual(index.sets.map((s) => s.title).sort(), ["Field notes", "New"]);
  });
});

describe("the notes file", () => {
  const chapters = [{ id: "introduction", href: "1.html" }, { id: "persona", href: "2.html" }, { id: "glossary", href: "A.html" }];
  const book = { bookSlug: "interpretation", bookVersion: "alpha", chapters, chapterId: "persona" };
  const around = { blockId: "b1", headingId: null, prefix: "Say\n", suffix: " again", start: 4, end: 9, blockText: "secret", chapterHash: "h1" };
  const file = (notes, extra = {}) => JSON.stringify({ format: "pac-notes/1", book_id: "interpretation", notes, ...extra });

  async function filled() {
    const page = load();
    const set = await page.notes.createSet({ bookSlug: "interpretation", title: "Exam" });
    await page.notes.createAnnotation(newNote(set.id, { chapterId: "persona", quote: "Hello\nthere", body: "Mine", kind: "note", anchor: around }));
    await page.notes.createAnnotation(newNote(set.id, { chapterId: "introduction", color: "pink", anchor: around }));
    await page.notes.createAnnotation(newNote(set.id, { chapterId: "gone", anchor: around }));
    return page;
  }

  it("holds the notes by chapter number, and nothing about the reader", async () => {
    const { notes } = await filled();
    const text = await notes.exportBook(book);
    const made = JSON.parse(text);
    const today = new Date().toISOString().slice(0, 10);
    assert.deepEqual({ ...made, notes: made.notes.slice(1) }, { format: "pac-notes/1", book_id: "interpretation", edition: "alpha", notes: [
      { chapter: 2, quote: "Hello there", prefix: "Say ", suffix: " again", text: "Mine", color: "green", set: "Exam", created: today },
      { quote: "Hello there, world", prefix: "Say ", suffix: " again", text: "", color: "green", set: "Exam", created: today },
    ] });
    assert.equal(made.notes[0].chapter, 1);
    assert.doesNotMatch(text, /ada|teather|secret|setId|[0-9a-f]{8}-[0-9a-f]{4}/i);
  });

  it("adds a file's notes to another account once, with new ids", async () => {
    const from = await filled();
    const text = await from.notes.exportBook(book);
    const { notes, files } = load();
    assert.deepEqual(plain(await notes.importBook({ ...book, text })), { added: 3, had: 0, unreadable: 0 });
    const [set] = plain(await notes.listSets("interpretation"));
    assert.equal(set.title, "Exam");
    assert.equal(set.annotationCount, 3);
    const here = plain(await notes.listAnnotations({ bookSlug: "interpretation", chapterId: "persona", setIds: [set.id] }));
    assert.deepEqual(here.map((a) => [a.quote, a.anchorStatus]), [["Hello there", "anchored"], ["Hello there, world", "orphaned"]]);
    const old = JSON.stringify([...from.files.files.values()]);
    for (const a of here) assert.ok(!old.includes(a.id));

    const writes = files.writes.length;
    assert.deepEqual(plain(await notes.importBook({ ...book, text })), { added: 0, had: 3, unreadable: 0 });
    assert.equal(files.writes.length, writes);
    assert.deepEqual(plain(await from.notes.importBook({ ...book, text })), { added: 0, had: 3, unreadable: 0 });
  });

  it("still knows a note it has had to place somewhere else", async () => {
    const { notes } = load();
    const text = file([{ chapter: 1, quote: "the old words", prefix: "Say ", suffix: " again", text: "" }]);
    await notes.importBook({ ...book, text });
    const [set] = await notes.listSets("interpretation");
    assert.equal(set.title, "My notes");
    const [note] = await notes.listAnnotations({ bookSlug: "interpretation", chapterId: "introduction", setIds: [set.id] });
    await notes.reanchor(note, { status: "anchored", quote: "the new words", chapterId: "persona", anchor: { ...around, prefix: "Other " } });
    assert.deepEqual(plain(await notes.importBook({ ...book, text })), { added: 0, had: 1, unreadable: 0 });
  });

  it("refuses damaged files and other books, and counts notes it can't read", async () => {
    const { notes, files } = load();
    for (const text of ["", "{", "null", file([]).replace("/1", "/2"), file([]).slice(0, -2)]) await assert.rejects(notes.importBook({ ...book, text }), { code: "not_notes" });
    await assert.rejects(notes.importBook({ ...book, text: file([], { book_id: "other" }) }), { code: "other_book" });
    assert.equal(files.writes.length, 0);
    const mixed = file([null, {}, { text: 5 }, { chapter: 1, text: "Kept", id: "tracker", color: "url(x)", account: "me" }]);
    assert.deepEqual(plain(await notes.importBook({ ...book, text: mixed })), { added: 1, had: 0, unreadable: 3 });
    assert.doesNotMatch(JSON.stringify([...files.files.values()]), /tracker|url\(x\)|account/);
  });
});
