// Teaches a lesson by driving the phone: the cursor taps the real buttons,
// and rewind restores a snapshot. See authoring-chapters.md, "Muse simulator".
import "./control.js"
import { resolveSetup } from "./setups.js"

/**
 * The phone inside a chapter block, or the element itself.
 * @param {Element} el
 */
export function simulatorOf(el) {
    if (!el) return null
    if (el.tagName === "MUSE-SIMULATOR") return el
    return el.querySelector("muse-simulator")
}

/**
 * How much voice time is left, for the phone to fit its replies into.
 * @param {{ remainingMs?: function(): number }} ctx
 */
function budgetOf(ctx) {
    return typeof ctx.remainingMs === "function" ? () => ctx.remainingMs() : null
}

/**
 * Clicks a control and waits until that step has finished posting its reply.
 * @param {HTMLElement} element
 * @param {{ turbo: boolean, click: function }} ctx
 * @param {Element | null} node
 */
async function drive(element, ctx, node) {
    const was = element._instant
    element._instant = !!ctx.turbo
    const before = element.lessonState().step
    try {
        if (!node) {
            console.warn("availaTutor: muse-simulator has no control for this step.")
            return
        }
        if (typeof node.scrollIntoView === "function") node.scrollIntoView({ block: "nearest" })
        // The reply plays inside the rest of the voice line, not after it.
        // Set before the click: the reply starts posting during it.
        element._budget = budgetOf(ctx)
        await ctx.click(node)
        await element.settled(before)
    } finally {
        element._instant = was
        element._budget = null
    }
}

/**
 * Runs an action with the phone's scripted pauses skipped while scrubbing.
 * @param {HTMLElement} element
 * @param {{ turbo: boolean }} ctx
 * @param {function(): Promise<void>} run
 */
async function paced(element, ctx, run) {
    const was = element._instant
    element._instant = !!ctx.turbo
    try {
        await run()
    } finally {
        element._instant = was
    }
}

/**
 * The adapter availaTutor.registerAdapter expects.
 */
export function createAdapter() {
    return {
        /**
         * @param {Element} el
         */
        match(el) {
            return Boolean(el && el.classList && (el.classList.contains("simulator") || el.tagName === "MUSE-SIMULATOR"))
        },
        /**
         * @param {Element} el
         */
        async attach(el) {
            const element = simulatorOf(el)
            if (!element) throw new Error("muse-simulator: nothing to attach")
            await element.whenIdle()
            const actions = {
                /**
                 * Moves the cursor to a control without tapping it.
                 * `at` is "next", a data-target, a button label, or a tab id like "tab-feed".
                 * @param {object | string | null} args
                 * @param {{ turbo: boolean, moveTo: function }} ctx
                 */
                async point(args, ctx) {
                    await element.whenIdle()
                    const node = element.control(args)
                    if (!node || ctx.turbo) return
                    if (typeof node.scrollIntoView === "function") node.scrollIntoView({ block: "nearest" })
                    const box = node.getBoundingClientRect()
                    await ctx.moveTo({ x: box.left + box.width / 2, y: box.top + box.height / 2 })
                },
                /**
                 * Taps a control and waits for the scripted reply.
                 * @param {object | string | null} args
                 * @param {{ turbo: boolean, click: function }} ctx
                 */
                async tap(args, ctx) {
                    await element.whenIdle()
                    await drive(element, ctx, element.control(args))
                },
                /**
                 * Hands Muse the script for this lesson. A catalog id loads that scenario.
                 * A list of beats (`user`, `tab`, `button`, `allow`, `deny`, `idea`, `drawer`, `nav`, `row`, `toggle`) replaces
                 * what Muse says, so two lessons can behave differently on the same phone.
                 * @param {string | object | Array<object> | null} args
                 * @param {{ turbo: boolean }} ctx
                 */
                async script(args, ctx) {
                    await element.whenIdle()
                    await paced(element, ctx, async () => {
                        await element.setScript(args)
                        await element.whenIdle()
                    })
                },
                /**
                 * Performs the next line of the script: types it, or taps the real control.
                 * Nothing on the phone is highlighted. The cursor is the only pointer.
                 * @param {object | null} args
                 * @param {{ turbo: boolean, click: function }} ctx
                 */
                async do(args, ctx) {
                    await element.whenIdle()
                    const step = element._cur()
                    const state = element._s
                    if (state && state.chatStore && state.chatStore.main && state.messages !== state.chatStore.main) {
                        state.messages = state.chatStore.main
                        state.exploreChat = "main"
                    }
                    const kind = step && step.expect && step.expect.kind
                    if (kind === "chip" || kind === "say") {
                        if (state) {
                            state.view = "chat"
                            state.sheet = null
                            state.drawer = false
                            element._render()
                        }
                        const chips = (step && step.chips) || []
                        const value = step.expect.value || (Array.isArray(step.expect.values) ? step.expect.values[0] : "")
                        const chip = chips.find((item) => item.value === value) || chips[0]
                        const text = (step && step.userText) || (chip && chip.label) || ""
                        await actions.type({ text }, ctx)
                        return
                    }
                    if (kind === "nav" && state && !state.menu) {
                        state.menu = true
                        state.drawer = false
                        element._render()
                    }
                    // The Connected tab has no Connect buttons. Show the list the lesson is pointing at.
                    if (kind === "button" && state && state.connTab && state.connTab !== "available") {
                        state.connTab = "available"
                        element._render()
                    }
                    let node = element.nextControl()
                    const inPanel = Boolean(node && node.closest && node.closest(".drawer, .menusheet"))
                    if (state && (state.drawer || state.menu) && kind !== "drawer" && kind !== "menu" && !inPanel) {
                        state.drawer = false
                        state.menu = false
                        element._render()
                        node = element.nextControl()
                    }
                    // The avatar and composer only exist on Chat. Go back there to reach them.
                    if (!node && state && state.view !== "chat" && kind !== "tab") {
                        state.view = "chat"
                        state.menu = false
                        element._render()
                        node = element.nextControl()
                    }
                    await drive(element, ctx, node)
                },
                /**
                 * Types into the chat composer and presses Send.
                 * @param {{ text?: string } | string | null} args
                 * @param {{ turbo: boolean, sleep: function, moveTo: function, click: function }} ctx
                 */
                async type(args, ctx) {
                    const text = String((args && args.text) || (typeof args === "string" ? args : ""))
                    await element.whenIdle()
                    const input = element.shadowRoot && element.shadowRoot.querySelector("#composer-input")
                    if (!input) return
                    await paced(element, ctx, async () => {
                        if (!ctx.turbo) {
                            const box = input.getBoundingClientRect()
                            await ctx.moveTo({ x: box.left + Math.min(24, box.width / 2), y: box.top + box.height / 2 })
                            input.focus()
                            input.value = ""
                            for (const ch of text) {
                                input.value += ch
                                input.dispatchEvent(new Event("input", { bubbles: true }))
                                await ctx.sleep(36)
                            }
                        } else {
                            input.value = text
                        }
                        const before = element.lessonState().step
                        const send = element.shadowRoot.querySelector('[data-action="send"]')
                        element._budget = budgetOf(ctx)
                        try {
                            if (send) await ctx.click(send)
                            await element.settled(before)
                        } finally {
                            element._budget = null
                        }
                    })
                },
                /**
                 * Opens a bottom tab. `id` is chat, feed, ideas, goals, or library.
                 * @param {{ id?: string, tab?: string } | string | null} args
                 * @param {{ turbo: boolean, click: function }} ctx
                 */
                async tab(args, ctx) {
                    const id = typeof args === "string" ? args : (args && (args.id || args.tab)) || ""
                    await element.whenIdle()
                    await drive(element, ctx, element.control("tab-" + id))
                },
                /**
                 * Opens or closes the goal checklist above the phone.
                 * @param {object | null} args
                 * @param {{ click: function }} ctx
                 */
                async goals(args, ctx) {
                    const node = element.shadowRoot && element.shadowRoot.querySelector('[data-action="toggle-goals"]')
                    if (node) await ctx.click(node)
                },
                /**
                 * Loads another setup and waits until its first move is ready.
                 * `{ id, define: {...} }` builds a new setup from the lesson itself, then loads it.
                 * @param {{ id?: string, setup?: string } | string | null} args
                 * @param {{ turbo: boolean }} ctx
                 */
                async setup(args, ctx) {
                    const spec = args && typeof args === "object" ? (args.define || null) : null
                    await paced(element, ctx, async () => {
                        if (spec) {
                            await element.loadSetup(args.id || args.setup || spec.id, spec)
                            return
                        }
                        const id = resolveSetup(typeof args === "string" ? args : (args && (args.id || args.setup)) || "")
                        element.setAttribute("setup", id)
                        await element.whenIdle()
                    })
                },
                /**
                 * Starts the current setup over.
                 * @param {object | null} args
                 * @param {{ turbo: boolean }} ctx
                 */
                async reset(args, ctx) {
                    await paced(element, ctx, async () => {
                        element.reset()
                        await element.whenIdle()
                    })
                },
            }
            return {
                root: el,
                actions,
                /**
                 * @param {string} action
                 * @param {object | string | null} args
                 */
                nominalMs(action, args) {
                    if (action === "type") {
                        const text = String((args && args.text) || (typeof args === "string" ? args : ""))
                        return 700 + text.length * 40
                    }
                    if (action === "do" || action === "tap" || action === "tab") return 5200
                    if (action === "reset" || action === "setup" || action === "script") return 1200
                    return 900
                },
                snapshot() { return element.capture() },
                /**
                 * @param {object} state
                 */
                restore(state) { element.applyCapture(state) },
                /**
                 * @param {boolean} locked
                 */
                setLocked(locked) { element.setLocked(locked) },
                /**
                 * @param {function} callback
                 */
                onUserChange(callback) { element._onUserChange = callback },
            }
        },
    }
}

/**
 * Registers the adapter, or queues it when tutor.js has not loaded yet.
 */
export function registerTutorAdapter() {
    const adapter = createAdapter()
    const tutor = window.availaTutor
    if (tutor && typeof tutor.registerAdapter === "function") tutor.registerAdapter("muse-simulator", adapter)
    else (window.availaTutorQueue = window.availaTutorQueue || []).push(["muse-simulator", adapter])
}
