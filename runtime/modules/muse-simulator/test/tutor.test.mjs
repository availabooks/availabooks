import assert from "node:assert/strict"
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

const { createAdapter, registerTutorAdapter } = await import("../src/tutor.js")
const { mountAll } = await import("../src/mount.js")

/**
 * A stand-in for the tutor's action context. Clicks are real.
 * @param {boolean} [turbo]
 */
function ctx(turbo = true) {
    return {
        turbo,
        sleep: async () => {},
        check() {},
        async moveTo() {},
        async press() {},
        async click(node) { node.click() },
    }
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

before(() => {
    document.body.innerHTML = ""
})

describe("tutor control", () => {
    it("does the move the setup is waiting for", async () => {
        const el = await phone("ch1-first-five-minutes")
        assert.equal(el.lessonState().step, 0)
        assert.equal(el.shadowRoot.querySelector(".chip"), null)
        assert.equal(el.shadowRoot.querySelector(".pulse"), null)
        const inst = await createAdapter().attach(el)
        await inst.actions.do({}, ctx())
        assert.equal(el.lessonState().step, 1)
        assert.equal(el.lessonState().checks[0].done, true)
        assert.equal(el.lessonState().view, "chat")
        assert.match(el.shadowRoot.textContent, /Hello, Sam/)
        el.remove()
    })

    it("follows a script the lesson sets, including one the catalog does not have", async () => {
        const el = await phone("ch1-first-five-minutes")
        const inst = await createAdapter().attach(el)
        await inst.actions.script([
            { user: "Hello!", muse: "Hello from this lesson only." },
            { tab: "feed", muse: "This feed belongs to the other lesson." },
        ], ctx())
        await inst.actions.do({}, ctx())
        assert.match(el.shadowRoot.textContent, /Hello from this lesson only/)
        assert.equal(el.lessonState().step, 1)
        await inst.actions.script("connect-email", ctx())
        assert.equal(el.lessonState().setup, "ch2-connect-email")
        assert.equal(el.lessonState().step, 0)
        el.remove()
    })

    it("lets a reader open the sidebar without a prompt", async () => {
        const el = await phone("ch1-first-five-minutes")
        el.shadowRoot.querySelector('[data-action="open-drawer"]').click()
        assert.ok(el.shadowRoot.querySelector(".drawer"))
        el.remove()
    })

    it("rewinds to the snapshot from before the tap", async () => {
        const el = await phone("ch1-first-five-minutes")
        const inst = await createAdapter().attach(el)
        const start = inst.snapshot()
        await inst.actions.do({}, ctx())
        assert.equal(el.lessonState().step, 1)
        inst.restore(start)
        assert.equal(el.lessonState().step, 0)
        assert.equal(el.lessonState().checks[0].done, false)
        assert.equal(el.shadowRoot.querySelector(".chip"), null)
        el.remove()
    })

    it("denies the wrong checkout first, then allows the matching one", async () => {
        const el = await phone("ch2-shopping-approval")
        const inst = await createAdapter().attach(el)
        assert.match(el.shadowRoot.textContent, /Large/)
        await inst.actions.do({}, ctx())
        assert.equal(el.lessonState().checks[0].done, true)
        await inst.actions.do({}, ctx())
        assert.equal(el.lessonState().checks[1].done, true)
        assert.match(el.shadowRoot.textContent, /my mistake/)
        assert.match(el.shadowRoot.textContent, /Medium/)
        await inst.actions.do({}, ctx())
        const state = el.lessonState()
        assert.equal(state.checks[2].done, true)
        assert.equal(state.done, true)
        el.remove()
    })

    it("turns off sharing chats from Data controls", async () => {
        const el = await phone("ch1-data-controls")
        const inst = await createAdapter().attach(el)
        assert.match(el.shadowRoot.textContent, /Data controls/)
        await inst.actions.do({}, ctx())
        assert.ok(el.shadowRoot.querySelector(".menusheet"))
        await inst.actions.do({}, ctx())
        assert.equal(el.lessonState().view, "settings")
        await inst.actions.do({}, ctx())
        assert.equal(el.lessonState().view, "data")
        const toggle = el.shadowRoot.querySelector('[data-action="toggle"]')
        assert.equal(toggle.getAttribute("aria-checked"), "true")
        assert.match(el.shadowRoot.textContent, /Help improve our AI models/)
        await inst.actions.do({}, ctx())
        assert.equal(el.shadowRoot.querySelector('[data-action="toggle"]').getAttribute("aria-checked"), "false")
        assert.equal(el.lessonState().done, true)
        assert.match(el._s.messages.map((m) => m.text || "").join("\n"), /will not be used to develop and improve AI at Meta/)
        const shot = inst.snapshot()
        el.shadowRoot.querySelector('[data-action="toggle"]').click()
        assert.equal(el.shadowRoot.querySelector('[data-action="toggle"]').getAttribute("aria-checked"), "true")
        inst.restore(shot)
        assert.equal(el.shadowRoot.querySelector('[data-action="toggle"]').getAttribute("aria-checked"), "false")
        el.shadowRoot.querySelector('[data-action="data-note"][data-id="reset"]').click()
        assert.match(el.shadowRoot.textContent, /does not delete anything/)
        el.remove()
    })

    it("loads a chapter setup name", async () => {
        const el = await phone("ch1-first-five-minutes")
        const inst = await createAdapter().attach(el)
        await inst.actions.setup({ id: "connect-email" }, ctx())
        assert.equal(el.lessonState().setup, "ch2-connect-email")
        assert.equal(el.lessonState().title, "Connect Email")
        el.remove()
    })
})

describe("phone behavior", () => {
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
    const said = (el) => el._s.messages.filter((m) => m.from === "user").map((m) => m.text)

    it("has the six bottom buttons of the real app and a Menu sheet", async () => {
        const el = await phone("ch1-first-five-minutes")
        assert.equal(el.shadowRoot.querySelectorAll("nav.tabbar button").length, 6)
        el.shadowRoot.querySelector('[data-action="open-menu"]').click()
        assert.match(el.shadowRoot.querySelector(".menusheet").textContent, /Create a space/)
        assert.ok(el.shadowRoot.querySelector('[data-action="drawer-nav"][data-id="settings"]'))
        el.remove()
    })

    it("does not turn a stray letter into the scripted hello", async () => {
        const el = await phone("ch1-first-five-minutes")
        await send(el, "e")
        assert.equal(el.lessonState().step, 0)
        assert.deepEqual(said(el), ["e"])
        el.remove()
    })

    it("posts a typed wrong answer and shows the step's hint", async () => {
        const el = await phone("ch3-scope-build")
        await send(el, "Build Pantry Planner")
        await send(el, "Anyone who cooks")
        assert.equal(el.lessonState().step, 1)
        assert.equal(said(el).length, 2)
        assert.equal(said(el)[1], "Anyone who cooks")
        assert.match(el._s.messages.map((m) => m.text || "").join("\n"), /Vague audiences make vague apps/)
        el.remove()
    })

    it("does not leave a permission card with no buttons when the wrong choice is tapped", async () => {
        const el = await phone("ch2-connect-email")
        const inst = await createAdapter().attach(el)
        await inst.actions.do({}, ctx())
        await inst.actions.do({}, ctx())
        el.shadowRoot.querySelector('[data-action="decision"][data-want="deny"]').click()
        assert.ok(el.shadowRoot.querySelector('[data-action="decision"][data-want="allow"]'))
        assert.equal(el.lessonState().step, 2)
        await inst.actions.do({}, ctx())
        assert.equal(el.lessonState().done, true)
        el.remove()
    })

    it("keeps half-typed text when the phone redraws", async () => {
        const el = await phone("ch1-first-five-minutes")
        el.shadowRoot.querySelector("#composer-input").value = "half typed"
        el._render()
        assert.equal(el.shadowRoot.querySelector("#composer-input").value, "half typed")
        el.remove()
    })
})

describe("chapter blocks", () => {
    it("mounts a phone from the chapter's setup name and drops the fallback line", async () => {
        document.body.innerHTML = `
          <div class="simulator" data-setup="set-your-goal">
            <p><strong>Simulator: Set Your Goal.</strong> Create the course goal.</p>
            <p><em>The interactive simulator appears here.</em></p>
          </div>`
        mountAll(document)
        const block = document.querySelector(".simulator")
        const el = block.querySelector("muse-simulator")
        assert.equal(block.id, "simulator-set-your-goal")
        assert.equal(el.getAttribute("setup"), "ch1-set-your-goal")
        assert.equal(block.querySelectorAll("p").length, 0)
        assert.match(block.previousElementSibling.textContent, /Set Your Goal/)
        el._instant = true
        el.reset()
        await el.whenIdle()
        assert.equal(el.lessonState().ready, true)
    })

    it("queues the adapter until tutor.js loads", () => {
        delete window.availaTutor
        window.availaTutorQueue = undefined
        registerTutorAdapter()
        assert.equal(window.availaTutorQueue[0][0], "muse-simulator")
        assert.equal(typeof window.availaTutorQueue[0][1].match, "function")
    })
})

describe("host-defined setups", () => {
    it("builds a setup from a spec and plays it", async () => {
        const el = await phone("ch1-first-five-minutes")
        const spec = {
            title: "Custom trip",
            checklist: ["Say go", "Allow it"],
            intro: "Ready when you are.",
            steps: [
                { user: "Go", muse: ["Here is the card.", { card: { type: "approval", id: "c1", title: "Buy?", rows: [{ k: "Item", v: "Hat" }] } }] },
                { allow: "c1", muse: "Done." },
            ],
        }
        await el.loadSetup("custom-trip", spec)
        assert.equal(el.lessonState().title, "Custom trip")
        const inst = await createAdapter().attach(el)
        await inst.actions.do({}, ctx())
        await inst.actions.do({}, ctx())
        assert.equal(el.lessonState().done, true)
        assert.equal(el.lessonState().checks.every((c) => c.done), true)
        el.remove()
    })

    it("lets a lesson define a setup with the setup action", async () => {
        const el = await phone("ch1-first-five-minutes")
        const inst = await createAdapter().attach(el)
        await inst.actions.setup({ id: "lesson-made", define: { title: "Lesson made", checklist: ["Tap"], steps: [{ button: "x" }] } }, ctx())
        assert.equal(el.lessonState().setup, "lesson-made")
        el.remove()
    })

    it("keeps a step's own checklist row and activity log", async () => {
        const el = await phone("ch1-first-five-minutes")
        await el.loadSetup("own-rows", { title: "Rows", checklist: ["a", "b"], steps: [{ user: "Go", check: 1, log: "Started" }, { button: "x", check: 0 }] })
        const inst = await createAdapter().attach(el)
        await inst.actions.do({}, ctx())
        const state = el.lessonState()
        assert.equal(state.checks[1].done, true)
        assert.equal(state.checks[0].done, false)
        assert.match(JSON.stringify(el._s.activity), /Started/)
        el.remove()
    })

    it("does not change the host's spec", async () => {
        const { defineSetup } = await import("../src/engine.js")
        const spec = { title: "Shared", checklist: ["a"], steps: [{ expect: { kind: "button", id: "x" }, say: [] }] }
        defineSetup("shared-one", spec)
        assert.equal(spec.steps[0].check, undefined)
    })

    it("refuses a step with nothing to wait for, and refuses built-in ids", async () => {
        const { defineSetup } = await import("../src/engine.js")
        assert.throws(() => defineSetup("no-move", { steps: [{ muse: "Hello" }] }), /step 1 has no move/)
        assert.throws(() => defineSetup("ch2-shopping-approval", { steps: [{ button: "x" }] }), /built-in/)
        assert.throws(() => defineSetup("shopping-approval", { steps: [{ button: "x" }] }), /built-in/)
    })

    it("drops old instructions when a setup is redefined without them", async () => {
        const { defineSetup, MUSE_SIM_INSTRUCT } = await import("../src/engine.js")
        defineSetup("redo", { steps: [{ button: "x" }], instructions: ["Old line"] })
        assert.deepEqual(MUSE_SIM_INSTRUCT.redo, ["Old line"])
        defineSetup("redo", { steps: [{ button: "x" }] })
        assert.equal(MUSE_SIM_INSTRUCT.redo, undefined)
    })

    it("loads an existing setup by name when no spec is given", async () => {
        const el = await phone("ch1-first-five-minutes")
        await el.loadSetup("browser-shopping")
        assert.equal(el.lessonState().setup, "ch2-browser-shopping")
        el.remove()
    })

    it("reloads a redefined setup even when the attribute already names it", async () => {
        const el = await phone("ch1-first-five-minutes")
        const elsewhere = el.capture()
        await el.loadSetup("same-id", { title: "One", steps: [{ button: "x" }] })
        // A rewind to another setup leaves the attribute on "same-id".
        el.applyCapture(elsewhere)
        assert.equal(el.getAttribute("setup"), "same-id")
        await el.loadSetup("same-id", { title: "Two", steps: [{ button: "x" }] })
        assert.equal(el.lessonState().title, "Two")
        el.remove()
    })

    it("rewinds onto the setup that was captured, even after a redefine", async () => {
        const el = await phone("ch1-first-five-minutes")
        await el.loadSetup("rewind-me", { title: "Before", checklist: ["a"], steps: [{ button: "x" }] })
        const shot = el.capture()
        await el.loadSetup("rewind-me", { title: "After", checklist: ["a", "b", "c"], steps: [{ button: "y" }] })
        el.applyCapture(shot)
        assert.equal(el.lessonState().title, "Before")
        assert.equal(el.lessonState().checks.length, 1)
        el.remove()
    })

    it("stores an inline setup under its own id, not the chapter alias, and keeps the anchor", async () => {
        document.body.innerHTML = `<div class="simulator" setup="shopping-approval"><script type="application/json" class="muse-setup">{"title":"Mine","steps":[{"user":"hi"}]}</script></div>`
        mountAll(document)
        const block = document.querySelector("div.simulator")
        assert.equal(block.id, "simulator-shopping-approval")
        const el = block.querySelector("muse-simulator")
        el._instant = true
        await el.whenIdle()
        assert.equal(el.lessonState().title, "Mine")
        assert.notEqual(el.lessonState().setup, "ch2-shopping-approval")
        el.remove()
    })

    it("rejects a spec with no steps", async () => {
        const { defineSetup } = await import("../src/engine.js")
        assert.throws(() => defineSetup("bad", { title: "x" }), /steps/)
        assert.throws(() => defineSetup("", { steps: [] }), /id/)
    })

    it("mounts an inline JSON setup", async () => {
        document.body.innerHTML = `<div class="simulator" id="s-inline"><script type="application/json" class="muse-setup">{"id":"inline-one","title":"Inline","checklist":["a"],"steps":[{"user":"hi"}]}</script></div>`
        mountAll(document)
        const el = document.querySelector("#s-inline muse-simulator")
        el._instant = true
        await el.whenIdle()
        assert.equal(el.lessonState().title, "Inline")
        el.remove()
    })
})

describe("browser shopping", () => {
    it("plays Muse's browser pages, then waits for approval", async () => {
        const el = await phone("ch2-browser-shopping")
        const inst = await createAdapter().attach(el)
        await inst.actions.do({}, ctx())
        const text = el.shadowRoot.textContent
        assert.match(text, /shopwell\.example\/cart/)
        assert.match(text, /Everyday Backpack/)
        assert.equal(el.shadowRoot.querySelectorAll(".bwin").length, 1)
        assert.doesNotMatch(text, /Place order/)
        await inst.actions.do({}, ctx())
        await inst.actions.do({}, ctx())
        assert.equal(el.lessonState().done, true)
        el.remove()
    })

    it("shows the last browser page after a rewind caught mid-playback", async () => {
        const el = await phone("ch2-browser-shopping")
        const inst = await createAdapter().attach(el)
        await inst.actions.do({}, ctx())
        const shot = el.capture()
        const card = shot.messages.find((m) => m.card && m.card.frames).card
        card.frame = 1
        el.applyCapture(shot)
        assert.match(el.shadowRoot.textContent, /shopwell\.example\/cart/)
        el.remove()
    })
})

describe("shopping with approval", () => {
    it("answers a Deny on the matching card instead of stalling", async () => {
        const el = await phone("ch2-shopping-approval")
        const inst = await createAdapter().attach(el)
        await inst.actions.do({}, ctx())
        await inst.actions.do({}, ctx())
        const before = el._s.messages.length
        await inst.actions.tap({ label: "Deny" }, ctx())
        assert.ok(el._s.messages.length > before)
        assert.match(el._s.messages.at(-1).text, /safe to Allow/)
        assert.equal(el.lessonState().step, 2)
        el.remove()
    })
})

describe("replies fit the voice line", () => {
    it("squeezes or stretches reply pauses to end with the voice", async () => {
        const el = await phone("ch1-first-five-minutes")
        const items = [{ from: "agent", text: "Hello there, welcome." }, { from: "agent", text: "A second line." }]
        el._budget = () => Infinity
        assert.equal(el._fitScale(items), 1)
        el._budget = () => 2000
        const tight = el._fitScale(items)
        assert.ok(tight < 1 && tight >= 0.1)
        el._budget = () => 12000
        const loose = el._fitScale(items)
        assert.ok(loose > 1 && loose <= 2.5)
        el._budget = () => 600000
        assert.equal(el._fitScale(items), 2.5)
        el._budget = () => 0
        assert.equal(el._fitScale(items), 0.1)
    })

    it("doesn't hold the lesson for the last message's read pause, or the pause after a reply", async () => {
        const el = await phone("ch1-first-five-minutes")
        const items = [{ from: "agent", text: "Hello there, welcome." }]
        const paced = []
        el._pace = async (ms) => { paced.push(Math.round(ms)) }
        el._budget = () => Infinity
        await el._postAll(items, el._run)
        // Untimed: the opening beat, typing, then reading.
        assert.equal(paced.length, 3)
        paced.length = 0
        el._budget = () => 5000
        await el._postAll(items, el._run)
        // Timed to a voice line: the next line is the reading time.
        assert.equal(paced.length, 2)
    })

    it("hands actions the voice time left", async () => {
        const el = await phone("ch1-first-five-minutes")
        const adapter = await createAdapter().attach(el)
        let seen
        const c = { ...ctx(true), remainingMs: () => 1234 }
        const orig = el.settled.bind(el)
        el.settled = async (b) => { seen = el._budget && el._budget(); return orig(b) }
        await adapter.actions.tab("feed", c)
        assert.equal(seen, 1234)
        assert.equal(el._budget, null)
    })
})

describe("spaces", () => {
    const html = "<!doctype html><title>Trip</title><h1>Family trip</h1>"
    const setup = (item) => ({
        title: "Space", checklist: ["Open it"], intro: "Hi",
        world: { library: [item] },
        steps: [{ tab: "library" }, { space: "trip", muse: "That is your space." }],
    })

    it("opens a library space as a sandboxed iframe and advances the script", async () => {
        const el = await phone("ch1-first-run")
        await el.loadSetup("space-inline", setup({ id: "trip", icon: "🧩", title: "Family trip", meta: "v1", html }))
        const inst = await createAdapter().attach(el)
        await inst.actions.do({}, ctx())
        const card = el.shadowRoot.querySelector('.spacecard[data-action="open-space"]')
        assert.ok(card)
        await inst.actions.do({}, ctx())
        const frame = el.shadowRoot.querySelector("iframe.spaceframe")
        assert.ok(frame)
        assert.equal(frame.getAttribute("srcdoc"), html)
        assert.equal(frame.getAttribute("sandbox"), "allow-scripts allow-forms")
        assert.equal(el.lessonState().done, true)
        el.shadowRoot.querySelector('[aria-label="Back to Library"]').click()
        assert.equal(el.shadowRoot.querySelector("iframe"), null)
        assert.equal(el.lessonState().view, "library")
        el.remove()
    })

    it("hosts a space by link, and refuses a link that is not http(s)", async () => {
        const el = await phone("ch1-first-run")
        await el.loadSetup("space-link", setup({ id: "trip", icon: "🧩", title: "Trip", src: "https://spaces.example/trip/" }))
        const inst = await createAdapter().attach(el)
        await inst.actions.do({}, ctx())
        await inst.actions.do({}, ctx())
        const frame = el.shadowRoot.querySelector("iframe.spaceframe")
        assert.equal(frame.getAttribute("src"), "https://spaces.example/trip/")
        assert.match(frame.getAttribute("sandbox"), /allow-same-origin/)
        el.remove()

        const bad = await phone("ch1-first-run")
        await bad.loadSetup("space-bad", setup({ id: "trip", icon: "🧩", title: "Trip", src: "javascript:alert(1)" }))
        const inst2 = await createAdapter().attach(bad)
        await inst2.actions.do({}, ctx())
        assert.equal(bad.shadowRoot.querySelector('.spacecard[data-action="open-space"]'), null)
        bad.remove()
    })

    it("keeps a plain listing a listing", async () => {
        const el = await phone("ch1-first-run")
        await el.loadSetup("space-plain", setup({ id: "trip", icon: "🧩", title: "Trip", meta: "v1" }))
        const inst = await createAdapter().attach(el)
        await inst.actions.do({}, ctx())
        assert.equal(el.shadowRoot.querySelector('.spacecard[data-action="open-space"]'), null)
        el.remove()
    })
})

describe("creating a space", () => {
    it("opens Chat with the request started, from the + button and the menu row", async () => {
        const el = await phone("ch1-first-run")
        await el.loadSetup("space-new", { title: "New", checklist: [], intro: "Hi", steps: [{ tab: "goals" }] })
        const root = el.shadowRoot
        root.querySelector('[data-action="tab"][data-id="library"]').click()
        root.querySelector('[data-action="new-space"]').click()
        assert.equal(el.lessonState().view, "chat")
        assert.equal(root.querySelector("#composer-input").value, "I want to create a space about ")

        root.querySelector('[data-action="tab"][data-id="library"]').click()
        root.querySelector('[data-action="open-menu"]').click()
        root.querySelector('[data-action="setrow"][data-id="space-create"]').click()
        assert.equal(el.lessonState().view, "chat")
        assert.equal(root.querySelector("#composer-input").value, "I want to create a space about ")
        el.remove()
    })
})

describe("space model", () => {
    const page = "<!doctype html><title>P</title><p>hi</p>"
    const base = (steps, world) => ({ title: "S", checklist: [], intro: "Hi", world, steps })
    const lib = (extra) => ({ library: [{ id: "a", icon: "🧩", title: "A", html: page, ...extra }] })
    const root = (el) => el.shadowRoot

    it("shows a chat card that opens the space, and badges the kind", async () => {
        const el = await phone("ch1-first-run")
        await el.loadSetup("sp-card", base([{ user: "Go", muse: [{ card: { type: "space", id: "a", title: "A" } }] }, { space: "a" }], lib({ kind: "stores" })))
        const inst = await createAdapter().attach(el)
        await inst.actions.do({}, ctx())
        assert.match(root(el).textContent, /Stores information/)
        await inst.actions.do({}, ctx())
        assert.ok(root(el).querySelector("iframe.spaceframe"))
        assert.equal(el.lessonState().done, true)
        el.remove()
    })

    it("lists sidebar spaces in the menu and leaves out a Library-only one", async () => {
        const el = await phone("ch1-first-run")
        await el.loadSetup("sp-menu", base([{ tab: "goals" }], { library: [
            { id: "a", icon: "🧩", title: "InSidebar", html: page },
            { id: "b", icon: "📦", title: "LibraryOnly", html: page, sidebar: false }] }))
        root(el).querySelector('[data-action="open-menu"]').click()
        const menu = root(el).querySelector(".menusheet").textContent
        assert.match(menu, /InSidebar/)
        assert.doesNotMatch(menu, /LibraryOnly/)
        el.remove()
    })

    it("edits a space in place, bumps its version, and does not add a copy", async () => {
        const el = await phone("ch1-first-run")
        await el.loadSetup("sp-edit", base([{ user: "Fix it", apply: { updateSpace: { id: "a", html: page + "<p>v2</p>" } } }], lib()))
        const inst = await createAdapter().attach(el)
        await inst.actions.do({}, ctx())
        root(el).querySelector('[data-action="tab"][data-id="library"]').click()
        assert.equal(root(el).querySelectorAll(".spacecard").length, 1)
        assert.match(root(el).textContent, /Version 2/)
        el.remove()
    })

    it("answers a storing space and refuses a page", async () => {
        for (const [kind, ok] of [["stores", true], ["page", false]]) {
            const el = await phone("ch1-first-run")
            await el.loadSetup("sp-bridge-" + kind, base([{ tab: "library" }], lib({ kind })))
            root(el).querySelector('[data-action="tab"][data-id="library"]').click()
            root(el).querySelector('[data-action="open-space"]').click()
            const frame = root(el).querySelector("iframe.spaceframe")
            const got = []
            const source = { postMessage: (m) => got.push(m) }
            Object.defineProperty(frame, "contentWindow", { value: source })
            el._spaceMessage({ source, data: { muse: "space", id: 1, op: "set", key: "k", value: [1, 2] } })
            el._spaceMessage({ source, data: { muse: "space", id: 2, op: "get", key: "k" } })
            el._spaceMessage({ source: {}, data: { muse: "space", id: 3, op: "get", key: "k" } })
            assert.equal(got.length, 2)
            if (ok) assert.deepEqual(got[1].value, [1, 2])
            else assert.match(got[0].error, /page/)
            if (ok) assert.match(frame.getAttribute("srcdoc"), /window\.muse=/)
            el.remove()
        }
    })

    it("publishes a page only on approval, flags stale links, and refuses a storing space", async () => {
        const el = await phone("ch1-first-run")
        await el.loadSetup("sp-pub", base([{ tab: "goals" }], { library: [
            { id: "a", icon: "🧩", title: "A", html: page },
            { id: "b", icon: "🗂️", title: "B", html: page, kind: "stores" }] }))
        const r = root(el)
        r.querySelector('[data-action="tab"][data-id="library"]').click()
        r.querySelector('[data-action="open-space"][data-id="a"]').click()
        r.querySelector('[data-action="share-space"]').click()
        assert.ok(r.querySelector('[data-action="publish-space"]'))
        r.querySelector('[data-action="publish-space"]').click()
        assert.match(r.textContent, /muse\.example\/p\/a/)
        el._updateSpace({ id: "a", html: page + "x" })
        el._render()
        assert.match(r.textContent, /out of date/)
        r.querySelector('[data-action="close-sheet"]').click()
        r.querySelector('[data-action="close-view"]').click()
        r.querySelector('[data-action="open-space"][data-id="b"]').click()
        r.querySelector('[data-action="share-space"]').click()
        assert.equal(r.querySelector('[data-action="publish-space"]'), null)
        assert.match(r.textContent, /cannot get a public link/)
        r.querySelector('[data-action="share-connection"]').click()
        assert.match(r.textContent, /Shared with a connection/)
        el.remove()
    })

    it("deletes only after the confirmation, and then the space is gone", async () => {
        const el = await phone("ch1-first-run")
        await el.loadSetup("sp-del", base([{ tab: "goals" }], lib()))
        const r = root(el)
        r.querySelector('[data-action="tab"][data-id="library"]').click()
        r.querySelector('[data-action="open-space"]').click()
        r.querySelector('[data-action="delete-space-ask"]').click()
        assert.match(r.textContent, /permanent/)
        assert.ok(r.querySelector('[data-action="open-space"]') === null || el._spaceById("a"))
        r.querySelector('[data-action="delete-space"]').click()
        assert.equal(el._spaceById("a"), null)
        assert.equal(el.lessonState().view, "library")
        el.remove()
    })

    it("lets the tutor do share, publish and delete beats", async () => {
        const el = await phone("ch1-first-run")
        await el.loadSetup("sp-beats", base([{ tab: "library" }, { space: "a" }, { share: "a" }, { publish: "a" }, { delete: "a" }], lib()))
        const inst = await createAdapter().attach(el)
        for (let i = 0; i < 6; i++) await inst.actions.do({}, ctx())
        assert.equal(el.lessonState().done, true)
        assert.equal(el._spaceById("a"), null)
        el.remove()
    })
})
