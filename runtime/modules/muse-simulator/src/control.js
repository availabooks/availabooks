// Methods the Availabooks tutor uses to point, tap, and rewind the phone.
// They live here so lesson setups in engine.js stay a catalog of scenes.
import { MUSE_SIM_SETUPS, MuseSimulator, defineSetup } from "./engine.js"
import { resolveSetup } from "./setups.js"
import { normalizeScriptArgs } from "./script.js"

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * Escapes a value for a CSS attribute selector.
 * @param {string} value
 */
function cssAttr(value) {
    const text = String(value)
    if (typeof CSS !== "undefined" && CSS.escape) return CSS.escape(text)
    return text.replace(/["\\]/g, "\\$&")
}

/**
 * Resolves when the phone is waiting for the next move, or the setup is done.
 */
MuseSimulator.prototype.whenIdle = async function () {
    const start = Date.now()
    while (Date.now() - start < 20000) {
        const s = this._s
        if (s && !s.busy && !s.typing && (s.done || s.stepIdx >= 0)) return
        await sleep(this._instant ? 0 : 30)
    }
}

/**
 * Resolves when the step that was current has finished posting its reply.
 * @param {number} fromStep - lessonState().step from before the tap.
 */
MuseSimulator.prototype.settled = async function (fromStep) {
    const start = Date.now()
    while (Date.now() - start < 20000) {
        const s = this._s
        if (!s) return
        const idle = !s.busy && !s.typing
        if (idle && (s.done || s.stepIdx !== fromStep)) return
        if (idle && s.nudge && s.stepIdx === fromStep) return
        await sleep(this._instant ? 0 : 30)
    }
}

/**
 * Where the setup is, for the tutor and for tests.
 */
MuseSimulator.prototype.lessonState = function () {
    const s = this._s
    if (!s || !s.sc) {
        return { setup: this._setupId || "", ready: false, step: -1, done: false, view: "", instruction: "", checks: [] }
    }
    return {
        setup: this._setupId,
        ready: true,
        title: s.sc.title,
        step: s.stepIdx,
        done: !!s.done,
        view: s.view,
        instruction: this._instruction(this._cur()) || "",
        checks: s.sc.checklist.map((label, i) => ({ label, done: s.checks.has(i) })),
    }
}

/**
 * Builds a setup from a spec (see defineSetup in engine.js) and loads it.
 * Lets a host page or a lesson create any practice scenario, not only the built-in ones.
 * Calling it again with the same id replaces that setup and starts it over.
 * @param {string | object} id - Catalog id, or the spec itself when it carries `id`.
 * @param {object} [spec] - Leave out to load an existing setup by id or chapter name.
 */
MuseSimulator.prototype.loadSetup = async function (id, spec) {
    if (id && typeof id === "object") { spec = id; id = spec.id }
    // No spec: load a setup that already exists (built-in or defined earlier).
    const key = spec ? defineSetup(id, spec) : resolveSetup(id)
    // Load directly when the attribute already says `key`: setAttribute would be a no-op,
    // for example after a rewind changed the setup without touching the attribute.
    if (this.getAttribute("setup") === key || !this._booted) {
        if (this.getAttribute("setup") !== key) this.setAttribute("setup", key)
        if (this._booted) this._load(key)
    } else {
        this.setAttribute("setup", key)
    }
    await this.whenIdle()
    return key
}

/**
 * Installs the script Muse follows. A catalog id loads that scenario.
 * `beats` replaces the replies, so two lessons on one phone can behave differently.
 * @param {string | object | Array<object> | null} spec
 */
MuseSimulator.prototype.setScript = async function (spec) {
    const { id, beats } = normalizeScriptArgs(spec)
    if (id) {
        const resolved = resolveSetup(id)
        if (resolved !== this._setupId) {
            this.setAttribute("setup", resolved)
            await this.whenIdle()
        }
    }
    const s = this._s
    if (!s || !s.sc) return
    if (beats) {
        this._customScript = true
        this._beats = beats
    } else if (id) {
        this._customScript = false
        this._beats = s.sc.steps
    }
    s.stepIdx = 0
    s.done = false
    s.checks = new Set()
    s.nudge = null
    s.busy = false
    s.typing = false
    this._render()
}

/**
 * The button the current step is waiting for.
 */
MuseSimulator.prototype.nextControl = function () {
    const step = this._cur()
    const root = this.shadowRoot
    if (!step || !step.expect || !root) return null
    const exp = step.expect
    if (exp.kind === "chip") {
        const value = exp.value || (Array.isArray(exp.values) ? exp.values[0] : "")
        return root.querySelector(`.chip[data-value="${cssAttr(value)}"]`) || root.querySelector(".chip")
    }
    if (exp.kind === "tab") return root.querySelector(`[data-action="tab"][data-id="${cssAttr(exp.id)}"]`)
    if (exp.kind === "button") {
        return root.querySelector(`[data-action="button"][data-id="${cssAttr(exp.id)}"]`)
            || (step.target ? root.querySelector(`[data-target="${cssAttr(step.target)}"]`) : null)
    }
    if (exp.kind === "decision") {
        return root.querySelector(`[data-action="decision"][data-card="${cssAttr(exp.card)}"][data-want="${cssAttr(exp.want)}"]`)
    }
    if (exp.kind === "idea") {
        return root.querySelector(`[data-action="idea"][data-id="${cssAttr(exp.id)}"][data-want="${cssAttr(exp.want)}"]`)
    }
    if (exp.kind === "drawer") return root.querySelector(`[data-action="open-drawer"]`)
    if (exp.kind === "menu") return root.querySelector(`[data-action="open-menu"]`)
    if (exp.kind === "nav") return root.querySelector(`[data-action="drawer-nav"][data-id="${cssAttr(exp.id)}"]`)
    if (exp.kind === "setrow") return root.querySelector(`[data-action="setrow"][data-id="${cssAttr(exp.id)}"]`)
    if (exp.kind === "space") return root.querySelector(exp.id ? `[data-action="open-space"][data-id="${cssAttr(exp.id)}"]` : `[data-action="open-space"]`)
    if (exp.kind === "share" || exp.kind === "publish" || exp.kind === "delete") {
        const id = cssAttr(exp.id || "")
        const idq = id ? `[data-id="${id}"]` : ""
        const confirm = exp.kind === "publish" ? "publish-space" : exp.kind === "delete" ? "delete-space" : ""
        const opener = exp.kind === "delete" ? "delete-space-ask" : "share-space"
        return (confirm && root.querySelector(`[data-action="${confirm}"]${idq}`))
            || root.querySelector(`[data-action="${opener}"]${idq}`)
            || root.querySelector(`[data-action="open-space"]${idq}`)
    }
    if (exp.kind === "toggle") return root.querySelector(`[data-action="toggle"][data-id="${cssAttr(exp.id)}"]`)
    return null
}

/**
 * Finds a control by the tutor's `at`, `target`, `label`, `tab`, or `id`.
 * @param {string | { at?: string, target?: string, label?: string, tab?: string, chip?: string, id?: string } | null} spec
 */
MuseSimulator.prototype.control = function (spec) {
    if (spec && typeof spec === "object") {
        if (spec.at) return this.control(spec.at)
        if (spec.target) return this.control(spec.target)
        if (spec.label) return this.control(spec.label)
        if (spec.tab) return this.control("tab-" + spec.tab)
        if (spec.chip) return this.control(spec.chip)
        if (spec.id) return this.control(spec.id)
        return this.nextControl()
    }
    const root = this.shadowRoot
    if (!root) return null
    const at = spec == null || spec === "" ? "next" : String(spec)
    if (at === "next") return this.nextControl()
    const byTarget = root.querySelector(`[data-target="${cssAttr(at)}"]`)
    if (byTarget) return byTarget.closest("[data-action]") || byTarget
    const byId = root.querySelector(`[data-action][data-id="${cssAttr(at)}"]`)
    if (byId) return byId
    const byValue = root.querySelector(`[data-value="${cssAttr(at)}"]`)
    if (byValue) return byValue
    const want = at.toLowerCase()
    const buttons = [...root.querySelectorAll("button")]
    return buttons.find((el) => (el.textContent || "").trim().toLowerCase() === want)
        || buttons.find((el) => (el.textContent || "").trim().toLowerCase().includes(want))
        || null
}

/**
 * A plain copy of the phone, so the tutor can rewind and undo.
 */
MuseSimulator.prototype.capture = function () {
    const s = this._s || {}
    return JSON.parse(JSON.stringify({
        setupId: this._setupId,
        // The setup itself, so a rewind still works after a host redefines this id.
        sc: s.sc || null,
        explore: !!this._explore,
        customScript: !!this._customScript,
        beats: this._beats || (s.sc && s.sc.steps) || [],
        stepIdx: s.stepIdx,
        view: s.view,
        messages: s.messages || [],
        checks: s.checks ? [...s.checks] : [],
        activity: s.activity || [],
        resolved: s.resolved || {},
        ideaState: s.ideaState || {},
        guide: s.guide ?? null,
        sheet: s.sheet ?? null,
        shortened: !!s.shortened,
        done: !!s.done,
        nudge: s.nudge ?? null,
        goalsOpen: !!s.goalsOpen,
        drawer: !!s.drawer,
        menu: !!s.menu,
        connTab: s.connTab || "available",
        stubTitle: s.stubTitle || "",
        exploreChat: s.exploreChat || "main",
        agentName: s.agentName ?? null,
        improveModels: s.improveModels !== false,
        dataNote: s.dataNote || "",
        world: s.world || {},
        chatStore: s.chatStore ?? null,
        doneSeen: !!s.doneSeen,
    }))
}

/**
 * Puts a capture() result back on screen without replaying the intro.
 * @param {object} state
 */
MuseSimulator.prototype.applyCapture = function (state) {
    const data = JSON.parse(JSON.stringify(state))
    this._run = (this._run || 0) + 1
    this._botToken = (this._botToken || 0) + 1
    this._setupId = data.setupId
    this._explore = true
    this._customScript = !!data.customScript
    const sc = data.sc || MUSE_SIM_SETUPS[data.setupId]
    this._beats = data.beats || (sc && sc.steps) || []
    if (data.chatStore && data.exploreChat && data.chatStore[data.exploreChat]) {
        data.messages = data.chatStore[data.exploreChat]
    }
    // A browser card caught mid-playback would freeze on a middle page. Show where it ends.
    for (const list of [data.messages, ...Object.values(data.chatStore || {})]) {
        for (const m of list || []) {
            const card = m && m.card
            if (card && card.type === "browser" && Array.isArray(card.frames) && card.frames.length) card.frame = card.frames.length - 1
        }
    }
    this._s = {
        sc,
        stepIdx: data.stepIdx,
        view: data.view,
        messages: data.messages,
        checks: new Set(data.checks),
        activity: data.activity,
        resolved: data.resolved,
        ideaState: data.ideaState,
        guide: data.guide,
        sheet: data.sheet,
        shortened: data.shortened,
        typing: false,
        done: data.done,
        busy: false,
        nudge: data.nudge,
        goalsOpen: data.goalsOpen,
        drawer: data.drawer,
        menu: !!data.menu,
        connTab: data.connTab || "available",
        stubTitle: data.stubTitle,
        exploreChat: data.exploreChat,
        chatStore: data.chatStore,
        agentName: data.agentName,
        improveModels: data.improveModels !== false,
        dataNote: data.dataNote || "",
        world: data.world,
        doneSeen: data.doneSeen,
    }
    this._lastSig = ""
    this._render()
}

/**
 * Blocks student taps while the tutor is driving. Scripted clicks still land.
 * @param {boolean} locked
 */
MuseSimulator.prototype.setLocked = function (locked) {
    this.classList.toggle("is-tutor-locked", !!locked)
}
