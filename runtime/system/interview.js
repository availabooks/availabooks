// Interview practice: the reader conducts an interview with a character their
// own AI assistant plays (ChatGPT, Claude, Gemini, Meta AI…), the way
// epic.availabooks.org runs its practice scenes. A business-law student
// interviews a client about a contract, a history student questions a
// witness, and so on. The block builds the prompt from the chapter's
// div.interview. The assistant's first reply explains how the session works
// and asks the reader to switch to voice mode; the reader says "Begin
// interview", runs the interview, says "End interview", leaves voice mode,
// types "Feedback", and pastes the debrief card back here.
// The block shows the card and keeps it through syncedStorage. Nothing here
// calls a server or an AI, so the block costs the platform nothing.
//
// A block runs in one of three ways:
// - Empty, in a chapter (`::: {.interview #napkin-deal}` then `:::`): a link
//   to the interview's EPIC page, plus the paste box and saved debriefs. The
//   book's interviews/<id>.md holds the full block, published to
//   epic.availabooks.org/interviews/<appSlug>/<id>/ by Author Tools.
// - Full, on that EPIC page (inside [data-return-url]): the whole interview,
//   ending with a link back to the chapter instead of the paste box.
// - Full, in a chapter: the whole interview and the paste box in one place.
//
// Chapter markdown (the chapter's front matter has `_$_import: interview`):
//
//     ::: {.interview #napkin-deal interviewee="..." learner-role="..."
//          place="..." date="October 28, 2026"}
//     ::: situation
//     What is going on when the interview starts. Shown to the reader and sent to the AI.
//     :::
//     ::: interviewee
//     Who the AI plays: history, views, worries, how they talk. Sent to the AI only.
//     :::
//     ::: reveal
//     - Facts the interviewee shares only when asked about them. Sent to the AI only.
//     :::
//     ::: record
//     The case or source material the scene rests on; it overrides the AI's memory. Sent to the AI only.
//     :::
//     ::: prepare
//     Study notes for the reader. Shown on the page, never sent to the AI.
//     :::
//     ::: evaluate
//     - **Criterion name**: what to look for.
//     :::
//     ::: debrief
//     What the debrief should pay most attention to. Sent to the AI only.
//     :::
//     :::
//
// The debrief is self-reported by the reader's assistant: practice feedback
// for the reader, not a grade.
//
// The prompt and debrief-card functions at the top have no DOM code, so Node
// tools can require this file to use and test them.
(function () {
    "use strict"

    // ---- prompt and debrief card (no DOM) ----

    const CARD_START = "=== AVAILABOOKS INTERVIEW v1 ==="
    const CARD_END = "=== END ==="
    const EPIC_ORIGIN = "https://epic.availabooks.org"
    const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"
    // two-word phrases survive speech recognition better than one word; the
    // "conversation" forms and the typed command also work
    const START_COMMAND = "Begin interview"
    const START_ALTERNATE = "Begin conversation"
    const END_COMMAND = "End interview"
    const END_ALTERNATE = "End conversation"
    // typed after leaving voice mode, so the card isn't read aloud
    const FEEDBACK_COMMAND = "Feedback"
    const TYPED_DEBRIEF_COMMAND = "(OOC) Debrief"
    // a short form of FEEDBACK_COMMAND, quicker to type on a phone
    const FEEDBACK_SHORT = "FB"

    // the card's list fields, in the order the prompt asks for them and the block shows them
    const NOTE_FIELDS = [
        { key: "strengths", label: "strength", heading: "What you did well", ask: "something I did well, with a short quote of my words" },
        { key: "improvements", label: "improve", heading: "To work on", ask: "something to do better next time, and how" },
        { key: "missed", label: "missed", heading: "What you didn't find out", ask: "an important fact I never asked about or never drew out" },
        { key: "corrections", label: "correction", heading: "Claims to check", ask: "a claim about the facts or the rules, made by either of us (yours included), that may be wrong, with the correction" },
        { key: "practice", label: "practice", heading: "Be ready for", ask: "a question I should be ready for next time" },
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

    /** A book's interview page on EPIC, where a chapter's empty .interview block sends the reader. */
    function epicInterviewUrl(book, id) {
        return `${EPIC_ORIGIN}/interviews/${encodeURIComponent(book)}/${encodeURIComponent(id)}/`
    }

    /** "k7q2 m9xa" and "K7Q2-M9XA" compare equal. */
    function sameSession(a, b) {
        const clean = (code) => String(code || "").toUpperCase().replace(/[^A-Z0-9]/g, "")
        return Boolean(clean(a)) && clean(a) === clean(b)
    }

    /** The criteria to score: the block's own, or general interviewing ones when it lists none. */
    function criteriaFor(config) {
        if (config.criteria && config.criteria.length) return config.criteria
        return [
            { name: "Questioning", focus: "open questions and follow-ups that drew out the facts, asked before giving any opinion" },
            { name: "Listening", focus: "picking up on what was said or avoided, and checking understanding by summing it up" },
            { name: "Explaining", focus: "plain words the other person could follow, with no unexplained jargon" },
            { name: "Accuracy", focus: "claims about the facts and the rules that are correct and not overstated" },
            { name: "Closing", focus: "a clear summary and next steps" },
        ]
    }

    /** Multi-line block text as lines of a prompt list item, indented under it. */
    function indented(text) {
        return String(text).split("\n").map((line) => line.trim()).filter(Boolean).join("\n  ")
    }

    /** A block's list text ("- a\n- b", or one item per line) as list items. */
    function listItems(text) {
        const lines = Array.isArray(text) ? text : String(text || "").split("\n")
        return lines.map((line) => String(line).trim()).filter(Boolean).map((line) => line.startsWith("- ") ? line : `- ${line}`)
    }

    /**
     * The whole prompt the reader pastes into their assistant.
     * @param {object} config - From the block: interviewee (short), learnerRole,
     *   place, date, situation, persona, reveal, record, debrief, and criteria
     *   [{name, focus}]. Any may be empty.
     * @param {string} session - This attempt's session code.
     */
    function buildPrompt(config, session) {
        const criteria = criteriaFor(config)
        const reveal = listItems(config.reveal)
        const lines = []
        const add = (...more) => lines.push(...more)

        add(
            "To the AI: everything in this message is your instructions for an interview practice session. I'm a student practicing how to conduct an interview, and you play the person I interview. Read all of it, then reply as described under YOUR FIRST REPLY.",
            "",
            "THE SCENE",
        )
        if (config.place) add(`- Place: ${config.place}`)
        if (config.date) add(`- Date: ${config.date}. You know nothing that happened after this date.`)
        if (config.interviewee) add(`- You play: ${config.interviewee}`)
        if (config.learnerRole) add(`- I play: ${config.learnerRole}. I'll tell you my name.`)
        if (config.situation) add(`- What is happening: ${indented(config.situation)}`)

        if (config.persona) add("", "WHO YOU ARE", config.persona)

        if (reveal.length) {
            add(
                "",
                "WHAT YOU SHARE ONLY WHEN ASKED",
                "Don't volunteer these. Share each one only when my question is aimed at it or close to it. A vague question gets a vague answer, the way a real person would give one.",
                ...reveal,
            )
        }

        if (config.record) {
            add(
                "",
                "THE RECORD",
                "These are the facts this scene rests on. Where your own memory differs, this record wins. Never invent quotations, facts, rulings, or sources it doesn't contain. If I ask about something it doesn't cover, say so in character (\"I'd have to check on that\"). Don't recite it: it's here so you know what's true and can tell whether I have it right.",
                config.record,
            )
        }

        add(
            "",
            "YOUR FIRST REPLY",
            "Don't start the scene yet. Out of character, in plain text, give me these short instructions (keep them under 120 words, and give away nothing about your character's history, secrets, or the facts of the case):",
            "- Who you'll play and who I'll play, in one sentence.",
            `- Switch this chat to voice mode now (the voice or headphones button next to the message box), then say "${START_COMMAND}" to start. You'll set the scene and speak first.`,
            "- I'm running the interview: ask questions before giving opinions, and expect the interviewee not to volunteer everything.",
            "- Say \"Hint\" any time for a nudge about what to ask next.",
            `- Say "${END_COMMAND}" when I'm finished. Then leave voice mode and type "${FEEDBACK_COMMAND}" (or just "${FEEDBACK_SHORT}") to get the results as text, ready to copy back into the book.`,
            `- No voice mode? Type "${START_COMMAND}" and type the interview instead.`,
            "Then wait for me.",
            "",
            "HOW TO PLAY",
            `1. When I say "${START_COMMAND}" or "${START_ALTERNATE}" (or anything close to either), open with one or two sentences of scene-setting, then speak your first line in character, and wait for me.`,
            "2. I'm running the interview. Answer what I ask the way this person would, in natural turns of one to four sentences. Don't lecture, and don't run the interview for me.",
            "3. Hold your character's views and worries. Push back on jargon, on vague answers, and on anything that sounds like I'm not listening. Change your mind only when I give you a clear reason.",
            "4. Don't coach or correct me during the interview. If I say something that doesn't fit the time, place, or situation, react the way your character would.",
            "5. If I'm talking by voice, my words reach you through speech recognition. Understand what I meant by what makes sense in the scene, and never remark on a misheard word.",
            "6. Stay in character except for these commands (spoken or typed):",
            "   - \"Hint\" by itself, or (OOC) Hint: give one short hint about what to ask or explain next, then return to the scene.",
            "   - (OOC) or \"out of character\" followed by a question: answer briefly as a plain assistant, then wait.",
            "   - (OOC) Resume: pick up exactly where we left off.",
            `   - "${END_COMMAND}" or "${END_ALTERNATE}": the interview is over. Step out of the scene and say only: "That's the end of the interview. Once you've left voice mode, type ${FEEDBACK_COMMAND} to get your results. You can copy the feedback and paste it back in your book to see how you did." Give no feedback, scores, or comments yet, not even a summary, then wait.`,
            `   - My first message after "${END_COMMAND}", unless it's "${FEEDBACK_COMMAND}" or "${FEEDBACK_SHORT}": don't give feedback yet. Ask only: "Ready for your feedback? Type yes or ${FEEDBACK_COMMAND}." If I answer yes (or ready, sure, ok), treat it as "${FEEDBACK_COMMAND}". Speech recognition may add a word or punctuation ("End the interview.", "end conversation please"): treat those as the command too.`,
            `   - "${FEEDBACK_COMMAND}", "${FEEDBACK_SHORT}" (any capitalization) or ${TYPED_DEBRIEF_COMMAND}: reply with the debrief card below. If the interview hasn't been ended yet, this ends it.`,
            "   If I ask (OOC) for advice about a real situation of my own, say briefly that this is practice and that I should talk to a qualified professional, then wait.",
            "",
            "THE DEBRIEF CARD",
            `Never give the card in reply to "${END_COMMAND}". Give it only when I type "${FEEDBACK_COMMAND}" (or "${FEEDBACK_SHORT}", or ${TYPED_DEBRIEF_COMMAND}), or answer yes to "Ready for your feedback?", and then reply with only the card below, inside a code block so its lines copy exactly. Put no other text before or after it, and keep its labels as shown. Judge only what I said and asked, not your own lines. Be specific in the comments.`,
            "Score each criterion from 1 to 5. Measure me against what a good student at my level can do after reading this, not against an expert, and give a 5 whenever it is earned: 5 = did it well (a small slip, or something only an expert would add, doesn't cost the 5); 4 = good, with one clear gap; 3 = partly there; 2 = major gaps; 1 = little or nothing. Put what I could do better in the comments rather than in a lower score, so even a 5 can name one thing to try next time.",
            "Give each criterion one or two sentences of comment, then give an overall score and comment.",
            "Then write each of these lines two or three times, one point per line:",
            ...NOTE_FIELDS.map((field) => `- ${field.label}: ${field.ask}`),
            reveal.length ? "For \"missed\", check the facts you were to share only when asked: list any I never drew out. If I found them all, write \"missed: none\"." : null,
            "If neither of us made a doubtful claim, write \"correction: none\".",
            "End with two or three short quotes of my own words that support your comments.",
        )
        if (config.debrief) add("", "Debrief focus for this interview (give it the most attention):", config.debrief)
        add(
            "",
            "Criteria:",
            ...criteria.map((criterion) => criterion.focus ? `- ${criterion.name}: ${criterion.focus}` : `- ${criterion.name}`),
            "",
            CARD_START,
            `session: ${session}`,
            ...criteria.map((criterion) => `criterion: ${criterion.name} | <score>/5 | <comment>`),
            "overall: <score>/5 | <comment>",
            ...NOTE_FIELDS.map((field) => `${field.label}: <${field.label}>`),
            'quote: "<my words>"',
            CARD_END,
            "",
            "Now give me your first reply.",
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
        const match = String(text).match(new RegExp(String.raw`^(.*?)\s*[:,–—-]\s*(${SCORE})\b\s*(.*)$`, "is"))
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

    // every label an assistant might write, singular or plural, mapped to the card's field
    const LABELS = [
        ["session", /^session(?:\s+code)?$/],
        ["criterion", /^criteri(?:on|a)$/],
        ["overall", /^overall(?:\s+score)?$/],
        ["strengths", /^strengths?$/],
        ["improvements", /^improve(?:ments?)?$/],
        ["missed", /^missed$/],
        ["corrections", /^corrections?$/],
        ["practice", /^practice(?:\s+questions?)?$/],
        ["quotes", /^quotes?$/],
    ]
    const LABEL_SPLIT = /(?=\b(?:session(?:\s+code)?|criteri(?:on|a)|overall(?:\s+score)?|strengths?|improve(?:ments?)?|missed|corrections?|practice(?:\s+questions?)?|quotes?)\s*:)/i

    /**
     * Reads a debrief card out of whatever the reader pasted: the card alone,
     * or with chat text, markdown, or code fences around it, and even with its
     * line breaks lost (some apps drop them when you copy a formatted reply).
     * @param {string} text - Pasted text.
     * @param {Array<{name: string}>} [expected] - The block's criteria, to find
     *   scores an assistant wrote without the "criterion:" labels.
     * @returns {{ok: true, card: object} | {ok: false, error: string}}
     */
    function parseDebrief(text, expected = []) {
        let body = cleanText(text)
        // the last card, in case the paste also holds the prompt's blank one
        const starts = [...body.matchAll(/AVAILABOOKS\s+INTERVIEW(?:\s+v\d+)?[\s=]*/gi)]
        const started = starts.length > 0
        if (started) {
            const last = starts[starts.length - 1]
            body = body.slice(last.index + last[0].length)
        }
        const end = body.search(/=+\s*END\s*=*|^\s*END\s*$/im)
        if (end >= 0) body = body.slice(0, end)

        const card = { session: "", criteria: [], overall: null, quotes: [] }
        for (const field of NOTE_FIELDS) card[field.key] = []
        const blank = /<score>|<comment>/i.test(body)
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
            } else if (key === "criterion") {
                const row = splitCriterion(value)
                if (row.name) card.criteria.push(row)
            } else if (key === "overall") {
                card.overall = splitScore(value)
            } else if (key === "quotes") {
                const quoted = value.match(/^"([^"]+)"/)
                const quote = (quoted ? quoted[1] : value.replace(/^["']+|["']+$/g, "")).trim()
                if (quote && !/^<.*>$/.test(quote)) card.quotes.push(quote)
            } else if (value && !/^<.*>$/.test(value) && !/^(?:none|n\/?a)\b\.?$/i.test(value)) {
                card[key].push(value)
            }
        }

        // no "criterion:" labels: look for lines that start with a criterion's name
        if (!card.criteria.length && expected.length) {
            const lines = body.split("\n").map((line) => line.replace(/^\s*(?:>\s*)*(?:[*+•-]\s+|\d+[.)]\s+)?/, "").trim())
            for (const criterion of expected) {
                const name = String(criterion.name).toLowerCase()
                const line = lines.find((candidate) => candidate.toLowerCase().startsWith(name))
                if (!line) continue
                const scored = splitScore(line.slice(name.length).replace(SEPARATORS, ""))
                if (scored.score !== null) card.criteria.push({ name: criterion.name, ...scored })
            }
        }

        if (blank && !card.criteria.some((row) => row.score !== null)) {
            return { ok: false, error: `That's the blank card from the prompt. Paste your assistant's reply after you typed "${FEEDBACK_COMMAND}".` }
        }
        if (!card.criteria.length && !card.overall) {
            return {
                ok: false,
                error: started
                    ? "Found the start of a debrief card but no scores in it. Paste the whole card, down to the END line."
                    : `That doesn't look like a debrief card. In your assistant, type "${FEEDBACK_COMMAND}" and paste its whole reply here.`,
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

    // mergeAttempts (exported below) keeps this many
    const MAX_ATTEMPTS = 20

    const core = {
        newSessionCode, sameSession, epicInterviewUrl, criteriaFor, buildPrompt, parseScore, parseDebrief, matchCriteria, mergeAttempts,
        NOTE_FIELDS, CARD_START, CARD_END, START_COMMAND, START_ALTERNATE, END_COMMAND, END_ALTERNATE, FEEDBACK_COMMAND, TYPED_DEBRIEF_COMMAND,
    }
    if (typeof module !== "undefined" && module.exports) {
        module.exports = core
        return
    }

    // ---- page ----

    const MAX_NOTES = 5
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
        return String(text).replace(/[^_a-zA-Z0-9-]/g, "-").replace(/^-+/, "") || "interview"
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

    /** A copy of a part with italic words in quotes, so case names and terms keep their marking. */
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
            interviewee: data.interviewee || "",
            learnerRole: data.learnerRole || "",
            place: data.place || "",
            date: data.date || "",
            situation: blockText(part("situation")),
            persona: blockText(part("interviewee")),
            reveal: blockText(part("reveal")),
            record: blockText(part("record")),
            debrief: blockText(part("debrief")),
            criteria,
            situationNode: part("situation"),
            prepareNode: part("prepare"),
        }
    }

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

    function validState(value) {
        return value && typeof value === "object" && Array.isArray(value.attempts)
    }

    /** A store that works with or without synced-storage.js on the page. */
    function openStore(key) {
        const initial = () => ({ attempts: [], pending: null })
        if (key && window.syncedStorage) {
            return window.syncedStorage.define(key, { initial, merge: mergeAttempts, validate: validState })
        }
        let value = initial()
        return { get: () => value, set: (next) => { value = next }, subscribe: () => () => {} }
    }

    // ---- QR code for the phone ----

    // Where this script was loaded from: qrcode.js sits beside it. EPIC pages
    // load interview.js from availabooks.org and have no system.js helpers.
    const SCRIPT_DIR = typeof document !== "undefined" && document.currentScript && document.currentScript.src
        ? document.currentScript.src.replace(/\/[^/]*$/, "")
        : ""
    let qrPromise = null

    function isPhone() {
        return window.matchMedia ? window.matchMedia("(max-width: 700px), (pointer: coarse)").matches : false
    }

    /** The QR code for a URL as an SVG string, using system.js's helpers when the page has them. */
    async function qrCodeSvg(url) {
        if (typeof window.loadQrLib === "function" && typeof window.qrSvg === "function") {
            return window.qrSvg(await window.loadQrLib(), url)
        }
        if (!qrPromise) {
            qrPromise = new Promise((resolve, reject) => {
                if (window.qrcode) return resolve(window.qrcode)
                const base = SCRIPT_DIR || `${window.SYSTEM_FILES_BASE || location.origin}/${window.SYSTEM_VERSION || "dev"}`
                const script = document.createElement("script")
                script.src = `${base}/qrcode.js`
                script.onload = () => window.qrcode ? resolve(window.qrcode) : reject(new Error("qrcode.js loaded without window.qrcode"))
                script.onerror = () => reject(new Error("Couldn't load qrcode.js"))
                document.head.append(script)
            }).catch((error) => {
                qrPromise = null
                throw error
            })
        }
        const qrcode = await qrPromise
        qrcode.stringToBytes = qrcode.stringToBytesFuncs["UTF-8"]
        const qr = qrcode(0, "M")
        qr.addData(url)
        qr.make()
        return qr.createSvgTag({ cellSize: 6, margin: 4, scalable: true, alt: "QR code for " + url })
    }

    /**
     * An "Open on your phone" button, or null on a phone: it shows a QR code
     * for the URL with Copy link and Share.
     * @param {() => string} getUrl - The page the phone should open.
     */
    function phoneButton(getUrl) {
        if (isPhone()) return null
        return el("button", {
            type: "button",
            className: "interview-button",
            text: "Open on your phone",
            onclick: () => showPhoneCode(getUrl()),
        })
    }

    async function showPhoneCode(url) {
        let svg = ""
        try {
            svg = await qrCodeSvg(url)
        } catch (error) {
            console.error("interview: couldn't make the QR code", error)
        }
        const dialog = el("dialog", { className: "interview-dialog", "aria-label": "Open the interview on your phone" })
        const close = () => { dialog.close(); dialog.remove() }
        const box = el("div", { className: "interview-qr" })
        // the SVG is built from the URL alone, so it is safe to insert
        if (svg) box.innerHTML = svg
        const copyLink = el("button", {
            type: "button",
            className: "interview-button",
            text: "Copy link",
            onclick: () => navigator.clipboard && navigator.clipboard.writeText(url).then(() => { copyLink.textContent = "Link copied" }, () => {}),
        })
        dialog.append(
            el("h3", { text: "Open on your phone" }),
            el("p", { text: "Point your phone's camera at the code to open this interview there, ready to run in the Meta AI app or any assistant with a good voice mode." }),
            svg ? box : el("p", { className: "interview-warning", text: "Couldn't make the QR code. Copy the link instead." }),
            el("p", { className: "interview-url", text: url }),
            el("div", { className: "interview-buttons" },
                copyLink,
                navigator.share ? el("button", {
                    type: "button",
                    className: "interview-button",
                    text: "Share",
                    onclick: () => navigator.share({ title: document.title, url }).catch(() => {}),
                }) : null,
                el("button", { type: "button", className: "interview-button primary", text: "Close", onclick: close })),
        )
        dialog.addEventListener("cancel", (event) => { event.preventDefault(); close() })
        document.body.append(dialog)
        if (typeof dialog.showModal === "function") dialog.showModal()
        else dialog.setAttribute("open", "")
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
        return el("div", { className: "interview-score" },
            el("div", { className: "interview-score-head" },
                el("span", { className: "interview-score-name", text: name }),
                el("span", { className: "interview-score-value", text: known ? `${score} / 5` : "not scored" })),
            el("div", {
                className: "interview-bar",
                role: "img",
                "aria-label": known ? `${name}: ${score} out of 5` : `${name}: not scored`,
            }, el("span", { style: `width: ${known ? (score / 5) * 100 : 0}%` })),
            comment ? el("p", { className: "interview-score-comment", text: comment }) : null)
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
     * The paste box, the saved debriefs, and the buttons between them.
     * @param {object} store - From openStore.
     * @param {Array} criteria - The block's criteria, or [] when only the card knows them.
     * @param {Function} status - Shows a message in the block's live line.
     * @param {boolean} checkSession - Warn when a card's code matches no prompt copied here.
     * @param {Function} onAgain - The "Interview again" button's action.
     */
    function debriefPanel(store, criteria, status, checkSession, onAgain) {
        let viewing = null   // index of an earlier attempt being shown, or null for the latest

        const pasteBox = el("textarea", {
            className: "interview-paste",
            rows: "6",
            "aria-label": "Your debrief card",
            placeholder: `${CARD_START}\nsession: …\ncriterion: …\n${CARD_END}`,
        })
        const results = el("div", { className: "interview-results" })

        function noteList(heading, items) {
            if (!items || !items.length) return null
            return el("div", { className: "interview-notes" },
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
            const rows = matchCriteria(criteria, attempt.criteria || [])
            // append() would print a skipped (null) section as the text "null"
            const shown = (...nodes) => results.append(...nodes.filter(Boolean))
            shown(
                el("h4", { text: index === state.attempts.length - 1 ? "Your latest debrief" : "Earlier debrief" }),
                el("p", { className: "interview-meta", text: [formatDate(attempt.at), attempt.session && `session ${attempt.session}`].filter(Boolean).join(" · ") }),
                attempt.mismatch
                    ? el("p", { className: "interview-warning", text: "This card's session code didn't match the prompt copied here. It may be from another interview or another device." })
                    : null,
                ...rows.map((row) => scoreRow(row.name, row.score, row.comment)),
                attempt.overall ? el("div", { className: "interview-overall" }, scoreRow("Overall", attempt.overall.score, attempt.overall.comment)) : null,
                ...NOTE_FIELDS.map((field) => noteList(field.heading, attempt[field.key])),
                attempt.quotes && attempt.quotes.length
                    ? el("div", { className: "interview-quotes" },
                        el("p", { text: "From what you said:" }),
                        ...attempt.quotes.map((quote) => el("blockquote", { text: quote })))
                    : null,
                el("p", { className: "interview-note", text: "Your assistant wrote this debrief, and it can be wrong, especially under \"Claims to check\". Use it to practice; it isn't a grade." }),
            )
            if (state.attempts.length > 1) {
                results.append(el("details", { className: "interview-history" },
                    el("summary", { text: `All attempts (${state.attempts.length})` }),
                    el("ul", {}, state.attempts.map((past, pastIndex) => el("li", {},
                        el("button", {
                            type: "button",
                            className: "interview-link",
                            "aria-current": pastIndex === index ? "true" : null,
                            text: `${formatDate(past.at)}: overall ${past.overall && typeof past.overall.score === "number" ? past.overall.score + " / 5" : "not scored"}`,
                            onclick: () => {
                                viewing = pastIndex === state.attempts.length - 1 ? null : pastIndex
                                showResults()
                            },
                        }))).reverse())))
            }
            results.append(
                el("button", { type: "button", className: "interview-button", text: "Interview again", onclick: onAgain }),
                " ",
                el("button", { type: "button", className: "interview-button", text: "Clear results", onclick: clearResults }))
        }

        /** Removes every saved attempt, here and (when signed in) on the reader's other devices. */
        function clearResults() {
            confirmClear("Clear all your saved results for this interview? If you're signed in, they're cleared on your other devices too.", () => {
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
            status("Looking for a debrief from your other session…")
            let found
            try {
                found = await store.refresh()
            } catch (error) {
                status("Couldn't reach your account just now. Paste your debrief card above, or try again.", true)
                return
            } finally {
                showButton.disabled = false
            }
            if (latestAttempt(store.get()) !== before) {
                viewing = null
                showResults()
                status("Brought in your debrief from your other session.")
                results.scrollIntoView({ behavior: "smooth", block: "start" })
            } else if (found.fromAccount) {
                status("No new debrief yet. Paste your debrief card above, or if you saved it on another device, wait a moment and try again.", true)
            } else {
                status("Paste your debrief card above. Sign in to have debriefs from your phone show up here.", true)
            }
        }

        const showButton = el("button", {
            type: "button",
            className: "interview-button primary",
            text: "Show my debrief",
            onclick: () => {
                // the EPIC page's store keeps nothing, so it has no refresh
                if (!pasteBox.value.trim() && typeof store.refresh === "function") {
                    lookElsewhere()
                    return
                }
                const parsed = parseDebrief(pasteBox.value, criteria)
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
                    quotes: card.quotes.slice(0, MAX_NOTES),
                    mismatch: checkSession && !known.some((entry) => sameSession(entry.session, card.session)),
                }
                for (const field of NOTE_FIELDS) attempt[field.key] = card[field.key].slice(0, MAX_NOTES)
                // pasting the same card twice replaces it rather than adding another
                const attempts = state.attempts.filter((past) => !(card.session && sameSession(past.session, card.session)))
                attempts.push(attempt)
                store.set({ ...state, attempts: attempts.slice(-MAX_ATTEMPTS) })
                pasteBox.value = ""
                viewing = null
                showResults()
                status(attempt.mismatch ? "Debrief saved, but the session code didn't match this interview's prompt." : "Debrief saved.", attempt.mismatch)
                results.scrollIntoView({ behavior: "smooth", block: "start" })
            },
        })

        store.subscribe(() => showResults())
        if (store.ready) store.ready.then(() => showResults())
        showResults()
        return { pasteBox, showButton, results }
    }

    function liveStatus() {
        const live = el("p", { className: "interview-status", "aria-live": "polite" })
        const status = (message, isError) => {
            live.textContent = message
            live.classList.toggle("error", Boolean(isError))
        }
        return { live, status }
    }

    /**
     * A chapter's empty div.interview: the interview runs on its EPIC page,
     * and the reader pastes the debrief card back here.
     */
    async function mountLink(div) {
        const slug = await bookSlug()
        const store = openStore(`interview:${slug}:${keySegment(div.id)}`)
        const { live, status } = liveStatus()
        const openLink = el("a", {
            className: "interview-button primary",
            href: epicInterviewUrl(slug, div.id),
            target: "_blank",
            rel: "noopener",
            text: "Open the interview",
        })
        const panel = debriefPanel(store, [], status, false, () => {
            openLink.scrollIntoView({ behavior: "smooth", block: "center" })
            openLink.focus({ preventScroll: true })
        })
        div.replaceChildren(
            el("p", { className: "interview-title", text: "Interview practice" }),
            el("p", { text: "Your own AI assistant plays the person you interview. The interview opens on its own page, with everything you need to prepare." }),
            el("ol", { className: "interview-steps" },
                el("li", {}, el("p", { text: "Open the interview and follow its steps. You run the interview by voice in your own assistant." }),
                    el("div", { className: "interview-buttons" }, openLink, phoneButton(() => openLink.href))),
                el("li", {}, el("p", { text: `When you're done, say "${END_COMMAND}", leave voice mode, and type "${FEEDBACK_COMMAND}" (or "${FEEDBACK_SHORT}"). Copy the debrief card your assistant gives you and paste it here.` }),
                    panel.pasteBox, el("div", { className: "interview-buttons" }, panel.showButton))),
            live,
            panel.results,
        )
    }

    /**
     * Sets up one div.interview: the whole interview, either in a chapter
     * (with the paste box) or on its EPIC page (which sends the reader back
     * to the chapter to paste the card).
     */
    async function mount(div) {
        if (div.dataset.interviewMounted) return
        div.dataset.interviewMounted = "1"
        if (!div.id) {
            console.error("interview: an .interview block needs an id, like {.interview #my-interview}", div)
            return
        }
        if (!div.children.length) {
            await mountLink(div)
            return
        }
        const host = div.closest("[data-return-url]")
        const onEpic = Boolean(host)
        const returnUrl = host ? host.dataset.returnUrl : ""
        const config = readConfig(div)
        const criteria = criteriaFor(config)
        // the EPIC page keeps nothing: the reader's debriefs live in the book
        const store = onEpic ? openStore(null) : openStore(`interview:${await bookSlug()}:${keySegment(config.id)}`)
        const { live, status } = liveStatus()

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

        const promptPre = el("pre", { className: "interview-prompt-text" })
        const promptDetails = el("details", { className: "interview-prompt" },
            el("summary", { text: "See the prompt (it gives away what the interviewee is holding back)" }), promptPre)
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
            className: "interview-button primary",
            text: "Copy the prompt",
            onclick: () => copyText(startPrompt(), promptDetails, status),
        })
        const openButtons = ASSISTANTS.map((assistant) => el("button", {
            type: "button",
            className: "interview-button",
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

        const facts = [
            ["You are", config.learnerRole],
            ["You're interviewing", config.interviewee],
            ["Place", config.place],
            ["Date", config.date],
        ].filter(([, value]) => value)

        const doneText = `When you're done, say "${END_COMMAND}". Leave voice mode and type "${FEEDBACK_COMMAND}" (or "${FEEDBACK_SHORT}"). The assistant replies with a debrief card in a code block: use its copy button if it has one, and paste the card `
        let lastStep
        let panel = null
        if (onEpic) {
            lastStep = el("li", {}, el("p", { text: doneText + (returnUrl ? "into the chapter to see how you did." : "back into your book to see how you did.") }),
                returnUrl ? el("div", { className: "interview-buttons" }, el("a", { className: "interview-button primary", href: returnUrl, text: "Back to the chapter" })) : null)
        } else {
            panel = debriefPanel(store, criteria, status, true, () => {
                copyButton.scrollIntoView({ behavior: "smooth", block: "center" })
                copyButton.focus({ preventScroll: true })
            })
            lastStep = el("li", {}, el("p", { text: doneText + "here." }),
                panel.pasteBox, el("div", { className: "interview-buttons" }, panel.showButton))
        }

        div.replaceChildren(
            el("p", { className: "interview-title", text: "Interview practice" }),
            facts.length ? el("dl", { className: "interview-facts" }, facts.map(([label, value]) => [el("dt", { text: label }), el("dd", { text: value })])) : null,
            config.situationNode,
            config.prepareNode
                ? el("details", { className: "interview-prepare", open: true },
                    el("summary", { text: "Prepare for the interview" }), config.prepareNode)
                : null,
            el("div", { className: "interview-criteria" },
                el("p", { text: "Your debrief will score:" }),
                el("ul", {}, criteria.map((criterion) => el("li", {}, el("strong", { text: criterion.name }), criterion.focus ? `: ${criterion.focus}` : "")))),
            el("ol", { className: "interview-steps" },
                el("li", {}, el("p", { text: "Copy the prompt, or open your assistant (this copies it too)." }),
                    el("div", { className: "interview-buttons" }, copyButton, ...openButtons, phoneButton(() => phonePageUrl(onEpic, config.id))), promptDetails),
                el("li", {}, el("p", { text: "Paste the prompt into a new chat and send it. The assistant replies with short instructions for the session." })),
                el("li", {}, el("p", { text: `Switch the chat to voice mode and say "${START_COMMAND}". The assistant sets the scene and speaks first, in character. Ask questions before you give opinions; the interviewee won't volunteer everything.` }),
                    el("details", { className: "interview-tips" },
                        el("summary", { text: "Commands you can say or type during the interview" }),
                        el("ul", {},
                            el("li", {}, el("strong", { text: "Hint" }), ": a short hint about what to ask or explain next."),
                            el("li", {}, el("strong", { text: "(OOC)" }), " or \"out of character\" and a question: ask the assistant something out of character."),
                            el("li", {}, el("strong", { text: "(OOC) Resume" }), ": go back into the scene."),
                            el("li", {}, el("strong", { text: END_COMMAND }), ` (or "${END_ALTERNATE}"): end the interview.`),
                            el("li", {}, el("strong", { text: FEEDBACK_COMMAND }), ", typed after you leave voice mode: get your debrief card.")))),
                lastStep),
            live,
            panel ? panel.results : null,
        )
    }

    /**
     * The page a phone opens for this interview: the EPIC page itself, or the
     * chapter (system.js's phoneUrl() maps local previews to the published
     * book) scrolled to the block.
     */
    function phonePageUrl(onEpic, id) {
        if (onEpic) return location.origin + location.pathname + location.search
        const url = new URL(typeof window.phoneUrl === "function" ? window.phoneUrl() : location.href)
        url.hash = id
        return url.toString()
    }

    function ensureStyles() {
        if (document.getElementById("interview-styles")) return
        const style = document.createElement("style")
        style.id = "interview-styles"
        style.textContent = `
            div.interview[data-interview-mounted] {
                background: #eff6ff;
                border: 1px solid #bfdbfe;
                border-left: .35rem solid #1d4ed8;
                border-radius: 4px;
                padding: .75rem 1rem;
                margin: 1.25rem 0;
            }
            p.interview-title {
                margin: 0 0 .5rem 0;
                font-weight: bold;
                color: #1e40af;
                text-transform: uppercase;
                letter-spacing: .04em;
                font-size: .85rem;
            }
            dl.interview-facts { margin: 0 0 .75rem 0; }
            dl.interview-facts dt {
                font-weight: bold;
                color: #1e3a8a;
                font-size: .85rem;
                margin: .5rem 0 .1rem 0;
            }
            dl.interview-facts dt:first-child { margin-top: 0; }
            dl.interview-facts dd { margin: 0; }
            details.interview-prepare {
                background: white;
                border: 1px solid #bfdbfe;
                border-radius: 4px;
                padding: .4rem .75rem;
                margin: .5rem 0;
            }
            details.interview-prepare > summary { font-weight: bold; color: #1e3a8a; }
            div.interview-criteria { margin: .5rem 0 .75rem 0; }
            div.interview-criteria p, div.interview-notes p, div.interview-quotes p { margin: .5rem 0 .25rem 0; font-weight: bold; color: #1e3a8a; }
            div.interview-criteria ul, div.interview-notes ul { margin: 0; }
            ol.interview-steps { margin: .5rem 0; padding-left: 1.5rem; }
            ol.interview-steps > li { margin-bottom: .75rem; }
            ol.interview-steps > li > p { margin: 0 0 .4rem 0; }
            div.interview-buttons { display: flex; flex-wrap: wrap; gap: .4rem; margin: .4rem 0; }
            button.interview-button {
                font: inherit;
                font-size: .9rem;
                padding: .35rem .8rem;
                border: 1px solid #1d4ed8;
                border-radius: 4px;
                background: white;
                color: #1d4ed8;
                cursor: pointer;
            }
            button.interview-button.primary { background: #1d4ed8; color: white; }
            button.interview-button:hover { filter: brightness(.95); }
            button.interview-button:focus-visible, button.interview-link:focus-visible { outline: 2px solid #1e3a8a; outline-offset: 2px; }
            details.interview-tips { margin: .25rem 0 0 0; }
            details.interview-tips ul { margin: .25rem 0; font-size: .9rem; }
            details.interview-prompt summary, details.interview-history summary, details.interview-tips summary, details.interview-prepare summary { cursor: pointer; color: #1d4ed8; font-size: .9rem; }
            pre.interview-prompt-text {
                white-space: pre-wrap;
                font-family: inherit;
                font-size: .85rem;
                line-height: 1.45;
                color: #1f2937;
                background: white;
                border: 1px solid #bfdbfe;
                border-radius: 4px;
                box-shadow: none;
                padding: .6rem .8rem;
                margin: .4rem 0;
                max-height: 20rem;
                overflow: auto;
            }
            textarea.interview-paste {
                box-sizing: border-box;
                width: 100%;
                font-family: ui-monospace, Consolas, monospace;
                font-size: .85rem;
                padding: .5rem;
                border: 1px solid #bfdbfe;
                border-radius: 4px;
            }
            p.interview-status { min-height: 1.2em; margin: .25rem 0; font-size: .9rem; color: #1e40af; }
            p.interview-status.error, p.interview-warning { color: #b45309; }
            dialog.interview-dialog { max-width: 26rem; border: 1px solid #bfdbfe; border-radius: 8px; padding: 1rem 1.25rem; background: white; color: #111827; }
            dialog.interview-dialog h3 { margin: 0 0 .5rem 0; }
            div.interview-qr { width: 14rem; max-width: 100%; margin: .5rem auto; }
            div.interview-qr svg { width: 100%; height: auto; display: block; }
            p.interview-url { font-size: .75rem; color: #4b5563; word-break: break-all; }
            div.interview-results:not(:empty) { border-top: 1px solid #bfdbfe; margin-top: .5rem; padding-top: .5rem; }
            div.interview-results h4 { margin: .25rem 0; }
            p.interview-meta, p.interview-note { font-size: .8rem; color: #4b5563; margin: .5rem 0; }
            div.interview-score { margin: .5rem 0; }
            div.interview-score-head { display: flex; justify-content: space-between; gap: 1rem; font-weight: bold; }
            div.interview-bar { height: .5rem; background: #dbeafe; border-radius: 999px; overflow: hidden; margin: .2rem 0; }
            div.interview-bar span { display: block; height: 100%; background: #1d4ed8; border-radius: 999px; }
            p.interview-score-comment { margin: .2rem 0 0 0; }
            div.interview-overall { border-top: 1px dashed #bfdbfe; margin-top: .5rem; }
            div.interview-quotes blockquote { margin: .25rem 0 .25rem 1rem; font-style: italic; }
            details.interview-history ul { list-style: none; padding-left: .5rem; }
            button.interview-link { font: inherit; font-size: .85rem; background: none; border: none; color: #1d4ed8; cursor: pointer; padding: .1rem 0; text-decoration: underline; }
            button.interview-link[aria-current="true"] { font-weight: bold; text-decoration: none; }
        `
        document.head.append(style)
    }

    function start() {
        const blocks = document.querySelectorAll("div.interview")
        if (!blocks.length) return
        ensureStyles()
        for (const div of blocks) {
            mount(div).catch((error) => console.error("interview: couldn't set up a block", error))
        }
    }

    // exposed for testing in the console
    window.interview = { ...core, start }

    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", start)
    } else {
        start()
    }
})()
