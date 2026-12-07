// RECAP (Reflect, Explain, Check, Apply, Progress): a short spoken check of
// what the reader learned from a chapter. The reader's own AI assistant
// (ChatGPT, Claude, Gemini, Meta AI…) runs it, the way interview.js runs
// interview practice, so it costs the platform nothing and works for every
// reader, signed in or not:
//
// 1. Copy the prompt (it holds the chapter's text) or open an assistant.
// 2. Paste it into a new chat, switch to voice mode, say "Begin recap".
// 3. The assistant walks through the five steps by voice, then the reader
//    says "End recap", leaves voice mode and types "Feedback".
// 4. The reader pastes the results card back here; it is kept through
//    syncedStorage, so it follows a signed-in reader between devices.
//
// "Open on your phone" (after the Open buttons in step 1) shows a QR code for this chapter page with
// ?recap=<block id>. On the phone the page opens straight into this block
// (phone mode), so the reader can run it in the Meta AI app or another
// assistant with a good voice mode, and paste the card back there.
//
// Chapter markdown (the chapter's front matter has `_$_import: recap`):
//
//     ::: {.recap #ch3-recap questions="6"}
//     ::: focus
//     What the check should give most attention to. Sent to the AI only.
//     :::
//     :::
//
// `.knowledge-check` is the block's older name and still works.
//
// scope="section" on the block sends only its `##` section (from the nearest
// h1/h2 above the block down to the block), and scope="subsection" only its
// `###` subsection. Without it the prompt holds the whole chapter.
//
// The prompt and results-card functions at the top have no DOM code, so
// Node tools can require this file to use and test them.
(function () {
    "use strict"

    // ---- prompt and results card (no DOM) ----

    const CARD_START = "=== AVAILABOOKS RECAP v1 ==="
    const CARD_END = "=== END ==="
    const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"
    // two-word phrases survive speech recognition better than one word
    const START_COMMAND = "Begin recap"
    const END_COMMAND = "End recap"
    // typed after leaving voice mode, so the card isn't read aloud
    const FEEDBACK_COMMAND = "Feedback"
    // a short form of FEEDBACK_COMMAND, quicker to type on a phone
    const FEEDBACK_SHORT = "FB"
    const DEFAULT_QUESTIONS = 6
    const MAX_QUESTIONS = 12
    // longer chapters are cut, so the prompt stays within what assistants accept
    const MAX_CHAPTER_CHARS = 60000

    // the scored steps, in RECAP order; "check" is a count of right answers
    const STAGES = [
        { key: "reflect", name: "Reflect", ask: "what I recalled on my own about the chapter's main ideas" },
        { key: "explain", name: "Explain", ask: "how clearly and correctly I explained the key idea in my own words" },
        { key: "check", name: "Check", ask: "how many of the check questions I answered correctly (half credit is fine)" },
        { key: "apply", name: "Apply", ask: "how well I used an idea from the chapter in the new situation" },
    ]

    // the card's list fields, in the order the prompt asks for them and the block shows them
    const NOTE_FIELDS = [
        { key: "strengths", label: "strength", heading: "What you know well", ask: "something I clearly understand, with a short quote of my words" },
        { key: "review", label: "review", heading: "To review", ask: "an idea or part of the chapter to reread, and why" },
        { key: "next", label: "next", heading: "Be ready for", ask: "a question I should be able to answer next time" },
    ]

    /**
     * A session code like "K7Q2-M9XA": no 0/O or 1/I/L, so it survives being
     * read aloud or retyped.
     * @param {(bytes: Uint8Array) => Uint8Array} [fill] - Random source.
     */
    function newSessionCode(fill = (bytes) => crypto.getRandomValues(bytes)) {
        const bytes = fill(new Uint8Array(8))
        const chars = Array.from(bytes, (byte) => CODE_ALPHABET[byte % CODE_ALPHABET.length])
        return chars.slice(0, 4).join("") + "-" + chars.slice(4).join("")
    }

    /** "k7q2 m9xa" and "K7Q2-M9XA" compare equal. */
    function sameSession(a, b) {
        const clean = (code) => String(code || "").toUpperCase().replace(/[^A-Z0-9]/g, "")
        return Boolean(clean(a)) && clean(a) === clean(b)
    }

    /** The block's question count, 1 to MAX_QUESTIONS. */
    function clampQuestions(value) {
        const number = Math.floor(Number(value))
        if (!Number.isFinite(number) || number < 1) return DEFAULT_QUESTIONS
        return Math.min(number, MAX_QUESTIONS)
    }

    /**
     * The heading level a block's scope stops at: 2 for "section" (`##`), 3
     * for "subsection" (`###`), 0 for the whole chapter.
     * @param {string|null|undefined} scope - The block's scope attribute.
     */
    function scopeLevel(scope) {
        if (scope === "section") return 2
        if (scope === "subsection") return 3
        return 0
    }

    /**
     * The link a phone opens to run one RECAP block: the chapter page with
     * ?recap=<id>, without the hash (phone mode scrolls to nothing).
     * @param {string} pageUrl - The chapter's published URL.
     * @param {string} id - The block's id.
     */
    function recapPhoneUrl(pageUrl, id) {
        const url = new URL(pageUrl)
        url.hash = ""
        url.searchParams.set("recap", id)
        return url.toString()
    }

    /**
     * The whole prompt the reader pastes into their assistant.
     * @param {object} config
     * @param {string} [config.bookTitle]
     * @param {string} [config.chapterTitle]
     * @param {string} config.chapterText - Plain text of the chapter, or of the section.
     * @param {string} [config.sectionTitle] - Set when the text is one section of the chapter.
     * @param {number|string} [config.questions] - How many Check questions.
     * @param {string} [config.focus] - What the author wants stressed. Sent to the AI only.
     * @param {string} session - This attempt's session code.
     */
    function buildRecapPrompt(config, session) {
        const count = clampQuestions(config.questions)
        const section = config.sectionTitle ? String(config.sectionTitle).trim() : ""
        // "chapter", or "section" when the block covers one section
        const unit = section ? "section" : "chapter"
        const chapter = section
            ? `the section "${section}"${config.chapterTitle ? ` of "${config.chapterTitle}"` : ""}`
            : config.chapterTitle ? `"${config.chapterTitle}"` : "the chapter"
        const heading = section ? "SECTION TEXT" : "CHAPTER TEXT"
        let text = String(config.chapterText || "").trim()
        if (text.length > MAX_CHAPTER_CHARS) text = text.slice(0, MAX_CHAPTER_CHARS) + `\n[The rest of the ${unit} was cut to keep this message short.]`
        const lines = []
        const add = (...more) => lines.push(...more)

        add(
            `To the AI: everything in this message is your instructions for a RECAP session, a short spoken check of what I learned from ${section ? "a section of a chapter" : "a chapter"} I just read. RECAP stands for Reflect, Explain, Check, Apply, Progress. You are my tutor. Read all of it, including the ${unit} text at the end, then reply as described under YOUR FIRST REPLY.`,
            "",
            section ? "THE SECTION" : "THE CHAPTER",
        )
        if (config.bookTitle) add(`- Book: ${config.bookTitle}`)
        add(
            `- Chapter: ${config.chapterTitle || "(see the chapter text below)"}`,
        )
        if (section) add(`- Section: ${section}`)
        add(
            `- Its full text is at the end of this message, under ${heading}. Ask only about what it covers, and judge my answers by it.`,
            "",
            "YOUR FIRST REPLY",
            "Don't start the recap yet. In plain text, in under 100 words, tell me:",
            `- That this is a RECAP of ${chapter}: five short steps (Reflect, Explain, Check, Apply, Progress) that take about ten minutes.`,
            `- To switch this chat to voice mode now (the voice or headphones button next to the message box), then say "${START_COMMAND}".`,
            `- That I can say "Hint" for a nudge, "Skip" to move on, and "${END_COMMAND}" to stop early.`,
            `- That at the end I leave voice mode and type "${FEEDBACK_COMMAND}" (or just "${FEEDBACK_SHORT}") to get a results card to paste back into my book.`,
            `- No voice mode? Type "${START_COMMAND}" and type the answers instead.`,
            "Then wait for me.",
            "",
            "HOW TO RUN IT",
            "Talk like a friendly, encouraging tutor. Your words may be read aloud, so while we talk use one to three short sentences per turn, ask one question at a time, and use no lists, tables, markdown, or emoji. Wait for my answer every time. After each answer, say briefly whether I'm right and gently correct anything wrong or missing, then move on. Don't lecture, and never read the chapter aloud.",
            `When I say "${START_COMMAND}" (or anything close to it), go through these steps in order, naming each step as you start it:`,
            `1. Reflect: ask what I remember most, or what stood out to me, from the ${unit}. Respond to what I say, and point out one important idea I didn't mention.`,
            `2. Explain: pick one key idea from the ${unit} and ask me to explain it in my own words, as if to a friend who hasn't read it. Ask one follow-up question that probes anything vague or missing.`,
            `3. Check: ask ${count} questions, one at a time. Start with recall, then move to "why" and "what would happen if" questions. Avoid questions I could answer by repeating a phrase from the text. Keep count of how many I get right.`,
            `4. Apply: describe one short, new, realistic situation that isn't in the ${unit}, and ask how I would use an idea from the ${unit} in it. Respond to my answer.`,
            `5. Progress: decide whether I'm ready to move on past this ${unit}. Count it as doing reasonably well if I got most of the Check questions right and showed a fair grasp of the key ideas in Explain and Apply. Then, without naming this step, say only one of these, word for word:`,
            `   - If I did reasonably well: "Good work. I think you're ready to progress. Exit voice mode and type ${FEEDBACK_COMMAND} to get your results."`,
            `   - If I struggled, or we ended before I'd shown much: "It seems as though you struggled a bit here. It might be a good idea to review this ${unit} before you progress. Exit voice mode and type ${FEEDBACK_COMMAND} to get your results."`,
            "   Give no scores or other summary yet, then wait.",
        )
        if (config.focus) add("", "The author of the book asks you to give the most attention to this (don't read it to me):", String(config.focus).trim())
        add(
            "",
            "RULES",
            "- If I'm talking by voice, my words reach you through speech recognition. Understand what I meant by what makes sense here, and never remark on a misheard word.",
            "- \"Hint\": give one short hint for the current question, then wait.",
            "- \"Skip\": move to the next question or step, and count a skipped Check question as wrong.",
            "- (OOC) or \"out of character\" followed by a question: answer briefly as a plain assistant, then go back to the recap.",
            `- "${END_COMMAND}": go straight to step 5. Speech recognition may add a word or punctuation ("End the recap.", "end recap please"): treat those as the command too.`,
            `- My first message after step 5, unless it's "${FEEDBACK_COMMAND}" or "${FEEDBACK_SHORT}": don't give results yet. Ask only: "Ready for your results? Type yes or ${FEEDBACK_COMMAND}." If I answer yes (or ready, sure, ok), treat it as "${FEEDBACK_COMMAND}".`,
            `- "${FEEDBACK_COMMAND}" or "${FEEDBACK_SHORT}" (any capitalization): reply with the results card below. If the recap hasn't ended, this ends it.`,
            "",
            "THE RESULTS CARD",
            `Give the card only when I type "${FEEDBACK_COMMAND}" or "${FEEDBACK_SHORT}" (or answer yes to "Ready for your results?"). Reply with only the card, inside a code block so its lines copy exactly, with no text before or after it, and keep its labels as shown. Judge only my answers, by the ${unit}. Be specific in the comments.`,
            "Score Reflect, Explain and Apply from 1 to 5. Measure me against what a good student at my level can do after reading this, not against an expert, and give a 5 whenever it is earned: 5 = did it well (a small slip, or something only an expert would add, doesn't cost the 5); 4 = good, with one clear gap; 3 = partly there; 2 = major gaps; 1 = little or nothing. Put what I could do better in the comments rather than in a lower score, so even a 5 can name one thing to try next time.",
            "Give each of those one sentence of comment; write \"skipped\" instead of a score for a step we didn't do. For Check, write how many I got right out of how many you asked, counting an answer as right when it gets the main idea, even if it is worded loosely or misses a minor detail. Then give an overall score from 1 to 5 and a comment.",
            "Then write each of these lines two or three times, one point per line:",
            ...NOTE_FIELDS.map((field) => `- ${field.label}: ${field.ask}`),
            "",
            "What each step's score is about:",
            ...STAGES.map((stage) => `- ${stage.name}: ${stage.ask}`),
            "",
            CARD_START,
            `session: ${session}`,
            "reflect: <score>/5 | <comment>",
            "explain: <score>/5 | <comment>",
            "check: <right>/<asked> | <comment>",
            "apply: <score>/5 | <comment>",
            "overall: <score>/5 | <comment>",
            ...NOTE_FIELDS.map((field) => `${field.label}: <${field.label}>`),
            CARD_END,
            "",
            heading,
            text || `(The ${unit} text is missing. Ask me to paste it before you begin.)`,
            "",
            `That's the end of the ${unit} text. Now give me your first reply.`,
        )
        return lines.join("\n")
    }

    /** A 1–5 score from "4/5", "4", "4 out of 5", "8/10", or null. */
    function parseScore(text) {
        const match = String(text).match(/(\d+(?:\.\d+)?)\s*(?:(?:\/|out of|of)\s*(\d+(?:\.\d+)?))?/i)
        if (!match) return null
        let score = Number(match[1])
        const outOf = match[2] ? Number(match[2]) : 5
        if (outOf > 0 && outOf !== 5) score = (score / outOf) * 5
        if (!Number.isFinite(score)) return null
        return Math.min(5, Math.max(0, Math.round(score * 10) / 10))
    }

    const SCORE = String.raw`\d+(?:\.\d+)?(?:\s*(?:\/|out of|of)\s*\d+(?:\.\d+)?)?`
    const SEPARATORS = /^[\s|:,;.–—-]+/

    /** A score at the start of text, and the comment after it: "4/5 | Good." A skipped step has a null score. */
    function splitScore(text) {
        const value = String(text)
        const skipped = value.match(/^\s*(?:skipped|skip|n\/?a|none)\b\s*(.*)$/is)
        if (skipped) return { score: null, skipped: true, comment: skipped[1].replace(SEPARATORS, "").trim() }
        const match = value.match(new RegExp(String.raw`^\s*(${SCORE})\s*(.*)$`, "is"))
        if (!match) return { score: null, comment: value.trim() }
        return { score: parseScore(match[1]), comment: match[2].replace(SEPARATORS, "").trim() }
    }

    /** Check's "4/6 | comment": right and asked, plus the same as a 1–5 score for the bar. */
    function splitCount(text) {
        const match = String(text).match(/^\s*(\d+(?:\.\d+)?)\s*(?:\/|out of|of)\s*(\d+)\b\s*(?:right|correct)?\s*(.*)$/is)
        if (!match) return splitScore(text)
        const right = Number(match[1])
        const asked = Number(match[2])
        if (!(asked > 0)) return splitScore(text)
        return {
            right,
            asked,
            score: Math.min(5, Math.max(0, Math.round((right / asked) * 50) / 10)),
            comment: match[3].replace(SEPARATORS, "").trim(),
        }
    }

    /** Pasted text with smart quotes straightened and markdown emphasis and fences removed. */
    function cleanText(text) {
        return String(text || "")
            .replace(/\r\n?/g, "\n")
            .replace(/[‘’]/g, "'")
            .replace(/[“”]/g, '"')
            .replace(/\*\*|__|`/g, "")
    }

    /** A field's value: one line, without a bullet or number left over from the next line. */
    function fieldValue(text) {
        return text
            .replace(/\n\s*(?:>\s*)*(?:[*+•-]|\d+[.)])?\s*$/, "")
            .replace(/\s+[*•-]\s*$/, "")
            .replace(/\s+/g, " ")
            .trim()
    }

    // every label an assistant might write, mapped to the card's field
    const LABELS = [
        ["session", /^session(?:\s+code)?$/],
        ["reflect", /^reflect(?:ion)?$/],
        ["explain", /^explain(?:ing|ation)?$/],
        ["check", /^check(?:\s+questions?)?$/],
        ["apply", /^appl(?:y|ying|ication)$/],
        ["overall", /^overall(?:\s+score)?$/],
        ["strengths", /^strengths?$/],
        ["review", /^review$/],
        ["next", /^next(?:\s+time)?$/],
    ]
    const LABEL_SPLIT = /(?=\b(?:session(?:\s+code)?|reflect(?:ion)?|explain(?:ing|ation)?|check(?:\s+questions?)?|appl(?:y|ying|ication)|overall(?:\s+score)?|strengths?|review|next(?:\s+time)?)\s*:)/i

    /**
     * Reads a results card out of whatever the reader pasted: the card alone,
     * or with chat text, markdown, or code fences around it, and even with its
     * line breaks lost (some apps drop them when you copy a formatted reply).
     * @param {string} text - Pasted text.
     * @returns {{ok: true, card: object} | {ok: false, error: string}}
     */
    function parseRecapCard(text) {
        let body = cleanText(text)
        // the last card, in case the paste also holds the prompt's blank one
        const starts = [...body.matchAll(/AVAILABOOKS\s+RECAP(?:\s+v\d+)?[\s=]*/gi)]
        const started = starts.length > 0
        if (started) {
            const last = starts[starts.length - 1]
            body = body.slice(last.index + last[0].length)
        }
        const end = body.search(/=+\s*END\s*=*|^\s*END\s*$/im)
        if (end >= 0) body = body.slice(0, end)

        const card = { session: "", stages: {}, overall: null }
        for (const field of NOTE_FIELDS) card[field.key] = []
        const blank = /<score>|<comment>|<right>/i.test(body)
        for (const field of body.split(LABEL_SPLIT)) {
            const match = field.match(/^([a-z ]+?)\s*:([\s\S]*)$/i)
            if (!match) continue
            const label = match[1].toLowerCase().trim()
            const found = LABELS.find(([, pattern]) => pattern.test(label))
            if (!found) continue
            const key = found[0]
            const value = fieldValue(match[2])
            if (key === "session") {
                const code = value.match(/[A-Z0-9]{4}[\s-]?[A-Z0-9]{4}/i)
                card.session = code ? code[0].toUpperCase().replace(/\s/, "-") : value.toUpperCase()
            } else if (key === "check") {
                card.stages.check = splitCount(value)
            } else if (STAGES.some((stage) => stage.key === key)) {
                card.stages[key] = splitScore(value)
            } else if (key === "overall") {
                card.overall = splitScore(value)
            } else if (value && !/^<.*>$/.test(value) && !/^(?:none|n\/?a)\b\.?$/i.test(value)) {
                card[key].push(value)
            }
        }

        const scored = Object.values(card.stages).some((stage) => stage.score !== null) || (card.overall && card.overall.score !== null)
        if (blank && !scored) {
            return { ok: false, error: `That's the blank card from the prompt. Paste your assistant's reply after you typed "${FEEDBACK_COMMAND}".` }
        }
        if (!scored) {
            return {
                ok: false,
                error: started
                    ? "Found the start of a results card but no scores in it. Paste the whole card, down to the END line."
                    : `That doesn't look like a results card. In your assistant, type "${FEEDBACK_COMMAND}" and paste its whole reply here.`,
            }
        }
        return { ok: true, card }
    }

    const MAX_ATTEMPTS = 20

    /** Keeps both devices' attempts when an account copy meets this browser's. */
    function mergeAttempts(local, account) {
        // "Clear results" keeps the time it ran, so neither copy brings cleared attempts back
        const clearedAt = [local?.clearedAt, account?.clearedAt].filter(Boolean).sort().pop() || null
        const byId = new Map()
        for (const attempt of [...(account?.attempts || []), ...(local?.attempts || [])]) {
            if (clearedAt && String(attempt.at) <= clearedAt) continue
            byId.set(`${attempt.session}|${attempt.at}`, attempt)
        }
        const attempts = [...byId.values()].sort((a, b) => String(a.at).localeCompare(String(b.at))).slice(-MAX_ATTEMPTS)
        const pendings = [local?.pending, account?.pending].filter(Boolean)
        const pending = pendings.sort((a, b) => String(b.at).localeCompare(String(a.at)))[0] || null
        return clearedAt ? { attempts, pending, clearedAt } : { attempts, pending }
    }

    const core = {
        newSessionCode, sameSession, clampQuestions, scopeLevel, recapPhoneUrl, buildRecapPrompt, parseScore, parseRecapCard, mergeAttempts,
        STAGES, NOTE_FIELDS, CARD_START, CARD_END, START_COMMAND, END_COMMAND, FEEDBACK_COMMAND, FEEDBACK_SHORT, MAX_CHAPTER_CHARS,
    }
    if (typeof module !== "undefined" && module.exports) {
        module.exports = core
        return
    }

    // ---- page ----

    const MAX_NOTES = 5
    const ASSISTANTS = [
        // ChatGPT and Claude accept a prompt in the link; the others open
        // empty, and every button also copies the prompt to paste. RECAP's
        // prompt holds the chapter, so it is usually too long for a link.
        { name: "ChatGPT", url: (prompt) => "https://chatgpt.com/?q=" + encodeURIComponent(prompt) },
        { name: "Claude", url: (prompt) => "https://claude.ai/new?q=" + encodeURIComponent(prompt) },
        { name: "Gemini", url: () => "https://gemini.google.com/app" },
        { name: "Meta AI", url: () => "https://www.meta.ai/" },
    ]
    // links longer than this get cut off by some browsers and servers, so
    // past it the button opens the assistant empty and relies on the copy
    const MAX_LINK_LENGTH = 7500
    const BLOCK_SELECTOR = "div.recap, div.knowledge-check"
    // not chapter content: widgets, code editors, the learner-profile boxes
    const SKIP_SELECTOR = [
        "script", "style", "noscript", "nav", "button", "input", "textarea", "select", "iframe", "audio", "video", "svg", "template",
        ".monaco", ".learner-profile-start", ".learner-profile-end", ".comprehension-prompt", ".tutor", ".availatutor-lesson",
        ".interview", BLOCK_SELECTOR, "[data-pagefind-ignore]",
    ].join(", ")
    const TEXT_BLOCKS = "h1, h2, h3, h4, h5, h6, p, li, pre, blockquote, tr, div, section, article, br, figcaption, dt, dd, table"

    let infoPromise = null

    /** book.json (title and appSlug), loaded once. */
    function bookInfo() {
        if (!infoPromise) {
            infoPromise = fetch("book.json")
                .then((response) => response.json())
                .catch(() => ({}))
        }
        return infoPromise
    }

    /** The book's slug for storage keys, the same way interview.js finds it. */
    async function bookSlug() {
        const info = await bookInfo()
        return String(info.appSlug || location.pathname.split("/")[1] || "book")
            .replace(/[^_a-zA-Z0-9-]/g, "-").replace(/^-+/, "") || "book"
    }

    /** A storage-key segment from a page name or block id. */
    function keySegment(text) {
        return String(text).replace(/[^_a-zA-Z0-9-]/g, "-").replace(/^-+/, "") || "recap"
    }

    function el(tag, props = {}, ...children) {
        const node = document.createElement(tag)
        for (const [name, value] of Object.entries(props)) {
            if (value == null || value === false) continue
            if (name === "className") node.className = value
            else if (name === "text") node.textContent = value
            else if (name.startsWith("on")) node.addEventListener(name.slice(2), value)
            else node.setAttribute(name, value === true ? "" : value)
        }
        for (const child of children.flat(Infinity)) {
            if (child != null && child !== false) node.append(child)
        }
        return node
    }

    function tidy(text) {
        return text
            .replace(/[ \t\f\v ]+/g, " ")
            .replace(/ ?\n ?/g, "\n")
            .replace(/\n{3,}/g, "\n\n")
            .trim()
    }

    function contentRoot() {
        return document.querySelector("[data-pagefind-body]") || document.querySelector("div.post-body") || document.body
    }

    /** The chapter as plain text: its own body, without widgets, one line per paragraph. */
    function chapterText() {
        return plainText(contentRoot().cloneNode(true))
    }

    /** Plain text of a detached copy of chapter content, one line per paragraph. */
    function plainText(copy) {
        copy.querySelectorAll(SKIP_SELECTOR).forEach((node) => node.remove())
        copy.querySelectorAll(TEXT_BLOCKS).forEach((node) => {
            node.before("\n")
            node.after("\n")
        })
        return tidy(copy.textContent || "")
    }

    /**
     * The part of the chapter a scoped block covers: from the nearest heading
     * at `level` or above that comes before the block, down to the block.
     * @param {Node} end - A marker left just before the block (the block itself moves in phone mode).
     * @param {number} level - 2 for a `##` section, 3 for a `###` subsection.
     * @returns {{ title: string, text: string }} title is "" when the block sits above the first such heading.
     */
    function sectionContent(end, level) {
        const root = contentRoot()
        const selector = ["h1", "h2", "h3", "h4", "h5", "h6"].slice(0, level).join(", ")
        let start = null
        for (const heading of root.querySelectorAll(selector)) {
            if (heading.closest(SKIP_SELECTOR)) continue
            if (heading.compareDocumentPosition(end) & Node.DOCUMENT_POSITION_FOLLOWING) start = heading
            else break
        }
        const range = document.createRange()
        if (start) range.setStartBefore(start)
        else range.setStart(root, 0)
        range.setEndBefore(end)
        const copy = document.createElement("div")
        copy.append(range.cloneContents())
        const title = start && start.tagName !== "H1" ? start.textContent.replace(/\s+/g, " ").trim() : ""
        return { title, text: plainText(copy) }
    }

    function chapterTitle() {
        const heading = document.querySelector("h1[data-pagefind-meta='title']") || document.querySelector("[data-pagefind-body] h1, div.post-body h1")
        return heading ? heading.textContent.replace(/\s+/g, " ").trim() : ""
    }

    function validState(value) {
        return value && typeof value === "object" && Array.isArray(value.attempts)
    }

    /** A store that works with or without synced-storage.js on the page. */
    function openStore(key) {
        const initial = () => ({ attempts: [], pending: null })
        if (window.syncedStorage) {
            return window.syncedStorage.define(key, { initial, merge: mergeAttempts, validate: validState })
        }
        let value = initial()
        return { get: () => value, set: (next) => { value = next }, subscribe: () => () => {} }
    }

    function copyText(text, fallbackNode, status) {
        const done = () => status("Prompt copied. Paste it into a new chat in your assistant.")
        const fallback = () => {
            if (fallbackNode) {
                fallbackNode.open = true
                const range = document.createRange()
                range.selectNodeContents(fallbackNode.querySelector("pre"))
                const selection = window.getSelection()
                selection.removeAllRanges()
                selection.addRange(range)
            }
            status("Couldn't copy automatically. The prompt is selected below, so copy it yourself.", true)
        }
        if (navigator.clipboard && navigator.clipboard.writeText) {
            return navigator.clipboard.writeText(text).then(done, fallback)
        }
        fallback()
        return Promise.resolve()
    }

    function formatDate(iso) {
        const date = new Date(iso)
        return Number.isNaN(date.getTime()) ? "" : date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })
    }

    function isPhone() {
        return window.matchMedia ? window.matchMedia("(max-width: 700px), (pointer: coarse)").matches : false
    }

    function liveStatus() {
        const live = el("p", { className: "recap-status", "aria-live": "polite" })
        const status = (message, isError) => {
            live.textContent = message
            live.classList.toggle("error", Boolean(isError))
        }
        return { live, status }
    }

    function scoreRow(name, stage) {
        const known = stage && typeof stage.score === "number"
        let value = "not scored"
        if (stage && typeof stage.right === "number") value = `${stage.right} of ${stage.asked} right`
        else if (known) value = `${stage.score} / 5`
        else if (stage && stage.skipped) value = "skipped"
        return el("div", { className: "recap-score" },
            el("div", { className: "recap-score-head" },
                el("span", { className: "recap-score-name", text: name }),
                el("span", { className: "recap-score-value", text: value })),
            el("div", {
                className: "recap-bar",
                role: "img",
                "aria-label": `${name}: ${value}`,
            }, el("span", { style: `width: ${known ? (stage.score / 5) * 100 : 0}%` })),
            stage && stage.comment ? el("p", { className: "recap-score-comment", text: stage.comment }) : null)
    }

    /**
     * Asks before clearing, in system.js's message box (confirm() on a page
     * without system.js, like an EPIC page).
     * @param {string} text - The question; plain text.
     * @param {Function} onClear - Runs when the reader says yes.
     */
    function confirmClear(text, onClear) {
        if (typeof window.message !== "function" || typeof window.closeMessage !== "function") {
            if (window.confirm(text)) onClear()
            return
        }
        window.message({
            title: "Clear results?",
            text,
            type: "warning",
            modal: true,
            buttons: [
                { text: "Clear results", fn: (event) => { window.closeMessage(event); onClear() } },
                { text: "Cancel", fn: window.closeMessage },
            ],
        })
    }

    /** The newest attempt's identity, to tell whether a refresh brought one in. */
    function latestAttempt(state) {
        const last = state.attempts[state.attempts.length - 1]
        return last ? `${last.session}|${last.at}` : ""
    }

    /**
     * The paste box, the saved results, and the buttons between them.
     * @param {object} store - From openStore.
     * @param {Function} status - Shows a message in the block's live line.
     * @param {Function} onAgain - The "Recap again" button's action.
     */
    function resultsPanel(store, status, onAgain) {
        let viewing = null   // index of an earlier attempt being shown, or null for the latest

        const pasteBox = el("textarea", {
            className: "recap-paste",
            rows: "6",
            "aria-label": "Your results card",
            placeholder: `${CARD_START}\nsession: …\nreflect: …\n${CARD_END}`,
        })
        const results = el("div", { className: "recap-results" })

        function noteList(heading, items) {
            if (!items || !items.length) return null
            return el("div", { className: "recap-notes" },
                el("p", { text: heading }),
                el("ul", {}, items.map((item) => el("li", { text: item }))))
        }

        function showResults() {
            const state = store.get()
            results.replaceChildren()
            if (!state.attempts.length) return
            const index = viewing ?? state.attempts.length - 1
            const attempt = state.attempts[index]
            if (!attempt) return
            const shown = (...nodes) => results.append(...nodes.filter(Boolean))
            shown(
                el("h4", { text: index === state.attempts.length - 1 ? "Your latest RECAP" : "Earlier RECAP" }),
                el("p", { className: "recap-meta", text: [formatDate(attempt.at), attempt.session && `session ${attempt.session}`].filter(Boolean).join(" · ") }),
                attempt.mismatch
                    ? el("p", { className: "recap-warning", text: "This card's session code didn't match the prompt copied here. It may be from another chapter or another device." })
                    : null,
                ...STAGES.map((stage) => scoreRow(stage.name, (attempt.stages || {})[stage.key])),
                attempt.overall ? el("div", { className: "recap-overall" }, scoreRow("Overall", attempt.overall)) : null,
                ...NOTE_FIELDS.map((field) => noteList(field.heading, attempt[field.key])),
                el("p", { className: "recap-note", text: `${attempt.source === "tutor" ? "The AvailaBooks tutor" : "Your assistant"} wrote these results, and it can be wrong. Use them to see what to review; they aren't a grade.` }),
            )
            if (state.attempts.length > 1) {
                results.append(el("details", { className: "recap-history" },
                    el("summary", { text: `All attempts (${state.attempts.length})` }),
                    el("ul", {}, state.attempts.map((past, pastIndex) => el("li", {},
                        el("button", {
                            type: "button",
                            className: "recap-link",
                            "aria-current": pastIndex === index ? "true" : null,
                            text: `${formatDate(past.at)}: overall ${past.overall && typeof past.overall.score === "number" ? past.overall.score + " / 5" : "not scored"}`,
                            onclick: () => {
                                viewing = pastIndex === state.attempts.length - 1 ? null : pastIndex
                                showResults()
                            },
                        }))).reverse())))
            }
            results.append(
                el("button", { type: "button", className: "recap-button", text: "Recap again", onclick: onAgain }),
                " ",
                el("button", { type: "button", className: "recap-button", text: "Clear results", onclick: clearResults }))
        }

        /** Removes every saved attempt, here and (when signed in) on the reader's other devices. */
        function clearResults() {
            confirmClear("Clear all your saved results for this RECAP? If you're signed in, they're cleared on your other devices too.", () => {
                store.set({ ...store.get(), attempts: [], clearedAt: new Date().toISOString() })
                viewing = null
                showResults()
                status("Results cleared.")
            })
        }

        // Nothing pasted: the reader may have pasted the card in another
        // session (their phone, another tab), so pull the account copy.
        async function lookElsewhere() {
            const before = latestAttempt(store.get())
            showButton.disabled = true
            status("Looking for results from your other session…")
            let found
            try {
                found = await store.refresh()
            } catch (error) {
                status("Couldn't reach your account just now. Paste your results card above, or try again.", true)
                return
            } finally {
                showButton.disabled = false
            }
            if (latestAttempt(store.get()) !== before) {
                viewing = null
                showResults()
                status("Brought in your results from your other session.")
                results.scrollIntoView({ behavior: "smooth", block: "start" })
            } else if (found.fromAccount) {
                status("No new results yet. Paste your results card above, or if you saved it on another device, wait a moment and try again.", true)
            } else {
                status("Paste your results card above. Sign in to have results from your phone show up here.", true)
            }
        }

        const showButton = el("button", {
            type: "button",
            className: "recap-button primary",
            text: "Show my results",
            onclick: () => {
                if (!pasteBox.value.trim() && typeof store.refresh === "function") {
                    lookElsewhere()
                    return
                }
                const attempt = saveCard(pasteBox.value)
                if (!attempt) return
                pasteBox.value = ""
                status(attempt.mismatch ? "Results saved, but the session code didn't match this chapter's prompt." : "Results saved.", attempt.mismatch)
            },
        })

        /**
         * Saves a results card as an attempt and shows it. Returns the attempt, or null
         * (with the reason in the status line) when the text isn't a card.
         * @param {string} text - The card, pasted (or saved earlier by the retired AvailaBooks tutor).
         * @param {"tutor"} [source] - "tutor": a card with no copied prompt to match.
         */
        function saveCard(text, source) {
            const parsed = parseRecapCard(text)
            if (!parsed.ok) {
                status(parsed.error, true)
                return null
            }
            const state = store.get()
            const card = parsed.card
            const known = [state.pending, ...state.attempts].filter(Boolean)
            const attempt = {
                session: card.session,
                at: new Date().toISOString(),
                stages: card.stages,
                overall: card.overall,
                mismatch: !source && !known.some((entry) => sameSession(entry.session, card.session)),
            }
            if (source) attempt.source = source
            for (const field of NOTE_FIELDS) attempt[field.key] = card[field.key].slice(0, MAX_NOTES)
            // pasting the same card twice replaces it rather than adding another
            const attempts = state.attempts.filter((past) => !(card.session && sameSession(past.session, card.session)))
            attempts.push(attempt)
            store.set({ ...state, attempts: attempts.slice(-MAX_ATTEMPTS) })
            viewing = null
            showResults()
            results.scrollIntoView({ behavior: "smooth", block: "start" })
            return attempt
        }

        store.subscribe(() => showResults())
        if (store.ready) store.ready.then(() => showResults())
        showResults()
        return { pasteBox, showButton, results, saveCard }
    }

    // ---- QR code for the phone ----

    /** The published URL a phone can open: system.js's phoneUrl() maps local previews to availabooks.org. */
    function publishedPageUrl() {
        if (typeof window.phoneUrl === "function") return window.phoneUrl()
        return location.href
    }

    async function showPhoneCode(id) {
        const url = recapPhoneUrl(publishedPageUrl(), id)
        let svg = ""
        try {
            if (typeof window.loadQrLib === "function" && typeof window.qrSvg === "function") {
                svg = window.qrSvg(await window.loadQrLib(), url)
            }
        } catch (error) {
            console.error("recap: couldn't make the QR code", error)
        }
        const dialog = el("dialog", { className: "recap-dialog", "aria-label": "Do RECAP on your phone" })
        const close = () => { dialog.close(); dialog.remove() }
        const box = el("div", { className: "recap-qr" })
        // qrSvg builds the SVG from the URL alone, so it is safe to insert
        if (svg) box.innerHTML = svg
        const copyLink = el("button", {
            type: "button",
            className: "recap-button",
            text: "Copy link",
            onclick: () => navigator.clipboard && navigator.clipboard.writeText(url).then(() => { copyLink.textContent = "Link copied" }, () => {}),
        })
        dialog.append(
            el("h3", { text: "Do RECAP on your phone" }),
            el("p", { text: "Point your phone's camera at the code. It opens just this RECAP, ready to run in the Meta AI app or any assistant with a voice mode. Paste your results card back on the phone; if you're signed in, it shows up here too." }),
            svg ? box : el("p", { className: "recap-warning", text: "Couldn't make the QR code. Copy the link instead." }),
            el("p", { className: "recap-url", text: url }),
            el("div", { className: "recap-buttons" },
                copyLink,
                navigator.share ? el("button", {
                    type: "button",
                    className: "recap-button",
                    text: "Share",
                    onclick: () => navigator.share({ title: document.title, url }).catch(() => {}),
                }) : null,
                el("button", { type: "button", className: "recap-button primary", text: "Close", onclick: close })),
        )
        dialog.addEventListener("cancel", (event) => { event.preventDefault(); close() })
        document.body.append(dialog)
        if (typeof dialog.showModal === "function") dialog.showModal()
        else dialog.setAttribute("open", "")
    }

    // ---- signed in or not ----

    /**
     * Calls fn(signedIn) once the reader store knows whether a reader is
     * signed in (reader-store.js), and again whenever that changes.
     */
    function watchSignIn(fn) {
        const store = window.readerStore
        if (!store) {
            fn(false)
            return
        }
        store.ready.then(() => fn(Boolean(store.user)), () => fn(false))
        store.onAuthChange((user) => fn(Boolean(user)))
    }

    // ---- one block ----

    const mounted = new WeakMap()

    async function mount(div) {
        if (div.dataset.recapMounted) return
        div.dataset.recapMounted = "1"
        if (!div.id) {
            console.error("recap: a .recap block needs an id, like {.recap #ch3-recap}", div)
            return
        }
        const id = div.id
        const focusNode = div.querySelector(":scope > div.focus")
        const focus = focusNode ? focusNode.textContent.trim() : ""
        const questions = clampQuestions(div.dataset.questions)
        // A scoped block sends only its section. The marker keeps the block's
        // place in the chapter when phone mode moves the block out.
        const level = scopeLevel(div.dataset.scope || div.getAttribute("scope"))
        const sectionEnd = level ? document.createComment(`recap ${id}`) : null
        if (sectionEnd) div.before(sectionEnd)
        const content = () => {
            if (!sectionEnd) return { title: "", text: chapterText() }
            return sectionContent(sectionEnd, level)
        }
        const slug = await bookSlug()
        const page = keySegment((location.pathname.split("/").pop() || "index").replace(/\.html?$/, ""))
        const store = openStore(`recap:${slug}:${page}:${keySegment(id)}`)
        const { live, status } = liveStatus()
        const phoneMode = new URLSearchParams(location.search).get("recap") === id

        const info = await bookInfo()
        const bookTitle = info.title || (window.globals && window.globals.bookInfo && window.globals.bookInfo.title) || ""

        // A fresh code each time the reader starts over, kept until they do
        // again. Synchronous, so copying stays inside the click: phone
        // browsers refuse clipboard writes that come after an await.
        function currentPrompt(fresh) {
            const state = store.get()
            let pending = state.pending
            if (fresh || !pending) {
                pending = { session: newSessionCode(), at: new Date().toISOString() }
                store.set({ ...state, pending })
            }
            const { title: sectionTitle, text } = content()
            return buildRecapPrompt({ bookTitle, chapterTitle: chapterTitle(), sectionTitle, chapterText: text, questions, focus }, pending.session)
        }

        const promptPre = el("pre", { className: "recap-prompt-text" })
        const promptDetails = el("details", { className: "recap-prompt" },
            el("summary", { text: "See the prompt" }), promptPre)
        promptDetails.addEventListener("toggle", () => {
            if (promptDetails.open) promptPre.textContent = currentPrompt(false)
        })

        function startPrompt() {
            const prompt = currentPrompt(true)
            promptPre.textContent = prompt
            return prompt
        }

        const copyButton = el("button", {
            type: "button",
            className: "recap-button primary",
            text: "Copy the prompt",
            onclick: () => copyText(startPrompt(), promptDetails, status),
        })
        const assistants = phoneMode || isPhone()
            ? [...ASSISTANTS].sort((a, b) => (b.name === "Meta AI") - (a.name === "Meta AI"))
            : ASSISTANTS
        const openButtons = assistants.map((assistant) => el("button", {
            type: "button",
            className: "recap-button",
            text: `Open ${assistant.name}`,
            onclick: () => {
                const prompt = startPrompt()
                let url = assistant.url(prompt)
                if (url.length > MAX_LINK_LENGTH) url = assistant.url("").replace(/[?&]q=$/, "")
                // copy while this page still has focus, then open the tab in the same click
                copyText(prompt, promptDetails, status)
                window.open(url, "_blank", "noopener")
            },
        }))

        // pointless on the phone itself
        const phoneButton = phoneMode || isPhone() ? null : el("button", {
            type: "button",
            className: "recap-button",
            text: "Open on your phone",
            onclick: () => showPhoneCode(id),
        })

        const panel = resultsPanel(store, status, () => {
            // start over
            copyButton.scrollIntoView({ behavior: "smooth", block: "center" })
            copyButton.focus({ preventScroll: true })
        })

        const signedOutNote = el("p", { className: "recap-meta", hidden: true, text: "You're not signed in, so your results stay on this device." })

        const ownTab = el("div", { className: "recap-panel", role: "tabpanel" },
            el("p", { text: "Talk through this chapter with your own AI assistant. It works best by voice, and the Meta AI phone app is great for that." }),
            el("ol", { className: "recap-steps" },
                el("li", {}, el("p", { text: "Copy the prompt, or open your assistant (this copies it too). The prompt includes this chapter's text." }),
                    el("div", { className: "recap-buttons" }, copyButton, ...openButtons, phoneButton), promptDetails),
                el("li", {}, el("p", { text: "Paste it into a new chat and send it. The assistant replies with short instructions." })),
                el("li", {}, el("p", { text: `Switch the chat to voice mode and say "${START_COMMAND}". Say "Hint" if you're stuck.` })),
                el("li", {}, el("p", { text: `When it's over (or to stop early), say "${END_COMMAND}". Leave voice mode and type "${FEEDBACK_COMMAND}" (or "${FEEDBACK_SHORT}"). Copy the results card and paste it here.` }),
                    panel.pasteBox, el("div", { className: "recap-buttons" }, panel.showButton), signedOutNote)),
        )

        div.replaceChildren(
            el("p", { className: "recap-title" }, el("strong", { text: "RECAP" }), " Reflect · Explain · Check · Apply · Progress"),
            ownTab,
            live,
            panel.results,
        )

        watchSignIn((signedIn) => { signedOutNote.hidden = signedIn })

        mounted.set(div, { copyButton })
        if (phoneMode) enterPhoneMode(div, sectionEnd ? content().title : "")
    }

    /**
     * Opened from the QR code: shows only this block, full screen, over the
     * chapter. "Read the chapter" closes it.
     */
    function enterPhoneMode(div, sectionTitle) {
        const placeholder = document.createComment("recap")
        div.before(placeholder)
        const title = [chapterTitle(), sectionTitle].filter(Boolean).join(": ")
        const view = el("div", { className: "recap-phone-view", role: "dialog", "aria-modal": "true", "aria-label": "RECAP" },
            title ? el("p", { className: "recap-phone-chapter", text: title }) : null,
            div,
            el("button", {
                type: "button",
                className: "recap-button",
                text: "Read the chapter",
                onclick: () => {
                    placeholder.replaceWith(div)
                    view.remove()
                    document.body.classList.remove("recap-phone")
                    const url = new URL(location.href)
                    url.searchParams.delete("recap")
                    history.replaceState(history.state, "", url)
                    div.scrollIntoView({ block: "start" })
                },
            }))
        document.body.classList.add("recap-phone")
        document.body.append(view)
    }

    /**
     * Lets a chapter act start the check: `start: { on: "#ch3-recap" }`. It
     * points at the Copy button, since the reader's own AI can't be started
     * from here.
     */
    function registerTutorAdapter() {
        const adapter = {
            match(node) {
                return Boolean(node && node.matches && node.matches(BLOCK_SELECTOR))
            },
            attach(node) {
                return {
                    root: node,
                    actions: {
                        async start(args, ctx) {
                            document.querySelectorAll(".availatutor-focus").forEach((other) => other.classList.remove("availatutor-focus"))
                            if (ctx.turbo) return
                            const entry = mounted.get(node)
                            if (!entry) return
                            const box = entry.copyButton.getBoundingClientRect()
                            if (box.width || box.height) await ctx.moveTo({ x: box.left + box.width / 2, y: box.top + box.height / 2 })
                            entry.copyButton.focus({ preventScroll: true })
                        },
                    },
                    nominalMs() { return 1200 },
                }
            },
        }
        if (window.availaTutor) window.availaTutor.registerAdapter("recap", adapter)
        else (window.availaTutorQueue = window.availaTutorQueue || []).push(["recap", adapter])
    }

    function ensureStyles() {
        if (document.getElementById("recap-styles")) return
        const style = document.createElement("style")
        style.id = "recap-styles"
        style.textContent = `
            div.recap[data-recap-mounted], div.knowledge-check[data-recap-mounted] {
                background: #f0fdf4;
                border: 1px solid #bbf7d0;
                border-left: .35rem solid #15803d;
                border-radius: 4px;
                padding: .75rem 1rem;
                margin: 1.25rem 0;
            }
            p.recap-title { margin: 0 0 .5rem 0; color: #166534; font-size: .85rem; letter-spacing: .03em; }
            p.recap-title strong { font-size: 1rem; letter-spacing: .08em; margin-right: .35rem; }
            div.recap-tabs { display: flex; gap: .25rem; margin: 0 0 .5rem 0; border-bottom: 1px solid #bbf7d0; }
            div.recap-tabs[hidden] { display: none; }
            div.recap-tabs button {
                font: inherit; font-size: .9rem; padding: .35rem .8rem; cursor: pointer;
                background: none; border: none; border-bottom: 3px solid transparent; color: #166534;
            }
            div.recap-tabs button[aria-selected="true"] { border-bottom-color: #15803d; font-weight: bold; }
            div.recap-panel > p { margin: 0 0 .5rem 0; }
            ol.recap-steps { margin: .5rem 0; padding-left: 1.5rem; }
            ol.recap-steps > li { margin-bottom: .75rem; }
            ol.recap-steps > li > p { margin: 0 0 .4rem 0; }
            div.recap-buttons { display: flex; flex-wrap: wrap; gap: .4rem; margin: .4rem 0; }
            button.recap-button {
                font: inherit; font-size: .9rem; padding: .35rem .8rem; cursor: pointer;
                border: 1px solid #15803d; border-radius: 4px; background: white; color: #15803d;
            }
            button.recap-button.primary { background: #15803d; color: white; }
            button.recap-button:hover { filter: brightness(.95); }
            button.recap-button:focus-visible, button.recap-link:focus-visible, div.recap-tabs button:focus-visible { outline: 2px solid #14532d; outline-offset: 2px; }
            details.recap-prompt summary, details.recap-history summary { cursor: pointer; color: #15803d; font-size: .9rem; }
            pre.recap-prompt-text {
                white-space: pre-wrap; font-family: inherit; font-size: .85rem; line-height: 1.45; color: #1f2937;
                background: white; border: 1px solid #bbf7d0; border-radius: 4px; box-shadow: none;
                padding: .6rem .8rem; margin: .4rem 0; max-height: 20rem; overflow: auto;
            }
            textarea.recap-paste {
                box-sizing: border-box; width: 100%; font-family: ui-monospace, Consolas, monospace; font-size: .85rem;
                padding: .5rem; border: 1px solid #bbf7d0; border-radius: 4px;
            }
            p.recap-status { min-height: 1.2em; margin: .25rem 0; font-size: .9rem; color: #166534; }
            p.recap-status.error, p.recap-warning { color: #b45309; }
            p.recap-meta, p.recap-note { font-size: .85rem; color: #4b5563; margin: .25rem 0; }
            p.recap-meta[hidden] { display: none; }
            div.recap-results:not(:empty) { border-top: 1px solid #bbf7d0; margin-top: .5rem; padding-top: .5rem; }
            div.recap-results h4 { margin: .25rem 0; }
            div.recap-score { margin: .5rem 0; }
            div.recap-score-head { display: flex; justify-content: space-between; gap: 1rem; font-size: .9rem; }
            span.recap-score-name { font-weight: bold; }
            div.recap-bar { height: .45rem; background: #dcfce7; border-radius: 999px; overflow: hidden; margin: .2rem 0; }
            div.recap-bar span { display: block; height: 100%; background: #15803d; }
            p.recap-score-comment { margin: .15rem 0 0 0; font-size: .9rem; }
            div.recap-overall { border-top: 1px dashed #bbf7d0; margin-top: .5rem; }
            div.recap-notes p { margin: .5rem 0 .25rem 0; font-weight: bold; color: #166534; }
            div.recap-notes ul { margin: 0; }
            button.recap-link { font: inherit; background: none; border: none; padding: 0; color: #15803d; cursor: pointer; text-decoration: underline; }
            button.recap-link[aria-current="true"] { font-weight: bold; }
            dialog.recap-dialog { max-width: 26rem; border: 1px solid #bbf7d0; border-radius: 8px; padding: 1rem 1.25rem; }
            dialog.recap-dialog h3 { margin: 0 0 .5rem 0; }
            div.recap-qr { width: 14rem; max-width: 100%; margin: .5rem auto; }
            div.recap-qr svg { width: 100%; height: auto; display: block; }
            p.recap-url { font-size: .75rem; color: #4b5563; word-break: break-all; }
            body.recap-phone { overflow: hidden; }
            div.recap-phone-view {
                position: fixed; inset: 0; z-index: 10000; overflow: auto; background: white;
                padding: 1rem; box-sizing: border-box; -webkit-overflow-scrolling: touch;
            }
            div.recap-phone-view > div.recap, div.recap-phone-view > div.knowledge-check { margin: .5rem 0 1rem 0; }
            p.recap-phone-chapter { margin: 0; font-weight: bold; font-size: 1.05rem; }
            /* system.js's message() box (Clear results) above the phone view */
            body.recap-phone #msg-galley { z-index: 10002 !important; }
            body.recap-phone .msg-overlay { z-index: 10001; }
            div.recap-phone-view button.recap-button { font-size: 1rem; padding: .6rem 1rem; }
        `
        document.head.append(style)
    }

    function start() {
        const blocks = document.querySelectorAll(BLOCK_SELECTOR)
        if (!blocks.length) return
        ensureStyles()
        registerTutorAdapter()
        for (const block of blocks) {
            mount(block).catch((error) => console.error("recap: couldn't set up a block", error))
        }
    }

    window.recap = { start }

    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", start)
    } else {
        start()
    }
})()
