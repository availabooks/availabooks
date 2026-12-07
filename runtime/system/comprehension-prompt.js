// Comprehension prompt: a "Comprehension Prompt" button at the end of each
// chapter that copies a ready-to-paste prompt asking the reader's own AI
// assistant to quiz them on the chapter. The prompt carries the chapter's
// text (as Markdown, via the template's Turndown) so any assistant can
// quiz from it without seeing the page. Loaded only for books whose
// config.json sets "comprehensionPromptEnabled": true (see staticSite.js).
(function () {
    // Interactive or generated bits that aren't chapter content: code
    // editors, the learner-profile boxes, the audio manifest, and this
    // module's own card.
    const SKIP_SELECTOR = [
        "script", "style", "button", "input", "textarea", "select", "iframe", "audio", "video",
        ".monaco", ".learner-profile-start", ".learner-profile-end", ".comprehension-prompt",
    ].join(", ")

    const INSTRUCTIONS = [
        "Please help me check whether I understood it by quizzing me.",
        "",
        "How to quiz me:",
        "- Ask one question at a time, and wait for my answer before asking the next one.",
        "- Ask about 8 to 10 questions. Start with the main ideas, then move to questions that ask me to explain ideas in my own words or apply them to a new situation.",
        "- Avoid questions I could answer just by finding a phrase in the text.",
        "- Don't give me the answer before I try. After each answer, tell me what I got right, correct anything I got wrong or left out, and point me to the part of the chapter it comes from.",
        "- If I say I don't know, give me a hint first, and the answer only if I'm still stuck.",
        "- Base your questions only on the chapter text below, not on other material.",
        "- When we're done, summarize what I seem to understand well and what I should go back and reread.",
        "",
        "Start with the first question when you're ready.",
    ].join("\n")

    function chapterBody() {
        return document.querySelector("div.post-body")
    }

    function chapterTitle(body) {
        const heading = body.querySelector("h1[data-pagefind-meta='title']") || body.querySelector("h1")
        return heading ? heading.textContent.trim() : ""
    }

    function bookTitle() {
        return (typeof globals !== "undefined" && globals.bookInfo && globals.bookInfo.title) || document.title || ""
    }

    function chapterText(body) {
        const copy = body.cloneNode(true)
        copy.querySelectorAll(SKIP_SELECTOR).forEach((el) => el.remove())
        if (typeof TurndownService === "function") {
            return new TurndownService({ headingStyle: "atx", codeBlockStyle: "fenced" }).turndown(copy.innerHTML).trim()
        }
        return copy.innerText.trim()
    }

    function buildPrompt() {
        const body = chapterBody()
        const book = bookTitle()
        const chapter = chapterTitle(body)
        const source = [chapter && `"${chapter}"`, book && `from the book "${book}"`].filter(Boolean).join(" ")
        return [
            `I just read a chapter${source ? ` (${source})` : ""}.`,
            INSTRUCTIONS,
            "Here is the chapter:",
            "---",
            chapterText(body),
            "---",
        ].join("\n\n")
    }

    function notify(title, text) {
        if (typeof message === "function") {
            message({ title, text, buttons: [], seconds: 4 })
        }
    }

    function copyPrompt() {
        navigator.clipboard.writeText(buildPrompt())
            .then(() => notify("Copied", "Paste it into your AI assistant (ChatGPT, Claude, Gemini, Copilot…) to be quizzed on this chapter."))
            .catch((error) => {
                console.error("Comprehension prompt copy failed:", error)
                notify("Couldn't copy", "Your browser blocked access to the clipboard. Please try again.")
            })
    }

    function ensureStyles() {
        if (document.getElementById("comprehension-prompt-styles")) { return }
        const style = document.createElement("style")
        style.id = "comprehension-prompt-styles"
        style.textContent = `
            .comprehension-prompt {
                margin: 2.5em 0 1em;
                padding: 16px 18px;
                border: 1px solid var(--accent-soft, #dbeafe);
                border-left: 3px solid var(--accent-strong, #1d4ed8);
                border-radius: 6px;
            }
            .comprehension-prompt p {
                margin: 0 0 12px;
            }
            .comprehension-prompt button {
                display: inline-flex;
                align-items: center;
                gap: 6px;
                padding: 8px 14px;
                border: none;
                border-radius: 4px;
                background: var(--accent, #2563eb);
                color: #fff;
                font: inherit;
                font-size: 15px;
                cursor: pointer;
            }
            .comprehension-prompt button:hover {
                background: var(--accent-strong, #1d4ed8);
            }
            .comprehension-prompt .material-symbols-outlined {
                font-size: 18px;
            }
        `
        document.head.appendChild(style)
    }

    function init() {
        const body = chapterBody()
        if (!body || body.querySelector(".comprehension-prompt")) { return }
        ensureStyles()

        const card = document.createElement("div")
        card.className = "comprehension-prompt"

        const text = document.createElement("p")
        text.textContent = "Want to check your understanding? Copy this prompt and paste it into your own AI assistant. It will quiz you on this chapter, one question at a time."

        const button = document.createElement("button")
        button.type = "button"
        const icon = document.createElement("span")
        icon.className = "material-symbols-outlined"
        icon.setAttribute("aria-hidden", "true")
        icon.textContent = "content_copy"
        button.append(icon, "Comprehension Prompt")
        button.addEventListener("click", copyPrompt)

        card.append(text, button)
        body.appendChild(card)
    }

    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", init)
    } else {
        init()
    }
})()
