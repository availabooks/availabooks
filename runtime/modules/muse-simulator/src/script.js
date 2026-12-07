// Turns a tutor `script` action into the beats the phone follows.
// A catalog id reuses a setup. A list of beats is the lesson's own script.

/**
 * A value safe to use as a chip id.
 * @param {string} text
 */
function slug(text) {
    const id = String(text || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")
    return id || "line"
}

/**
 * Agent messages from a string, a list of strings, or message objects.
 * @param {string | object | Array<string | object> | null | undefined} muse
 */
export function museLines(muse) {
    if (!muse) return []
    const list = Array.isArray(muse) ? muse : [muse]
    return list.map((item) => {
        if (typeof item === "string") return { from: "agent", text: item }
        if (item && item.from) return item
        if (item && (item.text || item.card)) {
            const line = { from: "agent" }
            if (item.text != null) line.text = item.text
            if (item.card) line.card = item.card
            return line
        }
        return { from: "agent", text: String(item) }
    })
}

/**
 * One beat, either a catalog step (it already has `expect`) or a lesson line.
 * @param {object} raw
 */
export function normalizeBeat(raw) {
    if (raw && raw.expect) return raw
    const beat = { say: museLines(raw && (raw.muse ?? raw.reply)) }
    if (!raw || typeof raw !== "object") return beat
    if (raw.user) {
        const text = String(raw.user)
        const value = slug(text)
        beat.expect = { kind: "chip", value }
        beat.userText = text
        beat.chips = [{ label: text, value }]
    } else if (raw.tab) {
        beat.expect = { kind: "tab", id: String(raw.tab) }
        beat.target = "tab-" + raw.tab
    } else if (raw.button) {
        beat.expect = { kind: "button", id: String(raw.button) }
        beat.target = raw.target ? String(raw.target) : String(raw.button)
    } else if (raw.allow) {
        beat.expect = { kind: "decision", card: String(raw.allow), want: "allow" }
    } else if (raw.deny) {
        beat.expect = { kind: "decision", card: String(raw.deny), want: "deny" }
    } else if (raw.idea && typeof raw.idea === "object") {
        beat.expect = { kind: "idea", id: String(raw.idea.id || ""), want: String(raw.idea.want || "accept") }
    } else if (raw.menu) {
        beat.expect = { kind: "menu" }
        beat.target = "menu-tab"
    } else if (raw.drawer) {
        beat.expect = { kind: "drawer" }
        beat.target = "menu"
    } else if (raw.nav) {
        beat.expect = { kind: "nav", id: String(raw.nav) }
        beat.target = String(raw.nav)
    } else if (raw.row) {
        beat.expect = { kind: "setrow", id: String(raw.row) }
        beat.target = String(raw.row)
    } else if (raw.share) {
        beat.expect = { kind: "share", id: String(raw.share) }
        beat.target = "share-" + raw.share
    } else if (raw.publish) {
        beat.expect = { kind: "publish", id: String(raw.publish) }
        beat.target = "btn-publish-space"
    } else if (raw.delete) {
        beat.expect = { kind: "delete", id: String(raw.delete) }
        beat.target = "btn-delete-space"
    } else if (raw.space) {
        beat.expect = { kind: "space", id: String(raw.space) }
        beat.target = "space-" + raw.space
    } else if (raw.toggle) {
        const spec = typeof raw.toggle === "object" ? raw.toggle : { id: raw.toggle }
        beat.expect = { kind: "toggle", id: String(spec.id || ""), want: String(spec.want || "off") }
        beat.target = String(spec.id || "toggle")
    }
    if (raw.goto) beat.goto = raw.goto
    if (raw.onWrong) beat.onWrong = museLines(raw.onWrong)
    if (raw.apply) beat.apply = raw.apply
    // Catalog fields a lesson or host setup may also give a beat.
    if (typeof raw.check === "number") beat.check = raw.check
    if (raw.log) beat.log = String(raw.log)
    if (raw.prompt) beat.prompt = museLines(raw.prompt)
    if (raw.guide) beat.guide = raw.guide
    if (raw.nudge) beat.nudge = String(raw.nudge)
    if (raw.target) beat.target = String(raw.target)
    if (raw.userText && beat.expect && beat.expect.kind === "chip") beat.userText = String(raw.userText)
    if (Array.isArray(raw.chips) && beat.expect && beat.expect.kind === "chip") beat.chips = raw.chips
    return beat
}

/**
 * What `script:` meant: a catalog id, a list of beats, or both.
 * @param {string | object | Array<object> | null | undefined} args
 */
export function normalizeScriptArgs(args) {
    if (typeof args === "string") return { id: args, beats: null }
    if (Array.isArray(args)) return { id: "", beats: args.map(normalizeBeat) }
    if (args && typeof args === "object") {
        const id = args.id || args.setup || ""
        const beats = Array.isArray(args.beats) ? args.beats.map(normalizeBeat) : null
        return { id, beats }
    }
    return { id: "", beats: null }
}
