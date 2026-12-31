// Notes store: a signed-in reader's highlights and notes, kept in their own
// account through the reader store (reader-store.js: their Google Drive via
// Teather, or their own useMyCloud). AvailaBooks keeps none of them.
//
// The files are the ones the AvailaBooks app used to write to a reader's
// Teather folder, so notes saved before carry over:
//
//   notes/<book>/<setId>/chapter-<id>.json   every note in that set and chapter
//   notes/<book>/<setId>/set.json            the set's details, under its home book
//   notes/sets.json                          every set, so a page needs one read to list them
//                                            (rebuilt from the folders when it is missing)
//
// Sets and notes come back in the shapes annotations.js has always used, for
// sets: { id, ownerId, role: "owner", bookSlug, bookSlugs, title, annotationCount, ... }.
//
//     notesStore.listSets(bookSlug?)                    sets covering that book (every set without one)
//     notesStore.getSet(id)                             one set, or throws code "not_found"
//     notesStore.createSet({ bookSlug, title })
//     notesStore.listAnnotations({ bookSlug, chapterId, setIds })
//     notesStore.createAnnotation({ setId, bookSlug, bookVersion, chapterId, kind, color, body, quote, anchor })
//     notesStore.editAnnotation(annotation, { body?, color? })
//     notesStore.reanchor(annotation, { status, quote, anchor, chapterId? })
//     notesStore.moveAnnotation(annotation, setId)
//     notesStore.removeAnnotation(annotation)
//     notesStore.exportBook({ bookSlug, bookVersion, chapters })   the reader's notes in that book as a notes file (text)
//     notesStore.importBook({ bookSlug, bookVersion, chapters, chapterId, text })   { added, had, unreadable }
//     notesStore.search({ bookSlug, query })            hits with \u0002…\u0003 around matching words
//     notesStore.unlock()                               from a click: opens the reader's cloud for the key to locked notes
//     notesStore.lock()                                 from a click: starts locking the reader's notes, for good
//     notesStore.lockStatus()                           { canLock, locked, left, moving, stopped }
//     notesStore.keepLocking()                          tries again to move what is left
//     notesStore.onMoving(fn)                           fn() as files are moved, and when it ends
//     notesStore.damagedChapters(bookSlug)              ids of chapters whose notes file couldn't be read
//     notesStore.onDamage(fn)                           fn() when that list changes
//
// Notes that are locked, on a browser without the key, reject with code "locked". Nothing is read or saved until
// unlock(). A file that can't be read rejects saves with "damaged" and is never saved over. Everything rejects with
// "unreadable" if that file is the list of sets.
//
// Every call needs a signed-in reader; otherwise it rejects with code "signed_out".
(function () {
    "use strict"

    const INDEX = "notes/sets.json"
    const COLORS = ["yellow", "green", "blue", "pink", "purple"]
    const STATUSES = ["anchored", "reanchored", "chapter", "orphaned"]
    const READ_MAX = 120                      // chapter files one search reads at most
    const SEARCH_LIMIT = 50
    const CHAPTER_NOTE = "Your notes and highlights in one chapter of an AvailaBooks book. You can edit them here; AvailaBooks reads them again the next time you open the chapter."
    const SET_NOTE = "A set of notes you keep on AvailaBooks: its title and the books it covers. Notes are in the chapter files beside this one."

    let index = null                          // Promise<{ sets, version }> for the signed-in reader
    let indexFor = null

    // ---- helpers ----

    function fail(code, message) {
        const error = new Error(message)
        error.code = code
        return error
    }

    function store() {
        const readerStore = window.readerStore
        if (!readerStore || !readerStore.user) throw fail("signed_out", "Sign in to keep highlights and notes.")
        return readerStore
    }

    /** A Teather-safe name (letters, digits, ".", "_", "-", at most 100 characters), as the app wrote them. */
    function safeName(name) {
        const cleaned = String(name).replace(/[^A-Za-z0-9._-]/g, "-")
        if (cleaned.length <= 100) return cleaned
        let hash = 0
        for (const ch of String(name)) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0
        const tag = hash.toString(36)
        return `${cleaned.slice(0, 40)}~${tag}~${cleaned.slice(-(100 - 42 - tag.length))}`
    }

    const paths = {
        folder: (book, setId) => `notes/${safeName(book)}/${safeName(setId)}`,
        set: (book, setId) => `${paths.folder(book, setId)}/set.json`,
        chapter: (book, setId, chapterId) => `${paths.folder(book, setId)}/${safeName(`chapter-${chapterId}.json`)}`,
    }

    const now = () => Date.now()
    const newId = () => crypto.randomUUID()

    function words(text) {
        return String(text || "").toLowerCase().match(/[\p{L}\p{N}]+/gu) || []
    }

    // ---- where the files are ----
    // Notes are in notes/. A useMyCloud reader's can be locked instead, in notes-locked/ with the same layout, so that
    // whoever hosts the cloud can't read them (docs/notes-lock-plan.md). lock() starts that when the reader asks, by
    // making notes-locked/. Wherever that is there, it is used, and whatever is still in notes/ is moved in: everything
    // at first, later the rest of a move that stopped halfway, or files a page from before the change saved. Paths in
    // this file are always the notes/ ones.

    const ROOT = "notes"
    const LOCKED_ROOT = "notes-locked"
    // Left where a moved file was, not nothing: the cloud can check a file's version when saving, but not when deleting.
    const MOVED = { format: "availabooks-notes", moved: LOCKED_ROOT }
    const MOVED_SIZE = JSON.stringify(MOVED).length
    const NOTES_FILE = /^notes\/(?:sets\.json|[^/]+\/[^/]+\/(?:set|chapter-.+)\.json)$/
    const BRING_TRIES = 5
    const BRING_AT_ONCE = 3

    let placed = null           // place()'s promise, for this reader on this page
    const bringing = new Map()  // path -> the move under way
    const damagedFiles = new Set()
    const damageListeners = new Set()
    const movingListeners = new Set()
    let known = null            // what place() found, once it has

    const lockedPath = (path) => LOCKED_ROOT + path.slice(ROOT.length)

    function say() {
        damageListeners.forEach((fn) => fn())
    }

    /** Another reader, or the same one with the key now: look again. */
    function forget() {
        index = null
        placed = null
        known = null
        bringing.clear()
        damagedFiles.clear()
    }

    /** { locked, chapters (are any locked), left: paths still to move, damaged: old files that can't be read, so stay } */
    function place() {
        if (placed) return placed
        const mine = (async () => {
            const nothing = { locked: false, chapters: false, left: new Set(), damaged: new Set() }
            const locked = store().locked
            if (!locked) return nothing
            const all = await locked.files.all(ROOT)        // both folders
            const inside = all.filter((f) => f.path.startsWith(`${LOCKED_ROOT}/`))
            if (inside.length === 0) return nothing
            return {
                locked: true,
                chapters: inside.some((f) => /\/chapter-[^/]+$/.test(f.path)),
                left: new Set(all.filter((f) => NOTES_FILE.test(f.path) && f.size !== MOVED_SIZE).map((f) => f.path)),
                damaged: new Set(),
            }
        })()
        placed = mine
        mine.then((at) => { if (placed === mine) known = at }, () => {})
        mine.catch(() => { if (placed === mine) placed = null })
        return mine
    }

    /** The locked files, or an error the page can act on. */
    function lockedFiles() {
        const locked = store().locked
        if (!locked || !locked.open) throw fail("locked", "Your notes are locked. Unlock your cloud to use them.")
        return locked.files
    }

    async function getFile(path) {
        if ((await place()).locked) return lockedFiles().get(lockedPath(path))
        const got = await store().files.get(path)
        if (got && got.data && got.data.moved) throw fail("moved", "These notes were locked on another device.")
        return got
    }

    async function putFile(path, data, options) {
        return (await place()).locked ? lockedFiles().put(lockedPath(path), data, options) : store().files.put(path, data, options)
    }

    async function removeFile(path) {
        return (await place()).locked ? lockedFiles().remove(lockedPath(path)) : store().files.remove(path)
    }

    /** As files.list, with what is still in the old folder. */
    async function listDir(dir) {
        const at = await place()
        if (!at.locked) return store().files.list(dir)
        const all = await lockedFiles().all(`${lockedPath(dir)}/`)
        const names = new Set([...all.map((f) => ROOT + f.path.slice(LOCKED_ROOT.length)), ...at.left, ...at.damaged])
        const files = []
        const folders = new Set()
        for (const path of names) {
            if (!path.startsWith(`${dir}/`)) continue
            const rest = path.slice(dir.length + 1)
            if (rest.includes("/")) folders.add(rest.split("/")[0])
            else files.push({ path })
        }
        return { files, folders: [...folders].sort() }
    }

    /** Runs `fn` again if the notes turn out to have been locked on another device since this page looked. */
    const following = (fn) => async (...args) => {
        try {
            return await fn(...args)
        } catch (error) {
            if (!error || error.code !== "moved") throw error
            forget()
            return fn(...args)
        }
    }

    // ---- moving old files into the locked folder ----

    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
    const entryKey = (e) => (e && typeof e.id === "string" ? e.id : JSON.stringify(e))
    const changedAt = (e) => Number(e && e.updatedAt) || 0

    /** Both lists' notes, by id; of one that is in both, the newer edit. */
    function mergeEntries(kept, old) {
        const byKey = new Map(kept.map((e) => [entryKey(e), e]))
        for (const e of old) {
            const mine = byKey.get(entryKey(e))
            if (mine === undefined || changedAt(e) > changedAt(mine)) byKey.set(entryKey(e), e)
        }
        return [...byKey.values()]
    }

    /**
     * Both lists' sets. One that is in both keeps the locked list's details: a page from before the change, finding its
     * list gone, makes a new one from the folders, with sets called "My notes".
     */
    function mergeSets(kept, old) {
        const books = (entry) => entry.bookSlugs || [entry.bookSlug]
        const merged = new Map(kept.map((entry) => [entry.id, entry]))
        for (const entry of old) {
            const mine = merged.get(entry.id)
            merged.set(entry.id, mine ? { ...mine, bookSlugs: [...new Set([...books(mine), ...books(entry)])] } : entry)
        }
        return [...merged.values()]
    }

    /** What the locked file should hold, given what it holds (or null) and the old file; null if the old one is damaged. */
    function mergeFile(path, kept, old) {
        if (!old || typeof old !== "object") return null
        if (path === INDEX) {
            return Array.isArray(old.sets) ? { ...old, ...kept, sets: mergeSets((kept && kept.sets) || [], old.sets) } : null
        }
        const setId = path.split("/")[2]
        if (path.endsWith("/set.json")) {
            if (old.id !== setId) return null
            return kept || old
        }
        if (safeName(old.setId) !== setId || !Array.isArray(old.annotations)) return null
        return { ...old, ...kept, annotations: mergeEntries((kept && kept.annotations) || [], old.annotations) }
    }

    /**
     * Moves one old file into the locked folder: saves the locked copy, reads it back and compares, and only then
     * leaves the marker, over the very version it read. Stopping anywhere leaves every note in one place or both.
     */
    function bring(path) {
        if (!bringing.has(path)) {
            const move = bringNow(path).finally(() => { if (bringing.get(path) === move) bringing.delete(path) })
            bringing.set(path, move)
        }
        return bringing.get(path)
    }

    async function bringNow(path) {
        const reader = store().user.id
        const at = await place()
        if (!at.left.has(path)) return
        const target = lockedFiles()
        const oldFiles = store().files
        // the reader store saves to whoever is signed in now: never put one reader's notes in another's cloud
        const sameReader = () => {
            if (store().user.id !== reader) throw fail("signed_out", "Another reader signed in.")
        }
        for (let attempt = 0; attempt < BRING_TRIES; attempt++) {
            const old = await oldFiles.get(path).catch((error) => {
                if (error && error.name === "SyntaxError") return { data: null }
                throw error
            })
            if (!old || (old.data && old.data.moved)) {
                at.left.delete(path)
                return
            }
            if (!mergeFile(path, null, old.data)) {
                at.left.delete(path)
                at.damaged.add(path)
                return
            }
            const kept = await target.get(lockedPath(path)).catch((error) => {
                if (error && (error.name === "SyntaxError" || error.code === "decrypt_failed")) throw fail("damaged", "The locked file can't be read.")
                throw error
            })
            if (kept && !mergeFile(path, null, kept.data)) throw fail("damaged", "The locked file can't be read.")
            // the locked list is missing but there are locked notes: readIndex finds their sets again first
            if (!kept && path === INDEX && at.chapters) throw fail("index_missing", "The list of note sets has to be made again.")
            const merged = mergeFile(path, kept && kept.data, old.data)
            try {
                sameReader()
                if (!kept || !same(merged, kept.data)) {
                    await target.put(lockedPath(path), merged, { ifMatch: kept ? kept.version : null })
                }
                const back = await target.get(lockedPath(path))
                // nothing in the old file may be missing from, or newer than, what was saved
                if (!back || !mergeFile(path, null, back.data) || !same(mergeFile(path, back.data, old.data), back.data)) continue
                sameReader()
                await oldFiles.put(path, MOVED, { ifMatch: old.version })
            } catch (error) {
                if (error && error.code === "conflict") continue
                throw error
            }
            at.left.delete(path)
            // Notes a page from before the change added. The first time a chapter moves, its set's count has them already.
            sameReader()
            const added = kept && kept.data.annotations ? merged.annotations.length - kept.data.annotations.length : 0
            if (added > 0) await countIn(old.data.setId, added).catch((error) => console.warn("notes-store: couldn't count moved notes", error))
            return
        }
        throw fail("conflict", "These notes keep changing on another device.")
    }

    /** Moves the rest in the background, once at a time. Until then they show from where they are. */
    function bringRest(at) {
        if (!at.moving) {
            at.stopped = null
            at.moving = bringAll(at).finally(() => {
                at.moving = null
                sayMoving()
            })
            sayMoving()
        }
        return at.moving
    }

    function sayMoving() {
        movingListeners.forEach((fn) => fn())
    }

    async function bringAll(at) {
        const queue = [...at.left].filter((path) => path !== INDEX)
        const work = async () => {
            while (queue.length > 0 && placed && (await placed) === at) {
                const path = queue.shift()
                try {
                    await bring(path)
                    sayMoving()
                } catch (error) {
                    console.warn("notes-store: couldn't lock a file yet", error)
                    if (!at.stopped || at.stopped === "damaged") at.stopped = (error && error.code) || "unknown"
                    // one bad file doesn't hold up the others; a full or unreachable cloud does
                    if (error && error.code !== "damaged" && error.code !== "conflict") queue.length = 0
                }
            }
        }
        await Promise.all(Array.from({ length: BRING_AT_ONCE }, work))
    }

    // ---- locking, when the reader asks ----

    /**
     * From a click: gets the key if this browser hasn't got it, makes the locked folder, and starts moving the notes in.
     * Resolves once the notes are being used from there; the move goes on in the background (lockStatus, onMoving).
     */
    async function lock() {
        const reader = store().user.id
        const locked = store().locked
        if (!locked || !locked.canStart) throw fail("cannot_lock", "Notes can't be locked here.")
        if (!locked.open) await locked.unlock()        // opens a window, so nothing may wait before it
        if (store().user.id !== reader) throw fail("signed_out", "Another reader signed in.")
        // saves under way go to the old folder: let them land, so the listing below has them
        await store().whenWritten()
        const list = lockedPath(INDEX)
        const there = (await locked.files.all(`${LOCKED_ROOT}/`)).length > 0
        if (!there) {
            await locked.files.put(list, { format: "availabooks-note-sets", version: 1, sets: [] }, { ifMatch: null }).catch((error) => {
                if (!error || error.code !== "conflict") throw error        // another device is starting too
            })
            // Nothing has moved yet. If this doesn't open again, take it back, so the notes stay as they were.
            try {
                const back = await locked.files.get(list)
                if (!back || !Array.isArray(back.data.sets)) throw fail("decrypt_failed", "The locked file didn't open again.")
            } catch (error) {
                if (error && (error.code === "decrypt_failed" || error.name === "SyntaxError")) await locked.files.remove(list)
                throw error
            }
        }
        forget()
        await readIndex()
    }

    /**
     * { canLock, locked, left, moving, stopped }: `left` files not moved yet, `stopped` the error code that ended the
     * last try, if one did. Known once the notes have been listed.
     */
    function lockStatus() {
        const locked = window.readerStore && window.readerStore.user && window.readerStore.locked
        return {
            canLock: Boolean(locked && known && !known.locked && locked.canStart),
            locked: Boolean(known && known.locked),
            left: known ? known.left.size : 0,
            moving: Boolean(known && known.moving),
            stopped: (known && known.stopped) || null,
        }
    }

    /** Tries again to move what is left. */
    async function keepLocking() {
        const at = await place()
        if (!at.locked) return
        await bring(INDEX).catch((error) => { at.stopped = (error && error.code) || "unknown" })
        await bringRest(at)
        index = null
    }

    // ---- the set index ----

    function toSet(entry, user) {
        const books = Array.isArray(entry.bookSlugs) && entry.bookSlugs.length ? entry.bookSlugs : [entry.bookSlug]
        return {
            id: entry.id,
            ownerId: user.id,
            role: "owner",
            bookSlug: entry.bookSlug,
            bookSlugs: books,
            title: entry.title || "My notes",
            description: entry.description || "",
            visibility: "private",
            storage: "reader",
            annotationCount: Number(entry.annotationCount) || 0,
            createdAt: Number(entry.createdAt) || 0,
            updatedAt: Number(entry.updatedAt) || 0,
        }
    }

    function indexEntry(set) {
        const { id, bookSlug, bookSlugs, title, description, annotationCount, createdAt, updatedAt } = set
        return { id, bookSlug, bookSlugs, title, description, annotationCount, createdAt, updatedAt }
    }

    async function readIndex() {
        const readerStore = store()
        if (index && indexFor === readerStore.user.id) return index
        indexFor = readerStore.user.id
        index = (async () => {
            const at = await place()
            // if the old list can't be moved now, it is still read below
            if (at.locked) await bring(INDEX).catch((error) => console.warn("notes-store: couldn't lock the list of note sets", error))
            const got = await getFile(INDEX).catch((error) => {
                // damaged, or locked with a key this cloud no longer has: nothing is made again over it
                if (error && (error.name === "SyntaxError" || error.code === "decrypt_failed")) throw fail("unreadable", "The list of note sets can't be opened.")
                throw error
            })
            const listed = Boolean(got && got.data && Array.isArray(got.data.sets))
            let sets = listed ? got.data.sets : await rebuildIndex()
            if (at.left.has(INDEX)) {
                const old = await store().files.get(INDEX).catch(() => null)
                if (old && old.data && Array.isArray(old.data.sets)) sets = mergeSets(sets, old.data.sets)
            }
            if (at.locked) void bringRest(at)
            return { sets, version: got ? got.version : null }
        })()
        index.catch(() => { index = null })
        return index
    }

    /**
     * No index yet (notes saved by the app, or a new reader): finds every set from the folders, with titles from
     * set.json where there is one and counts from the chapter files.
     */
    async function rebuildIndex() {
        const files = { get: getFile, list: listDir }
        const found = new Map()
        const { folders: books } = await files.list("notes")
        for (const book of books) {
            const { folders: setIds } = await files.list(`notes/${book}`)
            for (const setId of setIds) {
                const listing = await files.list(`notes/${book}/${setId}`)
                const entry = found.get(setId) || { id: setId, bookSlug: book, bookSlugs: [], title: "", annotationCount: 0, createdAt: 0, updatedAt: 0 }
                if (!entry.bookSlugs.includes(book)) entry.bookSlugs.push(book)
                for (const file of listing.files) {
                    const name = file.path.split("/").pop()
                    if (name === "set.json") {
                        const set = await files.get(file.path).catch(() => null)
                        const data = set && set.data
                        if (data && data.id === setId) {
                            entry.title = data.title || entry.title
                            entry.description = data.description || ""
                            entry.bookSlug = data.bookSlug || entry.bookSlug
                            if (Array.isArray(data.books)) entry.bookSlugs = [...new Set([...data.books, ...entry.bookSlugs])]
                            entry.createdAt = Number(data.createdAt) || entry.createdAt
                            entry.updatedAt = Number(data.updatedAt) || entry.updatedAt
                        }
                    } else if (/^chapter-.+\.json$/.test(name) && !/\.edited-[0-9TZ]+\.json$/.test(name)) {
                        const chapter = await readChapter(file.path, setId).catch(() => null)
                        entry.annotationCount += chapter ? chapter.entries.length : 0
                    }
                }
                found.set(setId, entry)
            }
        }
        const sets = [...found.values()].filter((entry) => entry.annotationCount > 0 || entry.title)
        for (const entry of sets) {
            if (!entry.title) entry.title = "My notes"
            entry.bookSlugs = [entry.bookSlug, ...entry.bookSlugs.filter((book) => book !== entry.bookSlug)]
        }
        return sets
    }

    /** Applies `change` to the index's sets and saves it, retrying once if another device saved it meanwhile. */
    async function updateIndex(change) {
        for (let attempt = 0; ; attempt++) {
            const current = await readIndex()
            const sets = change(current.sets.map((entry) => ({ ...entry })))
            try {
                const saved = await putFile(INDEX, { format: "availabooks-note-sets", version: 1, sets }, { ifMatch: current.version })
                index = Promise.resolve({ sets, version: saved.version })
                return sets
            } catch (error) {
                index = null
                if (attempt === 0 && error && error.code === "conflict") continue
                throw error
            }
        }
    }

    async function findSet(setId) {
        const entry = (await readIndex()).sets.find((set) => set.id === setId)
        if (!entry) throw fail("not_found", "That note set isn't there any more.")
        return entry
    }

    async function writeSetFile(entry) {
        await putFile(paths.set(entry.bookSlug, entry.id), {
            format: "availabooks-note-set",
            version: 1,
            note: SET_NOTE,
            id: entry.id,
            bookSlug: entry.bookSlug,
            books: entry.bookSlugs,
            title: entry.title,
            description: entry.description || "",
            visibility: "private",
            createdAt: entry.createdAt,
            updatedAt: entry.updatedAt,
        }).catch((error) => console.warn("notes-store: couldn't save set.json", error))
    }

    /** Counts a note added to (+1) or taken from (-1) a set, and records a book it now covers. */
    function countIn(setId, delta, bookSlug) {
        return updateIndex((sets) => sets.map((entry) => {
            if (entry.id !== setId) return entry
            const books = entry.bookSlugs || [entry.bookSlug]
            return {
                ...entry,
                annotationCount: Math.max(0, (Number(entry.annotationCount) || 0) + delta),
                bookSlugs: bookSlug && !books.includes(bookSlug) ? [...books, bookSlug] : books,
                updatedAt: now(),
            }
        }))
    }

    // ---- chapter files ----

    function validEntry(e) {
        return Boolean(e) && typeof e.id === "string" && (e.kind === "highlight" || e.kind === "note") &&
            typeof e.color === "string" && e.anchor && typeof e.anchor === "object"
    }

    /**
     * One chapter file's notes, or null if there is no file. A file that can't be read as this set's notes shows
     * none, so the rest of the page still works, but it is marked `damaged` and never saved over (updateChapter):
     * the notes in it may still be recoverable. `others` are entries this version doesn't understand, kept as they are.
     */
    async function readChapter(path, setId) {
        const at = await place()
        const main = await openChapter(() => getFile(path), setId)
        // a file still in the old folder shows with the locked one until it is moved (bring)
        const old = at.left.has(path) ? await openChapter(() => store().files.get(path), setId) : null
        const broken = Boolean((main && main.damaged) || (old && old.damaged) || at.damaged.has(path))
        if (broken !== damagedFiles.has(path)) {
            if (broken) damagedFiles.add(path)
            else damagedFiles.delete(path)
            say()
        }
        if (!old || old.damaged) return main || (broken ? old : null)
        if (!main) return { ...old, version: null }
        return { ...main, entries: mergeEntries(main.entries, old.entries), others: mergeEntries(main.others, old.others) }
    }

    async function openChapter(get, setId) {
        const damaged = { entries: [], others: [], version: undefined, chapterId: null, damaged: true }
        let got
        try {
            got = await get()
        } catch (error) {
            // not JSON, or locked with a key this cloud no longer has
            if (error && (error.name === "SyntaxError" || error.code === "decrypt_failed")) return damaged
            throw error
        }
        if (!got || (got.data && got.data.moved)) return null
        const data = got.data || {}
        if (data.setId !== setId || !Array.isArray(data.annotations)) return damaged
        return {
            entries: data.annotations.filter(validEntry),
            others: data.annotations.filter((e) => !validEntry(e)),
            version: got.version,
            chapterId: typeof data.chapterId === "string" ? data.chapterId : null,
        }
    }

    function toAnnotation(set, bookSlug, chapterId, e, user) {
        return {
            id: e.id,
            setId: set.id,
            authorId: user.id,
            bookSlug,
            bookVersion: typeof e.bookVersion === "string" ? e.bookVersion : "",
            chapterId,
            kind: e.kind,
            color: COLORS.includes(e.color) ? e.color : "yellow",
            body: typeof e.body === "string" ? e.body : "",
            quote: typeof e.quote === "string" ? e.quote : "",
            originalQuote: typeof e.originalQuote === "string" ? e.originalQuote : "",
            anchor: e.anchor,
            anchorStatus: STATUSES.includes(e.anchorStatus) ? e.anchorStatus : "anchored",
            createdAt: Number(e.createdAt) || 0,
            updatedAt: Number(e.updatedAt) || 0,
        }
    }

    function toEntry(a) {
        return {
            id: a.id,
            kind: a.kind,
            color: a.color,
            body: a.body,
            quote: a.quote,
            originalQuote: a.originalQuote,
            anchor: a.anchor,
            anchorStatus: a.anchorStatus,
            bookVersion: a.bookVersion,
            createdAt: a.createdAt,
            updatedAt: a.updatedAt,
        }
    }

    /** Applies `change` to one chapter file, retrying once if it changed meanwhile. An empty result removes the file. */
    async function updateChapter(set, bookSlug, chapterId, change) {
        const path = paths.chapter(bookSlug, set.id, chapterId)
        await bring(path)
        for (let attempt = 0; ; attempt++) {
            const current = await readChapter(path, set.id)
            if (current && current.damaged) throw fail("damaged", "This chapter's notes file can't be read, so it wasn't changed.")
            const next = [...change(current ? [...current.entries] : []), ...(current ? current.others : [])]
            try {
                if (next.length === 0) {
                    if (current) await removeFile(path)
                    return
                }
                await putFile(path, {
                    format: "availabooks-notes",
                    version: 1,
                    note: CHAPTER_NOTE,
                    setId: set.id,
                    setTitle: set.title,
                    bookSlug,
                    chapterId,
                    annotations: next,
                }, { ifMatch: current ? current.version : null })   // a version-less file (older Teather) saves over it
                return
            } catch (error) {
                if (attempt === 0 && error && error.code === "conflict") continue
                throw error
            }
        }
    }

    /** Every note of one set in one book, in reading order. */
    async function listBook(set, bookSlug) {
        const user = store().user
        const folder = paths.folder(bookSlug, set.id)
        const listing = await listDir(folder)
        const names = listing.files
            .map((file) => file.path.split("/").pop())
            .filter((name) => /^chapter-.+\.json$/.test(name) && !/\.edited-[0-9TZ]+\.json$/.test(name))
            .slice(0, READ_MAX)
        const chapters = await Promise.all(names.map((name) => readChapter(`${folder}/${name}`, set.id)))
        const out = []
        chapters.forEach((chapter, i) => {
            const id = (chapter && chapter.chapterId) || names[i].replace(/^chapter-/, "").replace(/\.json$/, "")
            for (const e of (chapter && chapter.entries) || []) out.push(toAnnotation(set, bookSlug, id, e, user))
        })
        return out.sort((a, b) => (a.chapterId === b.chapterId ? a.createdAt - b.createdAt : a.chapterId < b.chapterId ? -1 : 1))
    }

    // ---- sets ----

    async function listSets(bookSlug) {
        const user = store().user
        const { sets } = await readIndex()
        return sets
            .filter((entry) => !bookSlug || (entry.bookSlugs || [entry.bookSlug]).includes(bookSlug))
            .map((entry) => toSet(entry, user))
            .sort((a, b) => b.updatedAt - a.updatedAt)
    }

    async function getSet(setId) {
        return toSet(await findSet(setId), store().user)
    }

    async function createSet({ bookSlug, title }) {
        const user = store().user
        const at = now()
        const entry = {
            id: newId(),
            bookSlug,
            bookSlugs: [bookSlug],
            title: String(title || "My notes").trim().slice(0, 120) || "My notes",
            description: "",
            annotationCount: 0,
            createdAt: at,
            updatedAt: at,
        }
        await updateIndex((sets) => [...sets, entry])
        await writeSetFile(entry)
        return toSet(entry, user)
    }

    // ---- notes ----

    async function listAnnotations({ bookSlug, chapterId, setIds }) {
        const user = store().user
        const { sets } = await readIndex()
        const chosen = sets.filter((entry) => setIds.includes(entry.id))
        const chapters = await Promise.all(chosen.map((set) =>
            readChapter(paths.chapter(bookSlug, set.id, chapterId), set.id)
                .then((chapter) => ((chapter && chapter.entries) || []).map((e) => toAnnotation(set, bookSlug, chapterId, e, user)))))
        return chapters.flat()
    }

    async function createAnnotation(input, id) {
        const user = store().user
        const set = await findSet(input.setId)
        const at = now()
        const annotation = {
            id,
            setId: set.id,
            authorId: user.id,
            bookSlug: input.bookSlug,
            bookVersion: input.bookVersion || "",
            chapterId: String(input.chapterId),
            kind: input.kind === "note" ? "note" : "highlight",
            color: COLORS.includes(input.color) ? input.color : "yellow",
            body: String(input.body || ""),
            quote: String(input.quote || ""),
            originalQuote: String(input.quote || ""),
            anchor: input.anchor,
            anchorStatus: "anchored",
            createdAt: at,
            updatedAt: at,
        }
        await updateChapter(set, annotation.bookSlug, annotation.chapterId, (entries) => [
            ...entries.filter((e) => e.id !== annotation.id),
            toEntry(annotation),
        ])
        await countIn(set.id, 1, annotation.bookSlug)
        return annotation
    }

    /** Puts a changed note in place of itself. One that has gone since is an error, not a save that did nothing. */
    const replacing = (changed) => (entries) => {
        if (!entries.some((e) => e.id === changed.id)) throw fail("note_gone", "That note isn't there any more.")
        return entries.map((e) => (e.id === changed.id ? toEntry(changed) : e))
    }

    async function editAnnotation(annotation, changes) {
        const set = await findSet(annotation.setId)
        const kind = changes.body === undefined ? annotation.kind : String(changes.body).trim() ? "note" : "highlight"
        const edited = {
            ...annotation,
            body: changes.body === undefined ? annotation.body : String(changes.body),
            color: changes.color && COLORS.includes(changes.color) ? changes.color : annotation.color,
            kind,
            updatedAt: now(),
        }
        await updateChapter(set, annotation.bookSlug, annotation.chapterId, replacing(edited))
        return edited
    }

    /** Records where the reader found the note again; a new chapter moves it to that chapter's file. */
    async function reanchor(annotation, change) {
        const set = await findSet(annotation.setId)
        const moved = {
            ...annotation,
            anchor: change.anchor,
            quote: change.quote,
            anchorStatus: STATUSES.includes(change.status) ? change.status : annotation.anchorStatus,
            chapterId: change.chapterId ? String(change.chapterId) : annotation.chapterId,
            updatedAt: now(),
        }
        if (moved.chapterId === annotation.chapterId) {
            await updateChapter(set, annotation.bookSlug, annotation.chapterId, replacing(moved))
            return moved
        }
        await updateChapter(set, moved.bookSlug, moved.chapterId, (entries) => [
            ...entries.filter((e) => e.id !== moved.id),
            toEntry(moved),
        ])
        await updateChapter(set, annotation.bookSlug, annotation.chapterId, (entries) => entries.filter((e) => e.id !== annotation.id))
        return moved
    }

    async function moveAnnotation(annotation, setId) {
        const from = await findSet(annotation.setId)
        const to = await findSet(setId)
        const moved = { ...annotation, setId: to.id, updatedAt: now() }
        await updateChapter(to, moved.bookSlug, moved.chapterId, (entries) => [
            ...entries.filter((e) => e.id !== moved.id),
            toEntry(moved),
        ])
        await updateChapter(from, annotation.bookSlug, annotation.chapterId, (entries) => entries.filter((e) => e.id !== annotation.id))
        await countIn(to.id, 1, moved.bookSlug)
        await countIn(from.id, -1)
        return moved
    }

    async function removeAnnotation(annotation) {
        const set = await findSet(annotation.setId)
        await updateChapter(set, annotation.bookSlug, annotation.chapterId, (entries) => entries.filter((e) => e.id !== annotation.id))
        await countIn(set.id, -1)
    }

    // ---- the notes file ----
    // PAC's notes file (availabooks/pac, spec "Notes file"): one book's notes, which the reader can carry to another
    // site that has the book. Made and read in the browser only. It never names the reader, their storage or where it
    // came from, and only the fields named here are read, so no identifier can travel in one.

    const FILE_FORMAT = "pac-notes/1"
    const FILE_MAX_NOTES = 10000
    const FILE_LIMITS = { quote: 200000, prefix: 200, suffix: 200, text: 200000, set: 200 }

    const oneSpaced = (text) => String(text || "").replace(/\s+/g, " ")
    const close = (text) => String(text || "").replace(/\s+/g, "")

    /** Chapter id -> number as the file counts them: N for the page N.html, then the other pages in order. */
    function chapterNumbers(chapters) {
        const numbers = new Map()
        const others = []
        let last = 0
        for (const chapter of chapters || []) {
            const page = /^(\d+)\.html$/.exec(chapter.href || `${chapter.id}.html`)
            if (!page) { others.push(chapter); continue }
            numbers.set(String(chapter.id), Number(page[1]))
            last = Math.max(last, Number(page[1]))
        }
        for (const chapter of others) numbers.set(String(chapter.id), ++last)
        return numbers
    }

    async function allInBook(bookSlug) {
        const sets = await listSets(bookSlug)
        return (await Promise.all(sets.map(async (set) => (await listBook(set, bookSlug)).map((a) => ({ set, a }))))).flat()
    }

    async function exportBook({ bookSlug, bookVersion, chapters }) {
        const numbers = chapterNumbers(chapters)
        const all = (await allInBook(bookSlug)).map(({ set, a }) => ({ set, a, chapter: numbers.get(a.chapterId) }))
        all.sort((x, y) => (x.chapter || Infinity) - (y.chapter || Infinity) || (x.a.anchor.start || 0) - (y.a.anchor.start || 0) || 0)
        const list = all.map(({ set, a, chapter }) => {
            const quote = a.anchorStatus === "chapter" ? "" : oneSpaced(a.quote).trim()
            // A chapter note that once marked a passage keeps the passage's words with it.
            const lost = a.anchorStatus === "chapter" && a.quote ? `“${oneSpaced(a.quote).trim()}”\n\n` : ""
            return {
                ...(chapter ? { chapter } : {}),
                quote,
                prefix: quote ? oneSpaced(a.anchor.prefix) : "",
                suffix: quote ? oneSpaced(a.anchor.suffix) : "",
                text: lost + a.body,
                color: a.color,
                set: set.title,
                created: new Date(a.createdAt || a.updatedAt || now()).toISOString().slice(0, 10),
            }
        })
        const edition = /^[0-9A-Za-z.-]+$/.test(bookVersion || "") ? { edition: bookVersion } : {}
        return JSON.stringify({ format: FILE_FORMAT, book_id: bookSlug, ...edition, notes: list }, null, 1)
    }

    function readNotesFile(text, bookSlug) {
        let file = null
        try { file = JSON.parse(String(text).replace(/^\uFEFF/, "")) } catch (error) { /* reported below */ }
        if (!file || file.format !== FILE_FORMAT || !Array.isArray(file.notes) || file.notes.length > FILE_MAX_NOTES) {
            throw fail("not_notes", "That isn't a notes file, or it is damaged.")
        }
        if (file.book_id !== bookSlug) throw fail("other_book", "Those notes are for a different book.")
        const readable = file.notes.filter((n) => n && typeof n === "object" &&
            Object.entries(FILE_LIMITS).every(([key, max]) => n[key] === undefined || (typeof n[key] === "string" && n[key].length <= max)) &&
            (n.chapter === undefined || (Number.isInteger(n.chapter) && n.chapter > 0)) &&
            ((n.quote || "").trim() || (n.text || "").trim()))
        return { readable, unreadable: file.notes.length - readable.length }
    }

    /**
     * Adds a notes file's notes that this book doesn't have yet. Each gets a new id and goes in the reader's set with
     * its set's title, made if there is none. Its passage is found when its chapter is next opened (annotations.js), so
     * a note whose words are gone ends up with the Detached notes. One whose chapter isn't here starts there, in `chapterId`.
     */
    async function importBook({ bookSlug, bookVersion, chapters, chapterId, text }) {
        const { readable, unreadable } = readNotesFile(text, bookSlug)
        const ids = new Map([...chapterNumbers(chapters)].map(([id, number]) => [number, id]))
        const strict = (chapter, quote, body, prefix, suffix) =>
            JSON.stringify([chapter, close(quote), close(body), quote ? close(prefix).slice(-8) : "", quote ? close(suffix).slice(0, 8) : ""])
        const loose = (quote, body) => JSON.stringify([close(quote), close(body)])
        const have = new Set()
        const words = new Set()        // the same words anywhere in the book, for a note whose chapter isn't known
        const moved = new Set()        // notes whose words or place changed after they were made
        for (const { a } of await allInBook(bookSlug)) {
            have.add(strict(a.chapterId, a.quote, a.body, a.anchor.prefix, a.anchor.suffix))
            words.add(loose(a.quote, a.body))
            if (a.quote !== a.originalQuote || a.anchorStatus === "reanchored" || a.anchorStatus === "orphaned") moved.add(loose(a.originalQuote, a.body))
        }

        const at = now()
        const groups = new Map()       // set title -> chapter id -> entries
        let added = 0
        for (const n of readable) {
            const chapter = ids.get(n.chapter)
            const quote = oneSpaced(n.quote).trim()
            const body = n.text || ""
            const key = strict(chapter || "", quote, body, n.prefix, n.suffix)
            if (have.has(key) || (quote && moved.has(loose(quote, body))) || (!chapter && words.has(loose(quote, body)))) continue
            have.add(key)
            added++
            const made = /^\d{4}-\d{2}-\d{2}$/.test(n.created || "") ? Date.parse(n.created) : NaN
            const title = (n.set || "").trim().slice(0, 120) || "My notes"
            if (!groups.has(title)) groups.set(title, new Map())
            const byChapter = groups.get(title)
            const home = chapter || String(chapterId)
            if (!byChapter.has(home)) byChapter.set(home, [])
            byChapter.get(home).push({
                id: newId(),
                kind: body.trim() ? "note" : "highlight",
                color: COLORS.includes(n.color) ? n.color : "yellow",
                body,
                quote,
                originalQuote: quote,
                anchor: { blockId: null, headingId: null, prefix: oneSpaced(n.prefix), suffix: oneSpaced(n.suffix), start: 0, end: 0, blockText: "", chapterHash: null },
                anchorStatus: !quote ? "chapter" : chapter ? "anchored" : "orphaned",
                bookVersion: bookVersion || "",
                createdAt: Number.isNaN(made) ? at : made,
                updatedAt: at,
            })
        }
        for (const [title, byChapter] of groups) {
            const set = (await listSets(bookSlug)).find((entry) => entry.title === title) || await createSet({ bookSlug, title })
            for (const [home, entries] of byChapter) {
                await updateChapter(set, bookSlug, home, (current) => [...current, ...entries])
                await countIn(set.id, entries.length, bookSlug)
            }
        }
        return { added, had: readable.length - added, unreadable }
    }

    // ---- search ----

    /** `text` with words starting with any of `terms` wrapped in \u0002 and \u0003, cut to about 16 words around the first. */
    function snippet(text, terms) {
        const tokens = String(text).split(/(\s+)/)
        let first = -1
        const marked = tokens.map((token, i) => {
            const bare = token.toLowerCase().replace(/^[^\p{L}\p{N}]+/u, "")
            if (token.trim() && terms.some((t) => bare.startsWith(t))) {
                if (first < 0) first = i
                return `\u0002${token}\u0003`
            }
            return token
        })
        if (first < 0) return ""
        const start = Math.max(0, first - 16)
        const end = Math.min(marked.length, first + 16)
        return `${start > 0 ? "…" : ""}${marked.slice(start, end).join("")}${end < marked.length ? "…" : ""}`
    }

    /** Every word typed must start a word in the note or its highlighted text, as the app's search did. */
    async function search({ bookSlug, query }) {
        const terms = words(query).slice(0, 12)
        if (terms.length === 0) return []
        const hits = []
        for (const set of await listSets(bookSlug)) {
            for (const a of await listBook(set, bookSlug)) {
                const found = [...words(a.body), ...words(a.quote)]
                if (!terms.every((t) => found.some((w) => w.startsWith(t)))) continue
                hits.push({
                    id: a.id,
                    setId: a.setId,
                    bookSlug: a.bookSlug,
                    chapterId: a.chapterId,
                    kind: a.kind,
                    color: a.color,
                    anchorStatus: a.anchorStatus,
                    bodySnippet: snippet(a.body, terms),
                    quoteSnippet: snippet(a.quote, terms),
                })
                if (hits.length >= SEARCH_LIMIT) return hits
            }
        }
        return hits
    }

    // another reader signing in on this page gets their own index
    if (window.readerStore) window.readerStore.onAuthChange(forget)

    window.notesStore = Object.freeze({
        paths,
        listSets: following(listSets),
        getSet: following(getSet),
        createSet: following(createSet),
        listAnnotations: following(listAnnotations),
        createAnnotation: (input) => {
            const id = newId()      // the same note if it has to be saved twice
            return following(createAnnotation)(input, id)
        },
        editAnnotation: following(editAnnotation),
        reanchor: following(reanchor),
        moveAnnotation: following(moveAnnotation),
        removeAnnotation: following(removeAnnotation),
        exportBook: following(exportBook),
        importBook: following(importBook),
        search: following(search),
        unlock: () => store().locked.unlock().then(forget),
        lock,
        lockStatus,
        keepLocking: following(keepLocking),
        onMoving(fn) {
            movingListeners.add(fn)
            return () => movingListeners.delete(fn)
        },
        /** The chapters of a book, by id, whose notes file couldn't be read when it was last opened. */
        damagedChapters: (bookSlug) => [...damagedFiles]
            .filter((path) => path.startsWith(`${ROOT}/${safeName(bookSlug)}/`))
            .map((path) => path.split("/").pop().replace(/^chapter-/, "").replace(/\.json$/, "")),
        onDamage(fn) {
            damageListeners.add(fn)
            return () => damageListeners.delete(fn)
        },
    })
})()
