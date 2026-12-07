// Save status: shows a signed-in reader that their changes are on the way to
// their account (Google Drive through Teather, or their useMyCloud), and
// keeps them from leaving the page before those changes get there.
//
//   - Next to the account button: "Saving…" with a spinner while anything is
//     waiting, "Saved" for a moment after, "Not saved yet" when the account
//     can't be reached (click to try again).
//   - Clicking a link (or Next/Previous) while something is waiting sends it
//     at once. A quick save just lets the link go; a slow one opens a dialog
//     with a spinner that follows the link by itself when the save is done,
//     and a "Leave anyway" button. If the account can't be reached, or it
//     takes too long, the dialog says so and offers Leave or Stay.
//   - Closing the tab, typing an address or Back/Forward can only get the
//     browser's own "Leave site?" prompt, so that is what they get, and only
//     while something is waiting.
//
// Signed-out readers see none of this: their data never leaves the browser.
//
//     saveStatus.pending()          changes not yet in the account (settings, practice work, notes)
//     await saveStatus.whenSaved()  sends them now; true once all arrived
//     saveStatus.navigate(url)      goes to url, waiting for the save first (system.js's Next/Previous)
//
// Loaded by template.html after reader-store.js, synced-storage.js and notes-store.js.
(function () {
    "use strict"

    const QUIET_MS = 300                // a save finished within this needs no dialog
    const GIVE_UP_MS = 15000            // after this the dialog stops waiting and lets the reader choose
    const SAVED_MS = 3000               // how long "Saved" stays up

    let failed = false                  // the last account write couldn't reach the account
    let leaving = false                 // the reader chose to go; don't ask again
    let shown = "idle"                  // what the indicator shows
    let savedTimer = null
    let indicator = null
    let openDialog = null

    const syncedStorage = () => window.syncedStorage || null
    const readerStore = () => window.readerStore || null

    function signedIn() {
        const store = readerStore()
        return Boolean(store && store.user)
    }

    function pending() {
        if (!signedIn()) return 0
        const synced = syncedStorage()
        return (synced ? synced.pending() : 0) + (readerStore().writes || 0)
    }

    /** Where the reader's changes go, for messages. */
    function placeName() {
        const provider = readerStore() && readerStore().provider
        if (provider === "teather") return "your Google Drive"
        if (provider === "usemycloud") return "your useMyCloud"
        return "your account"
    }

    /** Sends everything waiting now. Resolves true once all of it reached the account. */
    async function whenSaved() {
        // nothing can be sent until a remembered sign-in is back
        const ready = readerStore() && readerStore().ready
        if (ready) await Promise.resolve(ready).catch(() => {})
        for (let round = 0; round < 3; round++) {
            const synced = syncedStorage()
            const sent = synced ? await synced.whenSaved() : true
            const store = readerStore()
            if (store && store.whenWritten) await store.whenWritten()
            if (!sent) return false
            if (pending() === 0) return true
        }
        return pending() === 0
    }

    /** An exercise with edits not saved yet saves them now, so they're counted. */
    function saveOpenWork() {
        try {
            if (typeof window.assessmentHasUnsavedWork === "function" && window.assessmentHasUnsavedWork()
                && typeof window.saveDraftBeforeLeaving === "function") {
                window.saveDraftBeforeLeaving()
            }
        } catch (error) {
            console.warn("save-status: couldn't save the open exercise", error)
        }
    }

    const wait = (ms) => new Promise((resolve) => setTimeout(() => resolve("waited"), ms))

    function go(url) {
        leaving = true
        // a download or a cancelled navigation leaves this page open: guard it again
        setTimeout(() => { leaving = false }, 3000)
        window.location.href = url
    }

    /**
     * Goes to url once the reader's changes are saved, with the dialog when
     * that takes a moment.
     * @param {string} url - Where to go.
     * @returns {Promise<void>}
     */
    async function navigate(url) {
        if (leaving) return go(url)
        saveOpenWork()
        if (pending() === 0) return go(url)

        const saving = whenSaved()
        const early = await Promise.race([saving, wait(QUIET_MS)])
        if (early === true) return go(url)

        const dialog = showDialog(url)
        dialog.waiting()
        const outcome = early === false ? false : await Promise.race([saving, wait(GIVE_UP_MS)])
        if (dialog.closed) return
        if (outcome === true) {
            dialog.close()
            go(url)
        } else {
            dialog.stuck(outcome === false)
        }
    }

    // ---- the dialog ----

    function element(tag, className, text) {
        const node = document.createElement(tag)
        if (className) node.className = className
        if (text) node.textContent = text
        return node
    }

    function showDialog(url) {
        if (openDialog) openDialog.close()
        const box = element("dialog", "save-dialog")
        box.setAttribute("aria-labelledby", "save-dialog-title")
        const title = element("h2", "save-dialog-title", "Saving your changes")
        title.id = "save-dialog-title"
        const message = element("p", "save-dialog-message")
        const spinner = element("span", "save-spinner")
        spinner.setAttribute("aria-hidden", "true")
        const buttons = element("div", "save-dialog-buttons")
        const stay = element("button", "save-dialog-stay", "Stay on this page")
        stay.type = "button"
        const leave = element("button", "save-dialog-leave", "Leave anyway")
        leave.type = "button"
        buttons.append(stay, leave)
        box.append(title, spinner, message, buttons)
        document.body.appendChild(box)

        const api = {
            closed: false,
            waiting() {
                stay.hidden = true
                spinner.hidden = false
                message.textContent = `Your changes are on their way to ${placeName()}. This page will move on as soon as they arrive.`
                leave.textContent = "Leave anyway (changes not saved there yet)"
            },
            stuck(unreachable) {
                spinner.hidden = true
                stay.hidden = false
                title.textContent = "Your changes haven't reached your account"
                const place = placeName()
                message.textContent = (unreachable ? `Couldn't reach ${place}.` : `${place[0].toUpperCase()}${place.slice(1)} is taking a long time to answer.`)
                    + " Your settings and practice work are kept in this browser and will be sent the next time you open an AvailaBooks page here."
                    + " A note still being saved may be lost if you leave now."
                leave.textContent = "Leave anyway"
                stay.focus()
            },
            close() {
                if (api.closed) return
                api.closed = true
                if (openDialog === api) openDialog = null
                try { if (box.open && box.close) box.close() } catch (error) { /* already closed */ }
                box.remove()
            },
        }
        stay.addEventListener("click", () => api.close())
        leave.addEventListener("click", () => {
            api.close()
            go(url)
        })
        // Esc closes a <dialog>: that is "stay"
        box.addEventListener("cancel", () => api.close())
        openDialog = api
        if (typeof box.showModal === "function") box.showModal()
        else box.setAttribute("open", "")
        leave.focus()
        return api
    }

    // ---- the indicator next to the account button ----

    function ensureIndicator() {
        if (indicator) return indicator
        const button = document.querySelector(".login-button")
        if (!button || !button.parentNode) return null
        indicator = element("button", "save-status")
        indicator.type = "button"
        indicator.hidden = true
        indicator.setAttribute("aria-live", "polite")
        indicator.addEventListener("click", () => {
            if (shown === "failed") void whenSaved()
        })
        button.parentNode.insertBefore(indicator, button)
        return indicator
    }

    function show(state) {
        const node = ensureIndicator()
        if (!node || state === shown) return
        shown = state
        clearTimeout(savedTimer)
        node.className = "save-status save-status-" + state
        node.hidden = state === "idle"
        node.disabled = state !== "failed"
        if (state === "saving") {
            node.replaceChildren(spinnerIcon(), element("span", "save-status-text", "Saving…"))
            node.title = `Saving your changes to ${placeName()}`
        } else if (state === "failed") {
            node.replaceChildren(icon("cloud_off"), element("span", "save-status-text", "Not saved yet"))
            node.title = `Couldn't reach ${placeName()}. Your changes are kept in this browser. Click to try again.`
        } else if (state === "saved") {
            node.replaceChildren(icon("cloud_done"), element("span", "save-status-text", "Saved"))
            node.title = `Your changes are saved to ${placeName()}`
            savedTimer = setTimeout(() => show("idle"), SAVED_MS)
        } else {
            node.replaceChildren()
            node.removeAttribute("title")
        }
    }

    function icon(name) {
        const node = element("span", "material-symbols-outlined", name)
        node.setAttribute("aria-hidden", "true")
        return node
    }

    function spinnerIcon() {
        const node = element("span", "save-spinner")
        node.setAttribute("aria-hidden", "true")
        return node
    }

    function render() {
        if (!signedIn()) return show("idle")
        if (pending() > 0) return show(failed ? "failed" : "saving")
        if (shown === "saving" || shown === "failed") return show("saved")
        if (shown !== "saved") show("idle")
    }

    // ---- links, Next/Previous and leaving the page ----

    function onClick(event) {
        if (event.defaultPrevented || event.button !== 0) return
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
        const link = event.target && event.target.closest ? event.target.closest("a[href]") : null
        if (!link) return
        if (link.target && link.target !== "_self") return
        if (link.hasAttribute("download")) return
        let url
        try {
            url = new URL(link.getAttribute("href"), window.location.href)
        } catch (error) {
            return
        }
        if (url.protocol !== "http:" && url.protocol !== "https:") return
        const here = new URL(window.location.href)
        if (url.hash && url.origin === here.origin && url.pathname === here.pathname && url.search === here.search) return
        if (leaving || !signedIn()) return
        saveOpenWork()
        if (pending() === 0) return
        event.preventDefault()
        void navigate(url.href)
    }

    function onBeforeUnload(event) {
        if (leaving || pending() === 0) return
        event.preventDefault()
        // Older browsers only show the prompt when returnValue is set.
        event.returnValue = ""
    }

    function start() {
        const synced = syncedStorage()
        if (synced && synced.onPending) {
            synced.onPending((status) => {
                failed = status.failed
                render()
            })
        }
        const store = readerStore()
        if (store) {
            if (store.onWrites) store.onWrites(render)
            store.onAuthChange(() => {
                failed = false
                render()
            })
        }
        document.addEventListener("click", onClick)
        window.addEventListener("beforeunload", onBeforeUnload)
        render()
    }

    window.saveStatus = Object.freeze({ pending, whenSaved, navigate })
    start()
})()
