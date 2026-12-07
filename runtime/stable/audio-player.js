// Chapter audio narration: plays per-paragraph clips declared in the page's
// #audio-manifest script tag (see tools/author-tools/html.js's
// injectChapterAudio), highlighting whichever paragraph is currently playing
// and auto-advancing to the next clip. The manifest lists every narratable
// paragraph in the chapter, not just narrated ones — clips are uploaded
// directly to /audio/<slug>/<id>.mp3 by an external tool at any time, so
// whether a given one actually exists yet is a runtime question this script
// answers itself (a HEAD check before showing the bar at all, and skipping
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

    // Narration is authored front-to-back, but the very first manifest
    // entry is now often something nobody will ever record (e.g. every
    // chapter's own title heading, now that headings are narratable too) —
    // so "is clip 1 there" is no longer a safe stand-in for "has this
    // chapter been started." Instead, probe leading clips (HEAD, bounded
    // and in parallel — cheap, but not unbounded on a long chapter) until
    // one actually exists, and start there. No hit within the bound means
    // no bar, rather than one that does nothing.
    const PROBE_LIMIT = Math.min(8, clips.length)
    let startIndex = -1
    try {
        const found = await Promise.all(
            clips.slice(0, PROBE_LIMIT).map((clip) =>
                fetch(clip.src, { method: "HEAD" }).then((r) => r.ok).catch(() => false)
            )
        )
        startIndex = found.indexOf(true)
    } catch (err) {
        startIndex = -1
    }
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

    const SPEEDS = [1, 1.25, 1.5, 1.75, 2, 0.75]

    let index = 0
    let playing = false
    let consecutiveErrors = 0
    let speedIndex = 0
    const MAX_CONSECUTIVE_ERRORS = 3
    const audio = new Audio()

    const bar = document.createElement("div")
    bar.id = "audio-player"
    bar.innerHTML = `
        <button type="button" class="audio-player-prev material-symbols-outlined" aria-label="Previous paragraph">skip_previous</button>
        <button type="button" class="audio-player-toggle material-symbols-outlined" aria-pressed="false" aria-label="Play chapter narration">play_arrow</button>
        <button type="button" class="audio-player-next material-symbols-outlined" aria-label="Next paragraph">skip_next</button>
        <span class="audio-player-status"></span>
        <button type="button" class="audio-player-speed" aria-label="Playback speed">1&times;</button>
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
    const closeButton = bar.querySelector(".audio-player-close")

    /**
     * Loads clip i: moves the "now-reading" highlight, updates the status
     * text, and points audio.src at the new clip (without starting playback).
     * @param {number} i - Clip index to make current.
     */
    function loadClip(i) {
        const previous = clips[index]
        if (previous) {
            const previousEl = narrationEl(previous.id)
            if (previousEl) { previousEl.classList.remove("now-reading") }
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
        if (currentEl) {
            currentEl.classList.add("now-reading")
            const rect = currentEl.getBoundingClientRect()
            const inView = rect.top >= 0 && rect.bottom <= window.innerHeight
            if (!inView) {
                currentEl.scrollIntoView({ behavior: "smooth", block: "center" })
            }
        }
    }

    function setPlaying(next) {
        playing = next
        toggleButton.textContent = playing ? "pause" : "play_arrow"
        toggleButton.setAttribute("aria-pressed", String(playing))
        toggleButton.setAttribute("aria-label", playing ? "Pause chapter narration" : "Play chapter narration")
    }

    function play() {
        setPlaying(true)
        audio.play().catch((err) => {
            console.warn("audio-player: could not play", err)
            setPlaying(false)
        })
    }

    function pause() {
        setPlaying(false)
        audio.pause()
    }

    /**
     * Jumps directly to clip i (a manual paragraph skip, as opposed to
     * advance()'s "ran off the end of a clip" progression) — keeps playing
     * if already playing, otherwise leaves it loaded and paused.
     * @param {number} i - Clip index to jump to.
     */
    function skipTo(i) {
        if (i < 0 || i >= clips.length) { return }
        consecutiveErrors = 0
        loadClip(i)
        if (playing) { play() }
    }

    /**
     * Advances to the next clip and keeps playing, or stops at the end of
     * the chapter.
     */
    function advance() {
        if (index + 1 >= clips.length) {
            pause()
            return
        }
        loadClip(index + 1)
        play()
    }

    audio.addEventListener("ended", () => {
        consecutiveErrors = 0
        advance()
    })

    // A clip that hasn't been uploaded yet (or was removed) 404s here —
    // skip it rather than getting stuck, but give up after a run of
    // failures instead of racing silently through the rest of the chapter.
    audio.addEventListener("error", () => {
        if (!playing) { return }
        consecutiveErrors += 1
        if (consecutiveErrors >= MAX_CONSECUTIVE_ERRORS) {
            pause()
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
    })

    closeButton.addEventListener("click", () => {
        bar.hidden = true
        reopenButton.hidden = false
    })

    reopenButton.addEventListener("click", () => {
        reopenButton.hidden = true
        bar.hidden = false
    })

    loadClip(startIndex)
})()
