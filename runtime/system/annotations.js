// Reader notes and highlights. Signed-in readers select text to highlight it
// or attach a note; annotations are saved to the Pro app (/api/annotations)
// in note sets, and painted back over the chapter as <mark class="ab-hl">.
//
// Anchoring after the book text changes is annotations-anchor.js's job (load
// it first). This module turns the live chapter into its text model, paints
// what was found, writes refreshed anchors back for annotations the reader
// may change, and lists what could not be found as "Detached notes" with the
// paragraph they were written against — nothing is ever deleted for them.
//
// Also adds to the menu: show/hide, the notes panel, a link to the app's
// /notes page (creating, sharing, and invitations), and a "My notes" search
// scope (system.js searchBook). The notes panel lists which note sets are
// visible (the reader's own and any shared with them) and which set new notes
// go into. Notes other people wrote show their author and
// are underlined so shared layers stay distinguishable.
(function () {
    "use strict"

    const COLORS = ["yellow", "green", "blue", "pink", "purple"]
    /** What a shared set's role lets the reader do, for the menu. */
    const ROLE_WORDS = { editor: "can edit", contributor: "can add notes", reader: "view only" }
    /** Page furniture inside the chapter body that is not book text. */
    const NOT_TEXT = "script, style, .ab-ui, .lp-marker"
    const WRITEBACK_MAX = 50
    // Who is offered to lock their notes (docs/notes-lock-plan.md): "trial" is only a page opened with
    // ?try=lock-notes, for someone who agreed to go first; "everyone" is every reader whose cloud can.
    const LOCK_OFFER = "trial"
    // A page being edited (Author Tools' Edit in the preview) sets data-reader-tools="off" on <html>: this tool
    // stands down until it goes, so it doesn't compete with the editor. css.css hides what's already showing.
    const readerToolsOff = () => document.documentElement.dataset.readerTools === "off"


    const state = {
        slug: null,
        chapterId: null,
        chapterHash: null,
        version: "",
        user: null,
        lockAsked: false,       // the reader is looking at what locking their notes means
        unreadable: false,      // the list of the reader's note sets can't be opened
        locked: false,          // the reader's notes are locked and this browser has no key yet
        sets: [],
        annotations: [],
        authors: {},            // user id -> { userId, displayName, avatarSrc }
        placed: new Map(),      // annotation id -> { start, end, status }
        model: null,
        prefs: null,
        otherChapters: null,    // Promise<{ chapter, model }[]>
    }

    // Notes are kept in the reader's own account (notes-store.js, through reader-store.js).
    const notes = () => window.notesStore

    // ---- the live chapter as a text model ----

    function chapterBody() {
        return document.querySelector("div.post-body")
    }

    /**
     * The chapter's blocks in reading order, each with the nearest heading id
     * above it. Uses the build's data-block-id marks; pages built before those
     * existed fall back to the same top-level blocks feedback.js uses.
     * @param {Element} body - The chapter body.
     */
    function liveBlocks(body) {
        let elements = Array.from(body.querySelectorAll("[data-block-id]"))
        if (elements.length === 0) {
            for (const child of body.children) {
                if (child.classList.contains("footnotes") || child.matches(NOT_TEXT)) { continue }
                if (child.tagName === "UL" || child.tagName === "OL") {
                    elements.push(...Array.from(child.children).filter((li) => li.tagName === "LI"))
                } else {
                    elements.push(child)
                }
            }
        }
        let headingId = null
        return elements.map((element) => {
            if (/^H[1-4]$/.test(element.tagName) && element.id) { headingId = element.id }
            return { element, id: element.getAttribute("data-block-id"), headingId }
        })
    }

    /**
     * Collapses a block's text the way the build hashes it (whitespace runs to
     * one space, trimmed) and records, for each character, the DOM text node
     * and offset it came from.
     * @param {Element} element - One block.
     */
    function blockPoints(element) {
        let text = ""
        const points = []
        let pendingSpace = null
        const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT, {
            acceptNode: (node) => (node.parentElement && node.parentElement.closest(NOT_TEXT)
                ? NodeFilter.FILTER_REJECT
                : NodeFilter.FILTER_ACCEPT),
        })
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            const data = node.data
            for (let i = 0; i < data.length; i++) {
                if (/\s/.test(data[i])) {
                    if (text && !pendingSpace) { pendingSpace = { node, offset: i } }
                    continue
                }
                if (pendingSpace) {
                    text += " "
                    points.push(pendingSpace)
                    pendingSpace = null
                }
                text += data[i]
                points.push({ node, offset: i })
            }
        }
        return { text, points }
    }

    /** Builds state.model plus the char-to-DOM map painting needs. */
    function buildLiveModel() {
        const body = chapterBody()
        const blocks = []
        const points = []
        const elements = []
        for (const block of liveBlocks(body)) {
            const { text, points: blockPointList } = blockPoints(block.element)
            if (!text) { continue }
            if (points.length > 0) { points.push(null) }   // the "\n" between blocks
            points.push(...blockPointList)
            blocks.push({ id: block.id, headingId: block.headingId, text })
            elements.push(block.element)
        }
        const model = annotationAnchor.buildModel(blocks)
        model.points = points
        model.elements = elements
        state.model = model
        return model
    }

    /** Model offsets [start, end) covered by a DOM range, or null. */
    function rangeOffsets(model, range) {
        let start = null
        let end = null
        model.blocks.forEach((block, index) => {
            if (!range.intersectsNode(model.elements[index])) { return }
            for (let i = block.start; i < block.end; i++) {
                const point = model.points[i]
                const inside = range.comparePoint(point.node, point.offset) === 0 &&
                    range.comparePoint(point.node, Math.min(point.offset + 1, point.node.length)) === 0
                if (!inside) { continue }
                if (start === null) { start = i }
                end = i + 1
            }
        })
        return start === null ? null : { start, end }
    }

    // ---- painting ----

    function unpaint() {
        const parents = new Set()
        for (const mark of chapterBody().querySelectorAll("mark.ab-hl")) {
            const parent = mark.parentNode
            while (mark.firstChild) { parent.insertBefore(mark.firstChild, mark) }
            parent.removeChild(mark)
            parents.add(parent)
        }
        for (const parent of parents) { parent.normalize() }
    }

    /** Wraps characters [from, to) of a text node in a mark. */
    function wrap(node, from, to, className, ids) {
        if (to < node.length) { node.splitText(to) }
        const target = from > 0 ? node.splitText(from) : node
        const mark = document.createElement("mark")
        mark.className = className
        mark.setAttribute("data-anns", ids.join(" "))
        target.parentNode.insertBefore(mark, target)
        mark.appendChild(target)
    }

    /** Whether the annotation carries note text. Highlights given text before the app set kind on edit are still stored as "highlight". */
    function hasNote(annotation) {
        return annotation.kind === "note" || Boolean(annotation.body && annotation.body.trim())
    }

    function annotationById(id) {
        return state.annotations.find((annotation) => annotation.id === id) || null
    }

    /**
     * Repaints every placed annotation. Overlaps are split into segments, and
     * segments are wrapped from the end of the chapter backwards so splitting
     * a text node never invalidates the map entries still to be used.
     */
    function paint() {
        unpaint()
        const model = buildLiveModel()
        if (!state.prefs.get().show) { return }
        const placed = [...state.placed.entries()]
            .map(([id, at]) => ({ ...at, annotation: annotationById(id) }))
            .filter((entry) => entry.annotation)
        const bounds = [...new Set(placed.flatMap((entry) => [entry.start, entry.end]))].sort((a, b) => a - b)
        const segments = []
        for (let i = 0; i < bounds.length - 1; i++) {
            const [start, end] = [bounds[i], bounds[i + 1]]
            const covering = placed.filter((entry) => entry.start <= start && entry.end >= end)
            if (covering.length > 0) { segments.push({ start, end, covering }) }
        }
        for (const segment of segments.reverse()) {
            const top = segment.covering[segment.covering.length - 1].annotation
            const endsNote = segment.covering.some((entry) => hasNote(entry.annotation) && entry.end === segment.end)
            const ids = segment.covering.map((entry) => entry.annotation.id)
            // Consecutive characters in the same text node become one wrap.
            const groups = []
            for (let i = segment.start; i < segment.end; i++) {
                const point = model.points[i]
                if (!point) { continue }
                const last = groups[groups.length - 1]
                if (last && last.node === point.node && last.to === point.offset) {
                    last.to = point.offset + 1
                } else {
                    groups.push({ node: point.node, from: point.offset, to: point.offset + 1 })
                }
            }
            groups.reverse().forEach((group, index) => {
                const classes = ["ab-hl", `ab-hl-${top.color}`]
                if (!isMine(top)) { classes.push("ab-hl-other") }
                if (endsNote && index === 0) { classes.push("ab-hl-note-end") }
                if (segment.covering.some((entry) => entry.status === "reanchored")) { classes.push("ab-hl-changed") }
                wrap(group.node, group.from, group.to, classes.join(" "), ids)
            })
        }
        // The map now points into split nodes; rebuild so selections are measured correctly.
        buildLiveModel()
    }

    // ---- placing annotations and writing refreshed anchors back ----

    function setOf(annotation) {
        return state.sets.find((set) => set.id === annotation.setId) || null
    }

    function isMine(annotation) {
        return Boolean(state.user) && annotation.authorId === state.user.id
    }

    function canChange(annotation) {
        const set = setOf(annotation)
        if (!set) { return false }
        if (set.role === "owner" || set.role === "editor") { return true }
        return set.role === "contributor" && state.user && annotation.authorId === state.user.id
    }

    function detached() {
        return state.annotations.filter((annotation) =>
            !state.placed.has(annotation.id) && annotation.anchorStatus !== "chapter")
    }

    function chapterNotes() {
        return state.annotations.filter((annotation) => annotation.anchorStatus === "chapter")
    }

    function replaceAnnotation(updated) {
        state.annotations = state.annotations.map((annotation) => (annotation.id === updated.id ? updated : annotation))
    }

    /** Finds every annotation in the chapter and queues anchor refreshes. */
    function placeAll() {
        const model = buildLiveModel()
        state.placed.clear()
        const writes = []
        for (const annotation of state.annotations) {
            if (annotation.anchorStatus === "chapter") { continue }
            const found = annotationAnchor.locate(model, annotation, state.chapterHash)
            if (!found) {
                if (annotation.anchorStatus !== "orphaned" && canChange(annotation)) {
                    writes.push(() => findElsewhereOrOrphan(annotation))
                }
                continue
            }
            // Once the text changed under a note it stays flagged until the reader confirms it.
            const status = annotation.anchorStatus === "reanchored" ? "reanchored" : found.status
            state.placed.set(annotation.id, { start: found.start, end: found.end, status })
            const stale = annotation.anchor.chapterHash !== state.chapterHash || status !== annotation.anchorStatus
            if (stale && canChange(annotation)) {
                writes.push(() => writeAnchor(annotation, model, found, status, state.chapterId, state.chapterHash))
            }
        }
        void runWrites(writes.slice(0, WRITEBACK_MAX))
    }

    async function runWrites(writes) {
        for (const write of writes) {
            try {
                await write()
            } catch (error) {
                console.warn("annotations: could not update an anchor", error)
            }
        }
    }

    async function writeAnchor(annotation, model, found, status, chapterId, chapterHash) {
        const { quote, anchor } = annotationAnchor.describe(model, found.start, found.end)
        const updated = await notes().reanchor(annotation, {
            status,
            quote,
            chapterId,
            anchor: { ...anchor, chapterHash },
        })
        replaceAnnotation(updated)
    }

    /** Text from other chapters, for passages an author moved between chapters. */
    function otherChapterModels() {
        if (!state.otherChapters) {
            const chapters = (globals.bookInfo.chapters || []).filter((chapter) => chapter.id !== state.chapterId)
            state.otherChapters = Promise.all(chapters.map(async (chapter) => {
                try {
                    const response = await fetch(new URL(chapter.href, location.href))
                    const doc = new DOMParser().parseFromString(await response.text(), "text/html")
                    const blocks = Array.from(doc.querySelectorAll("div.post-body [data-block-id]")).map((element) => ({
                        id: element.getAttribute("data-block-id"),
                        text: element.textContent.replace(/\s+/g, " ").trim(),
                        headingId: null,
                    }))
                    return { chapter, model: annotationAnchor.buildModel(blocks) }
                } catch (error) {
                    return null
                }
            })).then((models) => models.filter(Boolean))
        }
        return state.otherChapters
    }

    async function findElsewhereOrOrphan(annotation) {
        for (const { chapter, model } of await otherChapterModels()) {
            const found = annotationAnchor.locate(model, annotation, chapter.contentHash)
            if (found) {
                await writeAnchor(annotation, model, found, "reanchored", chapter.id, chapter.contentHash || null)
                state.annotations = state.annotations.filter((entry) => entry.id !== annotation.id)
                renderPanelIfOpen()
                return
            }
        }
        const updated = await notes().reanchor(annotation, {
            status: "orphaned",
            quote: annotation.quote,
            anchor: annotation.anchor,
        })
        replaceAnnotation(updated)
        renderPanelIfOpen()
    }

    // ---- loading ----

    function visibleSetIds() {
        const prefs = state.prefs.get()
        return state.sets.filter((set) => !prefs.hidden.includes(set.id)).map((set) => set.id)
    }

    async function reload() {
        try {
            state.sets = await notes().listSets(state.slug)
            state.locked = false
            state.unreadable = false
        } catch (error) {
            if (!error || !["locked", "unreadable"].includes(error.code)) { throw error }
            // locked on another device, and this browser has no key yet: say so, never that there are none
            state.locked = error.code === "locked"
            state.unreadable = error.code === "unreadable"
            state.sets = []
            state.annotations = []
            state.placed.clear()
            paint()
            renderMenu()
            renderPanelIfOpen()
            return
        }
        await keepChosenSet()
        const ids = visibleSetIds()
        state.annotations = ids.length === 0
            ? []
            : await notes().listAnnotations({ bookSlug: state.slug, chapterId: state.chapterId, setIds: ids })
        state.authors = {}
        placeAll()
        paint()
        renderMenu()
        renderPanelIfOpen()
        const lost = detached().length
        if (lost > 0 && typeof showToast === "function") {
            showToast(`${lost} note${lost === 1 ? " was" : "s were"} detached because the book text changed. See Notes in the menu.`)
        }
    }

    /**
     * A set can cover several books. A set is listed for this book once it has a note here, so a set
     * picked from another book ("Use a set from another book") is fetched by id until its first note here.
     */
    async function keepChosenSet() {
        const prefs = state.prefs.get()
        if (!prefs.writeTo || state.sets.some((set) => set.id === prefs.writeTo)) { return }
        try {
            const set = await notes().getSet(prefs.writeTo)
            if (set.role !== "reader") {
                state.sets.push(set)
                return
            }
        } catch (error) {
            // Gone, or no longer shared with this reader: fall back to the usual set.
        }
        state.prefs.set({ ...prefs, writeTo: null })
    }

    /** The set new annotations go into, creating "My notes" for this book on first use. */
    async function writeSet() {
        const chosen = activeSet()
        if (chosen) { return chosen }
        const set = await notes().createSet({ bookSlug: state.slug, title: "My notes" })
        state.sets.push(set)
        state.prefs.set({ ...state.prefs.get(), writeTo: set.id })
        renderMenu()
        return set
    }

    // ---- choosing where new notes go (toolbar, new-note card, panel) ----

    function writableSets() {
        return state.sets.filter((set) => set.role !== "reader")
    }

    /** Where new notes in this book go now, or null before the reader has a set ("My notes" is made on first use). */
    function activeSet() {
        const prefs = state.prefs.get()
        const writable = writableSets()
        return writable.find((set) => set.id === prefs.writeTo) || writable.find((set) => set.role === "owner") || null
    }

    /**
     * Makes `set` where new notes in this book go, and shows it. The choice is kept per book.
     * @param {object} set - A note set from the app.
     * @param {boolean} [render] - Redraw the panel (not while a new-note card is open: it would lose the text).
     */
    function chooseSet(set, render = true) {
        if (!state.sets.some((entry) => entry.id === set.id)) { state.sets.push(set) }
        const prefs = state.prefs.get()
        state.prefs.set({ ...prefs, writeTo: set.id, hidden: prefs.hidden.filter((id) => id !== set.id) })
        if (render) { renderPanelIfOpen() }
    }

    /** Every set the reader can add to, in any book; this book's sets first. */
    async function allWritableSets() {
        const here = new Set(state.sets.map((set) => set.id))
        const sets = await notes().listSets()
        return sets
            .filter((set) => set.role !== "reader")
            .sort((a, b) => Number(here.has(b.id)) - Number(here.has(a.id)))
    }

    /** Sets from other books the reader can add to, not shown in this book yet. */
    async function otherBookSets() {
        const here = new Set(state.sets.map((set) => set.id))
        return (await allWritableSets()).filter((set) => !here.has(set.id))
    }

    /**
     * Asks for a title and creates a set started in this book, which becomes where new notes go.
     * @param {boolean} [render] - Passed to chooseSet.
     * @returns {Promise<object|null>} The new set, or null when the reader cancelled.
     */
    async function createSetFromReader(render = true) {
        const title = (window.prompt("Name the new note set") || "").trim()
        if (!title) { return null }
        const set = await notes().createSet({ bookSlug: state.slug, title: title.slice(0, 120) })
        chooseSet(set, render)
        renderMenu()
        return set
    }

    /** The selection toolbar's "My notes ▾": names where a highlight will go, and opens a menu to change it. */
    function toolbarSetChooser() {
        const current = activeSet()
        const wrap = element("span", { class: "ab-set-chooser" })
        const button = element("button", {
            type: "button",
            class: "ab-set-button",
            title: "Where new highlights and notes go",
            "aria-expanded": "false",
        }, [
            element("span", { class: "ab-set-button-text", text: current ? current.title : "My notes" }),
            element("span", { class: "material-symbols-outlined", "aria-hidden": "true", text: "arrow_drop_down" }),
        ])
        // A list of buttons shown and hidden by the button above (a disclosure), so Tab moves
        // through it; an ARIA menu would promise arrow-key navigation it doesn't have.
        const menu = element("div", { class: "ab-set-menu", role: "group", "aria-label": "Note set for new notes" })
        menu.hidden = true
        const pick = (set) => {
            chooseSet(set)
            showToolbar()
        }
        const item = (text, onclick, checked) => element("button", {
            type: "button",
            ...(checked === undefined ? {} : { "aria-pressed": String(checked) }),
            class: checked ? "ab-set-menu-on" : "",
            text,
            onclick,
        })
        const fill = (others) => {
            const active = activeSet()
            menu.replaceChildren(
                ...writableSets().map((set) => item(set.title, () => pick(set), Boolean(active && active.id === set.id))),
                ...(others === undefined
                    ? [item("From another book…", showOthers)]
                    : others.length === 0
                        ? [element("p", { class: "ab-hint", text: "No sets in other books you can add to." })]
                        : [element("p", { class: "ab-hint", text: "Other books" }), ...others.map((set) => item(set.title, () => pick(set), false))]),
                item("New note set…", () => createSetFromReader().then((set) => { if (set) { showToolbar() } }).catch(reportError)),
            )
        }
        async function showOthers() {
            try {
                fill(await otherBookSets())
            } catch (error) {
                reportError(error)
            }
        }
        button.addEventListener("click", () => {
            menu.hidden = !menu.hidden
            button.setAttribute("aria-expanded", String(!menu.hidden))
            if (!menu.hidden) {
                fill()
                menu.querySelector("button")?.focus()
            }
        })
        menu.addEventListener("keydown", (event) => {
            if (event.key !== "Escape") { return }
            event.stopPropagation()
            menu.hidden = true
            button.setAttribute("aria-expanded", "false")
            button.focus()
        })
        wrap.append(button, menu)
        return wrap
    }

    /** "Save to" on the new-note card: the set this note, and later ones in this book, go to. */
    function saveToField() {
        if (writableSets().length === 0) { return null }
        const option = (value, text, selected) => {
            const node = element("option", { value, text })
            node.selected = Boolean(selected)
            return node
        }
        const build = (others) => {
            const active = activeSet()
            const select = element("select", { "aria-label": "Save to note set" }, [
                ...writableSets().map((set) => option(set.id, set.title, active && active.id === set.id)),
                others === undefined
                    ? option("__other", "From another book…")
                    : others.length > 0 ? element("optgroup", { label: "Other books" }, others.map((set) => option(set.id, set.title))) : null,
                option("__new", "New note set…"),
            ])
            select.addEventListener("change", async () => {
                try {
                    if (select.value === "__other") {
                        const found = await otherBookSets()
                        if (found.length === 0 && typeof showToast === "function") { showToast("No sets in other books you can add to.") }
                        select.replaceWith(build(found))
                        return
                    }
                    if (select.value === "__new") {
                        await createSetFromReader(false)
                    } else {
                        const set = [...writableSets(), ...(others || [])].find((entry) => entry.id === select.value)
                        if (set) { chooseSet(set, false) }
                    }
                } catch (error) {
                    reportError(error)
                }
                select.replaceWith(build(others))
            })
            return select
        }
        const field = element("label", { class: "ab-save-to" }, [element("span", { text: "Save to" }), build(undefined)])
        return element("div", {}, [field])
    }

    // ---- moving a note to another set ----

    /**
     * "Move to…" on the reader's own notes: the action row turns into "Move to [set] [Move] [Cancel]".
     * @param {object} annotation - The reader's annotation.
     */
    function moveButton(annotation) {
        const button = element("button", { type: "button", text: "Move to…" })
        button.addEventListener("click", async () => {
            const row = button.parentNode
            const saved = Array.from(row.childNodes)
            button.disabled = true
            let sets
            try {
                sets = (await allWritableSets()).filter((set) => set.id !== annotation.setId)
            } catch (error) {
                button.disabled = false
                reportError(error)
                return
            }
            button.disabled = false
            if (sets.length === 0) {
                if (typeof showToast === "function") { showToast("You have no other note set to move it to.") }
                return
            }
            const select = element("select", { "aria-label": "Note set to move it to" },
                sets.map((set) => element("option", { value: set.id, text: set.title })))
            const cancel = element("button", { type: "button", text: "Cancel", onclick: () => row.replaceChildren(...saved) })
            const confirm = element("button", {
                type: "button",
                text: "Move",
                onclick: () => {
                    confirm.disabled = true
                    moveAnnotation(annotation, sets.find((set) => set.id === select.value)).catch((error) => {
                        confirm.disabled = false
                        reportError(error)
                    })
                },
            })
            row.replaceChildren(element("span", { class: "ab-confirm-text", text: "Move to" }), select, confirm, cancel)
            select.focus()
        })
        return button
    }

    async function moveAnnotation(annotation, target) {
        const moved = await notes().moveAnnotation(annotation, target.id)
        const from = setOf(annotation)
        if (from) { from.annotationCount = Math.max(0, from.annotationCount - 1) }
        let shown = state.sets.find((set) => set.id === target.id)
        if (!shown) {
            shown = { ...target }
            state.sets.push(shown)
        }
        shown.annotationCount += 1
        // Keep the note in view: show its new set if it was hidden.
        const prefs = state.prefs.get()
        state.prefs.set({ ...prefs, hidden: prefs.hidden.filter((id) => id !== target.id) })
        replaceAnnotation(moved)
        paint()
        renderPanel()
        if (typeof showToast === "function") { showToast(`Moved to ${target.title}`) }
    }

    // ---- creating annotations from a selection ----

    function currentSelectionOffsets() {
        const selection = window.getSelection()
        if (!selection || selection.isCollapsed || selection.rangeCount === 0) { return null }
        const range = selection.getRangeAt(0)
        if (!chapterBody().contains(range.commonAncestorContainer)) { return null }
        const offsets = rangeOffsets(state.model || buildLiveModel(), range)
        if (!offsets || !state.model.text.slice(offsets.start, offsets.end).trim()) { return null }
        return offsets
    }

    async function createAnnotation(offsets, kind, color, body) {
        const set = await writeSet()
        const { quote, anchor } = annotationAnchor.describe(state.model, offsets.start, offsets.end)
        const annotation = await notes().createAnnotation({
            setId: set.id,
            bookSlug: state.slug,
            bookVersion: state.version,
            chapterId: state.chapterId,
            kind,
            color,
            body,
            quote,
            anchor: { ...anchor, chapterHash: state.chapterHash },
        })
        if (!visibleSetIds().includes(set.id)) {
            const prefs = state.prefs.get()
            state.prefs.set({ ...prefs, hidden: prefs.hidden.filter((id) => id !== set.id) })
        }
        state.annotations.push(annotation)
        state.placed.set(annotation.id, { start: offsets.start, end: offsets.end, status: "anchored" })
        window.getSelection().removeAllRanges()
        paint()
        return annotation
    }

    function errorText(error) {
        if (error && error.code === "signed_out") { return "Sign in to keep highlights and notes." }
        if (error && error.code === "not_found") { return "That note set isn't there any more. Reload the page and try again." }
        if (error && error.code === "conflict") { return "Your notes changed on another device. Reload the page and try again." }
        if (error && error.code === "locked") { return "Your notes are locked. Open the Notes panel and unlock them, then try again." }
        if (error && error.code === "unreadable") { return "That wasn't saved, because the list of your note sets can't be opened. Nothing in your cloud was changed." }
        if (error && error.code === "note_gone") { return "That note isn't there any more. It may have been deleted or moved on another device." }
        if (error && error.code === "damaged") { return "That wasn't saved: the file holding this chapter's notes is damaged. The file was left unchanged." }
        return "Could not save that. Check your connection and try again."
    }

    function reportError(error) {
        console.warn("annotations:", error)
        if (typeof showToast === "function") { showToast(errorText(error), "error") }
    }

    /**
     * Runs a save from a button in a note card: the button reads "Saving…"
     * meanwhile, and a failure is shown in the card (not only as a toast) with
     * the reader's text left in place to try again.
     * @param {HTMLButtonElement} button - The Save button.
     * @param {() => Promise<unknown>} run - The save.
     */
    async function saveFromCard(button, run) {
        const card = button.closest(".ab-card")
        const old = card && card.querySelector(".ab-error")
        if (old) { old.remove() }
        const label = button.textContent
        button.disabled = true
        button.textContent = "Saving…"
        try {
            await run()
            // The card may have been redrawn by the save; confirm on whichever Save button is showing now.
            const shown = button.isConnected ? button : null
            if (shown) {
                shown.disabled = false
                shown.textContent = "Saved"
                setTimeout(() => { if (shown.textContent === "Saved") { shown.textContent = label } }, 1500)
            }
            if (typeof showToast === "function") { showToast("Saved", "success") }
        } catch (error) {
            console.warn("annotations:", error)
            button.disabled = false
            button.textContent = label
            if (card) {
                card.appendChild(element("p", { class: "ab-error", role: "alert", text: errorText(error) }))
            } else {
                reportError(error)
            }
        }
    }

    // ---- selection toolbar ----

    let toolbar = null
    let pendingOffsets = null

    /** A profile picture URL: absolute (Google photo) and data: URLs only. */
    function avatarUrl(src) {
        return /^(https?:|data:)/.test(src || "") ? src : ""
    }

    function element(tagName, attributes = {}, children = []) {
        const node = document.createElement(tagName)
        for (const [name, value] of Object.entries(attributes)) {
            if (name === "text") {
                node.textContent = value
            } else if (name.startsWith("on")) {
                node.addEventListener(name.slice(2), value)
            } else {
                node.setAttribute(name, value)
            }
        }
        for (const child of children) { if (child) { node.appendChild(child) } }
        return node
    }

    function hideToolbar() {
        if (!toolbar || toolbar.hidden) { return }
        const focusWasInside = toolbar.contains(document.activeElement)
        toolbar.hidden = true
        if (focusWasInside && toolbarReturnFocus && document.contains(toolbarReturnFocus)) {
            toolbarReturnFocus.focus({ preventScroll: true })
        }
        toolbarReturnFocus = null
    }

    // Where focus was before Tab moved it into the selection toolbar.
    let toolbarReturnFocus = null
    // Tells screen-reader users the toolbar is there; it sits at the end of <body>.
    let toolbarAnnouncer = null

    function announceToolbar() {
        if (!toolbarAnnouncer) {
            toolbarAnnouncer = element("div", { class: "sr-only", role: "status" })
            document.body.appendChild(toolbarAnnouncer)
        }
        toolbarAnnouncer.textContent = ""
        setTimeout(() => { toolbarAnnouncer.textContent = "Highlight and note options available. Press Tab to reach them." }, 50)
    }

    function showToolbar() {
        if (readerToolsOff()) { hideToolbar(); return }
        const selection = window.getSelection()
        if (!selection || selection.isCollapsed || selection.rangeCount === 0) { hideToolbar(); return }
        const range = selection.getRangeAt(0)
        const body = chapterBody()
        if (!body || !body.contains(range.commonAncestorContainer)) { hideToolbar(); return }
        if (!toolbar) {
            toolbar = element("div", { class: "ab-ui ab-toolbar", role: "toolbar", "aria-label": "Highlight and note" })
            toolbar.addEventListener("mousedown", (event) => event.preventDefault())   // keep the selection
            document.body.appendChild(toolbar)
        }
        toolbar.replaceChildren()
        if (!state.user) {
            toolbar.appendChild(element("button", {
                type: "button",
                text: "Sign in to highlight and take notes",
                onclick: () => handleLogin(),
            }))
        } else {
            pendingOffsets = currentSelectionOffsets()
            if (!pendingOffsets) { hideToolbar(); return }
            for (const color of COLORS) {
                toolbar.appendChild(element("button", {
                    type: "button",
                    class: `ab-swatch ab-hl-${color}`,
                    "aria-label": `Highlight ${color}`,
                    title: `Highlight ${color}`,
                    onclick: () => {
                        const offsets = pendingOffsets
                        hideToolbar()
                        createAnnotation(offsets, "highlight", color, "").catch(reportError)
                    },
                }))
            }
            // With more than one set to write to, say which one a highlight goes into (and let it change).
            if (writableSets().length > 1) { toolbar.appendChild(toolbarSetChooser()) }
            toolbar.appendChild(element("button", {
                type: "button",
                class: "ab-note-button",
                title: "Add a note",
                onclick: () => {
                    const offsets = pendingOffsets
                    hideToolbar()
                    openPanel({ draft: offsets })
                },
            }, [element("span", { class: "material-symbols-outlined", "aria-hidden": "true", text: "edit_note" }), element("span", { text: "Note" })]))
        }
        // Book feedback (feedback.js) needs no sign-in, so it's offered either way.
        if (typeof window.openSelectionFeedback === "function") {
            toolbar.appendChild(element("button", {
                type: "button",
                class: "ab-note-button",
                title: "Send feedback about this text to the author",
                onclick: () => {
                    hideToolbar()
                    window.openSelectionFeedback()
                },
            }, [element("span", { class: "material-symbols-outlined", "aria-hidden": "true", text: "rate_review" }), element("span", { text: "Feedback" })]))
        }
        const rect = range.getBoundingClientRect()
        toolbar.hidden = false
        const top = window.scrollY + rect.top - toolbar.offsetHeight - 8
        const left = window.scrollX + rect.left + rect.width / 2 - toolbar.offsetWidth / 2
        toolbar.style.top = `${Math.max(window.scrollY + 4, top)}px`
        toolbar.style.left = `${Math.max(4, Math.min(left, document.documentElement.clientWidth - toolbar.offsetWidth - 4))}px`
    }

    function bindSelection() {
        const later = () => setTimeout(showToolbar, 0)
        document.addEventListener("mouseup", later)
        document.addEventListener("keyup", (event) => {
            if (event.shiftKey || event.key === "Shift") {
                setTimeout(() => {
                    const wasHidden = !toolbar || toolbar.hidden
                    showToolbar()
                    if (wasHidden && toolbar && !toolbar.hidden) { announceToolbar() }
                }, 0)
            }
        })
        // Keyboard users (caret browsing or a screen reader) reach the toolbar
        // with Tab right after selecting text, since it lives at the end of <body>.
        document.addEventListener("keydown", (event) => {
            if (event.key !== "Tab" || event.shiftKey || !toolbar || toolbar.hidden) { return }
            if (toolbar.contains(document.activeElement)) { return }
            const first = toolbar.querySelector("button, select")
            if (!first) { return }
            event.preventDefault()
            toolbarReturnFocus = document.activeElement
            first.focus()
        })
        document.addEventListener("touchend", later)
        document.addEventListener("mousedown", (event) => {
            if (toolbar && !toolbar.contains(event.target)) { hideToolbar() }
        })
        // A click inside the selected text only clears the selection after
        // mouseup, so the mouseup above can re-show the bar; hide it whenever
        // the selection actually goes away.
        document.addEventListener("selectionchange", () => {
            const selection = window.getSelection()
            if (!selection || selection.isCollapsed) { hideToolbar() }
        })
        document.addEventListener("keydown", (event) => {
            if (event.key !== "Escape") { return }
            if (toolbar && !toolbar.hidden) { hideToolbar(); return }
            if (panel && !panel.hidden && panel.contains(document.activeElement)) { closePanel() }
        })
        chapterBody().addEventListener("click", (event) => {
            const mark = event.target.closest && event.target.closest("mark.ab-hl")
            if (!mark || !window.getSelection().isCollapsed || readerToolsOff()) { return }
            openPanel({ focus: mark.getAttribute("data-anns").split(" ").reverse() })
        })
    }

    // ---- notes panel ----

    let panel = null
    let panelView = null

    function renderPanelIfOpen() {
        if (panel && !panel.hidden) { renderPanel() }
    }

    // Where focus goes back to when the panel closes.
    let panelReturnFocus = null

    function openPanel(view) {
        panelView = view || {}
        if (!panel) {
            panel = element("aside", { class: "ab-ui ab-panel", "aria-label": "Notes" })
            panel.hidden = true
            document.body.appendChild(panel)
        }
        const active = document.activeElement
        if (panel.hidden && active && active !== document.body && !panel.contains(active)) {
            panelReturnFocus = active
        }
        panel.hidden = false
        renderPanel()
        if (!panel.contains(document.activeElement)) {
            panel.querySelector(".ab-panel-head h2")?.focus()
        }
    }

    function closePanel() {
        fileSaid = ""
        const focusWasInside = panel && panel.contains(document.activeElement)
        if (panel) { panel.hidden = true }
        panelView = null
        if (focusWasInside && panelReturnFocus && document.contains(panelReturnFocus)) {
            panelReturnFocus.focus({ preventScroll: true })
        }
        panelReturnFocus = null
    }

    /**
     * Every placed highlight and note in this chapter, in reading order, as
     * buttons that open its card. This is how keyboard and screen-reader users
     * reach a note, since the highlights themselves are only clickable.
     */
    function chapterHighlightList() {
        const items = state.annotations
            .filter((annotation) => state.placed.has(annotation.id))
            .sort((a, b) => state.placed.get(a.id).start - state.placed.get(b.id).start)
        if (items.length === 0) { return null }
        return element("ul", { class: "ab-highlight-list" }, items.map((annotation) => {
            const quote = (annotation.quote || "").trim()
            const short = quote.length > 80 ? quote.slice(0, 80) + "…" : quote
            return element("li", {}, [element("button", {
                type: "button",
                class: "ab-highlight-item",
                onclick: () => openPanel({ focus: [annotation.id] }),
            }, [
                element("span", { class: `ab-highlight-swatch ab-hl-${annotation.color}`, "aria-hidden": "true" }),
                element("span", { text: `${hasNote(annotation) ? "Note" : "Highlight"}: “${short}”` }),
            ])])
        }))
    }

    function quoteBlock(text) {
        return element("blockquote", { class: "ab-quote", text })
    }

    function colorPicker(current, onPick) {
        const picker = element("div", { class: "ab-colors" }, COLORS.map((color) => element("button", {
            type: "button",
            class: `ab-swatch ab-hl-${color}${color === current ? " ab-swatch-on" : ""}`,
            "aria-label": color,
            "aria-pressed": String(color === current),
            "data-color": color,
            onclick: () => {
                markColor(picker, color)
                onPick(color)
            },
        })))
        return picker
    }

    /** Shows `color` as the chosen swatch at once, without redrawing the card (and losing a note being typed). */
    function markColor(picker, color) {
        for (const swatch of picker.querySelectorAll(".ab-swatch")) {
            const on = swatch.getAttribute("data-color") === color
            swatch.classList.toggle("ab-swatch-on", on)
            swatch.setAttribute("aria-pressed", String(on))
        }
    }

    const colorSaves = new Map()   // annotation id -> the save in progress, so quick clicks save in order

    /**
     * Recolors a highlight on the page at once, then saves it in the background: "Recording new color…",
     * then "Done". A failed save puts the old color back.
     * @param {object} annotation - The annotation as the card was drawn.
     * @param {string} color - The new color.
     */
    function changeColor(annotation, color) {
        const before = annotationById(annotation.id) || annotation
        if (before.color === color) { return }
        replaceAnnotation({ ...before, color })
        paint()
        if (typeof showToast === "function") { showToast("Recording new color…") }
        const previous = colorSaves.get(annotation.id) || Promise.resolve()
        const save = previous.catch(() => {}).then(async () => {
            const saved = await notes().editAnnotation(annotationById(annotation.id) || { ...before, color }, { color })
            // a later click may have changed it again meanwhile; that click's save comes next
            const shown = annotationById(annotation.id)
            if (shown && shown.color === saved.color) { replaceAnnotation(saved) }
            if (colorSaves.get(annotation.id) === save && typeof showToast === "function") { showToast("Done", "success") }
        }).catch((error) => {
            if (colorSaves.get(annotation.id) === save) {
                replaceAnnotation({ ...(annotationById(annotation.id) || before), color: before.color })
                paint()
                renderPanelIfOpen()
            }
            reportError(error)
        }).finally(() => {
            if (colorSaves.get(annotation.id) === save) { colorSaves.delete(annotation.id) }
        })
        colorSaves.set(annotation.id, save)
    }

    function setLabel(annotation) {
        const set = setOf(annotation)
        return set && state.sets.length > 1 ? element("p", { class: "ab-set-label", text: set.title }) : null
    }

    /** A small avatar and name, from a profile ({ displayName, avatarSrc }) or a fallback. */
    function identity(profile, fallback) {
        return [
            profile ? element("img", { src: avatarUrl(profile.avatarSrc), alt: "", referrerpolicy: "no-referrer" }) : null,
            element("span", { text: profile ? profile.displayName : fallback }),
        ]
    }

    /** Who wrote a note, when it wasn't the reader. */
    function authorLine(annotation) {
        if (isMine(annotation)) { return null }
        return element("p", { class: "ab-author" }, identity(state.authors[annotation.authorId], "Another reader"))
    }

    async function saveEdit(annotation, changes) {
        const updated = await notes().editAnnotation(annotation, changes)
        replaceAnnotation(updated)
        paint()
        renderPanel()
    }

    /**
     * A Delete button that asks for confirmation in place: the card's action
     * row turns into "Delete this note? [Delete] [Cancel]" instead of a browser dialog.
     * @param {object} annotation - The annotation to delete.
     */
    function deleteButton(annotation) {
        const button = element("button", { type: "button", class: "ab-danger", text: "Delete" })
        button.addEventListener("click", () => {
            const row = button.parentNode
            const saved = Array.from(row.childNodes)
            const cancel = element("button", { type: "button", text: "Cancel", onclick: () => row.replaceChildren(...saved) })
            const confirm = element("button", {
                type: "button",
                class: "ab-danger ab-danger-confirm",
                text: "Delete",
                onclick: () => {
                    confirm.disabled = true
                    removeAnnotation(annotation).catch((error) => {
                        row.replaceChildren(...saved)
                        reportError(error)
                    })
                },
            })
            row.replaceChildren(element("span", { class: "ab-confirm-text", text: "Delete this note?" }), confirm, cancel)
            cancel.focus()
        })
        return button
    }

    async function removeAnnotation(annotation) {
        await notes().removeAnnotation(annotation)
        state.annotations = state.annotations.filter((entry) => entry.id !== annotation.id)
        state.placed.delete(annotation.id)
        paint()
        if (panelView && panelView.focus) {
            panelView.focus = panelView.focus.filter((id) => annotationById(id))
        }
        // Nothing left to show (no open notes, detached notes, or chapter notes): close instead of leaving it blank.
        const view = panelView || {}
        if (!view.draft && !(view.focus || []).length && detached().length === 0 && chapterNotes().length === 0) {
            closePanel()
            return
        }
        renderPanel()
    }

    async function setStatus(annotation, status, offsets) {
        const model = state.model
        const found = offsets || state.placed.get(annotation.id)
        const fields = found
            ? annotationAnchor.describe(model, found.start, found.end)
            : { quote: annotation.quote, anchor: annotation.anchor }
        const updated = await notes().reanchor(annotation, {
            status,
            quote: fields.quote,
            chapterId: state.chapterId,
            anchor: { ...fields.anchor, chapterHash: state.chapterHash },
        })
        replaceAnnotation(updated)
        if (found && status !== "chapter") {
            state.placed.set(annotation.id, { start: found.start, end: found.end, status })
        } else {
            state.placed.delete(annotation.id)
        }
        paint()
        renderPanel()
    }

    function annotationCard(annotation) {
        const editable = canChange(annotation)
        const at = state.placed.get(annotation.id)
        const card = element("section", { class: "ab-card" }, [setLabel(annotation), authorLine(annotation)])
        if (at && at.status === "reanchored") {
            card.appendChild(element("div", { class: "ab-changed" }, [
                element("p", { text: "The book's text changed here since this was written. Originally:" }),
                quoteBlock(annotation.originalQuote),
                editable ? element("button", {
                    type: "button",
                    text: "Looks right",
                    onclick: () => setStatus(annotation, "anchored").catch(reportError),
                }) : null,
            ]))
        }
        card.appendChild(quoteBlock(annotation.quote))
        if (!editable) {
            if (annotation.body) { card.appendChild(element("p", { class: "ab-body", text: annotation.body })) }
            return card
        }
        const textarea = element("textarea", { rows: "4", placeholder: "Add a note…" })
        textarea.value = annotation.body
        card.appendChild(textarea)
        card.appendChild(colorPicker(annotation.color, (color) => changeColor(annotation, color)))
        card.appendChild(element("div", { class: "ab-actions" }, [
            element("button", {
                type: "button",
                text: "Save",
                onclick: (event) => saveFromCard(event.currentTarget, () => saveEdit(annotation, { body: textarea.value })),
            }),
            isMine(annotation) ? moveButton(annotation) : null,
            deleteButton(annotation),
        ]))
        return card
    }

    function detachedCard(annotation) {
        const editable = canChange(annotation)
        const card = element("section", { class: "ab-card ab-card-detached" }, [setLabel(annotation), authorLine(annotation)])
        if (annotation.anchorStatus !== "chapter" && annotation.anchor.blockText) {
            card.appendChild(element("p", { class: "ab-was", text: "Written about this passage:" }))
            card.appendChild(element("blockquote", { class: "ab-quote ab-quote-block", text: annotation.anchor.blockText }))
        }
        card.appendChild(quoteBlock(annotation.originalQuote || annotation.quote))
        if (annotation.body) { card.appendChild(element("p", { class: "ab-body", text: annotation.body })) }
        if (!editable) { return card }
        card.appendChild(element("div", { class: "ab-actions" }, [
            element("button", {
                type: "button",
                text: "Re-attach to selected text",
                title: "Select the passage in the chapter first",
                onclick: () => {
                    const offsets = currentSelectionOffsets()
                    if (!offsets) {
                        if (typeof showToast === "function") { showToast("Select the passage in the chapter first.") }
                        return
                    }
                    setStatus(annotation, "anchored", offsets).catch(reportError)
                },
            }),
            annotation.anchorStatus !== "chapter" ? element("button", {
                type: "button",
                text: "Keep as chapter note",
                onclick: () => setStatus(annotation, "chapter").catch(reportError),
            }) : null,
            isMine(annotation) ? moveButton(annotation) : null,
            deleteButton(annotation),
        ]))
        return card
    }

    function draftCard(offsets) {
        const card = element("section", { class: "ab-card" })
        card.appendChild(quoteBlock(state.model.text.slice(offsets.start, offsets.end)))
        const textarea = element("textarea", { rows: "5", placeholder: "Write your note…" })
        let color = "yellow"
        card.appendChild(textarea)
        const picker = colorPicker(color, (picked) => {
            color = picked
            picker.querySelectorAll(".ab-swatch").forEach((swatch) => {
                const on = swatch.classList.contains(`ab-hl-${picked}`)
                swatch.classList.toggle("ab-swatch-on", on)
                swatch.setAttribute("aria-pressed", String(on))
            })
        })
        card.appendChild(picker)
        const saveTo = saveToField()
        if (saveTo) { card.appendChild(saveTo) }
        card.appendChild(element("div", { class: "ab-actions" }, [
            element("button", {
                type: "button",
                text: "Save note",
                onclick: (event) => {
                    if (!textarea.value.trim()) { textarea.focus(); return }
                    saveFromCard(event.currentTarget, async () => {
                        const annotation = await createAnnotation(offsets, "note", color, textarea.value)
                        openPanel({ focus: [annotation.id] })
                    })
                },
            }),
            element("button", { type: "button", text: "Cancel", onclick: () => openPanel({}) }),
        ]))
        setTimeout(() => textarea.focus(), 0)
        return card
    }

    function renderPanel() {
        const view = panelView || {}
        const hadFocus = panel.contains(document.activeElement)
        panel.replaceChildren(element("header", { class: "ab-panel-head" }, [
            element("h2", { text: "Notes", tabindex: "-1" }),
            element("button", { type: "button", class: "material-symbols-outlined", "aria-label": "Close notes", text: "close", onclick: closePanel }),
        ]))
        if (state.locked) {
            panel.appendChild(unlockTools())
            if (view.draft) { panel.appendChild(draftCard(view.draft)) }
            if (hadFocus) { panel.querySelector(".ab-panel-head h2")?.focus() }
            return
        }
        if (state.unreadable) {
            panel.appendChild(element("h3", { text: "Your notes can't be opened" }))
            panel.appendChild(element("p", { class: "ab-hint", text: "The list of your note sets is damaged, or was locked with a key your cloud no longer has. Nothing in your cloud was changed." }))
            if (hadFocus) { panel.querySelector(".ab-panel-head h2")?.focus() }
            return
        }
        if (view.draft) {
            panel.appendChild(draftCard(view.draft))
        }
        if (notes().damagedChapters(state.slug).includes(state.chapterId)) {
            panel.appendChild(element("p", { class: "ab-error", text: "A file holding notes for this chapter is damaged, so some of your notes can't be shown. The file was left unchanged." }))
        }
        for (const id of view.focus || []) {
            const annotation = annotationById(id)
            if (annotation) { panel.appendChild(annotationCard(annotation)) }
        }
        if (!view.draft && !(view.focus || []).length) {
            const list = chapterHighlightList()
            if (list) {
                panel.appendChild(element("h3", { text: "In this chapter" }))
                panel.appendChild(element("p", { class: "ab-hint", text: "Choose one below, or click a highlight in the chapter, to see its note." }))
                panel.appendChild(list)
            } else {
                panel.appendChild(element("p", { class: "ab-hint", text: "Select text in the chapter to highlight it or add a note." }))
            }
        } else if (!view.draft) {
            panel.appendChild(element("button", {
                type: "button",
                class: "ab-all-notes",
                text: "All highlights and notes",
                onclick: () => openPanel({}),
            }))
        }
        if (!view.draft && !(view.focus || []).length && state.sets.length > 0) {
            panel.appendChild(element("h3", { text: "Note sets" }))
            panel.appendChild(element("p", { class: "ab-hint", text: "Check the sets to show (● = where new notes go)" }))
            panel.appendChild(setList())
        }
        if (!view.draft && !(view.focus || []).length && state.user) {
            panel.appendChild(element("h3", { text: "Take your notes with you" }))
            panel.appendChild(notesFileTools())
            const lockPart = lockTools()
            if (lockPart) { panel.appendChild(lockPart) }
        }
        const lost = detached()
        if (lost.length > 0) {
            panel.appendChild(element("h3", { text: `Detached notes (${lost.length})` }))
            panel.appendChild(element("p", {
                class: "ab-hint",
                text: "The passages these were attached to were changed or removed. Re-attach them, keep them as chapter notes, or delete them.",
            }))
            lost.forEach((annotation) => panel.appendChild(detachedCard(annotation)))
        }
        const general = chapterNotes()
        if (general.length > 0) {
            panel.appendChild(element("h3", { text: "Chapter notes" }))
            general.forEach((annotation) => panel.appendChild(detachedCard(annotation)))
        }
        // Re-rendering replaces the panel's contents; don't drop keyboard focus to <body>.
        if (hadFocus && !panel.contains(document.activeElement)) {
            panel.querySelector(".ab-panel-head h2")?.focus()
        }
    }

    // ---- locked notes (docs/notes-lock-plan.md) ----

    /** Why the cloud didn't hand over the key, or undefined. `result` is how that leaves the notes. */
    function keyProblem(error, result) {
        return {
            popup_blocked: "Your browser blocked the window. Allow pop-ups for this site and try again.",
            encryption_unavailable: "Your cloud couldn't give this browser the key. Update your cloud, then try again.",
            denied: `${result}, because this site wasn't allowed.`,
            cancelled: `${result}, because the window was closed.`,
        }[error && error.code]
    }

    const mayOfferLock = () => LOCK_OFFER === "everyone" || new URLSearchParams(location.search).get("try") === "lock-notes"

    /** The panel's part about locking: the offer, what it means, or how it is going. Null where there is nothing to say. */
    function lockTools() {
        const status = notes().lockStatus()
        if (status.locked) { return lockProgress() }
        if (!status.canLock || !mayOfferLock()) { return null }
        if (state.lockAsked) { return lockQuestion() }
        const ask = () => { state.lockAsked = true; renderPanel() }
        if (state.lockOffer.get().later) {
            return element("div", {}, [element("button", { type: "button", class: "ab-link-button", text: "Lock your notes…", onclick: ask })])
        }
        return element("div", {}, [
            element("h3", { text: "Lock your notes" }),
            element("p", { class: "ab-hint", text: "Your notes are private to you, but a company that hosts your cloud could read them. Lock them, and only you can." }),
            element("div", { class: "ab-actions" }, [
                element("button", { type: "button", text: "Lock your notes…", onclick: ask }),
                element("button", { type: "button", text: "Not now", onclick: () => { state.lockOffer.set({ later: true }); renderPanel() } }),
            ]),
        ])
    }

    /** What locking means, and the button that does it. Nothing has happened until that is pressed. */
    function lockQuestion() {
        const sure = element("input", { type: "checkbox" })
        const go = element("button", { type: "button", text: "Lock my notes", disabled: "" })
        const said = element("p", { class: "ab-error", role: "alert", hidden: "" })
        const saved = element("p", { class: "ab-hint", role: "status" })
        sure.addEventListener("change", () => { go.disabled = !sure.checked })
        go.addEventListener("click", async () => {
            go.disabled = true
            said.hidden = true
            try {
                await notes().lock()        // may open the cloud's window, so nothing may wait before it
                state.lockAsked = false
                await reload()
            } catch (error) {
                console.warn("annotations:", error)
                go.disabled = !sure.checked
                said.textContent = keyProblem(error, "Your notes weren't locked") || "Couldn't lock your notes. They are still where they were. Check your connection and try again."
                said.hidden = false
            }
        })
        const copyHint = element("p", { class: "ab-hint", text: "A saved copy isn't locked, so keep it somewhere safe." })
        void notes().listSets().then((sets) => {
            const others = new Set(sets.flatMap((set) => set.bookSlugs || [set.bookSlug])).size - (state.sets.length > 0 ? 1 : 0)
            if (others > 0) {
                copyHint.textContent += ` It has your notes in this book only. You also have note sets in ${others} other book${others === 1 ? "" : "s"}: open ${others === 1 ? "it" : "each"} to save a copy there.`
            }
        }).catch(() => {})
        return element("div", { class: "ab-lock" }, [
            element("h3", { text: "Lock your notes?" }),
            element("p", { text: "Your notes in every book will be locked so that only you can open them. You'll need your Cloud Key, or your 12 recovery words, once in each browser you read in." }),
            element("p", { class: "ab-lock-warning", text: "If you lose every Cloud Key and your recovery words, nobody can get your notes back, including AvailaBooks." }),
            element("ul", {}, [
                element("li", { text: "This can't be turned off later." }),
                element("li", { text: "Only notes are locked. Your progress and practice answers aren't yet." }),
                element("li", { text: "The names of the books and chapters you have notes in, and when they changed, can still be seen by whoever hosts your cloud." }),
                element("li", { text: "Cloudflare may keep older, unlocked versions for a while." }),
                element("li", { text: "Anything you send to the AI tutor isn't locked while it answers." }),
            ]),
            state.sets.length > 0 ? element("div", { class: "ab-actions" }, [
                element("button", {
                    type: "button",
                    text: "Save a copy first",
                    onclick: () => saveNotesFile().then((problem) => { saved.textContent = problem || "Copy saved." }).catch(reportError),
                }),
            ]) : null,
            state.sets.length > 0 ? copyHint : null,
            saved,
            element("label", { class: "ab-lock-sure" }, [sure, element("span", { text: "I have my Cloud Key or my recovery words, and I understand that my notes can't be opened without them." })]),
            element("div", { class: "ab-actions" }, [
                go,
                element("button", { type: "button", text: "Cancel", onclick: () => { state.lockAsked = false; renderPanel() } }),
            ]),
            said,
        ])
    }

    function lockWords() {
        const { left, moving, stopped } = notes().lockStatus()
        if (left === 0) { return "Your notes are locked. Only you can open them." }
        const files = `${left} file${left === 1 ? "" : "s"} left`
        if (moving) { return `Locking your notes: ${files}. You can keep reading. If you leave, it carries on the next time you open a book.` }
        if (stopped === "damaged") { return `Your notes are locked, except ${left} file${left === 1 ? "" : "s"} that couldn't be opened. Nothing was removed.` }
        const why = /quota|full|too_large/.test(stopped || "")
            ? "your cloud is full" : "your cloud couldn't be reached"
        return `Not all your notes are locked yet, because ${why}: ${files}. None are lost.`
    }

    function lockProgress() {
        const { left, moving } = notes().lockStatus()
        return element("div", { class: "ab-lock-progress" }, [
            element("p", { class: "ab-hint", role: "status", text: lockWords() }),
            left > 0 && !moving ? element("div", { class: "ab-actions" }, [
                element("button", { type: "button", text: "Try again", onclick: () => { notes().keepLocking().catch(reportError); showLockProgress() } }),
            ]) : null,
        ])
    }

    /** Brings that part up to date by itself, since the reader may be writing in another part of the panel. */
    function showLockProgress() {
        const part = panel && panel.querySelector(".ab-lock-progress")
        if (part) { part.replaceWith(lockProgress()) }
    }

    function unlockTools() {
        const said = element("p", { class: "ab-error", role: "alert", hidden: "" })
        const button = element("button", { type: "button", text: "Unlock my notes" })
        button.addEventListener("click", async () => {
            button.disabled = true
            said.hidden = true
            try {
                await notes().unlock()      // opens the cloud's window, so nothing may wait before it
                const typed = panel.querySelector("textarea")?.value
                await reload()
                const box = panel.querySelector("textarea")
                if (typed && box) { box.value = typed }
            } catch (error) {
                console.warn("annotations:", error)
                button.disabled = false
                said.textContent = keyProblem(error, "Your notes are still locked") || "Couldn't unlock your notes. Check your connection and try again."
                said.hidden = false
            }
        })
        return element("div", { class: "ab-unlock" }, [
            element("h3", { text: "Your notes are locked" }),
            element("p", { class: "ab-hint", text: "They are safe in your cloud. Unlock them once in this browser to see them and add more. You'll need your Cloud Key or your recovery words." }),
            element("div", { class: "ab-actions" }, [button]),
            said,
        ])
    }

    // ---- note sets in the panel: which show, and where new notes go ----

    function setList() {
        const prefs = state.prefs.get()
        const list = element("div", { class: "ab-set-list" })
        for (const set of state.sets) {
            const visible = element("input", { type: "checkbox", "aria-label": `Show ${set.title}` })
            visible.checked = !prefs.hidden.includes(set.id)
            visible.addEventListener("change", () => {
                const current = state.prefs.get()
                const hidden = current.hidden.filter((id) => id !== set.id)
                if (!visible.checked) { hidden.push(set.id) }
                state.prefs.set({ ...current, hidden })
                reload().catch(reportError)
            })
            const target = set.role === "reader" ? null : element("input", {
                type: "radio",
                name: "ab-write-to",
                title: "New notes go here",
                "aria-label": `Write new notes to ${set.title}`,
            })
            if (target) {
                target.checked = prefs.writeTo === set.id || (!prefs.writeTo && set.role === "owner" && set === state.sets.find((s) => s.role === "owner"))
                target.addEventListener("change", () => state.prefs.set({ ...state.prefs.get(), writeTo: set.id }))
            }
            const owner = set.role === "owner" ? null : element("span", { class: "ab-set-owner" }, [
                ...identity(set.owner, "Shared with you"),
                element("span", { text: ` · ${ROLE_WORDS[set.role] || set.role}` }),
            ])
            // annotationCount is for the whole set; say so when it covers other books too.
            const books = (set.bookSlugs || [set.bookSlug]).length
            const count = books > 1 ? `${set.annotationCount} across ${books} books` : `${set.annotationCount}`
            list.appendChild(element("div", { class: "ab-set-row" }, [
                visible,
                element("span", { class: "ab-set-title" }, [
                    element("span", { text: `${set.title} (${count})` }),
                    owner,
                ]),
                target,
            ]))
        }
        list.appendChild(otherBookSetPicker())
        return list
    }

    /**
     * Under the panel's set list: "Use a set from another book…" (lists the reader's writable sets not shown here,
     * and writes new notes to the one picked) and "New note set…".
     */
    function otherBookSetPicker() {
        const holder = element("div", { class: "ab-set-other" })
        const button = element("button", { type: "button", class: "ab-link-button", text: "Use a set from another book…" })
        button.addEventListener("click", async () => {
            button.disabled = true
            let others
            try {
                others = await otherBookSets()
            } catch (error) {
                button.disabled = false
                reportError(error)
                return
            }
            if (others.length === 0) {
                holder.replaceChildren(element("p", { class: "ab-hint", text: "You have no other note sets you can add to." }), newSet)
                return
            }
            const select = element("select", { "aria-label": "Note set from another book" }, [
                element("option", { value: "", text: "Choose a note set…" }),
                ...others.map((set) => element("option", { value: set.id, text: set.title })),
            ])
            select.addEventListener("change", () => {
                const set = others.find((entry) => entry.id === select.value)
                if (set) { chooseSet(set) }
            })
            holder.replaceChildren(
                element("p", { class: "ab-hint", text: "New notes in this book will go to the set you pick." }),
                select,
                newSet,
            )
            select.focus()
        })
        const newSet = element("button", {
            type: "button",
            class: "ab-link-button",
            text: "New note set…",
            onclick: () => createSetFromReader().catch(reportError),
        })
        holder.append(button, newSet)
        return holder
    }

    // ---- the notes file: this book's notes, to use in another copy of the book ----

    const NOTES_FILE_MAX = 10000000

    // What happened to the last file. Kept because the panel is drawn again as the new notes find their places.
    let fileSaid = ""

    function sayAboutFile(text) {
        fileSaid = text
        const said = panel.querySelector(".ab-notes-file [role=status]")
        if (said) { said.textContent = text }
    }

    function notesFileTools() {
        const picker = element("input", { type: "file", accept: ".json,application/json", hidden: "" })
        picker.addEventListener("change", async () => {
            const file = picker.files[0]
            picker.value = ""
            if (!file) { return }
            sayAboutFile("Adding notes…")
            try {
                sayAboutFile(await addNotesFile(file))
            } catch (error) {
                console.warn("annotations:", error)
                sayAboutFile({ not_notes: "That isn't a notes file, or it is damaged. Nothing was added.", other_book: "Those notes are for a different book. Nothing was added." }[error.code] || errorText(error))
            }
        })
        return element("div", { class: "ab-notes-file" }, [
            element("p", { class: "ab-hint", text: "Save your notes in this book as a file, to use in another copy of it, or add notes you saved. The file has your highlights and notes in it, and nothing about you." }),
            element("div", { class: "ab-actions" }, [
                state.sets.length > 0 ? element("button", {
                    type: "button",
                    text: "Save a notes file",
                    onclick: () => saveNotesFile().then(sayAboutFile).catch(reportError),
                }) : null,
                element("button", { type: "button", text: "Add notes from a file", onclick: () => picker.click() }),
            ]),
            picker,
            element("p", { class: "ab-hint", role: "status", text: fileSaid }),
        ])
    }

    /** Returns what to tell the reader about it, if anything. */
    async function saveNotesFile() {
        const text = await notes().exportBook({ bookSlug: state.slug, bookVersion: state.version, chapters: globals.bookInfo.chapters })
        const url = URL.createObjectURL(new Blob([text], { type: "application/json" }))
        element("a", { href: url, download: `${state.slug}-notes.json` }).click()
        setTimeout(() => URL.revokeObjectURL(url), 10000)
        const missing = notes().damagedChapters(state.slug)
        if (missing.length === 0) { return "" }
        const names = missing.map((id) => {
            const chapter = (globals.bookInfo.chapters || []).find((entry) => String(entry.id) === id)
            return chapter ? [chapter.label, chapter.text].filter(Boolean).join(": ") : id
        })
        return `Saved, but some notes are missing from the file, because the files holding them are damaged: ${names.join("; ")}.`
    }

    /** Adds the file's notes and shows them. Returns what to tell the reader. */
    async function addNotesFile(file) {
        if (file.size > NOTES_FILE_MAX) { throw Object.assign(new Error("too large"), { code: "not_notes" }) }
        const { added, had, unreadable } = await notes().importBook({
            bookSlug: state.slug,
            bookVersion: state.version,
            chapters: globals.bookInfo.chapters,
            chapterId: state.chapterId,
            text: await file.text(),
        })
        await reload()
        return [
            `${added} note${added === 1 ? "" : "s"} added.`,
            had > 0 ? `${had} you already had.` : "",
            unreadable > 0 ? `${unreadable} couldn't be read.` : "",
        ].filter(Boolean).join(" ")
    }

    // ---- menu: show/hide, the notes panel, the app's notes page, search scope ----
    // Managing note sets (new, share, invitations) lives on the app's /notes page.

    function renderMenu() {
        const searchDiv = document.getElementById("search-div")
        if (!searchDiv) { return }
        let section = document.getElementById("ab-menu")
        if (!section) {
            section = element("div", { id: "ab-menu", class: "ab-ui" })
            searchDiv.parentNode.insertBefore(section, searchDiv)
        }
        const showBox = element("input", { type: "checkbox", id: "ab-show" })
        showBox.checked = state.prefs.get().show
        showBox.addEventListener("change", () => {
            state.prefs.set({ ...state.prefs.get(), show: showBox.checked })
            paint()
        })
        section.replaceChildren(
            element("h6", { text: "Notes and highlights" }),
            element("label", { class: "ab-row" }, [showBox, element("span", { text: " Show notes and highlights" })]),
            element("div", { class: "ab-actions" }, [
                element("button", { type: "button", text: state.locked ? "Unlock my notes" : "Notes panel", onclick: () => { hideMenuIfOpen(); openPanel({}) } }),
            ]),
        )
        renderSearchScope(searchDiv)
    }

    function hideMenuIfOpen() {
        if (typeof hideMenu === "function") { hideMenu() }
    }

    function renderSearchScope(searchDiv) {
        if (document.getElementById("ab-search-scope")) { return }
        const option = (value, label, checked) => {
            const input = element("input", { type: "radio", name: "search-scope", value })
            input.checked = checked
            return element("label", {}, [input, element("span", { text: ` ${label}` })])
        }
        searchDiv.appendChild(element("div", { id: "ab-search-scope", class: "ab-ui ab-row" }, [
            option("book", "Book text", true),
            option("notes", "Notes", false),
        ]))
    }

    // ---- notes search (called by system.js searchBook) ----

    /** Escapes snippet text, then turns the search's \u0002…\u0003 match markers into <mark>. */
    function snippetHtml(snippet) {
        return String(snippet)
            .replaceAll("&", "&amp;")
            .replaceAll("<", "&lt;")
            .replaceAll(">", "&gt;")
            .replaceAll("\"", "&quot;")
            .replaceAll("\u0002", "<mark>")
            .replaceAll("\u0003", "</mark>")
    }

    async function searchNotes(query, container) {
        let results
        try {
            results = await notes().search({ bookSlug: state.slug, query })
        } catch (error) {
            container.appendChild(element("div", { text: "Notes search isn't available right now." }))
            return
        }
        if (results.length === 0) {
            container.appendChild(element("div", { text: "No notes found" }))
            return
        }
        const chapters = globals.bookInfo.chapters || []
        for (const result of results) {
            const chapter = chapters.find((entry) => entry.id === result.chapterId)
            const set = state.sets.find((entry) => entry.id === result.setId)
            const link = element("a", {
                class: "search-result-line",
                href: `${chapter ? chapter.href : ""}?note=${encodeURIComponent(result.id)}`,
            })
            const title = [chapter ? `${chapter.label}: ${chapter.text}` : "Unknown chapter", set ? set.title : null]
                .filter(Boolean).join(" · ")
            link.appendChild(element("span", { class: "search-result-title", text: title }))
            const quote = element("span", { class: "ab-search-quote" })
            quote.innerHTML = snippetHtml(result.quoteSnippet)
            link.appendChild(quote)
            if (result.bodySnippet) {
                const body = element("span", { class: "ab-search-body" })
                body.innerHTML = snippetHtml(result.bodySnippet)
                link.appendChild(body)
            }
            container.appendChild(element("div", { class: "search-result" }, [link]))
        }
    }

    /** Scrolls to and flashes the note named by ?note= (links from notes search). */
    function revealLinkedNote() {
        const id = new URLSearchParams(location.search).get("note")
        if (!id) { return }
        const mark = Array.from(chapterBody().querySelectorAll("mark.ab-hl"))
            .find((candidate) => candidate.getAttribute("data-anns").split(" ").includes(id))
        if (mark) {
            mark.scrollIntoView({ block: "center" })
            mark.classList.add("ab-flash")
            setTimeout(() => mark.classList.remove("ab-flash"), 2500)
        }
        openPanel({ focus: [id] })
    }

    // ---- start ----

    /** Waits until system.js has loaded book.json and built the menu. */
    async function bookReady() {
        for (let tries = 0; tries < 100; tries++) {
            if (window.globals && globals.bookInfo && globals.bookInfo.currentChapter && document.getElementById("search-div")) {
                return true
            }
            await new Promise((resolve) => setTimeout(resolve, 100))
        }
        return false
    }

    async function start() {
        if (!chapterBody() || !window.annotationAnchor || !window.syncedStorage) { return }
        if (!(await bookReady())) { return }
        state.slug = globals.bookInfo.appSlug || currentBookSlug()
        state.chapterId = String(globals.bookInfo.currentChapter)
        state.version = globals.bookInfo.currentVersion || ""
        const chapter = (globals.bookInfo.chapters || []).find((entry) => String(entry.id) === state.chapterId)
        state.chapterHash = (chapter && chapter.contentHash) || null
        if (!state.slug) { return }
        state.prefs = syncedStorage.define(`annotations:${state.slug}`, {
            initial: () => ({ show: true, hidden: [], writeTo: null }),
            merge: "newest",
        })
        notes().onMoving(showLockProgress)
        state.lockOffer = syncedStorage.define("notes-lock-offer", { initial: () => ({ later: false }), merge: "newest" })
        // not while the reader is writing in the panel: drawing it again would clear what they typed
        notes().onDamage(() => { if (!panel || !panel.querySelector("textarea")) { renderPanelIfOpen() } })
        const user = await globals.userReady
        state.user = user && user.id ? user : null
        bindSelection()
        window.searchNotes = (query, container) => (state.user ? searchNotes(query, container) : undefined)
        // signing in or out on this page shows that reader's notes, or none
        if (window.readerStore) {
            window.readerStore.onAuthChange((next) => {
                state.user = next && next.id ? next : null
                if (state.user) {
                    reload().catch((error) => console.warn("annotations: could not load notes", error))
                    return
                }
                state.locked = false
                state.unreadable = false
                state.lockAsked = false
                state.sets = []
                state.annotations = []
                state.placed.clear()
                paint()
                renderMenu()
                renderPanelIfOpen()
            })
        }
        if (!state.user) { return }
        await reload()
        revealLinkedNote()
    }

    start().catch((error) => console.warn("annotations: could not start", error))
})()
