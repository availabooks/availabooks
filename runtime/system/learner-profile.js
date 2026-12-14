// Learner profile: the message a reader pastes into an AI assistant at the
// start of a chat, saying where their code runs, how code should be written
// for them, and what they know so far. It's built for any point on the page
// from the book's skills (book.json's "skills", from the book's skills.yaml;
// see tools/author/core/skills.js): everything taught in earlier chapters,
// everything tagged so far in this one, and anything the reader has marked as
// already known.
//
// The build adds this module to every chapter of a book with a skills.yaml.
// The profile-text functions at the top have no DOM code, and Node tools
// (books/js/tools/build-profiles.mjs) require this file to use them.
(function () {
    "use strict"

    // A page being edited (Author Tools' Edit in the preview) sets data-reader-tools="off" on <html>: this tool
    // stands down until it goes, so it doesn't compete with the editor. css.css hides what's already showing.
    const readerToolsOff = () => document.documentElement.dataset.readerTools === "off"

    // ---- profile text (no DOM) ----

    /**
     * The skills that are on, in profile order, from the ids learned or marked
     * known: adds skills that come "with" an active skill, drops skills an
     * active skill "replaces", and keeps only the latest environment.
     * @param {object} data - book.json's skills.
     * @param {Iterable<string>} ids - Skill ids learned or known.
     */
    function activeSkills(data, ids) {
        const order = new Map()
        data.skills.forEach((skill, index) => {
            order.set(skill.id, [data.taughtIn[skill.id] ?? Infinity, index])
        })
        const active = new Set([...ids].filter((id) => order.has(id)))
        let grew = true
        while (grew) {
            grew = false
            for (const skill of data.skills) {
                if (skill.with && active.has(skill.with) && !active.has(skill.id)) {
                    active.add(skill.id)
                    grew = true
                }
            }
        }
        const removed = new Set()
        for (const skill of data.skills) {
            if (active.has(skill.id)) {
                for (const id of skill.replaces || []) removed.add(id)
            }
        }
        const byOrder = (a, b) => {
            const [ca, ia] = order.get(a.id)
            const [cb, ib] = order.get(b.id)
            return ca - cb || ia - ib
        }
        const on = data.skills.filter((skill) => active.has(skill.id) && !removed.has(skill.id)).sort(byOrder)
        const environments = on.filter((skill) => skill.type === "environment")
        const latest = environments[environments.length - 1]
        return on.filter((skill) => skill.type !== "environment" || skill === latest)
    }

    /**
     * The profile as text pieces, each marked new or not, so it can be shown
     * with new skills highlighted. Joined, the pieces are the profile text.
     * @param {object} data - book.json's skills (its header holds the fixed text).
     * @param {object[]} active - From activeSkills.
     * @param {Set<string>} [fresh] - Ids to mark new.
     */
    function profilePieces(data, active, fresh = new Set()) {
        const pieces = []
        const add = (text, isNew = false) => pieces.push({ text, isNew })
        const environment = active.find((skill) => skill.type === "environment")
        const rules = active.filter((skill) => skill.type === "rule")
        const knows = active.filter((skill) => skill.type === "know")
        add(data.intro || "")
        if (environment) {
            add(" ")
            add(environment.text, fresh.has(environment.id))
        }
        if (knows.length === 0 && data.noConceptsYet) {
            add(` ${data.noConceptsYet}`)
        }
        if (rules.length > 0) {
            add(`\n\n${data.rulesHeading}`)
            for (const rule of rules) {
                add("\n")
                add(`- ${rule.text}`, fresh.has(rule.id))
            }
        }
        if (knows.length === 0) {
            add(`\n\n${data.knowsNone}`)
        } else {
            add(`\n\n${data.knowsHeading}`)
            for (const item of knows) {
                add("\n")
                add(`- ${item.text}`, fresh.has(item.id))
            }
        }
        return pieces
    }

    function profileText(data, ids) {
        return profilePieces(data, activeSkills(data, ids)).map((piece) => piece.text).join("")
    }

    /** Ids taught in chapters before (or through, with inclusive) a chapter index. */
    function idsBeforeChapter(data, chapterIndex, inclusive = false) {
        return Object.keys(data.taughtIn).filter((id) => inclusive
            ? data.taughtIn[id] <= chapterIndex
            : data.taughtIn[id] < chapterIndex)
    }

    const core = { activeSkills, profilePieces, profileText, idsBeforeChapter }
    if (typeof module !== "undefined" && module.exports) {
        module.exports = core
        return
    }

    // ---- page ----

    const state = {
        data: null,          // book.json's skills
        chapters: [],        // book.json's chapters
        chapterIndex: -1,    // this page's chapter
        known: new Set(),    // ids the reader marked as already known
        storageKey: "",
        store: null,         // syncedStorage store for the known ids
        panel: null,
        panelAt: null,       // the element the open panel's profile runs through
        marker: null,
        markerBlock: null,
    }

    // ---- known skills (synced storage: this browser, or the reader's account) ----

    function loadKnown() {
        // "union": checking a skill on one device never unchecks it on another
        state.store = window.syncedStorage.define(state.storageKey, {
            initial: () => [],
            merge: "union",
            validate: Array.isArray,
        })
        state.known = new Set(state.store.get().map(String))
        // the account's marks arrive after sign-in, or another tab changed them
        state.store.subscribe((ids) => {
            state.known = new Set(ids.map(String))
            renderBoxes()
            if (state.panel) renderPanel()
        })
    }

    function saveKnown() {
        state.store.set([...state.known])
    }

    // ---- where on the page ----

    function postBody() {
        return document.querySelector("div.post-body")
    }

    // An element counts as learned at `at` when it is `at`, is inside it, or
    // comes before it; an element that contains `at` isn't finished yet.
    function isThrough(el, at) {
        if (el === at || at.contains(el)) return true
        if (el.contains(at)) return false
        return Boolean(el.compareDocumentPosition(at) & Node.DOCUMENT_POSITION_FOLLOWING)
    }

    /** Ids learned by the end of `at`: earlier chapters plus this chapter's tags so far. */
    function learnedThrough(at) {
        const ids = new Set(idsBeforeChapter(state.data, state.chapterIndex))
        const body = postBody()
        if (!body || !at) return ids
        for (const el of body.querySelectorAll("[data-skills]")) {
            if (!isThrough(el, at)) continue
            for (const id of el.dataset.skills.split(/\s+/)) {
                if (state.data.taughtIn[id] === state.chapterIndex) ids.add(id)
            }
        }
        return ids
    }

    function profileAt(at) {
        const learned = learnedThrough(at)
        const active = activeSkills(state.data, new Set([...learned, ...state.known]))
        // highlight what this chapter taught so far, not what the reader marked
        const fresh = new Set([...learned].filter((id) => state.data.taughtIn[id] === state.chapterIndex))
        const pieces = profilePieces(state.data, active, fresh)
        return { learned, pieces, text: pieces.map((piece) => piece.text).join("") }
    }

    function chapterTeachesSkills() {
        return Object.values(state.data.taughtIn).includes(state.chapterIndex)
    }

    // ---- building blocks ----

    function el(tag, className, text) {
        const node = document.createElement(tag)
        if (className) node.className = className
        if (text !== undefined) node.textContent = text
        return node
    }

    function icon(name) {
        const span = el("span", "material-symbols-outlined", name)
        span.setAttribute("aria-hidden", "true")
        return span
    }

    function button(className, iconName, label, onClick) {
        const b = el("button", `lp-button ${className || ""}`.trim())
        b.type = "button"
        if (iconName) b.append(icon(iconName))
        if (label) b.append(el("span", "", label))
        b.addEventListener("click", onClick)
        return b
    }

    function profilePre(pieces) {
        const pre = el("pre", "learner-profile-text")
        for (const piece of pieces) {
            pre.append(piece.isNew ? el("span", "learner-profile-new", piece.text) : document.createTextNode(piece.text))
        }
        return pre
    }

    function legendIfNew(pieces) {
        return pieces.some((piece) => piece.isNew)
            ? el("p", "learner-profile-legend", `Highlighted: new in this ${chapterWord()}.`)
            : null
    }

    function chapterWord() {
        const label = state.chapters[state.chapterIndex]?.label || ""
        return (label.split(" ")[0] || "chapter").toLowerCase()
    }

    function copyText(text, pre) {
        const done = () => typeof showToast === "function" && showToast("learner profile copied")
        const fallback = () => {
            // select the text so the reader can copy it themselves
            if (pre) {
                const range = document.createRange()
                range.selectNodeContents(pre)
                const selection = window.getSelection()
                selection.removeAllRanges()
                selection.addRange(range)
            }
            if (typeof showToast === "function") showToast("Couldn't copy. The profile is selected, so copy it yourself.", "error")
        }
        if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(text).then(done).catch(fallback)
        } else {
            fallback()
        }
    }

    // ---- the boxes the build placed: start, end, and inline placeholders ----

    function renderBoxes() {
        const hasEarlier = idsBeforeChapter(state.data, state.chapterIndex).length > 0
        for (const box of document.querySelectorAll("div.learner-profile-start")) {
            box.replaceChildren()
            box.hidden = !hasEarlier && state.known.size === 0
            if (box.hidden) continue
            box.append(
                el("p", "", `Your learner profile for this ${chapterWord()}. Paste it at the start of a new chat with your AI assistant.`),
                boxButtons(box),
            )
        }
        const taught = chapterTeachesSkills()
        const hasAny = idsBeforeChapter(state.data, state.chapterIndex, true).length > 0
        for (const box of document.querySelectorAll("div.learner-profile-end")) {
            box.replaceChildren()
            box.hidden = !hasAny && state.known.size === 0
            if (box.hidden) continue
            box.append(
                el("p", "", taught
                    ? `This ${chapterWord()} updated your learner profile. Use the new version at the start of every new chat from now on.`
                    : "Your learner profile, as of the end of this " + chapterWord() + "."),
                boxButtons(box),
            )
        }
        for (const box of document.querySelectorAll("div.learner-profile")) {
            const { pieces, text } = profileAt(box)
            const pre = profilePre(pieces)
            const row = el("div", "lp-row")
            row.append(
                button("lp-primary", "content_copy", "Copy this learner profile", () => copyText(text, pre)),
                button("", "checklist", "Mark skills I already know", () => openPanel(box)),
            )
            box.replaceChildren(...[pre, legendIfNew(pieces), row].filter(Boolean))
        }
    }

    function boxButtons(box) {
        const row = el("div", "lp-row")
        row.append(
            button("lp-primary", "content_copy", "Copy learner profile", () => {
                const { text } = profileAt(box)
                copyText(text)
            }),
            button("", "person", "Show profile", () => openPanel(box)),
        )
        return row
    }

    // ---- the panel ----

    function describeAt(at) {
        if (at.classList.contains("learner-profile-start")) return `At the start of this ${chapterWord()}`
        if (at.classList.contains("learner-profile-end")) return `At the end of this ${chapterWord()}`
        if (at.classList.contains("learner-profile")) return "At this point in the " + chapterWord()
        const words = (at.textContent || "").replace(/\s+/g, " ").trim().split(" ")
        const start = words.slice(0, 8).join(" ")
        return `Through the paragraph "${start}${words.length > 8 ? "…" : ""}"`
    }

    function openPanel(at) {
        const opener = document.activeElement
        closePanel()
        hideMarker()
        state.returnFocus = opener && opener !== document.body ? opener : null
        state.panelAt = at
        const overlay = el("div", "lp-overlay")
        overlay.addEventListener("click", (event) => {
            if (event.target === overlay) closePanel()
        })
        const panel = el("div", "lp-panel")
        panel.setAttribute("role", "dialog")
        panel.setAttribute("aria-modal", "true")
        panel.setAttribute("aria-label", "Your learner profile")
        overlay.append(panel)
        document.body.append(overlay)
        state.panel = panel
        fitToScreen()
        renderPanel()
        document.addEventListener("keydown", closeOnEscape)
        if (!at.classList.contains("learner-profile-start") && !at.classList.contains("learner-profile-end")) {
            flash(at)
        }
        panel.querySelector(".lp-copy")?.focus()
    }

    // On a phone, a page with anything wider than the screen gets a layout
    // viewport wider than the screen, and position: fixed follows the layout
    // viewport. Sizing the overlay to the visual viewport (what's actually on
    // screen) keeps the panel and its close button in view.
    function fitToScreen() {
        const overlay = state.panel && state.panel.parentElement
        const vv = window.visualViewport
        if (!overlay || !vv) return
        overlay.style.inset = "auto"
        overlay.style.left = `${vv.offsetLeft}px`
        overlay.style.top = `${vv.offsetTop}px`
        overlay.style.width = `${vv.width}px`
        overlay.style.height = `${vv.height}px`
    }

    if (window.visualViewport) {
        window.visualViewport.addEventListener("resize", fitToScreen)
        window.visualViewport.addEventListener("scroll", fitToScreen)
    }

    // Escape closes the panel; Tab stays inside it while it is open (it is modal).
    function closeOnEscape(event) {
        if (event.key === "Escape") {
            closePanel()
            return
        }
        if (event.key !== "Tab" || !state.panel) return
        const focusable = [...state.panel.querySelectorAll("a[href], button, input, select, textarea, [tabindex]:not([tabindex='-1'])")]
            .filter((node) => !node.disabled && node.offsetParent !== null)
        if (focusable.length === 0) return
        const first = focusable[0]
        const last = focusable[focusable.length - 1]
        if (!state.panel.contains(document.activeElement)) { event.preventDefault(); first.focus() }
        else if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus() }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus() }
    }

    function closePanel() {
        if (!state.panel) return
        const focusWasInside = state.panel.contains(document.activeElement)
        state.panel.parentElement.remove()
        state.panel = null
        state.panelAt = null
        document.removeEventListener("keydown", closeOnEscape)
        const back = state.returnFocus
        state.returnFocus = null
        if (focusWasInside && back && document.contains(back)) back.focus({ preventScroll: true })
    }

    function flash(block) {
        block.classList.add("lp-through")
        setTimeout(() => block.classList.remove("lp-through"), 2400)
    }

    function renderPanel() {
        const panel = state.panel
        const at = state.panelAt
        const detailsWasOpen = panel.querySelector("details.lp-known")?.open
        const scroller = panel.querySelector(".lp-scroll")
        const scrollTop = scroller ? scroller.scrollTop : 0
        const { learned, pieces, text } = profileAt(at)

        const header = el("div", "lp-header")
        header.append(el("h2", "", "Your learner profile"))
        const close = button("lp-close", "close", "", closePanel)
        close.setAttribute("aria-label", "Close")
        header.append(close)

        const body = el("div", "lp-scroll")
        body.append(el("p", "lp-where", describeAt(at)))
        const pre = profilePre(pieces)
        body.append(pre)
        const legend = legendIfNew(pieces)
        if (legend) body.append(legend)
        const row = el("div", "lp-row")
        row.append(button("lp-primary lp-copy", "content_copy", "Copy", () => copyText(text, pre)))
        body.append(row)
        body.append(knownSection(learned, detailsWasOpen))

        panel.replaceChildren(header, body)
        body.scrollTop = scrollTop
    }

    // Later skills, grouped by chapter, as checkboxes. Rules and environments
    // aren't listed: they follow the skills they come "with".
    function knownSection(learned, open) {
        const details = el("details", "lp-known")
        details.open = Boolean(open) || state.known.size > 0
        details.append(el("summary", "", "Skills I already know"))
        details.append(el("p", "lp-note", `Check anything you already know from later in the book, and it goes into your profile now. Your checks are saved in this browser.`))
        const later = state.data.skills.filter((skill) => skill.type === "know" && !learned.has(skill.id))
        const groups = new Map()
        for (const skill of later) {
            const index = state.data.taughtIn[skill.id]
            if (!groups.has(index)) groups.set(index, [])
            groups.get(index).push(skill)
        }
        if (groups.size === 0) {
            details.append(el("p", "lp-note", "You've reached every skill in the book."))
            return details
        }
        for (const [index, skills] of [...groups].sort((a, b) => a[0] - b[0])) {
            const chapter = state.chapters[index] || {}
            const group = el("fieldset", "lp-group")
            const legend = el("legend")
            const all = checkbox(skills.every((skill) => state.known.has(skill.id)), (checked) => {
                for (const skill of skills) checked ? state.known.add(skill.id) : state.known.delete(skill.id)
                knownChanged()
            })
            const title = index === state.chapterIndex
                ? `Later in this ${chapterWord()}`
                : [chapter.label, chapter.text].filter(Boolean).join(": ")
            legend.append(labelled(all, title, "lp-all"))
            group.append(legend)
            for (const skill of skills) {
                const box = checkbox(state.known.has(skill.id), (checked) => {
                    checked ? state.known.add(skill.id) : state.known.delete(skill.id)
                    knownChanged()
                })
                group.append(labelled(box, skill.text))
            }
            details.append(group)
        }
        if (state.known.size > 0) {
            details.append(button("lp-clear", "", "Clear all my checks", () => {
                state.known.clear()
                knownChanged()
            }))
        }
        return details
    }

    function checkbox(checked, onChange) {
        const input = document.createElement("input")
        input.type = "checkbox"
        input.checked = checked
        input.addEventListener("change", () => onChange(input.checked))
        return input
    }

    function labelled(input, text, className) {
        const label = el("label", `lp-check ${className || ""}`.trim())
        label.append(input, el("span", "", text))
        return label
    }

    function knownChanged() {
        saveKnown()
        renderBoxes()
        if (state.panel) renderPanel()
    }

    // ---- choosing a paragraph: hover (mouse) or tap (touch) ----

    // Clicks on these never pick a paragraph: they do their own thing.
    const INTERACTIVE = "a, button, input, textarea, select, label, summary, pre, iframe, video, audio, " +
        ".monaco-editor, [contenteditable], .ai-prompt-x, .lp-marker, .learner-profile, .learner-profile-start, .learner-profile-end"

    /** The block (paragraph, list item, and so on) an element sits in, or null. */
    function blockFor(target) {
        const body = postBody()
        if (!body || !target || !body.contains(target) || target === body) return null
        let node = target
        while (node && node.parentElement !== body) {
            // a top-level list's items are blocks of their own
            if (node.tagName === "LI" && node.parentElement.parentElement === body) break
            node = node.parentElement
        }
        if (!node || !isCandidate(node)) return null
        return node
    }

    function isCandidate(block) {
        if (/^(H[1-6]|SCRIPT|STYLE|UL|OL|HR)$/.test(block.tagName)) return false
        if (block.matches(".footnotes, .learner-profile, .learner-profile-start, .learner-profile-end")) return false
        if (block.offsetParent === null) return false
        return block.textContent.trim() !== ""
    }

    function showMarker(block) {
        if (!state.marker) {
            const marker = el("button", "lp-marker")
            marker.type = "button"
            marker.title = "Learner profile through here"
            marker.setAttribute("aria-label", "Learner profile through this paragraph")
            marker.append(icon("person"))
            marker.addEventListener("click", (event) => {
                event.stopPropagation()
                if (state.markerBlock) openPanel(state.markerBlock)
            })
            document.body.append(marker)
            state.marker = marker
        }
        state.markerBlock = block
        const rect = block.getBoundingClientRect()
        const size = 36
        const roomRight = document.documentElement.clientWidth - rect.right
        const left = roomRight >= size + 8 ? rect.right + 4 : rect.right - size
        const top = rect.bottom - size
        state.marker.style.left = `${Math.max(0, left + window.scrollX)}px`
        state.marker.style.top = `${Math.max(0, top + window.scrollY)}px`
        state.marker.hidden = false
    }

    function hideMarker() {
        if (state.marker) state.marker.hidden = true
        state.markerBlock = null
    }

    let lastPointer = "mouse"

    function bindPicking() {
        document.addEventListener("pointerdown", (event) => {
            lastPointer = event.pointerType || "mouse"
        }, true)

        // mouse: the marker follows the paragraph under the pointer
        document.addEventListener("mouseover", (event) => {
            if (lastPointer !== "mouse" || state.panel) return
            if (readerToolsOff()) { hideMarker(); return }
            if (event.target.closest && event.target.closest(".lp-marker")) return
            const block = blockFor(event.target)
            if (block) {
                showMarker(block)
            }
        })

        // touch (and pen): tapping a paragraph shows the marker at its end
        document.addEventListener("click", (event) => {
            if (lastPointer === "mouse" || state.panel) return
            if (readerToolsOff()) { hideMarker(); return }
            if (event.target.closest(".lp-marker")) return
            const selection = window.getSelection()
            if (selection && !selection.isCollapsed) return
            if (event.target.closest(INTERACTIVE)) {
                hideMarker()
                return
            }
            const block = blockFor(event.target)
            if (block && block !== state.markerBlock) {
                showMarker(block)
            } else {
                hideMarker()
            }
        })

        window.addEventListener("resize", () => {
            if (state.markerBlock) showMarker(state.markerBlock)
        })
    }

    // ---- the floating button: the paragraph being read ----

    function readingBlock() {
        const body = postBody()
        if (!body) return null
        const middle = window.innerHeight / 2
        let found = null
        for (const child of body.children) {
            const blocks = /^(UL|OL)$/.test(child.tagName) ? [...child.children].filter((li) => li.tagName === "LI") : [child]
            for (const block of blocks) {
                if (!isCandidate(block)) continue
                const rect = block.getBoundingClientRect()
                if (rect.bottom <= middle) {
                    found = block
                } else {
                    return found
                }
            }
        }
        return found
    }

    function addFloatingButton() {
        const fab = button("lp-fab", "person", "Profile", () => {
            const block = readingBlock() || document.querySelector("div.learner-profile-start") || postBody()
            openPanel(block)
        })
        fab.title = "Your learner profile through the paragraph you're reading"
        document.body.append(fab)
    }

    // ---- styles ----

    function ensureStyles() {
        if (document.getElementById("learner-profile-styles")) return
        const style = document.createElement("style")
        style.id = "learner-profile-styles"
        style.textContent = `
            div.learner-profile, div.learner-profile-start, div.learner-profile-end {
                background: #f5f3ff;
                border: 1px solid #c4b5fd;
                border-left: .35rem solid #6d28d9;
                border-radius: 4px;
                padding: .75rem 1rem;
                margin: 1.25rem 0;
            }
            div.learner-profile-start p, div.learner-profile-end p {
                margin: 0 0 .75rem 0;
                color: #4c1d95;
            }
            div.learner-profile-end p { font-weight: bold; }
            pre.learner-profile-text {
                white-space: pre-wrap;
                font-family: inherit;
                font-size: .95rem;
                line-height: 1.5;
                color: #1f2937;
                box-shadow: none;
                overflow: visible;
                background: white;
                border: 1px solid #ddd6fe;
                border-radius: 4px;
                padding: .75rem 1rem;
                margin: .5rem 0 .75rem 0;
            }
            span.learner-profile-new { background: #fef08a; border-radius: 2px; }
            p.learner-profile-legend { margin: 0 0 .6rem 0; font-size: .85rem; color: #4b5563; }
            p.learner-profile-legend::before {
                content: "";
                display: inline-block;
                width: .9em;
                height: .9em;
                margin-right: .35rem;
                vertical-align: -.1em;
                background: #fef08a;
                border: 1px solid #eab308;
                border-radius: 2px;
            }
            .lp-row { display: flex; flex-wrap: wrap; gap: .5rem; }
            button.lp-button {
                display: inline-flex;
                align-items: center;
                gap: .4rem;
                min-height: 2.5rem;
                cursor: pointer;
                font: inherit;
                font-size: .9rem;
                color: #5b21b6;
                background: white;
                border: 1px solid #c4b5fd;
                border-radius: 4px;
                padding: .4rem .8rem;
            }
            button.lp-button:hover { background: #ede9fe; }
            button.lp-button.lp-primary { color: white; background: #6d28d9; border-color: #6d28d9; }
            button.lp-button.lp-primary:hover { background: #5b21b6; }
            button.lp-button .material-symbols-outlined { font-size: 1.15rem; }

            .lp-marker {
                position: absolute;
                z-index: 9;
                width: 36px;
                height: 36px;
                display: flex;
                align-items: center;
                justify-content: center;
                padding: 0;
                cursor: pointer;
                color: #6d28d9;
                background: #f5f3ff;
                border: 1px solid #c4b5fd;
                border-radius: 50%;
                box-shadow: 0 1px 3px rgba(0,0,0,.15);
            }
            .lp-marker::after {
                /* a bigger target for fingers than the visible circle */
                content: "";
                position: absolute;
                inset: -5px;
            }
            .lp-marker:hover { background: #ede9fe; }
            .lp-marker .material-symbols-outlined { font-size: 1.2rem; }
            .lp-through { outline: 2px solid #a78bfa; outline-offset: 4px; border-radius: 2px; transition: outline-color .3s; }

            button.lp-fab {
                position: fixed;
                right: 1rem;
                bottom: 4.75rem;
                z-index: 10;
                border-radius: 999px;
                box-shadow: 0 2px 8px rgba(0,0,0,.2);
                opacity: .85;
            }
            button.lp-fab:hover { opacity: 1; }

            .lp-overlay {
                position: fixed;
                inset: 0;
                z-index: 1000;
                background: rgba(17, 24, 39, .45);
                display: flex;
                align-items: center;
                justify-content: center;
                padding: 1rem;
            }
            .lp-panel {
                width: min(42rem, 100%);
                max-height: min(46rem, calc(100vh - 2rem));
                display: flex;
                flex-direction: column;
                background: white;
                color: #1f2937;
                border-radius: 8px;
                box-shadow: 0 10px 30px rgba(0,0,0,.3);
                font-size: 1rem;
            }
            .lp-header {
                display: flex;
                align-items: center;
                justify-content: space-between;
                padding: .5rem .5rem .5rem 1.25rem;
                border-bottom: 1px solid #ede9fe;
            }
            .lp-header h2 { margin: 0; font-size: 1.15rem; color: #4c1d95; }
            button.lp-close { border: none; background: none; min-width: 2.75rem; min-height: 2.75rem; justify-content: center; }
            .lp-scroll { overflow-y: auto; padding: .75rem 1.25rem 1.25rem; }
            .lp-where { margin: 0 0 .25rem 0; font-size: .9rem; color: #4b5563; }
            details.lp-known { margin-top: 1.25rem; border-top: 1px solid #ede9fe; padding-top: .75rem; }
            details.lp-known summary { cursor: pointer; font-weight: bold; color: #5b21b6; padding: .35rem 0; }
            .lp-note { font-size: .9rem; color: #4b5563; margin: .5rem 0; }
            fieldset.lp-group { border: none; margin: .75rem 0 0 0; padding: 0; }
            fieldset.lp-group legend { padding: 0; width: 100%; }
            label.lp-check {
                display: flex;
                align-items: flex-start;
                gap: .6rem;
                padding: .4rem 0;
                font-size: .95rem;
                line-height: 1.35;
                cursor: pointer;
            }
            label.lp-check input { width: 1.15rem; height: 1.15rem; margin: .1rem 0 0 0; flex: none; }
            label.lp-check.lp-all { font-weight: bold; color: #4c1d95; border-bottom: 1px solid #ede9fe; }
            fieldset.lp-group > label.lp-check { padding-left: 1.75rem; }
            button.lp-clear { margin-top: 1rem; }

            @media (max-width: 700px) {
                .lp-overlay { align-items: flex-end; padding: 0; }
                .lp-panel {
                    width: 100%;
                    max-height: 85vh;
                    border-radius: 12px 12px 0 0;
                }
                button.lp-fab { bottom: 4.25rem; right: .75rem; }
                button.lp-fab span:not(.material-symbols-outlined) { display: none; }
            }
        `
        document.head.append(style)
    }

    // ---- start ----

    function chapterIndexForPage(chapters) {
        const name = decodeURIComponent(location.pathname.split("/").pop() || "")
        return chapters.findIndex((chapter) => chapter.href === name || chapter.href.replace(/\.html$/, "") === name)
    }

    async function start() {
        let bookInfo
        try {
            bookInfo = await (await fetch("book.json")).json()
        } catch (error) {
            console.error("learner profile: couldn't load book.json", error)
            return
        }
        if (!bookInfo.skills) return
        state.data = bookInfo.skills
        state.chapters = bookInfo.chapters || []
        state.chapterIndex = chapterIndexForPage(state.chapters)
        if (state.chapterIndex < 0) return
        const slug = String(bookInfo.appSlug || location.pathname.split("/")[1] || "book").replace(/[^_a-zA-Z0-9-]/g, "-").replace(/^-+/, "") || "book"
        state.storageKey = `learner-known:${slug}`
        loadKnown()
        ensureStyles()
        renderBoxes()
        addFloatingButton()
        bindPicking()
    }

    // exposed for other modules and for testing in the console
    window.learnerProfile = { ...core, profileAt: (at) => profileAt(at || postBody()), open: (at) => openPanel(at || readingBlock() || postBody()) }

    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", start)
    } else {
        start()
    }
})()
