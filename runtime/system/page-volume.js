// Page volume: one volume and one mute for every sound on the page. The narration bar's
// slider and mute button (audio-player.js) set it, and the things that make sound listen:
// chapter narration and tutor lessons (tutor.js). Readers keep their setting through syncedStorage, so it follows
// them from chapter to chapter and, for signed-in readers, between devices.
//
//     availaVolume.get()              // { volume: 0..1, muted: boolean }
//     availaVolume.effective()        // what to play at: 0 when muted, else the volume
//     availaVolume.set({ volume: .5 }) // change either field; saves and tells everyone
//     availaVolume.subscribe(fn)      // fn(state) now and on every change; returns unsubscribe
//     availaVolume.ensurePanel()      // a small volume-only bar, when the page has no narration bar
//
// Also fires "availavolume:change" on document, for scripts that prefer events.
//
// Loaded by template.html after synced-storage.js and before system.js.
(function () {
    "use strict"

    if (window.availaVolume) return

    const KEY = "audio-volume"     // a syncedStorage key (feature name, lowercase)
    const listeners = []
    let state = { volume: 1, muted: false }
    let store = null

    /**
     * A well-formed state from anything stored or passed in.
     * @param {unknown} value - Possibly missing or damaged saved state.
     */
    function clean(value) {
        const source = value && typeof value === "object" ? value : {}
        const volume = Number(source.volume)
        return {
            volume: Number.isFinite(volume) ? Math.min(1, Math.max(0, volume)) : 1,
            muted: Boolean(source.muted),
        }
    }

    function snapshot() {
        return { volume: state.volume, muted: state.muted }
    }

    function notify() {
        for (const listener of listeners.slice()) {
            try { listener(snapshot()) } catch (error) { console.error("page-volume: a listener failed", error) }
        }
        document.dispatchEvent(new CustomEvent("availavolume:change", { detail: snapshot() }))
    }

    /**
     * Moves to a new state, saving it when it came from this page.
     * @param {unknown} next - The new state.
     * @param {boolean} save - Whether to write it to storage.
     */
    function apply(next, save) {
        const cleaned = clean(next)
        if (cleaned.volume === state.volume && cleaned.muted === state.muted) return
        state = cleaned
        if (save && store) store.set(snapshot())
        notify()
    }

    if (window.syncedStorage) {
        try {
            store = window.syncedStorage.define(KEY, {
                initial: () => ({ volume: 1, muted: false }),
                merge: "newest",
                validate: (value) => Boolean(value) && typeof value.volume === "number"
                    && value.volume >= 0 && value.volume <= 1 && typeof value.muted === "boolean",
            })
            state = clean(store.get())
            store.subscribe((value) => apply(value, false))
        } catch (error) {
            store = null
        }
    }

    function subscribe(listener) {
        listeners.push(listener)
        try { listener(snapshot()) } catch (error) { console.error("page-volume: a listener failed", error) }
        return () => {
            const at = listeners.indexOf(listener)
            if (at !== -1) listeners.splice(at, 1)
        }
    }

    function icon() {
        if (state.muted || state.volume === 0) return "volume_off"
        return state.volume < 0.5 ? "volume_down" : "volume_up"
    }

    /**
     * Shows a small volume-only bar for pages with sound but no narration bar (a tutor lesson
     * on its own). audio-player.js removes it if it adds the full bar.
     */
    function ensurePanel() {
        if (document.getElementById("audio-player") || document.getElementById("audio-volume-bar")) return
        if (!document.body) {
            document.addEventListener("DOMContentLoaded", ensurePanel, { once: true })
            return
        }
        const bar = document.createElement("div")
        bar.id = "audio-volume-bar"
        bar.innerHTML = `
            <button type="button" class="audio-volume-mute material-symbols-outlined" aria-pressed="false" aria-label="Mute">volume_up</button>
            <input type="range" class="audio-volume-slider" min="0" max="1" step="0.05" value="1" aria-label="Volume" />
        `
        document.body.appendChild(bar)
        const button = bar.querySelector(".audio-volume-mute")
        const slider = bar.querySelector(".audio-volume-slider")
        button.addEventListener("click", () => set({ muted: !state.muted }))
        slider.addEventListener("input", () => set({ volume: Number(slider.value), muted: false }))
        const stop = subscribe(() => {
            if (!bar.isConnected) { stop(); return }
            button.textContent = icon()
            button.setAttribute("aria-pressed", String(state.muted))
            button.setAttribute("aria-label", state.muted ? "Unmute" : "Mute")
            slider.value = String(state.volume)
        })
    }

    function set(partial) {
        apply(Object.assign(snapshot(), partial), true)
    }

    window.availaVolume = Object.freeze({
        get: snapshot,
        effective: () => (state.muted ? 0 : state.volume),
        set,
        subscribe,
        ensurePanel,
    })
})()
