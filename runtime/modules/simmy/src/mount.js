// Finds `div.simmy` blocks from the chapter and mounts <simmy-app> in each one.
// The Excel simulator itself loads from the Availabooks CDN; this file only hosts it.

const STYLE_ID = "simmy-host-styles"
const SCRIPT_ID = "simmy-cdn-script"
const DEFAULT_CDN = "https://cdn.availabooks.org/simmy/simmy.js"

const CSS = `
div.simmy { margin: 1.5rem 0; }
div.simmy > simmy-app { display: block; min-height: 640px; }
div.simmy .simmy-fallback { color: #555; font-style: italic; }
div.simmy .simmy-missed {
  margin-top: 0.75rem;
  padding: 0.75rem 1rem;
  border: 1px solid #c5c5c5;
  background: #f7f7f5;
}
div.simmy .simmy-missed[hidden] { display: none; }
div.simmy .simmy-missed h3 { margin: 0 0 0.5rem; font-size: 1rem; }
div.simmy .simmy-missed p { margin: 0 0 0.5rem; }
div.simmy .simmy-missed textarea {
  width: 100%;
  min-height: 10rem;
  font: inherit;
  box-sizing: border-box;
}
div.simmy .simmy-missed .simmy-missed-actions { margin-top: 0.5rem; display: flex; gap: 0.5rem; flex-wrap: wrap; }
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
 * Ensures host styles are on the page once.
 * @param {Document} doc
 */
function ensureStyles(doc) {
    if (doc.getElementById(STYLE_ID) || !doc.head) return
    const style = doc.createElement("style")
    style.id = STYLE_ID
    style.textContent = CSS
    doc.head.append(style)
}

/**
 * Loads the simmy CDN script once. Resolves when the custom element is defined.
 * @param {Document} doc
 * @param {string} cdn
 */
function loadSimmyScript(doc, cdn) {
    const existing = doc.getElementById(SCRIPT_ID)
    if (existing) {
        return customElements.whenDefined("simmy-app")
    }
    const script = doc.createElement("script")
    script.id = SCRIPT_ID
    script.type = "module"
    script.src = cdn
    doc.head.append(script)
    return customElements.whenDefined("simmy-app")
}

/**
 * Builds a paste-ready prompt for tasks the student missed.
 * @param {{ assignment?: { title?: string }, tasks: { id: string, text: string, name?: string }[] }} mod
 * @param {{ tasks: { taskId: string, earned: number, points: number, deductions: { message: string, points: number }[] }[], earned: number, points: number }} report
 */
export function buildMissedPrompt(mod, report) {
    const missed = report.tasks.filter((grade) => grade.deductions && grade.deductions.length > 0)
    if (!missed.length) return ""
    const lines = [
        "I was practicing Excel in a simulator and missed some tasks. Explain what went wrong and how to get each one right.",
        "",
        `Assignment: ${mod.assignment?.title || "Excel practice"}`,
        `Score: ${report.earned}/${report.points}`,
        "",
    ]
    for (const grade of missed) {
        const task = mod.tasks.find((item) => item.id === grade.taskId)
        lines.push(`## ${task?.name || grade.taskId} (${grade.earned}/${grade.points})`)
        if (task?.text) lines.push(`Task: ${task.text}`)
        lines.push("What the grader said I missed:")
        for (const deduction of grade.deductions) {
            lines.push(`- ${deduction.message} (−${deduction.points})`)
        }
        lines.push("")
    }
    return lines.join("\n").trim()
}

/**
 * Shows or hides the missed-task prompt panel under the simulator.
 * @param {Element} block
 * @param {string} prompt
 */
function showMissedPrompt(block, prompt) {
    let panel = block.querySelector(".simmy-missed")
    if (!panel) {
        panel = block.ownerDocument.createElement("div")
        panel.className = "simmy-missed"
        panel.innerHTML = [
            "<h3>Ask your AI why you missed these</h3>",
            "<p>Copy this prompt into ChatGPT, Claude, Gemini, or another assistant.</p>",
            "<textarea readonly></textarea>",
            '<div class="simmy-missed-actions"><button type="button" class="simmy-copy">Copy prompt</button></div>',
        ].join("")
        const button = panel.querySelector(".simmy-copy")
        button.addEventListener("click", async () => {
            const text = panel.querySelector("textarea").value
            try {
                await navigator.clipboard.writeText(text)
                button.textContent = "Copied"
                setTimeout(() => { button.textContent = "Copy prompt" }, 1500)
            } catch {
                panel.querySelector("textarea").select()
            }
        })
        block.append(panel)
    }
    const area = panel.querySelector("textarea")
    if (!prompt) {
        panel.hidden = true
        area.value = ""
        return
    }
    area.value = prompt
    panel.hidden = false
}

/**
 * Puts <simmy-app> in one chapter block and wires the missed-task prompt.
 * @param {Element} block
 */
export function mountBlock(block) {
    if (block.querySelector("simmy-app")) return
    const src = attr(block, "src")
    if (!src) {
        console.warn("simmy: block needs a src attribute pointing at a module YAML URL")
        return
    }
    for (const p of [...block.querySelectorAll(":scope > p")]) {
        if (/simmy assessment goes here|interactive excel simulator appears here/i.test(p.textContent || "")) {
            p.remove()
        } else {
            block.before(p)
        }
    }
    const app = block.ownerDocument.createElement("simmy-app")
    app.setAttribute("src", src)
    // Availabooks embeds always use the Windows Excel UI (MO exams are Windows-only).
    app.setAttribute("platform", "win")
    const mode = attr(block, "mode")
    const ribbon = attr(block, "ribbon")
    if (mode) app.setAttribute("mode", mode)
    if (ribbon) app.setAttribute("ribbon", ribbon)
    if (attr(block, "fit-screen") === "true") app.setAttribute("fit-screen", "")
    let module = null
    app.addEventListener("simmy:ready", (event) => {
        module = event.detail
    })
    app.addEventListener("simmy:graded", (event) => {
        if (!module) return
        showMissedPrompt(block, buildMissedPrompt(module, event.detail))
    })
    block.append(app)
}

/**
 * Mounts every simmy block in the document.
 * @param {Document} [doc]
 */
export async function mountAll(doc = document) {
    const blocks = [...doc.querySelectorAll("div.simmy")]
    if (!blocks.length) return
    ensureStyles(doc)
    const cdn = attr(blocks[0], "cdn") || DEFAULT_CDN
    try {
        await loadSimmyScript(doc, cdn)
    } catch (err) {
        console.warn("simmy: could not load the CDN script", err)
        for (const block of blocks) {
            if (!block.querySelector(".simmy-fallback")) {
                const note = doc.createElement("p")
                note.className = "simmy-fallback"
                note.textContent = "The Excel simulator could not load. Check your connection and refresh the page."
                block.append(note)
            }
        }
        return
    }
    for (const block of blocks) mountBlock(block)
}

/**
 * Mounts every simmy block on the page.
 */
export function start() {
    void mountAll(document)
}
