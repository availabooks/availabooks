// Tests for system-files/dev/page-volume.js, the shared volume the narration bar and tutor
// lessons follow. jsdom is installed in tools/modules; without it these skip.
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import path from "node:path"
import { afterEach, beforeEach, describe, it } from "node:test"
import { fileURLToPath } from "node:url"

const here = path.dirname(fileURLToPath(import.meta.url))
const SOURCE = readFileSync(path.resolve(here, "../../system-files/dev/page-volume.js"), "utf8")

let JSDOM = null
try {
    JSDOM = createRequire(path.resolve(here, "../../modules/package.json"))("jsdom").JSDOM
} catch {
    // not installed
}
const SKIP = JSDOM ? false : "jsdom is not installed (run npm install in tools/modules)"

let dom

// Objects made inside jsdom have their own Object prototype, which strict deep-equal rejects.
const plain = (value) => JSON.parse(JSON.stringify(value))

/** Loads the script into a fresh page, optionally with a fake syncedStorage. */
function load({ stored, withStorage = true, html = "" } = {}) {
    dom = new JSDOM(`<!doctype html><body>${html}</body>`, { runScripts: "outside-only" })
    const calls = { define: [], set: [], subscribers: [] }
    if (withStorage) {
        dom.window.syncedStorage = {
            define(key, options) {
                calls.define.push({ key, options })
                let value = stored === undefined ? options.initial() : stored
                return {
                    get: () => value,
                    set: (next) => { value = next; calls.set.push(next) },
                    subscribe: (fn) => calls.subscribers.push(fn),
                }
            },
        }
    }
    dom.window.eval(SOURCE)
    return { volume: dom.window.availaVolume, calls, document: dom.window.document }
}

afterEach(() => dom && dom.window.close())

describe("the shared volume", { skip: SKIP }, () => {
    it("starts at full volume, unmuted", () => {
        const { volume } = load()
        assert.deepEqual(plain(volume.get()), { volume: 1, muted: false })
        assert.equal(volume.effective(), 1)
    })

    it("changes either field and reports what to play at", () => {
        const { volume } = load()
        volume.set({ volume: 0.4 })
        assert.deepEqual(plain(volume.get()), { volume: 0.4, muted: false })
        volume.set({ muted: true })
        assert.deepEqual(plain(volume.get()), { volume: 0.4, muted: true })
        assert.equal(volume.effective(), 0, "muted plays at nothing, but remembers the level")
        volume.set({ muted: false })
        assert.equal(volume.effective(), 0.4)
    })

    it("keeps the level between 0 and 1", () => {
        const { volume } = load()
        volume.set({ volume: 7 })
        assert.equal(volume.get().volume, 1)
        volume.set({ volume: -3 })
        assert.equal(volume.get().volume, 0)
        volume.set({ volume: "loud" })
        assert.equal(volume.get().volume, 1, "nonsense falls back to full volume")
    })

    it("tells subscribers now and on every real change, and lets them leave", () => {
        const { volume } = load()
        const seen = []
        const stop = volume.subscribe((state) => seen.push(state))
        volume.set({ volume: 0.5 })
        volume.set({ volume: 0.5 }) // no change, no news
        volume.set({ muted: true })
        stop()
        volume.set({ muted: false })
        assert.deepEqual(plain(seen), [
            { volume: 1, muted: false },
            { volume: 0.5, muted: false },
            { volume: 0.5, muted: true },
        ])
    })

    it("keeps working when a listener throws", () => {
        const { volume } = load()
        const originalError = console.error
        console.error = () => {}
        try {
            volume.subscribe(() => { throw new Error("broken listener") })
            const seen = []
            volume.subscribe((state) => seen.push(state.volume))
            volume.set({ volume: 0.2 })
            assert.deepEqual(plain(seen), [1, 0.2])
        } finally { console.error = originalError }
    })

    it("also announces changes as a document event", () => {
        const { volume, document } = load()
        const heard = []
        document.addEventListener("availavolume:change", (event) => heard.push(event.detail))
        volume.set({ volume: 0.3 })
        assert.deepEqual(plain(heard), [{ volume: 0.3, muted: false }])
    })

    it("ignores a second copy of the script instead of resetting the volume", () => {
        const { volume } = load()
        volume.set({ volume: 0.2 })
        dom.window.eval(SOURCE)
        assert.equal(dom.window.availaVolume, volume)
        assert.equal(dom.window.availaVolume.get().volume, 0.2)
    })
})

describe("remembering the volume", { skip: SKIP }, () => {
    it("saves under its own synced key and reads what was saved", () => {
        const { volume, calls } = load({ stored: { volume: 0.25, muted: true } })
        assert.equal(calls.define[0].key, "audio-volume")
        assert.deepEqual(plain(volume.get()), { volume: 0.25, muted: true })
        volume.set({ muted: false })
        assert.deepEqual(plain(calls.set), [{ volume: 0.25, muted: false }])
    })

    it("cleans up damaged saved state", () => {
        const { volume } = load({ stored: { volume: "x", muted: "yes" } })
        assert.deepEqual(plain(volume.get()), { volume: 1, muted: true })
    })

    it("only accepts well-formed state from storage", () => {
        const { calls } = load()
        const { validate } = calls.define[0].options
        assert.equal(validate({ volume: 0.5, muted: false }), true)
        for (const bad of [null, {}, { volume: 2, muted: false }, { volume: 0.5 }, { volume: "1", muted: false }]) {
            assert.equal(validate(bad), false, JSON.stringify(bad))
        }
    })

    it("follows a change that arrives from elsewhere without writing it back", () => {
        const { volume, calls } = load()
        calls.subscribers[0]({ volume: 0.6, muted: false }) // another tab or device
        assert.equal(volume.get().volume, 0.6)
        assert.deepEqual(plain(calls.set), [])
    })

    it("works without synced storage, for this page only", () => {
        const { volume } = load({ withStorage: false })
        volume.set({ volume: 0.5 })
        assert.equal(volume.get().volume, 0.5)
    })
})

describe("the volume-only bar", { skip: SKIP }, () => {
    const slider = (document) => document.querySelector("#audio-volume-bar .audio-volume-slider")
    const button = (document) => document.querySelector("#audio-volume-bar .audio-volume-mute")

    it("appears once, with a slider and a mute button", () => {
        const { volume, document } = load()
        volume.ensurePanel()
        volume.ensurePanel()
        assert.equal(document.querySelectorAll("#audio-volume-bar").length, 1)
        assert.ok(slider(document) && button(document))
    })

    it("is not needed when the narration bar is there", () => {
        const { volume, document } = load({ html: '<div id="audio-player"></div>' })
        volume.ensurePanel()
        assert.equal(document.getElementById("audio-volume-bar"), null)
    })

    it("sets the page volume, and unmutes when the slider moves", () => {
        const { volume, document } = load()
        volume.ensurePanel()
        volume.set({ muted: true })
        slider(document).value = "0.4"
        slider(document).dispatchEvent(new dom.window.Event("input"))
        assert.deepEqual(plain(volume.get()), { volume: 0.4, muted: false })
    })

    it("mutes and unmutes, and its icon and label follow the volume from anywhere", () => {
        const { volume, document } = load()
        volume.ensurePanel()
        assert.equal(button(document).textContent, "volume_up")
        button(document).dispatchEvent(new dom.window.Event("click"))
        assert.equal(volume.get().muted, true)
        assert.equal(button(document).textContent, "volume_off")
        assert.equal(button(document).getAttribute("aria-label"), "Unmute")
        volume.set({ muted: false, volume: 0.2 }) // changed by the narration bar instead
        assert.equal(button(document).textContent, "volume_down")
        assert.equal(slider(document).value, "0.2")
        assert.equal(button(document).getAttribute("aria-label"), "Mute")
    })

    it("lets go of the volume once the narration bar has removed it", () => {
        const { volume, document } = load()
        volume.ensurePanel()
        document.getElementById("audio-volume-bar").remove()
        const seen = []
        volume.subscribe((state) => seen.push(state))
        volume.set({ volume: 0.5 })
        assert.deepEqual(seen.map((state) => state.volume), [1, 0.5])
    })

    it("waits for the page body if it is called too early", () => {
        dom = new JSDOM("<!doctype html><html></html>", { runScripts: "outside-only" })
        dom.window.document.body.remove()
        dom.window.eval(SOURCE)
        dom.window.availaVolume.ensurePanel()
        assert.equal(dom.window.document.getElementById("audio-volume-bar"), null)
        dom.window.document.documentElement.append(dom.window.document.createElement("body"))
        dom.window.document.dispatchEvent(new dom.window.Event("DOMContentLoaded"))
        assert.ok(dom.window.document.getElementById("audio-volume-bar"))
    })
})
