// Chapter audio narration: plays per-paragraph clips declared in the page's
// #audio-manifest script tag (see tools/author/core/html.js's
// injectChapterAudio), highlighting whichever paragraph is currently playing
// and auto-advancing to the next clip. The manifest lists every narratable
// paragraph in the chapter, not just narrated ones — clips are uploaded
// directly to /audio/<slug>/<id>.mp3 by an external tool at any time, so
// whether a given one actually exists yet is a runtime question this script
// answers itself (a load check before showing the bar at all, and skipping
// forward past any clip that 404s during playback), not something baked in
// at build time. No-ops entirely when the page has no manifest.
(async function () {
    const manifestEl = document.getElementById("audio-manifest")
    if (!manifestEl) { return }

    /** @type {{id: string, src: string}[]} */
    let clips
    try {
        clips = JSON.parse(manifestEl.textContent)
    } catch (err) {
        console.warn("audio-player: could not parse #audio-manifest", err)
        return
    }
    if (!Array.isArray(clips) || clips.length === 0) { return }

    // Clips live in R2 at audio.availabooks.org, a copy of each book repo's
    // `audio` branch (github.com/availabooks/availabooks, site/scripts/audio.mjs). A plain
    // <audio> element needs no CORS, so every page loads them from there. A
    // clip that is not there yet can still play from the same path on this
    // page, which is how a local preview hears a line before it is copied.
    const CLIP_ORIGIN = "https://audio.availabooks.org"

    // A book whose clips are served from its own Pages site says where they
    // are, relative to this page (tools/author/core/audioHost.js). The
    // manifest srcs stay /audio/<slug>/<id>.mp3; only the file name is kept.
    const clipBaseMeta = document.querySelector('meta[name="availabooks-clip-base"]')
    const pagesClipBase = clipBaseMeta ? new URL(clipBaseMeta.getAttribute("content") || "audio/", document.baseURI).href : ""

    // A page may name another copy of the clips (book-tools' builder named the
    // book's GitHub Pages beta), for a clip audio.availabooks.org lacks. The
    // current build doesn't, so this only serves pages built before it.
    const clipFallbackMeta = document.querySelector('meta[name="availabooks-clip-fallback"]')
    const fallbackClipBase = clipFallbackMeta ? clipFallbackMeta.getAttribute("content") || "" : ""

    /**
     * The same clip path on this page, when the production file is missing.
     * @param {string} src - The production clip URL.
     */
    function previewClipSrc(src) {
        if (!src.startsWith(`${CLIP_ORIGIN}/`)) return ""
        if (window.location.origin === CLIP_ORIGIN) return ""
        return new URL(src.slice(CLIP_ORIGIN.length), window.location.origin).href
    }

    /**
     * Where a clip plays from, and where to try, in order, if that fails: the
     * book's own site then R2 for a book served from Pages; otherwise R2, then
     * the book's Pages copy, then this page's origin.
     * @param {string} src - A manifest src.
     */
    function clipSources(src) {
        if (!src.startsWith("/")) return { src, fallbacks: [] }
        const r2 = CLIP_ORIGIN + src
        const file = src.split("/").pop()
        if (pagesClipBase) return { src: pagesClipBase + file, fallbacks: [r2] }
        const fallbacks = [fallbackClipBase ? fallbackClipBase + file : "", previewClipSrc(r2)]
        return { src: r2, fallbacks: fallbacks.filter((url) => url && url !== r2) }
    }
    clips = clips.map((clip) => ({ ...clip, ...clipSources(clip.src) }))

    /**
     * Switches a clip to its next fallback source. Returns the new src, or ""
     * when there is none left to try.
     * @param {{src: string, fallbacks?: string[]} | undefined} clip
     */
    function useFallback(clip) {
        if (!clip || !clip.fallbacks || clip.fallbacks.length === 0) return ""
        clip.src = clip.fallbacks.shift()
        return clip.src
    }

    /**
     * Whether src loads as playable audio. Uses a throwaway <audio> element
     * rather than fetch HEAD: it needs no CORS on a cross-origin clip, and a
     * 200 HTML fallback page fails it instead of passing for a clip.
     * @param {string} src - A clip URL.
     * @returns {Promise<boolean>}
     */
    function clipLoads(src) {
        return new Promise((resolve) => {
            const probe = new Audio()
            probe.preload = "metadata"
            const done = (ok) => {
                probe.removeAttribute("src")
                resolve(ok)
            }
            probe.addEventListener("loadedmetadata", () => done(true), { once: true })
            probe.addEventListener("error", () => done(false), { once: true })
            probe.src = src
        })
    }

    // Narration is authored front-to-back, but the very first manifest
    // entry is now often something nobody will ever record (e.g. every
    // chapter's own title heading, now that headings are narratable too) —
    // so "is clip 1 there" is no longer a safe stand-in for "has this
    // chapter been started." Instead, probe leading clips (bounded and in
    // parallel — cheap, but not unbounded on a long chapter) until one
    // actually exists, and start there. No hit within the bound means no
    // bar, rather than one that does nothing.
    const PROBE_LIMIT = Math.min(8, clips.length)
    // A clip that only a fallback has counts too (R2 for a book served from
    // Pages, the Pages copy for one on availabooks.org, this page in a preview).
    const found = await Promise.all(clips.slice(0, PROBE_LIMIT).map(async (clip) => {
        if (await clipLoads(clip.src)) return true
        while (clip.fallbacks.length) {
            if (await clipLoads(useFallback(clip))) return true
        }
        return false
    }))
    const startIndex = found.indexOf(true)
    if (startIndex === -1) { return }

    /**
     * The element narrating clip id — a dedicated data-audio-id attribute,
     * not the plain id (some narratable elements, e.g. headings, already
     * carry a real id for anchor navigation).
     * @param {string} id - A manifest entry's id.
     */
    function narrationEl(id) {
        return document.querySelector(`[data-audio-id="${CSS.escape(id)}"]`)
    }

    /**
     * The paragraph a clip's element is one part of, or null for a whole
     * block. A long paragraph is narrated as several clips, each a
     * `span.audio-chunk` (tools/author/core/html.js's wrapAudioChunks).
     * @param {Element} el - A clip's element.
     */
    function readingParent(el) {
        return el.classList.contains("audio-chunk") ? el.parentElement : null
    }

    // Blocks the reader works through rather than listens to: a RECAP
    // (recap.js) and an EPIC interview (interview.js). They have no clip of
    // their own, so narration running on through them would talk over the
    // reader's work. Playing on its own, the narrator stops at each one with
    // the clip after it loaded; pressing play carries on from there.
    const STOP_BLOCK_SELECTOR = "div.recap, div.knowledge-check, div.interview"

    /**
     * Clip index → the stop block that comes just before that clip's
     * element. A clip with no element of its own (a chapter act's line)
     * never starts a gate; the next clip that has one does.
     */
    const stopBefore = new Map()
    {
        const stops = Array.from(document.querySelectorAll(STOP_BLOCK_SELECTOR))
            .filter((block) => !block.parentElement || !block.parentElement.closest(STOP_BLOCK_SELECTOR))
        let lastEl = null
        let s = 0
        clips.forEach((clip, i) => {
            const el = narrationEl(clip.id)
            if (!el) return
            let gate = null
            while (s < stops.length && (stops[s].compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING)) {
                // Before el, and (since stops run in document order) after lastEl.
                if (!lastEl || (lastEl.compareDocumentPosition(stops[s]) & Node.DOCUMENT_POSITION_FOLLOWING)) {
                    gate = gate || stops[s]
                }
                s += 1
            }
            if (gate) stopBefore.set(i, gate)
            lastEl = el
        })
    }

    // Fetches the clip after i ahead of time, so the next part of a long
    // paragraph starts without a pause. Clips are served as immutable, so
    // the browser keeps this copy for when the player asks for it.
    const preloader = new Audio()
    preloader.preload = "auto"
    preloader.muted = true

    /** @param {number} i - The clip now current. */
    function preloadAfter(i) {
        const next = clips[i + 1]
        if (next && preloader.src !== next.src) { preloader.src = next.src }
    }

    const SPEEDS = [1, 1.25, 1.5, 1.75, 2, 0.75]

    let index = 0
    let playing = false
    let consecutiveErrors = 0
    let speedIndex = 0
    const MAX_CONSECUTIVE_ERRORS = 3
    const audio = new Audio()

    // This bar replaces the small volume-only bar (page-volume.js) a tutor lesson
    // may have put up while the clips were being checked.
    const volumeOnlyBar = document.getElementById("audio-volume-bar")
    if (volumeOnlyBar) { volumeOnlyBar.remove() }

    const bar = document.createElement("div")
    bar.id = "audio-player"
    bar.innerHTML = `
        <button type="button" class="audio-player-prev material-symbols-outlined" aria-label="Previous paragraph">skip_previous</button>
        <button type="button" class="audio-player-toggle material-symbols-outlined" aria-pressed="false" aria-label="Play chapter narration">play_arrow</button>
        <button type="button" class="audio-player-next material-symbols-outlined" aria-label="Next paragraph">skip_next</button>
        <span class="audio-player-status"></span>
        <button type="button" class="audio-player-speed" aria-label="Playback speed">1&times;</button>
        <button type="button" class="audio-player-volume material-symbols-outlined" aria-pressed="false" aria-label="Mute">volume_up</button>
        <input type="range" class="audio-player-volume-slider" min="0" max="1" step="0.05" value="1" aria-label="Volume" />
        <button type="button" class="audio-player-close material-symbols-outlined" aria-label="Hide narration player">close</button>
    `
    document.body.appendChild(bar)

    const reopenButton = document.createElement("button")
    reopenButton.type = "button"
    reopenButton.id = "audio-player-reopen"
    reopenButton.className = "material-symbols-outlined"
    reopenButton.setAttribute("aria-label", "Show narration player")
    reopenButton.textContent = "headphones"
    reopenButton.hidden = true
    document.body.appendChild(reopenButton)

    const prevButton = bar.querySelector(".audio-player-prev")
    const toggleButton = bar.querySelector(".audio-player-toggle")
    const nextButton = bar.querySelector(".audio-player-next")
    const statusEl = bar.querySelector(".audio-player-status")
    const speedButton = bar.querySelector(".audio-player-speed")
    const volumeButton = bar.querySelector(".audio-player-volume")
    const volumeSlider = bar.querySelector(".audio-player-volume-slider")
    const closeButton = bar.querySelector(".audio-player-close")

    // Bumped when a skip or a failed start should ignore an in-flight play or
    // a clip that already ended and is waiting on a chapter act.
    let playEpoch = 0
    let navEpoch = 0
    // The chapter was playing when a tool asked it to stop, and which tool asked ("tool" when it
    // did not say). Only that tool finishing lets narration continue at the next paragraph, so a
    // request left over from one tool can't be answered by another.
    let resumeBy = null
    // The clip ended and a chapter act is still running, so the advance is on hold.
    let heldAtEnd = false

    /**
     * The clip the player is on, plus whether audio is running.
     * Duration is 0 until the browser has read the file.
     */
    function playbackDetail() {
        const clip = clips[index]
        const duration = Number.isFinite(audio.duration) && audio.duration > 0
            ? Math.round(audio.duration * 1000)
            : 0
        return {
            id: clip.id,
            index,
            duration,
            playing,
            rate: audio.playbackRate || 1,
        }
    }

    /**
     * Tells the chapter walk (tutor.js) what the narration bar is doing.
     * @param {string} name - Event name, such as "availaaudio:clip".
     * @param {object} [extra] - Fields merged into the event detail.
     */
    function emitAudio(name, extra) {
        document.dispatchEvent(new CustomEvent(name, { detail: Object.assign(playbackDetail(), extra || {}) }))
    }

    /**
     * Loads clip i: moves the "now-reading" highlight, updates the status
     * text, and points audio.src at the new clip (without starting playback).
     * @param {number} i - Clip index to make current.
     */
    function loadClip(i, { scroll = true } = {}) {
        const previous = clips[index]
        if (previous) {
            const previousEl = narrationEl(previous.id)
            if (previousEl) {
                previousEl.classList.remove("now-reading")
                const previousParent = readingParent(previousEl)
                if (previousParent) { previousParent.classList.remove("now-reading-parent") }
            }
        }
        index = i
        const clip = clips[index]
        statusEl.textContent = `${index + 1} of ${clips.length}`
        // Not just index === 0: anything before startIndex is the leading
        // gap of un-narrated clips (e.g. the chapter's own title heading)
        // this player already skipped past on load — "previous" shouldn't
        // walk back into it and get stuck on a clip that 404s.
        prevButton.disabled = index <= startIndex
        nextButton.disabled = index === clips.length - 1
        audio.src = clip.src
        audio.playbackRate = SPEEDS[speedIndex]
        const currentEl = narrationEl(clip.id)
        preloadAfter(index)
        if (currentEl) {
            currentEl.classList.add("now-reading")
            const parent = readingParent(currentEl)
            if (parent) { parent.classList.add("now-reading-parent") }
            if (scroll) { showAboveBar(currentEl) }
        }
    }

    /**
     * The lowest point of the window the player's controls leave uncovered.
     */
    function visibleBottom() {
        const control = !bar.hidden ? bar : (!reopenButton.hidden ? reopenButton : null)
        if (!control) return window.innerHeight
        const top = control.getBoundingClientRect().top
        return top > 0 ? Math.min(window.innerHeight, top - 8) : window.innerHeight
    }

    /**
     * Scrolls el into the part of the window the player's controls don't
     * cover, unless it is already there. A block taller than that space is
     * lined up by its top, so the reading starts in view.
     * @param {Element} el - The element being read, or a block to show.
     * @param {"center" | "start"} [align] - Where to put el when it moves.
     */
    function showAboveBar(el, align = "center") {
        const rect = el.getBoundingClientRect()
        const top = visibleTop()
        const bottom = visibleBottom()
        if (rect.top >= top && rect.bottom <= bottom) return
        const room = Math.max(bottom - top, 0)
        const offset = align === "start" || rect.height > room * 0.8
            ? Math.min(room * 0.15, 80)
            : (room - rect.height) / 2
        window.scrollTo({ top: window.scrollY + rect.top - top - offset, behavior: "smooth" })
    }

    /** The highest point of the window below the chapter's fixed header. */
    function visibleTop() {
        const header = document.querySelector(".entry-header")
        if (!header) return 0
        const rect = header.getBoundingClientRect()
        return rect.bottom > 0 && rect.top <= 0 && getComputedStyle(header).position === "fixed" ? rect.bottom + 8 : 0
    }

    function setPlaying(next) {
        playing = next
        toggleButton.textContent = playing ? "pause" : "play_arrow"
        toggleButton.setAttribute("aria-pressed", String(playing))
        toggleButton.setAttribute("aria-label", playing ? "Pause chapter narration" : "Play chapter narration")
    }

    function play() {
        resumeBy = null
        setPlaying(true)
        statusEl.textContent = `${index + 1} of ${clips.length}`
        // Only one voice at a time: a playing tutor lesson (tutor.js) stops talking.
        document.dispatchEvent(new CustomEvent("availatutor:pause-request"))
        // loadClip points at the clip's first source. If that already failed while paused, use
        // its fallback copy from now on, rather than waiting on a load that will not come.
        if (audio.error) {
            const fallback = useFallback(clips[index])
            if (fallback) { audio.src = fallback }
        }
        if (audio.ended) {
            if (heldAtEnd) {
                // The clip finished and a chapter act is holding the advance.
                // Resume that act instead of replaying the sentence.
                emitAudio("availaaudio:clip")
                return
            }
            // Finished with nothing holding it: carry on to the next paragraph, or replay the
            // last one when the chapter has run out.
            if (index + 1 < clips.length) { loadClip(index + 1) } else { audio.currentTime = 0 }
        }
        const epoch = ++playEpoch
        // Asked for straight away, inside the reader's click: some browsers only allow play() from
        // a gesture, and some (iOS Safari) don't load a clip until play() is called, so waiting for
        // it to load first would wait forever.
        const started = audio.play()
        const failed = (err) => {
            if (epoch !== playEpoch) return
            console.warn("audio-player: could not play", err)
            setPlaying(false)
            statusEl.textContent = `${index + 1} of ${clips.length} · couldn't play this clip`
            // The "N of M" line changes every paragraph, so it isn't a live region;
            // say only the problems aloud (announce() is in system.js).
            if (typeof announce === "function") announce("Narration couldn't play this paragraph.")
        }
        // Tell the chapter walk only once the voice has actually started.
        if (started && typeof started.then === "function") {
            started.then(() => {
                if (epoch !== playEpoch || !playing) return
                emitAudio("availaaudio:clip")
            }).catch(failed)
        } else {
            emitAudio("availaaudio:clip")
        }
    }

    function pause() {
        playEpoch += 1
        setPlaying(false)
        audio.pause()
        emitAudio("availaaudio:paused")
    }

    /**
     * Jumps directly to clip i (a manual paragraph skip, as opposed to
     * advance()'s "ran off the end of a clip" progression) — keeps playing
     * if already playing, otherwise leaves it loaded and paused.
     * @param {number} i - Clip index to jump to.
     */
    function skipTo(i) {
        if (i < 0 || i >= clips.length) { return }
        resumeBy = null
        playEpoch += 1
        navEpoch += 1
        consecutiveErrors = 0
        loadClip(i)
        emitAudio("availaaudio:skip")
        if (playing) { play() }
    }

    /**
     * Advances to the next clip and keeps playing, or stops at the end of
     * the chapter.
     */
    function advance() {
        if (index + 1 >= clips.length) {
            pause()
            // The chapter's narration is done: fold the bar down to its
            // headphones button, out of the way of the end of the chapter.
            minimize()
            return
        }
        const next = index + 1
        const stop = stopBefore.get(next)
        if (stop) {
            // A RECAP or EPIC block comes next: stop for the reader to work
            // through it. The clip after it is loaded, so play carries on there.
            pause()
            loadClip(next, { scroll: false })
            emitAudio("availaaudio:clip")
            showAboveBar(stop, "start")
            statusEl.textContent = `${index + 1} of ${clips.length} · paused · press play to go on`
            return
        }
        loadClip(next)
        play()
    }

    /** Hides the bar behind its headphones button. */
    function minimize() {
        bar.hidden = true
        reopenButton.hidden = false
    }

    /** Shows the bar again. */
    function restore() {
        reopenButton.hidden = true
        bar.hidden = false
    }

    // ...and the other way round: a tutor lesson starting stops chapter narration.
    document.addEventListener("availatutor:play", () => { if (playing) { pause() } })
    /**
     * Who sent a pause-request or resume. Tools that name themselves ({ detail: { by } }) are
     * paired with themselves; the rest share one name.
     * @param {CustomEvent} event - availaaudio:pause-request or availaaudio:resume.
     */
    function requester(event) {
        return (event.detail && event.detail.by) || "tool"
    }
    // A tool wants the narrator quiet (a chapter act's tool was touched, a knowledge check
    // started): stop the voice the same way a pause does, and remember who asked.
    document.addEventListener("availaaudio:pause-request", (event) => {
        if (!playing) return
        resumeBy = requester(event)
        pause()
    })
    document.addEventListener("availaaudio:resume", (event) => {
        if (resumeBy === null || requester(event) !== resumeBy) return
        resumeBy = null
        advance()
    })

    // Undo in a chapter act puts the tools back to the start of the paragraph; the voice goes back
    // to the start of it too, so pressing play begins both together.
    document.addEventListener("availaaudio:rewind", () => {
        try { audio.currentTime = 0 } catch (error) { /* nothing loaded yet: it starts at the beginning anyway */ }
    })

    audio.addEventListener("ended", async () => {
        const navAtEnd = navEpoch
        const endedIndex = index
        consecutiveErrors = 0
        const waits = []
        document.dispatchEvent(new CustomEvent("availaaudio:before-advance", {
            detail: {
                ...playbackDetail(),
                /**
                 * Keeps the next paragraph from starting until promise settles.
                 * @param {Promise<void>} promise - The chapter act still running.
                 */
                waitUntil(promise) {
                    if (promise && typeof promise.then === "function") waits.push(promise)
                },
            },
        }))
        heldAtEnd = waits.length > 0
        try {
            await Promise.all(waits)
        } catch (error) {
            // A cancelled act should not trap the reader on this paragraph.
        }
        if (navEpoch === navAtEnd) { heldAtEnd = false }
        if (navEpoch !== navAtEnd || !playing || index !== endedIndex) return
        advance()
    })

    // A clip that hasn't been uploaded yet (or was removed) 404s here.
    // Try the clip's fallbacks first (R2 for a book served from Pages; the
    // book's Pages copy, then this page's origin otherwise, so a preview does
    // not jump past a knowledge check whose spoken line is only local so far).
    // Then skip rather than getting stuck, but give up after a run of
    // failures instead of racing silently through the rest of the chapter.
    audio.addEventListener("error", () => {
        if (!playing) { return }
        // Keep using the fallback copy for the clip, so coming back to it doesn't hit the 404 again.
        const fallback = useFallback(clips[index])
        if (fallback) {
            audio.src = fallback
            play()
            return
        }
        playEpoch += 1
        consecutiveErrors += 1
        if (consecutiveErrors >= MAX_CONSECUTIVE_ERRORS) {
            pause()
            statusEl.textContent = `${index + 1} of ${clips.length} · no audio for the next paragraphs yet`
            if (typeof announce === "function") announce("Narration stopped: there's no audio for the next paragraphs yet.")
            return
        }
        advance()
    })

    toggleButton.addEventListener("click", () => {
        if (playing) { pause() } else { play() }
    })

    prevButton.addEventListener("click", () => { skipTo(index - 1) })
    nextButton.addEventListener("click", () => { skipTo(index + 1) })

    speedButton.addEventListener("click", () => {
        speedIndex = (speedIndex + 1) % SPEEDS.length
        const speed = SPEEDS[speedIndex]
        audio.playbackRate = speed
        speedButton.textContent = `${speed}×`
        speedButton.setAttribute("aria-label", `Playback speed: ${speed} times. Tap to change.`)
        document.dispatchEvent(new CustomEvent("availaaudio:rate", { detail: { rate: speed } }))
    })

    /** Reflects audio.muted / audio.volume onto the volume button's icon and label. */
    function updateVolumeIcon() {
        const silent = audio.muted || audio.volume === 0
        volumeButton.textContent = silent ? "volume_off" : (audio.volume < 0.5 ? "volume_down" : "volume_up")
        volumeButton.setAttribute("aria-pressed", String(audio.muted))
        volumeButton.setAttribute("aria-label", audio.muted ? "Unmute" : "Mute")
    }

    // These two controls are the page's master volume (page-volume.js): they also set the
    // level of tutor lessons. Without it they only touch this bar's clips.
    const pageVolume = window.availaVolume

    volumeSlider.addEventListener("input", () => {
        if (pageVolume) {
            pageVolume.set({ volume: Number(volumeSlider.value), muted: false })
            return
        }
        audio.volume = Number(volumeSlider.value)
        audio.muted = false
        updateVolumeIcon()
    })

    volumeButton.addEventListener("click", () => {
        if (pageVolume) {
            pageVolume.set({ muted: !pageVolume.get().muted })
            return
        }
        audio.muted = !audio.muted
        updateVolumeIcon()
    })

    // Follow the page volume, including changes made elsewhere (another tab, a signed-in device).
    if (pageVolume) {
        pageVolume.subscribe((state) => {
            audio.volume = state.volume
            audio.muted = state.muted
            volumeSlider.value = String(state.volume)
            updateVolumeIcon()
        })
    }

    closeButton.addEventListener("click", minimize)
    reopenButton.addEventListener("click", restore)

    // Callouts whose label is an inline ::before on their first paragraph
    // (see css.css) — .objectives' label is a block ::before on the div itself.
    const INLINE_LABEL_CALLOUTS = ["note", "tip", "term", "caution", "review"]

    /**
     * The narratable element a click should make current, or null: a
     * heading via its section number, or a callout via its label. The
     * labels are CSS ::before content with no DOM node of their own (a click
     * on one lands on its owner element), so they're hit-tested by position.
     * @param {MouseEvent} event - A document click.
     */
    function narrationTarget(event) {
        const target = event.target
        if (!(target instanceof Element)) { return null }

        // While the narration plays, a click on part of a long paragraph
        // jumps there — but not a click that ends a text selection.
        const chunk = target.closest(".audio-chunk[data-audio-id]")
        if (chunk) {
            const selection = window.getSelection()
            return playing && !(selection && !selection.isCollapsed) ? chunk : null
        }

        const sectionNumber = target.closest(".header-section-number")
        if (sectionNumber) { return sectionNumber.closest("[data-audio-id]") }

        if (target.matches(".objectives[data-audio-id]")) {
            const first = target.firstElementChild
            if (!first || event.clientY < first.getBoundingClientRect().top) { return target }
            return null
        }

        const paragraph = target.closest("blockquote p:first-child")
        const callout = paragraph && paragraph.closest("[data-audio-id]")
        if (!callout || !INLINE_LABEL_CALLOUTS.some((name) => callout.classList.contains(name))) { return null }
        // The label sits on the same line as, and left of, the paragraph's
        // first real character.
        const walker = document.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT)
        let text = walker.nextNode()
        while (text && !text.textContent.trim()) { text = walker.nextNode() }
        if (!text) { return null }
        const offset = text.textContent.search(/\S/)
        const range = document.createRange()
        range.setStart(text, offset)
        range.setEnd(text, offset + 1)
        const rect = range.getClientRects()[0]
        if (!rect) { return null }
        const onLabel = event.clientY >= rect.top && event.clientY <= rect.bottom && event.clientX < rect.left
        return onLabel ? callout : null
    }

    // Same as the skip buttons (skipTo keeps playing only if already playing).
    // A page being edited (data-reader-tools="off", Author Tools' Edit in the preview): clicks are for editing.
    document.addEventListener("click", (event) => {
        if (document.documentElement.dataset.readerTools === "off") { return }
        const el = narrationTarget(event)
        if (!el) { return }
        const i = clips.findIndex((clip) => clip.id === el.dataset.audioId)
        if (i === -1) { return }
        if (bar.hidden) { restore() }
        skipTo(i)
    })

    // Lets css.css show section numbers and callout labels as clickable
    // only on pages that actually have narration.
    document.body.classList.add("has-narration")

    updateVolumeIcon()
    loadClip(startIndex)
    emitAudio("availaaudio:clip")
})()
