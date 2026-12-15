// Reader feedback: highlight text in any chapter block (paragraph, list
// item, code block, ...) and right-click to send feedback about it. Submits straight to a fixed Google Form via its
// formResponse endpoint (see FORM_ACTION/ENTRY below), not any app API, so
// it works the same for every reader regardless of sign-in state.
(function () {
    const FORM_ACTION = "https://docs.google.com/forms/d/e/1FAIpQLSehFhjiFMB8d7Bm7etikzGBkN5p8823b1RFALZgIINwCRYB5g/formResponse"
    const REVIEWER_NAME_KEY = "feedback-reviewer-name"
    // A page being edited (Author Tools' Edit in the preview) sets data-reader-tools="off" on <html>: this tool
    // stands down until it goes, so it doesn't compete with the editor. css.css hides what's already showing.
    const readerToolsOff = () => document.documentElement.dataset.readerTools === "off"

    const ENTRY = {
        reviewer: "entry.379090831",
        bookSlug: "entry.1196448967",
        chapterNumberAndTitle: "entry.555580202",
        paragraphText: "entry.545169364",
        highlightedText: "entry.117730632",
        feedback: "entry.1407475514",
    }

    let menu = null
    let modalOverlay = null

    function closeMenu() {
        if (menu) {
            menu.remove()
            menu = null
        }
        document.removeEventListener("click", closeMenu)
    }

    // Where keyboard focus goes back to when the feedback window closes.
    let modalReturnFocus = null

    function closeModal() {
        if (modalOverlay) {
            const focusWasInside = modalOverlay.contains(document.activeElement)
            modalOverlay.remove()
            modalOverlay = null
            if (focusWasInside && modalReturnFocus && document.contains(modalReturnFocus)) {
                modalReturnFocus.focus({ preventScroll: true })
            }
        }
        modalReturnFocus = null
    }

    function ensureStyles() {
        if (document.getElementById("feedback-styles")) { return }
        const style = document.createElement("style")
        style.id = "feedback-styles"
        style.textContent = `
            .feedback-context-menu {
                position: fixed;
                z-index: 10000;
                background: #fff;
                border: 1px solid #ccc;
                border-radius: 4px;
                box-shadow: 0 4px 16px rgba(0,0,0,0.2);
                padding: 4px 0;
                min-width: 160px;
            }
            .feedback-context-menu button {
                display: block;
                width: 100%;
                text-align: left;
                padding: 8px 14px;
                border: none;
                background: none;
                cursor: pointer;
                font-size: 14px;
                font-family: inherit;
                color: #222;
            }
            .feedback-context-menu button:hover {
                background: #f0f0f0;
            }
            .feedback-modal-overlay {
                position: fixed;
                inset: 0;
                background: rgba(0,0,0,0.45);
                z-index: 10001;
                display: flex;
                align-items: center;
                justify-content: center;
            }
            .feedback-modal {
                background: #fff;
                border-radius: 6px;
                padding: 20px;
                width: 100%;
                max-width: 420px;
                box-shadow: 0 4px 24px rgba(0,0,0,0.3);
                box-sizing: border-box;
                color: #222;
            }
            .feedback-modal h2 {
                margin: 0 0 12px;
                font-size: 16px;
            }
            .feedback-modal .feedback-highlight-excerpt {
                margin: 0 0 4px;
                padding: 6px 10px;
                background: #f5f5f5;
                border-left: 3px solid #2196f3;
                font-size: 13px;
                font-style: italic;
                color: #444;
            }
            .feedback-modal label {
                display: block;
                margin: 12px 0 4px;
                font-size: 13px;
                font-weight: 600;
            }
            .feedback-modal input[type="text"],
            .feedback-modal textarea {
                width: 100%;
                box-sizing: border-box;
                padding: 8px;
                font-size: 14px;
                border: 1px solid #ccc;
                border-radius: 4px;
                font-family: inherit;
            }
            .feedback-modal textarea {
                min-height: 100px;
                resize: vertical;
            }
            .feedback-modal-buttons {
                display: flex;
                justify-content: flex-end;
                gap: 8px;
                margin-top: 16px;
            }
            .feedback-modal-buttons button {
                padding: 6px 16px;
                border-radius: 4px;
                border: 1px solid #ccc;
                background: #f0f0f0;
                cursor: pointer;
                font-size: 14px;
                font-family: inherit;
            }
            .feedback-modal-buttons button.feedback-submit {
                background: #1565c0;
                border-color: #1565c0;
                color: #fff;
            }
            .feedback-modal-buttons button:disabled {
                opacity: 0.6;
                cursor: default;
            }
        `
        document.head.appendChild(style)
    }

    /**
     * Best-effort "Chapter N: Title" label for the current page, matching
     * staticSite.js's own tocChapters label/text convention (book.json's
     * chapters carry the same label/text fields) — falls back to the
     * document title when the current page isn't in book.json's chapter
     * list (shouldn't happen on a built chapter page, but keeps this from
     * ever throwing).
     */
    function currentChapterNumberAndTitle() {
        const chapters = window.globals?.bookInfo?.chapters
        if (!Array.isArray(chapters)) { return document.title }
        const currentFile = window.location.pathname.split("/").pop().replace(/\.html$/, "")
        const chapter = chapters.find((c) => String(c.href || "").replace(/\.html$/, "") === currentFile)
        if (!chapter) { return document.title }
        return chapter.label ? `${chapter.label}: ${chapter.text}` : chapter.text
    }

    /**
     * Escapes text before interpolating it into innerHTML (see openModal's
     * highlight excerpt) — everything else in that template is either
     * static markup or read back via .value/.textContent, never
     * interpolated raw, so this is the one spot that needs it.
     * @param {string} text - Raw text.
     */
    function escapeHtml(text) {
        return text.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" }[ch]))
    }

    function normalizedText(el) {
        return el.textContent.replace(/\s+/g, " ").trim()
    }

    /**
     * The chapter's feedback blocks, in document order — the same elements
     * tools/author/core/html.js's injectChapterAudio marks with
     * data-audio-id on audio books: every direct child of the post-body
     * except footnotes, with a top-level ul/ol split into its own li's.
     * Worked out here from the DOM so feedback doesn't depend on the
     * audio build step having run.
     */
    function feedbackBlocks() {
        const body = document.querySelector("div.post-body")
        if (!body) { return [] }
        const blocks = []
        for (const child of body.children) {
            if (child.classList.contains("footnotes") || child.tagName === "SCRIPT") { continue }
            if (child.tagName === "UL" || child.tagName === "OL") {
                blocks.push(...Array.from(child.children).filter((li) => li.tagName === "LI"))
                continue
            }
            blocks.push(child)
        }
        return blocks.filter((block) => normalizedText(block))
    }

    /**
     * The reader's current selection as { highlightedText, paragraphText },
     * or null when there's nothing usable highlighted inside the chapter
     * body. paragraphText is the text of the block the selection sits in —
     * or, for a selection spanning several blocks, each touched block's
     * text joined with " ¶ " so the reviewer's context is kept intact.
     * The right-click itself must land on one of those blocks, so
     * right-clicking elsewhere keeps the normal browser menu.
     * @param {Node} [clicked] - The right-clicked node; omitted when opened
     *   from the notes toolbar, which has no click inside the text.
     */
    function selectionContext(clicked) {
        const selection = window.getSelection()
        if (!selection || selection.isCollapsed || selection.rangeCount === 0) { return null }
        const highlightedText = selection.toString().replace(/\s+/g, " ").trim()
        if (!highlightedText) { return null }
        const range = selection.getRangeAt(0)
        const touched = feedbackBlocks().filter((block) => range.intersectsNode(block))
        if (touched.length === 0) { return null }
        if (clicked && !touched.some((block) => block.contains(clicked))) { return null }
        const paragraphText = touched.map(normalizedText).join(" ¶ ")
        return { highlightedText, paragraphText }
    }

    function openMenu(event, paragraphText, highlightedText) {
        closeMenu()
        ensureStyles()
        menu = document.createElement("div")
        menu.className = "feedback-context-menu"
        menu.style.left = `${event.clientX}px`
        menu.style.top = `${event.clientY}px`
        const button = document.createElement("button")
        button.type = "button"
        button.textContent = "Send feedback"
        button.addEventListener("click", () => {
            closeMenu()
            openModal(paragraphText, highlightedText)
        })
        menu.appendChild(button)
        document.body.appendChild(menu)
        // Deferred so this same right-click's own bubbling "click" (fired by
        // some browsers on contextmenu) doesn't immediately close the menu
        // it just opened.
        setTimeout(() => { document.addEventListener("click", closeMenu) }, 0)
    }

    function openModal(paragraphText, highlightedText) {
        ensureStyles()
        modalOverlay = document.createElement("div")
        modalOverlay.className = "feedback-modal-overlay"
        modalOverlay.addEventListener("click", (event) => {
            if (event.target === modalOverlay) { closeModal() }
        })

        modalReturnFocus = document.activeElement
        const modal = document.createElement("div")
        modal.className = "feedback-modal"
        modal.setAttribute("role", "dialog")
        modal.setAttribute("aria-modal", "true")
        modal.setAttribute("aria-labelledby", "feedback-modal-title")
        modal.innerHTML = `
            <h2 id="feedback-modal-title">Send feedback</h2>
            ${highlightedText ? `<p class="feedback-highlight-excerpt">You highlighted: “${escapeHtml(highlightedText)}”</p>` : ""}
            <label for="feedback-name">Your name (optional)</label>
            <input type="text" id="feedback-name" autocomplete="name" />
            <label for="feedback-text">Feedback</label>
            <textarea id="feedback-text" required></textarea>
            <div class="feedback-modal-buttons">
                <button type="button" class="feedback-cancel">Cancel</button>
                <button type="button" class="feedback-submit">Send</button>
            </div>
        `
        modalOverlay.appendChild(modal)
        document.body.appendChild(modalOverlay)

        modal.querySelector(".feedback-cancel").addEventListener("click", closeModal)
        const textEl = modal.querySelector("#feedback-text")
        const nameEl = modal.querySelector("#feedback-name")
        nameEl.value = localStorage.getItem(REVIEWER_NAME_KEY) || ""
        const submitButton = modal.querySelector(".feedback-submit")
        submitButton.addEventListener("click", () => {
            const feedbackText = textEl.value.trim()
            if (!feedbackText) {
                textEl.focus()
                return
            }
            const reviewer = nameEl.value.trim()
            localStorage.setItem(REVIEWER_NAME_KEY, reviewer)
            submitButton.disabled = true
            submitButton.textContent = "Sending…"
            submitFeedback({ reviewer, feedback: feedbackText, paragraphText, highlightedText })
                .then(() => {
                    closeModal()
                    if (typeof showToast === "function") { showToast("Feedback sent. Thank you!", "success") }
                })
                .catch((err) => {
                    console.warn("feedback: could not submit", err)
                    submitButton.disabled = false
                    submitButton.textContent = "Send"
                    if (typeof showToast === "function") { showToast("Could not send feedback. Please try again.", "error") }
                })
        })
        // Ctrl+Enter (Cmd+Enter on Mac) from either field sends, like most
        // chat/comment boxes; plain Enter still adds a newline in the textarea.
        modal.addEventListener("keydown", (event) => {
            // Keep Tab inside the window while it is open (it is modal).
            if (event.key === "Tab") {
                const focusable = [...modal.querySelectorAll("input, textarea, button")].filter((el) => !el.disabled)
                const first = focusable[0]
                const last = focusable[focusable.length - 1]
                if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus() }
                else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus() }
                return
            }
            if (event.key !== "Enter" || !(event.ctrlKey || event.metaKey)) { return }
            event.preventDefault()
            if (!submitButton.disabled) { submitButton.click() }
        })
        textEl.focus()
    }

    /**
     * POSTs one feedback entry to the fixed Google Form (see FORM_ACTION/
     * ENTRY above) as a no-cors request — Google Forms doesn't send CORS
     * headers for this origin, so the response is opaque either way; the
     * submission itself still goes through server-side, which is all a
     * fire-and-forget feedback form needs.
     * @param {{reviewer: string, feedback: string, paragraphText: string, highlightedText: string}} fields
     */
    function submitFeedback({ reviewer, feedback, paragraphText, highlightedText }) {
        const body = new URLSearchParams()
        body.set(ENTRY.reviewer, reviewer)
        body.set(ENTRY.bookSlug, window.globals?.bookInfo?.appSlug || (typeof currentBookSlug === "function" ? currentBookSlug() : "") || "")
        body.set(ENTRY.chapterNumberAndTitle, currentChapterNumberAndTitle())
        body.set(ENTRY.paragraphText, paragraphText)
        body.set(ENTRY.highlightedText, highlightedText)
        body.set(ENTRY.feedback, feedback)
        return fetch(FORM_ACTION, { method: "POST", mode: "no-cors", body })
    }

    // Feedback is anchored by the block's current text rather than any id,
    // since that's what a reviewer's feedback is actually about and it stays
    // meaningful even as the wording (and any content-hash id) shifts.
    //
    // The menu only intercepts the right-click when the reader has
    // highlighted a usable excerpt first (see selectionContext) — with
    // nothing highlighted, right-click falls through to the normal browser
    // context menu untouched, so feedback is always anchored to a specific
    // highlighted phrase rather than an entire paragraph.
    document.addEventListener("contextmenu", (event) => {
        if (readerToolsOff()) { return }
        const context = selectionContext(event.target)
        if (!context) { return }
        event.preventDefault()
        openMenu(event, context.paragraphText, context.highlightedText)
    })

    document.addEventListener("keydown", (event) => {
        if (event.key !== "Escape") { return }
        closeMenu()
        closeModal()
    })

    // The notes toolbar (annotations.js) shows on every selection and offers
    // a Feedback button that opens this modal for the current selection.
    // Returns false when nothing usable is highlighted.
    window.openSelectionFeedback = () => {
        const context = selectionContext()
        if (!context) { return false }
        closeMenu()
        openModal(context.paragraphText, context.highlightedText)
        return true
    }
})()
