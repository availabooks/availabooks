// Conversation practice: a spoken role-play between the reader and the
// reader's own AI assistant (ChatGPT, Claude, Gemini, Meta AI…). The block
// builds a prompt from the chapter's div.conversation (scene, language, place,
// date, roles, and what to evaluate). The reader pastes it into their
// assistant and holds the scene there by voice, then asks for a results card
// and pastes it back here. The block shows the card and keeps it through
// syncedStorage. Nothing here calls a server or an AI: the reader's assistant
// does all of that, so the block costs the platform nothing.
//
// Chapter markdown (the chapter's front matter has `_$_import: conversation`):
//
//     ::: {.conversation #minutemen language="18th-century English"
//          place="Rural Connecticut" date="May 30, 1775"
//          ai-role="..." learner-role="..." ends="end scene"}
//     ::: scene
//     What the scene is about.
//     :::
//     ::: speech
//     - How the assistant's character should talk (and how to judge the reader's talk).
//     :::
//     ::: evaluate
//     - **Criterion name**: what to look for.
//     :::
//     ::: notes
//     Optional extra instructions for the AI.
//     :::
//     :::
//
// The results are self-reported by the reader's assistant: practice feedback
// for the reader, not a grade.
//
// The prompt and results-card functions at the top have no DOM code, so Node
// tools can require this file to use and test them.
(function () {
    "use strict"

    // ---- prompt and results card (no DOM) ----

    const CARD_START = "=== AVAILABOOKS RESULTS v1 ==="
    const CARD_END = "=== END ==="
    const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"
    const DEFAULT_ENDS = "end scene"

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

    /** The criteria to score: the block's own, or general ones when it lists none. */
    function criteriaFor(config) {
        if (config.criteria && config.criteria.length) return config.criteria
        return [
            { name: "Use of the language", focus: `vocabulary, grammar, and idiom that fit ${config.language || "the scene"}` },
            { name: "Staying in character", focus: "keeping to the role, the place, and the time without modern slips" },
        ]
    }

    /** Multi-line block text as lines of a prompt list item, indented under it. */
    function indented(text) {
        return String(text).split("\n").map((line) => line.trim()).filter(Boolean).join("\n  ")
    }

    /**
     * The whole prompt the reader pastes into their assistant.
     * @param {object} config - From the block: language, place, date, aiRole,
     *   learnerRole, ends, scene, speech, criteria [{name, focus}], notes. Any may be empty.
     * @param {string} session - This attempt's session code.
     */
    function buildPrompt(config, session) {
        const ends = config.ends || DEFAULT_ENDS
        const criteria = criteriaFor(config)
        const lines = []
        const add = (...more) => lines.push(...more)

        add(
            "Let's do a spoken role-play so I can practice. Follow these instructions for the whole conversation.",
            "",
            "THE SCENE",
        )
        if (config.language) add(`- Language: speak only ${config.language}, the way a real person of this place and time would — period vocabulary, grammar, idiom, and forms of address. Never slip into modern speech.`)
        if (config.place) add(`- Place: ${config.place}`)
        if (config.date) add(`- Date: ${config.date}. You know nothing that happened after this date.`)
        if (config.aiRole) add(`- Your role: ${config.aiRole}`)
        if (config.learnerRole) add(`- My role: ${config.learnerRole}`)
        if (config.scene) add(`- What happens: ${indented(config.scene)}`)
        if (config.notes) add(`- Also: ${indented(config.notes)}`)

        // a book block's speech is one string of lines; a library scenario's is a list
        const speech = (Array.isArray(config.speech) ? config.speech : String(config.speech || "").split("\n"))
            .map((line) => String(line).trim()).filter(Boolean)
        if (speech.length) {
            add(
                "",
                "HOW YOUR CHARACTER SPEAKS",
                "Follow this guidance closely. It matters more than sounding old-fashioned: a few period habits used naturally beat a costume of archaic words.",
                ...speech.map((line) => line.startsWith("- ") ? line : `- ${line}`),
            )
        }

        add(
            "",
            "HOW TO PLAY",
            `1. Reply to this message with only this line, in plain modern English: "Ready. Switch to voice and greet me to begin. Say '${ends}' when you're done, then type 'results'."`,
            "2. When I greet you, answer in character and draw me into the situation. From then on stay fully in character.",
            "3. Keep each turn short, one to three sentences, as in real speech. Ask me questions and push back, so I have to give reasons and respond.",
            "4. I'm still learning to speak this way, so I often pause in the middle of a thought. If what I said seems unfinished (it stops mid-sentence, trails off, or ends on a word like \"and\", \"for\", or \"but\"), don't take your turn. Say only a word or two in character, such as \"Aye?\" or \"Go on,\" and let me finish.",
            "5. My words reach you through speech recognition, which is built for modern speech and often turns older or unusual words into modern look-alikes. Understand what I say by what makes sense in the scene, not by the literal transcript, and never ask about or remark on a misheard word.",
            "6. Don't correct, coach, or comment on how I speak during the scene, even when I make mistakes. If I say something out of place or time, react the way your character would.",
            `7. When I say "${ends}", give a brief in-character farewell and stop.`,
            "",
            "THE RESULTS CARD",
            `After the scene, when I type "results", step out of the role-play and reply with only the card below, inside a code block so its lines copy exactly. Put no other text before or after it, and keep its lines as shown. Judge only what I said, not your own lines. Be specific and honest: a generous score teaches me nothing.`,
            "Score each criterion from 1 (weak) to 5 (excellent) with one or two sentences of comment, then give an overall score and comment. Add two or three short quotes of my own words that support your comments.",
            speech.length ? "Judge my speech by the same guidance you followed for your character's speech." : null,
            "Don't count speech-recognition errors against me: score and quote what I meant to say, not how the transcript spelled it.",
            "",
            "Criteria:",
            ...criteria.map((criterion) => criterion.focus ? `- ${criterion.name}: ${criterion.focus}` : `- ${criterion.name}`),
            "",
            CARD_START,
            `session: ${session}`,
            ...criteria.map((criterion) => `criterion: ${criterion.name} | <score>/5 | <comment>`),
            "overall: <score>/5 | <comment>",
            'quote: "<my words>"',
            'quote: "<my words>"',
            CARD_END,
        )
        return lines.filter((line) => line !== null).join("\n")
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

    const SCORE = String.raw`\d+(?:\.\d+)?(?:\s*(?:\/|out of)\s*\d+)?`
    const SEPARATORS = /^[\s|:,;.–—-]+/

    /** A score at the start of text, and the comment after it: "4/5 | Good." */
    function splitScore(text) {
        const match = String(text).match(new RegExp(String.raw`^\s*(${SCORE})\s*(.*)$`, "is"))
        if (!match) return { score: null, comment: String(text).trim() }
        return { score: parseScore(match[1]), comment: match[2].replace(SEPARATORS, "").trim() }
    }

    /** "Name | 4/5 | comment", or with ":", "-", or a dash instead of the bars. */
    function splitCriterion(text) {
        const bars = String(text).split("|").map((part) => part.trim())
        if (bars.length > 1) {
            const [name, ...rest] = bars
            return { name, ...splitScore(rest.join(" | ")) }
        }
        const match = String(text).match(new RegExp(String.raw`^(.*?)\s*[:,\u2013\u2014-]\s*(${SCORE})\b\s*(.*)$`, "is"))
        if (!match) return { name: String(text).trim(), score: null, comment: "" }
        return { name: match[1].trim(), score: parseScore(match[2]), comment: match[3].replace(SEPARATORS, "").trim() }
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

    /**
     * Reads a results card out of whatever the reader pasted: the card alone,
     * or with chat text, markdown, or code fences around it, and even with its
     * line breaks lost (some apps drop them when you copy a formatted reply).
     * @param {string} text - Pasted text.
     * @param {Array<{name: string}>} [expected] - The block's criteria, to find
     *   scores an assistant wrote without the "criterion:" labels.
     * @returns {{ok: true, card: object} | {ok: false, error: string}}
     */
    function parseResults(text, expected = []) {
        let body = cleanText(text)
        // the last card, in case the paste also holds the prompt's blank one
        const starts = [...body.matchAll(/AVAILABOOKS\s+RESULTS(?:\s+v\d+)?[\s=]*/gi)]
        const started = starts.length > 0
        if (started) {
            const last = starts[starts.length - 1]
            body = body.slice(last.index + last[0].length)
        }
        const end = body.search(/=+\s*END\s*=*|^\s*END\s*$/im)
        if (end >= 0) body = body.slice(0, end)

        const card = { session: "", criteria: [], overall: null, quotes: [] }
        const blank = /<score>|<comment>/i.test(body)
        const fields = body.split(/(?=\b(?:session(?:\s+code)?|criterion|overall(?:\s+score)?|quotes?)\s*:)/i)
        for (const field of fields) {
            const match = field.match(/^(session|criterion|overall|quote)[a-z ]*:([\s\S]*)$/i)
            if (!match) continue
            const key = match[1].toLowerCase()
            const value = fieldValue(match[2])
            if (key === "session") {
                const code = value.match(/[A-Z0-9]{4}[\s-]?[A-Z0-9]{4}/i)
                card.session = code ? code[0].toUpperCase().replace(/\s/, "-") : value.toUpperCase()
            } else if (key === "criterion") {
                const row = splitCriterion(value)
                if (row.name) card.criteria.push(row)
            } else if (key === "overall") {
                card.overall = splitScore(value)
            } else {
                const quoted = value.match(/^"([^"]+)"/)
                const quote = (quoted ? quoted[1] : value.replace(/^["']+|["']+$/g, "")).trim()
                if (quote && !/^<.*>$/.test(quote)) card.quotes.push(quote)
            }
        }

        // no "criterion:" labels: look for lines that start with a criterion's name
        if (!card.criteria.length && expected.length) {
            const lines = body.split("\n").map((line) => line.replace(/^\s*(?:>\s*)*(?:[*+•-]\s+|\d+[.)]\s+)?/, "").trim())
            for (const criterion of expected) {
                const name = String(criterion.name).toLowerCase()
                const line = lines.find((candidate) => candidate.toLowerCase().startsWith(name))
                if (!line) continue
                const rest = line.slice(name.length).replace(SEPARATORS, "")
                const scored = splitScore(rest)
                if (scored.score !== null) card.criteria.push({ name: criterion.name, ...scored })
            }
            if (!card.overall) {
                const line = lines.find((candidate) => /^overall\b/i.test(candidate))
                if (line) card.overall = splitScore(line.replace(/^overall(?:\s+score)?/i, "").replace(SEPARATORS, ""))
            }
        }

        if (blank && !card.criteria.some((row) => row.score !== null)) {
            return { ok: false, error: "That's the blank card from the prompt. Paste your assistant's reply after you typed \"results\"." }
        }
        if (!card.criteria.length && !card.overall) {
            return {
                ok: false,
                error: started
                    ? "Found the start of a results card but no scores in it. Paste the whole card, down to the END line."
                    : 'That doesn\'t look like a results card. In your assistant, type "results" and paste its whole reply here.',
            }
        }
        return { ok: true, card }
    }

    /**
     * The card's scores lined up with the block's criteria, in the block's
     * order; criteria the card left out have a null score, and any extra ones
     * the assistant added come last.
     * @param {Array<{name: string}>} expected - The block's criteria.
     * @param {Array<{name: string, score: number|null, comment: string}>} scored - From the card.
     */
    function matchCriteria(expected, scored) {
        const key = (name) => String(name).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()
        const left = [...scored]
        const rows = expected.map((criterion) => {
            const want = key(criterion.name)
            const index = left.findIndex((row) => {
                const got = key(row.name)
                if (!got || !want) return false
                return got === want || got.startsWith(want) || want.startsWith(got)
            })
            if (index < 0) return { name: criterion.name, score: null, comment: "" }
            const [row] = left.splice(index, 1)
            return { name: criterion.name, score: row.score, comment: row.comment }
        })
        return rows.concat(left)
    }

    // ---- library scenarios (conversations.availabooks.org) ----

    /**
     * Field limits for a library scenario. The app checks the same ones when
     * a scenario is published (app/src/conversations/scenario.ts).
     */
    const SCENARIO_LIMITS = {
        title: 100, summary: 280, language: 100, place: 150, date: 100,
        aiRole: 400, learnerRole: 400, ends: 40, scene: 2000, notes: 2000,
        speechItems: 15, speechItem: 400, criteriaMin: 1, criteriaMax: 6,
        criterionName: 80, criterionFocus: 400, tags: 8, tag: 30,
    }

    const SCENARIO_TEXT_FIELDS = ["title", "summary", "language", "place", "date", "aiRole", "learnerRole", "ends", "scene", "notes"]

    /** An empty library scenario, for a new draft. */
    function emptyScenario() {
        return {
            title: "", summary: "", language: "", place: "", date: "", aiRole: "", learnerRole: "",
            ends: DEFAULT_ENDS, scene: "", speech: [], notes: "", criteria: [], tags: [],
        }
    }

    /**
     * A library scenario with every field present and the right type, from
     * whatever a form, a file, or an assistant supplied.
     */
    function normalizeScenario(input) {
        const raw = input && typeof input === "object" ? input : {}
        const out = emptyScenario()
        for (const field of SCENARIO_TEXT_FIELDS) {
            if (raw[field] != null) out[field] = String(raw[field]).replace(/\r\n?/g, "\n").trim()
        }
        if (!out.ends) out.ends = DEFAULT_ENDS
        const speech = Array.isArray(raw.speech) ? raw.speech : String(raw.speech || "").split("\n")
        out.speech = speech.map((line) => String(line).trim().replace(/^-\s+/, "")).filter(Boolean)
        out.criteria = (Array.isArray(raw.criteria) ? raw.criteria : [])
            .map((item) => ({ name: String(item?.name ?? "").trim(), focus: String(item?.focus ?? "").trim() }))
            .filter((item) => item.name || item.focus)
        const tags = Array.isArray(raw.tags) ? raw.tags : String(raw.tags || "").split(",")
        out.tags = [...new Set(tags.map((tag) => String(tag).trim().toLowerCase().replace(/\s+/g, "-")).filter(Boolean))]
        for (const key of ["id", "author", "status", "rating", "createdAt", "updatedAt"]) {
            if (raw[key] !== undefined) out[key] = raw[key]
        }
        return out
    }

    /**
     * Problems that would stop a scenario from publishing, as
     * [{field, message}]; empty when it's ready.
     */
    function validateScenario(input) {
        const scenario = normalizeScenario(input)
        const L = SCENARIO_LIMITS
        const problems = []
        const problem = (field, message) => problems.push({ field, message })
        if (!scenario.title) problem("title", "Give the scenario a title.")
        if (!scenario.scene) problem("scene", "Describe the scene.")
        for (const field of SCENARIO_TEXT_FIELDS) {
            if (scenario[field].length > L[field]) problem(field, `Keep this to ${L[field]} characters or fewer (now ${scenario[field].length}).`)
        }
        if (scenario.speech.length > L.speechItems) problem("speech", `Use at most ${L.speechItems} speech guidance items.`)
        scenario.speech.forEach((line, index) => {
            if (line.length > L.speechItem) problem("speech", `Speech item ${index + 1} is over ${L.speechItem} characters.`)
        })
        if (scenario.criteria.length < L.criteriaMin) problem("criteria", "Add at least one criterion.")
        if (scenario.criteria.length > L.criteriaMax) problem("criteria", `Use at most ${L.criteriaMax} criteria.`)
        scenario.criteria.forEach((criterion, index) => {
            if (!criterion.name) problem("criteria", `Criterion ${index + 1} needs a name.`)
            if (criterion.name.length > L.criterionName) problem("criteria", `Criterion ${index + 1}'s name is over ${L.criterionName} characters.`)
            if (criterion.focus.length > L.criterionFocus) problem("criteria", `Criterion ${index + 1}'s description is over ${L.criterionFocus} characters.`)
        })
        if (scenario.tags.length > L.tags) problem("tags", `Use at most ${L.tags} tags.`)
        if (scenario.tags.some((tag) => tag.length > L.tag || !/^[a-z0-9][a-z0-9-]*$/.test(tag))) {
            problem("tags", "Tags use lowercase letters, digits, and hyphens.")
        }
        return problems
    }

    const core = {
        newSessionCode, sameSession, criteriaFor, buildPrompt, parseScore, parseResults, matchCriteria,
        emptyScenario, normalizeScenario, validateScenario, SCENARIO_LIMITS, CARD_START, CARD_END,
    }
    if (typeof module !== "undefined" && module.exports) {
        module.exports = core
        return
    }

    // ---- page ----

    const MAX_ATTEMPTS = 20
    const ASSISTANTS = [
        // ChatGPT and Claude accept a prompt in the link; the others open
        // empty, and every button also copies the prompt to paste.
        { name: "ChatGPT", url: (prompt) => "https://chatgpt.com/?q=" + encodeURIComponent(prompt) },
        { name: "Claude", url: (prompt) => "https://claude.ai/new?q=" + encodeURIComponent(prompt) },
        { name: "Gemini", url: () => "https://gemini.google.com/app" },
        { name: "Meta AI", url: () => "https://www.meta.ai/" },
    ]
    // links longer than this get cut off by some browsers and servers, so
    // past it the button opens the assistant empty and relies on the copy
    const MAX_LINK_LENGTH = 7500

    let slugPromise = null

    /** The book's slug for storage keys, the same way learner-profile.js finds it. */
    function bookSlug() {
        if (!slugPromise) {
            slugPromise = fetch("book.json")
                .then((response) => response.json())
                .catch(() => ({}))
                .then((bookInfo) => String(bookInfo.appSlug || location.pathname.split("/")[1] || "book")
                    .replace(/[^_a-zA-Z0-9-]/g, "-").replace(/^-+/, "") || "book")
        }
        return slugPromise
    }

    /** A storage-key segment from a block id. */
    function keySegment(text) {
        return String(text).replace(/[^_a-zA-Z0-9-]/g, "-").replace(/^-+/, "") || "scene"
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

    function plainText(node) {
        return node ? node.textContent.replace(/\s+/g, " ").trim() : ""
    }

    /**
     * A copy of a part with italic words in quotes: italics mark the words
     * being talked about ("Say *you* to everyone"), and plain text would lose them.
     */
    function quoteItalics(node) {
        const copy = node.cloneNode(true)
        for (const italic of copy.querySelectorAll("em, i")) {
            italic.replaceWith(`"${italic.textContent}"`)
        }
        return copy
    }

    /** A part's text for the prompt: one line per paragraph, "- " per list item. */
    function blockText(node) {
        if (!node) return ""
        return Array.from(quoteItalics(node).children, (child) => /^(UL|OL)$/.test(child.tagName)
            ? Array.from(child.children, (item) => `- ${plainText(item)}`).join("\n")
            : plainText(child)).filter(Boolean).join("\n")
    }

    /** The block's settings from the div pandoc made. */
    function readConfig(div) {
        const part = (name) => div.querySelector(`:scope > div.${name}`)
        const evaluate = part("evaluate") && quoteItalics(part("evaluate"))
        const criteria = evaluate
            ? Array.from(evaluate.querySelectorAll("li"), (item) => {
                const lead = item.querySelector(":scope > strong, :scope > p > strong")
                const name = plainText(lead)
                const all = plainText(item)
                // a bold lead names the criterion; otherwise the whole item does
                if (!name || !all.startsWith(name)) return { name: all, focus: "" }
                return { name, focus: all.slice(all.indexOf(name) + name.length).replace(/^\s*[:—–-]\s*/, "").trim() }
            }).filter((criterion) => criterion.name)
            : []
        const data = div.dataset
        return {
            id: div.id,
            language: data.language || "",
            place: data.place || "",
            date: data.date || "",
            aiRole: data.aiRole || "",
            learnerRole: data.learnerRole || "",
            ends: data.ends || DEFAULT_ENDS,
            scene: blockText(part("scene")),
            notes: blockText(part("notes")),
            speech: blockText(part("speech")),
            criteria,
            sceneNode: part("scene"),
        }
    }

    /** Keeps both devices' attempts when an account copy meets this browser's. */
    function mergeAttempts(local, account) {
        const byId = new Map()
        for (const attempt of [...(account?.attempts || []), ...(local?.attempts || [])]) {
            byId.set(`${attempt.session}|${attempt.at}`, attempt)
        }
        const attempts = [...byId.values()].sort((a, b) => String(a.at).localeCompare(String(b.at))).slice(-MAX_ATTEMPTS)
        const pendings = [local?.pending, account?.pending].filter(Boolean)
        const pending = pendings.sort((a, b) => String(b.at).localeCompare(String(a.at)))[0] || null
        return { attempts, pending }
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
        const done = () => status("Prompt copied. Paste it into your assistant.")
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

    function scoreRow(name, score, comment) {
        const known = typeof score === "number"
        return el("div", { className: "conversation-score" },
            el("div", { className: "conversation-score-head" },
                el("span", { className: "conversation-score-name", text: name }),
                el("span", { className: "conversation-score-value", text: known ? `${score} / 5` : "not scored" })),
            el("div", {
                className: "conversation-bar",
                role: "img",
                "aria-label": known ? `${name}: ${score} out of 5` : `${name}: not scored`,
            }, el("span", { style: `width: ${known ? (score / 5) * 100 : 0}%` })),
            comment ? el("p", { className: "conversation-score-comment", text: comment }) : null)
    }

    /** Sets up one div.conversation. */
    async function mount(div) {
        if (div.dataset.conversationMounted) return
        div.dataset.conversationMounted = "1"
        if (!div.id) {
            console.error("conversation: a .conversation block needs an id, like {.conversation #my-scene}", div)
            return
        }
        const config = readConfig(div)
        const criteria = criteriaFor(config)
        const store = openStore(`conversation:${await bookSlug()}:${keySegment(config.id)}`)
        let viewing = null   // index of an earlier attempt being shown, or null for the latest

        const live = el("p", { className: "conversation-status", "aria-live": "polite" })
        const status = (message, isError) => {
            live.textContent = message
            live.classList.toggle("error", Boolean(isError))
        }

        // a fresh code each time the reader starts over, kept until they do again
        function currentPrompt(fresh) {
            const state = store.get()
            let pending = state.pending
            if (fresh || !pending) {
                pending = { session: newSessionCode(), at: new Date().toISOString() }
                store.set({ ...state, pending })
            }
            return buildPrompt(config, pending.session)
        }

        const promptPre = el("pre", { className: "conversation-prompt-text" })
        const promptDetails = el("details", { className: "conversation-prompt" },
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
            className: "conversation-button primary",
            text: "Copy the prompt",
            onclick: () => copyText(startPrompt(), promptDetails, status),
        })
        const openButtons = ASSISTANTS.map((assistant) => el("button", {
            type: "button",
            className: "conversation-button",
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

        const pasteBox = el("textarea", {
            className: "conversation-paste",
            rows: "6",
            "aria-label": "Your results card",
            placeholder: `${CARD_START}\nsession: …\ncriterion: …\n${CARD_END}`,
        })
        const results = el("div", { className: "conversation-results" })

        function showResults() {
            const state = store.get()
            results.replaceChildren()
            if (!state.attempts.length) return
            const index = viewing ?? state.attempts.length - 1
            const attempt = state.attempts[index]
            if (!attempt) return
            const rows = matchCriteria(criteria, attempt.criteria || [])
            results.append(
                el("h4", { text: index === state.attempts.length - 1 ? "Your latest results" : "Earlier results" }),
                el("p", { className: "conversation-meta", text: [formatDate(attempt.at), attempt.session && `session ${attempt.session}`].filter(Boolean).join(" · ") }),
                attempt.mismatch
                    ? el("p", { className: "conversation-warning", text: "This card's session code didn't match the prompt copied here. It may be from another scene or another device." })
                    : null,
                ...rows.map((row) => scoreRow(row.name, row.score, row.comment)),
                attempt.overall ? el("div", { className: "conversation-overall" }, scoreRow("Overall", attempt.overall.score, attempt.overall.comment)) : null,
                attempt.quotes && attempt.quotes.length
                    ? el("div", { className: "conversation-quotes" },
                        el("p", { text: "From what you said:" }),
                        ...attempt.quotes.map((quote) => el("blockquote", { text: quote })))
                    : null,
                el("p", { className: "conversation-note", text: "Your assistant wrote this feedback. Use it to practice; it isn't a grade." }),
            )
            if (state.attempts.length > 1) {
                results.append(el("details", { className: "conversation-history" },
                    el("summary", { text: `All attempts (${state.attempts.length})` }),
                    el("ul", {}, state.attempts.map((past, pastIndex) => el("li", {},
                        el("button", {
                            type: "button",
                            className: "conversation-link",
                            "aria-current": pastIndex === index ? "true" : null,
                            text: `${formatDate(past.at)}: overall ${past.overall && typeof past.overall.score === "number" ? past.overall.score + " / 5" : "not scored"}`,
                            onclick: () => {
                                viewing = pastIndex === state.attempts.length - 1 ? null : pastIndex
                                showResults()
                            },
                        }))).reverse())))
            }
            results.append(el("button", {
                type: "button",
                className: "conversation-button",
                text: "Practice again",
                onclick: () => {
                    copyButton.scrollIntoView({ behavior: "smooth", block: "center" })
                    copyButton.focus({ preventScroll: true })
                },
            }))
        }

        // Nothing pasted: the reader may have pasted the card in another
        // session (their phone, another tab), so pull the account copy.
        async function lookElsewhere() {
            const latest = () => {
                const attempts = store.get().attempts
                const last = attempts[attempts.length - 1]
                return last ? `${last.session}|${last.at}` : ""
            }
            const before = latest()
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
            if (latest() !== before) {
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
            className: "conversation-button primary",
            text: "Show my results",
            onclick: () => {
                if (!pasteBox.value.trim() && typeof store.refresh === "function") {
                    lookElsewhere()
                    return
                }
                const parsed = parseResults(pasteBox.value, criteria)
                if (!parsed.ok) {
                    status(parsed.error, true)
                    return
                }
                const state = store.get()
                const card = parsed.card
                const known = [state.pending, ...state.attempts].filter(Boolean)
                const attempt = {
                    session: card.session,
                    source: "paste",
                    at: new Date().toISOString(),
                    criteria: card.criteria,
                    overall: card.overall,
                    quotes: card.quotes.slice(0, 5),
                    mismatch: !known.some((entry) => sameSession(entry.session, card.session)),
                }
                // pasting the same card twice replaces it rather than adding another
                const attempts = state.attempts.filter((past) => !(card.session && sameSession(past.session, card.session)))
                attempts.push(attempt)
                store.set({ ...state, attempts: attempts.slice(-MAX_ATTEMPTS) })
                pasteBox.value = ""
                viewing = null
                showResults()
                status(attempt.mismatch ? "Results saved, but the session code didn't match this scene's prompt." : "Results saved.", attempt.mismatch)
                results.scrollIntoView({ behavior: "smooth", block: "start" })
            },
        })

        const facts = [
            ["Language", config.language],
            ["Place", config.place],
            ["Date", config.date],
            ["Your assistant plays", config.aiRole],
            ["You play", config.learnerRole],
        ].filter(([, value]) => value)

        div.replaceChildren(
            el("p", { className: "conversation-title", text: "Conversation practice" }),
            facts.length ? el("dl", { className: "conversation-facts" }, facts.map(([label, value]) => [el("dt", { text: label }), el("dd", { text: value })])) : null,
            config.sceneNode,
            el("div", { className: "conversation-criteria" },
                el("p", { text: "You'll get feedback on:" }),
                el("ul", {}, criteria.map((criterion) => el("li", {}, el("strong", { text: criterion.name }), criterion.focus ? `: ${criterion.focus}` : "")))),
            el("ol", { className: "conversation-steps" },
                el("li", {}, el("p", { text: "Copy the prompt, or open your assistant (this copies it too). It works with any assistant that has a voice mode." }),
                    el("div", { className: "conversation-buttons" }, copyButton, ...openButtons), promptDetails),
                el("li", {}, el("p", { text: "Paste the prompt into a new chat and send it. When the assistant says it's ready, switch that same chat to voice and greet it." })),
                el("li", {}, el("p", { text: `Hold the conversation out loud. Say "${config.ends}" when you're finished.` }),
                    el("details", { className: "conversation-tips" },
                        el("summary", { text: "If the assistant jumps in when you pause" }),
                        el("ul", {},
                            el("li", { text: "Voice apps decide for themselves when you've stopped talking, and a prompt can't change how long they wait. The prompt does ask the assistant to answer a half-finished thought with only \"Go on,\" so carry on with your sentence." }),
                            el("li", { text: "Fill the pause the way people of the period did: a drawn-out \"Well…\", \"Why…\", or \"Pray…\" holds your turn while you think." }),
                            el("li", { text: "If your app offers a hold-to-talk or push-to-talk setting, turn it on." }),
                            el("li", { text: "Or skip voice mode: use your keyboard's microphone to dictate into the text chat. It waits until you tap send, though the replies come back as text." })))),
                el("li", {}, el("p", { text: 'Back in the text chat, type "results". The assistant replies with a results card in a code block: use the code block\'s copy button if it has one, and paste the card here.' }),
                    pasteBox, el("div", { className: "conversation-buttons" }, showButton))),
            live,
            results,
        )

        store.subscribe(() => showResults())
        if (store.ready) store.ready.then(() => showResults())
        showResults()
    }

    function ensureStyles() {
        if (document.getElementById("conversation-styles")) return
        const style = document.createElement("style")
        style.id = "conversation-styles"
        style.textContent = `
            div.conversation[data-conversation-mounted] {
                background: #f0fdfa;
                border: 1px solid #99f6e4;
                border-left: .35rem solid #0f766e;
                border-radius: 4px;
                padding: .75rem 1rem;
                margin: 1.25rem 0;
            }
            p.conversation-title {
                margin: 0 0 .5rem 0;
                font-weight: bold;
                color: #115e59;
                text-transform: uppercase;
                letter-spacing: .04em;
                font-size: .85rem;
            }
            dl.conversation-facts {
                display: grid;
                grid-template-columns: max-content 1fr;
                gap: .2rem .75rem;
                margin: 0 0 .75rem 0;
            }
            dl.conversation-facts dt { font-weight: bold; color: #134e4a; }
            dl.conversation-facts dd { margin: 0; }
            div.conversation-criteria { margin: .5rem 0 .75rem 0; }
            div.conversation-criteria p { margin: 0 0 .25rem 0; font-weight: bold; color: #134e4a; }
            div.conversation-criteria ul { margin: 0; }
            ol.conversation-steps { margin: .5rem 0; padding-left: 1.5rem; }
            ol.conversation-steps > li { margin-bottom: .75rem; }
            ol.conversation-steps > li > p { margin: 0 0 .4rem 0; }
            div.conversation-buttons { display: flex; flex-wrap: wrap; gap: .4rem; margin: .4rem 0; }
            button.conversation-button {
                font: inherit;
                font-size: .9rem;
                padding: .35rem .8rem;
                border: 1px solid #0f766e;
                border-radius: 4px;
                background: white;
                color: #0f766e;
                cursor: pointer;
            }
            button.conversation-button.primary { background: #0f766e; color: white; }
            button.conversation-button:hover { filter: brightness(.95); }
            button.conversation-button:focus-visible, button.conversation-link:focus-visible { outline: 2px solid #134e4a; outline-offset: 2px; }
            details.conversation-tips { margin: .25rem 0 0 0; }
            details.conversation-tips ul { margin: .25rem 0; font-size: .9rem; }
            details.conversation-prompt summary, details.conversation-history summary, details.conversation-tips summary { cursor: pointer; color: #0f766e; font-size: .9rem; }
            pre.conversation-prompt-text {
                white-space: pre-wrap;
                font-family: inherit;
                font-size: .85rem;
                line-height: 1.45;
                color: #1f2937;
                background: white;
                border: 1px solid #99f6e4;
                border-radius: 4px;
                box-shadow: none;
                padding: .6rem .8rem;
                margin: .4rem 0;
                max-height: 20rem;
                overflow: auto;
            }
            textarea.conversation-paste {
                box-sizing: border-box;
                width: 100%;
                font-family: ui-monospace, Consolas, monospace;
                font-size: .85rem;
                padding: .5rem;
                border: 1px solid #5f8f8a;
                border-radius: 4px;
            }
            p.conversation-status { min-height: 1.2em; margin: .25rem 0; font-size: .9rem; color: #115e59; }
            p.conversation-status.error, p.conversation-warning { color: #b45309; }
            div.conversation-results:not(:empty) { border-top: 1px solid #99f6e4; margin-top: .5rem; padding-top: .5rem; }
            div.conversation-results h4 { margin: .25rem 0; }
            p.conversation-meta, p.conversation-note { font-size: .8rem; color: #4b5563; margin: 0 0 .5rem 0; }
            div.conversation-score { margin: .5rem 0; }
            div.conversation-score-head { display: flex; justify-content: space-between; gap: 1rem; font-weight: bold; }
            div.conversation-bar { height: .5rem; background: #ccfbf1; border-radius: 999px; overflow: hidden; margin: .2rem 0; }
            div.conversation-bar span { display: block; height: 100%; background: #0f766e; border-radius: 999px; }
            p.conversation-score-comment { margin: .2rem 0 0 0; }
            div.conversation-overall { border-top: 1px dashed #99f6e4; margin-top: .5rem; }
            div.conversation-quotes p { margin: .5rem 0 .25rem 0; font-weight: bold; color: #134e4a; }
            div.conversation-quotes blockquote { margin: .25rem 0 .25rem 1rem; font-style: italic; }
            details.conversation-history ul { list-style: none; padding-left: .5rem; }
            button.conversation-link { font: inherit; font-size: .85rem; background: none; border: none; color: #0f766e; cursor: pointer; padding: .1rem 0; text-decoration: underline; }
            button.conversation-link[aria-current="true"] { font-weight: bold; text-decoration: none; }
        `
        document.head.append(style)
    }

    function start() {
        const blocks = document.querySelectorAll("div.conversation")
        if (!blocks.length) return
        ensureStyles()
        for (const div of blocks) {
            mount(div).catch((error) => console.error("conversation: couldn't set up a block", error))
        }
    }

    // exposed for testing in the console
    window.conversation = { ...core, start }

    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", start)
    } else {
        start()
    }
})()
