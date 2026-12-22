// Finds `div.simulator` blocks from the chapter and puts a phone in each one.
import { defineSetup } from "./engine.js"
import { resolveSetup } from "./setups.js"
import { registerTutorAdapter } from "./tutor.js"

const STYLE_ID = "muse-simulator-host-styles"
let inlineCount = 0
const CSS = `
div.simulator { margin: 1.5rem 0; }
div.simulator > muse-simulator { margin-top: .75rem; }
`

/**
 * Reads an attribute pandoc may have written as data-*.
 * @param {Element} el
 * @param {string} name
 */
function attr(el, name) {
    return el.getAttribute(name) || el.getAttribute("data-" + name) || ""
}

/**
 * Puts a phone in one chapter block and drops the "appears here" fallback.
 * @param {Element} block
 */
export function mountBlock(block) {
    if (block.querySelector("muse-simulator")) return
    // A block can carry its own setup as JSON: <script type="application/json" class="muse-setup">.
    const inline = block.querySelector('script.muse-setup, script[type="application/json"][data-muse-setup]')
    const requested = attr(block, "setup")
    let setup = resolveSetup(requested)
    if (inline) {
        try {
            const spec = JSON.parse(inline.textContent || "{}")
            // Never store an inline setup under a chapter name or built-in id: those resolve
            // to the built-in lesson. Without its own id, it gets a unique one.
            setup = defineSetup(spec.id || "inline-" + (block.id || requested || "setup") + "-" + (++inlineCount), spec)
        } catch (err) {
            console.warn("muse-simulator: could not read the inline setup", err)
        }
        inline.remove()
    }
    // The anchor tutor lessons target comes from the chapter name, not the inline id.
    if (!block.id && (requested || setup)) block.id = "simulator-" + (requested || setup)
    for (const p of [...block.querySelectorAll(":scope > p")]) {
        if (/interactive simulator appears here/i.test(p.textContent || "")) p.remove()
        else block.before(p)
    }
    const el = document.createElement("muse-simulator")
    el.setAttribute("setup", setup)
    const guide = attr(block, "guide")
    const mode = attr(block, "mode")
    const theme = attr(block, "theme")
    if (guide) el.setAttribute("guide", guide)
    if (mode) el.setAttribute("mode", mode)
    if (theme) el.setAttribute("theme", theme)
    block.append(el)
}

/**
 * Mounts every simulator block in the document.
 * @param {Document} [doc]
 */
export function mountAll(doc = document) {
    if (!doc.getElementById(STYLE_ID) && doc.head) {
        const style = doc.createElement("style")
        style.id = STYLE_ID
        style.textContent = CSS
        doc.head.append(style)
    }
    doc.querySelectorAll("div.simulator").forEach(mountBlock)
}

/**
 * Mounts the phones on the page, then registers the tutor adapter. In that order:
 * when tutor.js has already loaded, registering mounts its waiting lessons at once,
 * and a lesson whose phone isn't there yet fails to attach and never plays.
 */
export function start() {
    mountAll(document)
    registerTutorAdapter()
}
