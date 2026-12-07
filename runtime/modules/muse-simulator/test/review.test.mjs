// Regression tests for problems a code review found in the rebuilt phone.
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { before, describe, it } from "node:test"
import { JSDOM } from "jsdom"

const dom = new JSDOM("<!doctype html><html><head></head><body></body></html>", {
    url: "https://muse.availabooks.org/1.html",
})
const { window } = dom
globalThis.window = window
globalThis.document = window.document
globalThis.HTMLElement = window.HTMLElement
globalThis.customElements = window.customElements
globalThis.Event = window.Event
globalThis.CustomEvent = window.CustomEvent
globalThis.MouseEvent = window.MouseEvent
globalThis.PointerEvent = window.PointerEvent
globalThis.CSS = window.CSS

const { createAdapter } = await import("../src/tutor.js")
const { normalizeBeat } = await import("../src/script.js")

/** A stand-in for the tutor's action context. Clicks are real. */
function ctx() {
    return { turbo: true, sleep: async () => {}, check() {}, async moveTo() {}, async press() {}, async click(node) { node.click() } }
}

/**
 * A phone that skips the scripted pauses.
 * @param {string} setup
 */
async function phone(setup) {
    const el = document.createElement("muse-simulator")
    el._instant = true
    el.setAttribute("setup", setup)
    document.body.append(el)
    await el.whenIdle()
    return el
}

/**
 * Types a line in the composer and presses Send.
 * @param {HTMLElement} el
 * @param {string} text
 */
async function send(el, text) {
    const before = el.lessonState().step
    el.shadowRoot.querySelector("#composer-input").value = text
    el.shadowRoot.querySelector('[data-action="send"]').click()
    await el.settled(before)
}

/**
 * Taps a control and waits for the lesson to settle.
 * @param {HTMLElement} el
 * @param {string} selector
 */
async function tap(el, selector) {
    const before = el.lessonState().step
    el.shadowRoot.querySelector(selector).click()
    await el.settled(before)
}

/**
 * Taps a control that should NOT move the lesson, then gives the phone time to react.
 * @param {HTMLElement} el
 * @param {string} selector
 */
async function tapAndWait(el, selector) {
    el.shadowRoot.querySelector(selector).click()
    await new Promise((resolve) => setTimeout(resolve, 150))
}

before(() => {
    document.body.innerHTML = ""
})

describe("review: notes on Data controls", () => {
    it("shows the note above the Data controls sheet, not under it", async () => {
        const el = await phone("ch1-data-controls")
        el._s.view = "data"
        el._render()
        el.shadowRoot.querySelector('[data-action="data-note"][data-id="import"]').click()
        const open = [...el.shadowRoot.querySelectorAll(".sheet.open")]
        assert.match(open[open.length - 1].textContent, /Nothing is imported/)
        el.remove()
    })
})

describe("review: the two top-left and bottom menu buttons", () => {
    it("Chats button does not complete the Data controls menu step", async () => {
        const el = await phone("ch1-data-controls")
        await tapAndWait(el, '[data-action="open-drawer"]')
        assert.equal(el.lessonState().step, 0)
        el.remove()
    })

    it("Menu tab completes the Data controls menu step", async () => {
        const el = await phone("ch1-data-controls")
        await tap(el, '[data-action="open-menu"]')
        assert.equal(el.lessonState().step, 1)
        el.remove()
    })

    it("Menu tab does not complete first run's sidebar step", async () => {
        const el = await phone("ch1-first-run")
        const inst = await createAdapter().attach(el)
        for (let i = 0; i < 3; i++) await inst.actions.do({}, ctx())
        assert.equal(el.lessonState().step, 3)
        await tapAndWait(el, '[data-action="open-menu"]')
        assert.equal(el.lessonState().step, 3)
        el.remove()
    })
})

describe("review: custom scripts reach the tabs through the menu", () => {
    it("a menu beat then a nav beat completes", async () => {
        const el = await phone("ch1-first-five-minutes")
        const inst = await createAdapter().attach(el)
        await inst.actions.script([{ menu: true }, { nav: "feed" }], ctx())
        await inst.actions.do({}, ctx())
        assert.equal(el.lessonState().step, 1)
        await inst.actions.do({}, ctx())
        assert.equal(el.lessonState().done, true)
        assert.equal(el.lessonState().view, "feed")
        el.remove()
    })

    it("a drawer beat still points at the side chats button", () => {
        assert.equal(normalizeBeat({ drawer: true }).target, "menu")
        assert.equal(normalizeBeat({ menu: true }).target, "menu-tab")
    })

    it("tapping Feed in the menu also satisfies a tab beat", async () => {
        const el = await phone("ch1-first-five-minutes")
        const inst = await createAdapter().attach(el)
        await inst.actions.script([{ tab: "feed" }], ctx())
        el.shadowRoot.querySelector('[data-action="open-menu"]').click()
        await tap(el, '.menusheet [data-id="feed"]')
        assert.equal(el.lessonState().done, true)
        el.remove()
    })
})

describe("review: typed answers", () => {
    it("a wrong typed answer does not start the chat bot", async () => {
        const el = await phone("ch3-scope-build")
        await send(el, "Build Pantry Planner")
        let started = false
        el._botChain = () => { started = true }
        await send(el, "Anyone who cooks")
        assert.match(el._s.messages.map((m) => m.text || "").join("\n"), /Vague audiences make vague apps/)
        assert.equal(started, false)
        el.remove()
    })

    it("hello and Hello! count for the hello step", async () => {
        for (const line of ["hello", "Hello", "hello!", "  HELLO!  "]) {
            const el = await phone("ch1-first-five-minutes")
            await send(el, line)
            assert.equal(el.lessonState().step, 1, `"${line}" should count`)
            el.remove()
        }
    })
})

describe("review: the tutor and the Connectors tab", () => {
    it("finds the Gmail button even when the reader left the Connected tab open", async () => {
        const el = await phone("ch2-connect-email")
        const inst = await createAdapter().attach(el)
        await inst.actions.do({}, ctx())
        assert.equal(el.lessonState().view, "connectors")
        el.shadowRoot.querySelector('[data-action="conn-tab"][data-id="connected"]').click()
        await inst.actions.do({}, ctx())
        assert.equal(el.lessonState().step, 2)
        el.remove()
    })
})

describe("review: scrolling", () => {
    it("keeps the scroll position when a toast shows and hides", async () => {
        const el = await phone("ch1-first-five-minutes")
        el.shadowRoot.querySelector('[data-action="tab"][data-id="feed"]').click()
        el.shadowRoot.querySelector("main.screen").scrollTop = 120
        el._toast("hello")
        assert.equal(el.shadowRoot.querySelector("main.screen").scrollTop, 120)
        el.remove()
    })

    it("starts at the top when the reader opens another tab", async () => {
        const el = await phone("ch1-first-five-minutes")
        el.shadowRoot.querySelector('[data-action="tab"][data-id="feed"]').click()
        el.shadowRoot.querySelector("main.screen").scrollTop = 120
        el.shadowRoot.querySelector('[data-action="tab"][data-id="ideas"]').click()
        assert.equal(el.shadowRoot.querySelector("main.screen").scrollTop, 0)
        el.remove()
    })
})

describe("review: light and dark", () => {
    it("can switch to dark from Settings, General", async () => {
        const el = await phone("ch1-first-five-minutes")
        el.shadowRoot.querySelector('[data-action="open-menu"]').click()
        el.shadowRoot.querySelector('[data-action="drawer-nav"][data-id="settings"]').click()
        el.shadowRoot.querySelector('[data-action="setrow"][data-id="general"]').click()
        assert.equal(el.lessonState().view, "general")
        el.shadowRoot.querySelector('[data-action="setrow"][data-id="appearance"]').click()
        assert.equal(el.getAttribute("theme"), "dark")
        assert.ok(el.shadowRoot.querySelector(".sim").classList.contains("dark"))
        el.remove()
    })
})

describe("review: leftovers", () => {
    it("has one side chats drawer and no unused handler", () => {
        const src = readFileSync(new URL("../src/engine.js", import.meta.url), "utf8")
        assert.equal(src.split("  _drawerHtml() {").length - 1, 1)
        assert.equal(src.includes("drawer-status"), false)
        assert.equal(src.includes("archived:"), false)
    })
})
