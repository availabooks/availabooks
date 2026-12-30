// Annotation anchoring: describing where a highlight or note sits in a
// chapter, and finding it again after the author revises the text.
//
// Works on a plain text model of the chapter, never on the DOM, so the same
// code runs on the live page (annotations.js), on other chapters fetched to
// look for text that moved, and in Node tests:
//
//     model = annotationAnchor.buildModel([{ id, text, headingId }, ...])
//     { quote, anchor } = annotationAnchor.describe(model, start, end)
//     { start, end, status } = annotationAnchor.locate(model, { quote, anchor }, chapterHash)
//
// The model's text is each block's whitespace-collapsed text joined with "\n";
// start/end are offsets into it. `locate` tries, in order:
//   1. the stored offsets, when the chapter hash is unchanged (nothing moved)
//   2. exact matches of the quote, scored by surrounding text and paragraph
//   3. the surrounding text alone, when it survived but the quote was edited
//   4. a word-level fuzzy match, when most of the quote's words survived
// and returns null when none is good enough — the note is then "orphaned" and
// shown in the Detached notes list with its original paragraph, never dropped.
(function () {
    "use strict"

    const CONTEXT = 32               // characters of prefix/suffix stored with each anchor
    const BLOCK_TEXT_MAX = 2000      // app/src/notes/anchor.ts BLOCK_TEXT_MAX
    const MAX_EXACT_CANDIDATES = 100
    const SHORT_QUOTE = 12           // shorter quotes need surviving context to count as found
    const CONTEXT_MIN = 8            // characters of prefix and suffix that must survive for step 3
    const FUZZY_MIN_WORDS = 3
    const FUZZY_MAX_ERROR = 0.34     // word edits / quote words; more than a third changed = orphaned
    const FUZZY_MAX_WORDS = 400
    const FUZZY_CANDIDATES = 8

    /**
     * Builds the text model from a chapter's blocks in reading order.
     * @param {{ id: string | null, text: string, headingId?: string | null }[]} blocks
     */
    function buildModel(blocks) {
        const out = []
        let text = ""
        for (const block of blocks) {
            if (!block.text) { continue }
            if (text) { text += "\n" }
            const start = text.length
            text += block.text
            out.push({ id: block.id || null, headingId: block.headingId || null, start, end: text.length, text: block.text })
        }
        return { text, blocks: out }
    }

    /** Every whitespace character as a plain space. */
    function spaced(text) {
        return text.replace(/\s/g, " ")
    }

    /** The block containing offset `at`, or the nearest one before it. */
    function blockAt(model, at) {
        let found = model.blocks[0] || null
        for (const block of model.blocks) {
            if (block.start > at) { break }
            found = block
        }
        return found
    }

    /**
     * The quote and anchor for a selection from `start` to `end` in the model.
     * @param {{ text: string, blocks: object[] }} model
     * @param {number} start
     * @param {number} end
     */
    function describe(model, start, end) {
        const block = blockAt(model, start)
        return {
            quote: model.text.slice(start, end),
            anchor: {
                blockId: block ? block.id : null,
                headingId: block ? block.headingId : null,
                prefix: model.text.slice(Math.max(0, start - CONTEXT), start),
                suffix: model.text.slice(end, end + CONTEXT),
                start,
                end,
                blockText: block ? block.text.slice(0, BLOCK_TEXT_MAX) : "",
            },
        }
    }

    /** Characters at the end of `a` that match the end of `b`. */
    function commonSuffix(a, b) {
        let n = 0
        while (n < a.length && n < b.length && a[a.length - 1 - n] === b[b.length - 1 - n]) { n += 1 }
        return n
    }

    /** Characters at the start of `a` that match the start of `b`. */
    function commonPrefix(a, b) {
        let n = 0
        while (n < a.length && n < b.length && a[n] === b[n]) { n += 1 }
        return n
    }

    /** 0..1: how much of the stored prefix and suffix still surround [start, end). */
    function contextScore(model, anchor, start, end) {
        const prefix = anchor.prefix || ""
        const suffix = anchor.suffix || ""
        const before = model.text.slice(Math.max(0, start - prefix.length), start)
        const after = model.text.slice(end, end + suffix.length)
        const total = prefix.length + suffix.length
        if (total === 0) { return 0 }
        return (commonSuffix(prefix, before) + commonPrefix(suffix, after)) / total
    }

    function inOriginalBlock(model, anchor, start) {
        if (!anchor.blockId) { return false }
        const block = blockAt(model, start)
        return Boolean(block && block.id === anchor.blockId && start >= block.start && start < block.end)
    }

    /** Step 2: every exact occurrence of the quote, best surroundings first. */
    function exactMatch(model, quote, anchor) {
        let best = null
        let from = 0
        for (let count = 0; count < MAX_EXACT_CANDIDATES; count++) {
            const index = model.text.indexOf(quote, from)
            if (index === -1) { break }
            from = index + 1
            const end = index + quote.length
            const context = contextScore(model, anchor, index, end)
            const sameBlock = inOriginalBlock(model, anchor, index)
            // Paragraph identity outweighs context; distance only breaks ties.
            const distance = Math.abs(index - (anchor.start || 0)) / Math.max(1, model.text.length)
            const score = (sameBlock ? 2 : 0) + context - distance * 0.1
            if (!best || score > best.score) {
                best = { start: index, end, score, context, sameBlock }
            }
        }
        if (!best) { return null }
        // A short quote ("the", "data") turns up everywhere; only trust it
        // where its paragraph or surroundings survived.
        if (quote.length < SHORT_QUOTE && !best.sameBlock && best.context < 0.3) { return null }
        const unchanged = best.sameBlock || best.context === 1
        return { start: best.start, end: best.end, status: unchanged ? "anchored" : "reanchored" }
    }

    /** Step 3: the stored prefix and suffix both survive, with edited text between them. */
    function contextMatch(model, quote, anchor) {
        const prefix = (anchor.prefix || "").slice(-CONTEXT)
        const suffix = (anchor.suffix || "").slice(0, CONTEXT)
        if (prefix.length < CONTEXT_MIN || suffix.length < CONTEXT_MIN) { return null }
        const maxGap = Math.max(quote.length * 3, 40)
        let best = null
        let from = 0
        for (let count = 0; count < MAX_EXACT_CANDIDATES; count++) {
            const at = model.text.indexOf(prefix, from)
            if (at === -1) { break }
            from = at + 1
            const start = at + prefix.length
            const end = model.text.indexOf(suffix, start)
            if (end === -1 || end - start > maxGap || end === start) { continue }
            const distance = Math.abs(start - (anchor.start || 0))
            if (!best || distance < best.distance) {
                best = { start, end, distance }
            }
        }
        return best ? { start: best.start, end: best.end, status: "reanchored" } : null
    }

    /** Words with their character offsets, lowercased for comparison. */
    function words(text) {
        const out = []
        const pattern = /[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*/gu
        let match
        while ((match = pattern.exec(text))) {
            out.push({ word: match[0].toLowerCase(), start: match.index, end: match.index + match[0].length })
        }
        return out
    }

    /**
     * Best approximate occurrence of `needle` words in `hay[from..to)`:
     * Sellers' algorithm (edit distance with free start and end in the
     * haystack), tracking where each alignment started.
     */
    function alignWords(needle, hay, from, to) {
        const n = needle.length
        let prevCost = new Array(n + 1)
        let prevStart = new Array(n + 1)
        for (let i = 0; i <= n; i++) { prevCost[i] = i; prevStart[i] = from }
        let best = { cost: n, start: from, end: from }
        for (let j = from; j < to; j++) {
            const cost = new Array(n + 1)
            const start = new Array(n + 1)
            cost[0] = 0
            start[0] = j + 1
            for (let i = 1; i <= n; i++) {
                const same = needle[i - 1] === hay[j].word ? 0 : 1
                const diagonal = prevCost[i - 1] + same
                const up = cost[i - 1] + 1
                const left = prevCost[i] + 1
                if (diagonal <= up && diagonal <= left) {
                    cost[i] = diagonal
                    start[i] = i === 1 ? j : prevStart[i - 1]
                } else if (left <= up) {
                    cost[i] = left
                    start[i] = prevStart[i]
                } else {
                    cost[i] = up
                    start[i] = start[i - 1]
                }
            }
            if (cost[n] < best.cost) {
                best = { cost: cost[n], start: start[n], end: j + 1 }
            }
            prevCost = cost
            prevStart = start
        }
        return best
    }

    /** Step 4: most of the quote's words survive, in order, somewhere in the chapter. */
    function fuzzyMatch(model, quote) {
        const needle = words(quote).map((entry) => entry.word)
        if (needle.length < FUZZY_MIN_WORDS || needle.length > FUZZY_MAX_WORDS) { return null }
        const hay = words(model.text)
        if (hay.length === 0) { return null }

        // Each quote word found in the chapter votes for where the quote would start.
        const positions = new Map()
        hay.forEach((entry, index) => {
            if (!positions.has(entry.word)) { positions.set(entry.word, []) }
            positions.get(entry.word).push(index)
        })
        const votes = new Map()
        needle.forEach((word, offset) => {
            const seen = positions.get(word) || []
            if (word.length < 3 || seen.length > 50) { return }
            for (const index of seen) {
                const bucket = Math.floor((index - offset) / 4)
                votes.set(bucket, (votes.get(bucket) || 0) + 1)
            }
        })
        const buckets = [...votes.entries()].sort((a, b) => b[1] - a[1]).slice(0, FUZZY_CANDIDATES)

        let best = null
        for (const [bucket] of buckets) {
            const from = Math.max(0, bucket * 4 - Math.ceil(needle.length / 2))
            const to = Math.min(hay.length, bucket * 4 + needle.length + Math.ceil(needle.length / 2) + 4)
            const found = alignWords(needle, hay, from, to)
            if (found.end > found.start && (!best || found.cost < best.cost)) {
                best = found
            }
        }
        if (!best || best.cost / needle.length > FUZZY_MAX_ERROR) { return null }
        return { start: hay[best.start].start, end: hay[best.end - 1].end, status: "reanchored" }
    }

    /**
     * Finds an annotation in the model.
     * @param {{ text: string, blocks: object[] }} model
     * @param {{ quote: string, anchor: object }} annotation
     * @param {string | null} [chapterHash] - The chapter's current book.json contentHash.
     * @returns {{ start: number, end: number, status: "anchored" | "reanchored" } | null}
     */
    function locate(model, annotation, chapterHash) {
        const quote = annotation.quote || ""
        const anchor = annotation.anchor || {}
        if (!quote) { return null }

        if (chapterHash && anchor.chapterHash === chapterHash && model.text.slice(anchor.start, anchor.end) === quote) {
            return { start: anchor.start, end: anchor.end, status: "anchored" }
        }
        // A note brought in from another copy of the book (notes-store.js importBook) has single spaces where this
        // model has a line break between blocks. One character each, so the offsets are the same either way.
        const flat = { text: spaced(model.text), blocks: model.blocks }
        const around = { ...anchor, prefix: spaced(anchor.prefix || ""), suffix: spaced(anchor.suffix || "") }
        return exactMatch(flat, spaced(quote), around) || contextMatch(flat, spaced(quote), around) || fuzzyMatch(flat, quote)
    }

    window.annotationAnchor = { buildModel, describe, locate, words, CONTEXT }
})()
