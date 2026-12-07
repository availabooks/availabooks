// Runs system-files/dev/audio-player.js (the chapter narration bar) in a page with a controllable
// fake <audio>, so its play / pause / advance / fallback logic can be tested. The fake behaves like
// iOS Safari: a clip does not load until play() is called, and play() must be asked for from the
// reader's click. jsdom is installed in tools/modules; without it these skip.
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import path from "node:path"
import { afterEach, describe, it } from "node:test"
import { fileURLToPath } from "node:url"

const here = path.dirname(fileURLToPath(import.meta.url))
const DEV = path.resolve(here, "../../system-files/dev")
const AUDIO_PLAYER = readFileSync(path.join(DEV, "audio-player.js"), "utf8")
const PAGE_VOLUME = readFileSync(path.join(DEV, "page-volume.js"), "utf8")

let JSDOM = null
try {
  JSDOM = createRequire(path.resolve(here, "../../modules/package.json"))("jsdom").JSDOM
} catch {
  // not installed
}
const SKIP = JSDOM ? false : "jsdom is not installed (run npm install in tools/modules)"

const tick = () => new Promise((resolve) => setTimeout(resolve, 2))
async function until(test, label) {
  for (let i = 0; i < 500; i += 1) {
    if (test()) return
    await tick()
  }
  assert.fail(`timed out waiting for ${label}`)
}

const PRODUCTION = "https://audio.availabooks.org"
let dom

afterEach(() => dom && dom.window.close())

/**
 * A page with narration clips a..(count), loaded with the real script.
 * @param {object} [options]
 * @param {number} [options.count] - How many clips the manifest lists.
 * @param {(url: string) => boolean} [options.exists] - Which clip URLs can be loaded. Defaults to all.
 * @param {string} [options.url] - The page's URL.
 * @param {boolean} [options.volume] - Whether page-volume.js is loaded first.
 * @param {(ids: string[]) => string} [options.body] - The chapter's markup; one <p> per clip by default.
 * @param {string} [options.clipBase] - A <meta name="availabooks-clip-base"> value (a book served from its Pages site).
 * @param {string} [options.clipFallback] - A <meta name="availabooks-clip-fallback"> value (the book's beta copy).
 */
async function load({ count = 3, exists = () => true, url = "https://availabooks.org/blaw/6.html", volume = false, body, clipBase, clipFallback } = {}) {
  const ids = Array.from({ length: count }, (_, i) => String.fromCharCode(97 + i))
  const manifest = JSON.stringify(ids.map((id) => ({ id, src: `/audio/blaw/${id}.mp3` })))
  dom = new JSDOM(
    `<!doctype html><head>${clipBase ? `<meta name="availabooks-clip-base" content="${clipBase}">` : ""}` +
      `${clipFallback ? `<meta name="availabooks-clip-fallback" content="${clipFallback}">` : ""}</head><body><script id="audio-manifest" type="application/json">${manifest}</script>` +
      (body ? body(ids) : ids.map((id) => `<p data-audio-id="${id}">Paragraph ${id}</p>`).join("")) + "</body>",
    { url, runScripts: "outside-only", pretendToBeVisual: true },
  )
  const { window } = dom
  window.CSS = { escape: (value) => String(value) }
  window.Element.prototype.scrollIntoView = () => {}
  const audios = []
  const log = { events: [] }
  window.Audio = class FakeAudio extends window.EventTarget {
    constructor() {
      super()
      Object.assign(this, { readyState: 0, duration: NaN, ended: false, paused: true, error: null, volume: 1, muted: false, playbackRate: 1, preload: "", playCalls: 0 })
      this._src = ""
      audios.push(this)
    }
    get src() { return this._src }
    set src(value) {
      this._src = value ? new URL(value, "https://availabooks.org").href : ""
      this.readyState = 0
      this.ended = false
      this.error = null
      // The throwaway probes ask for metadata only, which even iOS honors.
      if (this.preload === "metadata") {
        const target = this._src
        setTimeout(() => {
          if (this._src !== target) return
          if (exists(target)) { this.readyState = 1; this.duration = 3; this.dispatchEvent(new window.Event("loadedmetadata")) }
          else { this.error = { code: 4 }; this.dispatchEvent(new window.Event("error")) }
        }, 0)
      }
    }
    removeAttribute() { this._src = "" }
    pause() { this.paused = true }
    play() {
      this.playCalls += 1
      this.paused = false
      this.ended = false
      const target = this._src
      return new Promise((resolve, reject) => {
        if (this.readyState >= 1) return resolve()
        setTimeout(() => {
          if (!exists(target)) {
            this.error = { code: 4 }
            this.dispatchEvent(new window.Event("error"))
            return reject(new window.DOMException("no source", "NotSupportedError"))
          }
          this.readyState = 4
          this.duration = 3
          this.dispatchEvent(new window.Event("loadedmetadata"))
          resolve()
        }, 0)
      })
    }
    // Seeking back to the start of a clip that had ended makes it playable again, as in a browser.
    get currentTime() { return this._time || 0 }
    set currentTime(value) {
      this._time = value
      if (value === 0) this.ended = false
    }
    /** The clip plays to its end. */
    finish() {
      this.ended = true
      this.paused = true
      this.dispatchEvent(new window.Event("ended"))
    }
  }
  for (const name of ["clip", "paused", "skip", "before-advance"]) {
    window.document.addEventListener(`availaaudio:${name}`, (event) => log.events.push([name, event.detail && event.detail.index]))
  }
  if (volume) window.eval(PAGE_VOLUME)
  window.eval(AUDIO_PLAYER)
  await until(() => window.document.getElementById("audio-player"), "the narration bar")
  // The player's own audio element is the last one made (the probes come first).
  const main = audios.at(-1)
  const bar = window.document.getElementById("audio-player")
  // The script announces the first clip once while loading; tests count what happens after that.
  const announcedAtLoad = log.events.filter(([name]) => name === "clip").length
  return {
    window, document: window.document, main, audios, log,
    toggle: bar.querySelector(".audio-player-toggle"),
    next: bar.querySelector(".audio-player-next"),
    prev: bar.querySelector(".audio-player-prev"),
    status: bar.querySelector(".audio-player-status"),
    click: (node) => node.dispatchEvent(new window.Event("click", { bubbles: true })),
    mainSrc: () => main.src,
    clipEvents: () => log.events.filter(([name]) => name === "clip").length - announcedAtLoad,
    pauseRequest: (detail) => window.document.dispatchEvent(new window.CustomEvent("availaaudio:pause-request", { detail })),
    resume: (detail) => window.document.dispatchEvent(new window.CustomEvent("availaaudio:resume", { detail })),
  }
}

describe("playing", { skip: SKIP }, () => {
  it("shows the first clip, not playing", async () => {
    const page = await load()
    assert.equal(page.status.textContent, "1 of 3")
    assert.equal(page.toggle.getAttribute("aria-pressed"), "false")
    assert.equal(page.main.playCalls, 0)
  })

  it("asks the browser to play inside the reader's click, so players that need a gesture allow it", async () => {
    const page = await load()
    page.click(page.toggle)
    assert.equal(page.main.playCalls, 1, "play() was not called straight from the click")
    await until(() => page.clipEvents() >= 1, "the clip event once the voice has started")
    assert.equal(page.toggle.getAttribute("aria-pressed"), "true")
  })

  it("starts from a clip the browser has not loaded yet (it only loads on play, as on iOS)", async () => {
    const page = await load()
    page.click(page.toggle)
    await until(() => page.clipEvents() >= 1, "narration to start")
    assert.equal(page.main.readyState >= 1, true)
    assert.equal(page.status.textContent, "1 of 3")
  })

  it("pauses", async () => {
    const page = await load()
    page.click(page.toggle)
    await until(() => page.clipEvents() >= 1, "narration to start")
    page.click(page.toggle)
    assert.equal(page.toggle.getAttribute("aria-pressed"), "false")
    assert.equal(page.main.paused, true)
    assert.ok(page.log.events.some(([name]) => name === "paused"))
  })

  it("moves on to the next paragraph when a clip ends", async () => {
    const page = await load()
    page.click(page.toggle)
    await until(() => page.clipEvents() >= 1, "narration to start")
    page.main.finish()
    await until(() => page.status.textContent === "2 of 3", "the next paragraph")
    assert.ok(page.mainSrc().endsWith("/b.mp3"))
    await until(() => page.main.playCalls >= 2, "the next clip to play")
  })
})

describe("a long paragraph narrated in parts", { skip: SKIP }, () => {
  // Clip a is a whole paragraph; b and c are the two parts of the next one.
  const body = ([a, b, c]) =>
    `<p data-audio-id="${a}">Short.</p>` +
    `<p id="long"><span class="audio-chunk" data-audio-id="${b}">First part. </span>` +
    `<span class="audio-chunk" data-audio-id="${c}">Second part.</span></p>`

  it("highlights the part being read, and marks its paragraph", async () => {
    const page = await load({ body })
    page.click(page.next)
    const [first, second] = page.document.querySelectorAll(".audio-chunk")
    const paragraph = page.document.getElementById("long")
    assert.ok(first.classList.contains("now-reading"))
    assert.ok(paragraph.classList.contains("now-reading-parent"))
    page.click(page.next)
    assert.ok(!first.classList.contains("now-reading"))
    assert.ok(second.classList.contains("now-reading"))
    assert.ok(paragraph.classList.contains("now-reading-parent"), "still in the same paragraph")
    page.click(page.prev)
    page.click(page.prev)
    assert.ok(!paragraph.classList.contains("now-reading-parent"), "left the paragraph")
  })

  it("fetches the next clip ahead of time, so the next part starts without a pause", async () => {
    const page = await load({ body })
    assert.ok(page.audios.some((audio) => audio !== page.main && audio.src.endsWith("/b.mp3")))
    page.click(page.next)
    assert.ok(page.audios.some((audio) => audio !== page.main && audio.src.endsWith("/c.mp3")))
  })

  it("jumps to a part the reader clicks while it plays, but not while paused", async () => {
    const page = await load({ body })
    const second = page.document.querySelectorAll(".audio-chunk")[1]
    page.click(second)
    assert.equal(page.status.textContent, "1 of 3", "a click while paused is just a click")
    page.click(page.toggle)
    await until(() => page.clipEvents() >= 1, "narration to start")
    page.click(second)
    assert.equal(page.status.textContent, "3 of 3")
    assert.ok(page.mainSrc().endsWith("/c.mp3"))
  })
})

describe("after the last paragraph", { skip: SKIP }, () => {
  async function atTheEnd() {
    const page = await load({ count: 2 })
    page.click(page.toggle)
    await until(() => page.clipEvents() >= 1, "narration to start")
    page.main.finish()
    await until(() => page.status.textContent === "2 of 2", "the last paragraph")
    await until(() => page.main.playCalls >= 2, "the last paragraph to play")
    page.main.finish()
    await until(() => page.toggle.getAttribute("aria-pressed") === "false", "narration to stop at the end")
    return page
  }

  it("stops at the end", async () => {
    const page = await atTheEnd()
    assert.equal(page.main.ended, true)
  })

  it("plays the last paragraph again when the reader presses play", async () => {
    const page = await atTheEnd()
    const plays = page.main.playCalls
    const before = page.clipEvents()
    page.click(page.toggle)
    assert.equal(page.main.playCalls, plays + 1, "pressing play did nothing: nothing was played")
    assert.equal(page.toggle.getAttribute("aria-pressed"), "true")
    await until(() => page.clipEvents() > before, "the clip to start again")
    assert.equal(page.main.ended, false)
    assert.equal(page.status.textContent, "2 of 2")
  })

  it("folds the bar down to its headphones button", async () => {
    const page = await atTheEnd()
    assert.equal(page.document.getElementById("audio-player").hidden, true)
    assert.equal(page.document.getElementById("audio-player-reopen").hidden, false)
  })
})

describe("a RECAP or EPIC block between paragraphs", { skip: SKIP }, () => {
  for (const [name, block] of [["RECAP", `<div class="recap" id="r"></div>`], ["EPIC interview", `<div class="interview" id="i"><a href="#">Practice</a></div>`]]) {
    it(`stops before a ${name} block and goes on after it when the reader presses play`, async () => {
      const page = await load({ body: ([a, b, c]) => `<p data-audio-id="${a}">A</p>${block}<p data-audio-id="${b}">B</p><p data-audio-id="${c}">C</p>` })
      page.click(page.toggle)
      await until(() => page.clipEvents() >= 1, "narration to start")
      page.main.finish()
      await until(() => page.toggle.getAttribute("aria-pressed") === "false", "narration to stop at the block")
      assert.equal(page.main.playCalls, 1, "it played on through the block")
      assert.ok(page.mainSrc().endsWith("/b.mp3"), "the paragraph after the block is ready")
      assert.equal(page.document.getElementById("audio-player").hidden, false)
      page.click(page.toggle)
      assert.equal(page.main.playCalls, 2)
      await until(() => page.status.textContent === "2 of 3", "the paragraph after the block")
      page.main.finish()
      await until(() => page.main.playCalls >= 3, "no stop between plain paragraphs")
      assert.ok(page.mainSrc().endsWith("/c.mp3"))
    })
  }

  it("does not stop when the reader skips past the block", async () => {
    const page = await load({ body: ([a, b, c]) => `<p data-audio-id="${a}">A</p><div class="recap" id="r"></div><p data-audio-id="${b}">B</p><p data-audio-id="${c}">C</p>` })
    page.click(page.toggle)
    await until(() => page.clipEvents() >= 1, "narration to start")
    page.click(page.next)
    assert.equal(page.toggle.getAttribute("aria-pressed"), "true")
    assert.ok(page.mainSrc().endsWith("/b.mp3"))
  })
})

describe("a chapter act holding the advance", { skip: SKIP }, () => {
  /** The first clip ends while an act is still running; releasing it lets narration go on. */
  async function held() {
    const page = await load()
    let release
    page.document.addEventListener("availaaudio:before-advance", (event) => {
      event.detail.waitUntil(new Promise((resolve) => { release = resolve }))
    })
    page.click(page.toggle)
    await until(() => page.clipEvents() >= 1, "narration to start")
    page.main.finish()
    await tick()
    return { page, release: () => release() }
  }

  it("does not move on until the act finishes", async () => {
    const { page, release } = await held()
    await tick()
    assert.equal(page.status.textContent, "1 of 3")
    release()
    await until(() => page.status.textContent === "2 of 3", "narration to move on")
  })

  it("resumes the act, not the sentence, when play is pressed again during the hold", async () => {
    const { page, release } = await held()
    page.click(page.toggle) // pause
    assert.equal(page.toggle.getAttribute("aria-pressed"), "false")
    const plays = page.main.playCalls
    const before = page.clipEvents()
    page.click(page.toggle) // play again while the act still holds
    assert.equal(page.main.playCalls, plays, "the finished sentence was played again")
    assert.equal(page.clipEvents(), before + 1, "the act was not told to carry on")
    release()
    await until(() => page.status.textContent === "2 of 3", "narration to move on once the act finishes")
  })

  it("goes on to the next paragraph when play is pressed after the act finished while paused", async () => {
    const { page, release } = await held()
    page.click(page.toggle) // pause during the hold
    release() // the act finishes while paused: the player stays where it is
    await tick()
    await tick()
    assert.equal(page.status.textContent, "1 of 3")
    page.click(page.toggle)
    await until(() => page.status.textContent === "2 of 3", "narration to continue to the next paragraph")
    assert.equal(page.toggle.getAttribute("aria-pressed"), "true")
  })
})

describe("a clip that only exists on this page (a local preview)", { skip: SKIP }, () => {
  const url = "https://local.availabooks.org:5500/blaw/6.html"
  // Production has every clip but b; the page serves b itself. Every lookup is recorded.
  const asked = []
  const exists = (clipUrl) => {
    asked.push(clipUrl)
    return !clipUrl.startsWith(`${PRODUCTION}/audio/blaw/b.mp3`)
  }
  const productionLookups = () => asked.filter((clipUrl) => clipUrl.startsWith(`${PRODUCTION}/audio/blaw/b.mp3`)).length

  async function onTheSecondClip() {
    asked.length = 0
    const page = await load({ url, exists })
    page.click(page.toggle)
    await until(() => page.clipEvents() >= 1, "narration to start")
    page.main.finish()
    await until(() => page.status.textContent === "2 of 3", "the second clip")
    await until(() => page.mainSrc().startsWith("https://local.availabooks.org:5500/audio/blaw/b.mp3"), "the local copy to be used")
    await until(() => page.clipEvents() >= 2, "the local copy to play")
    return page
  }

  it("falls back to the copy on this page", async () => {
    const page = await onTheSecondClip()
    assert.equal(page.status.textContent, "2 of 3")
  })

  it("uses that copy again when the reader comes back to it, instead of skipping it", async () => {
    const page = await onTheSecondClip()
    const lookupsSoFar = productionLookups()
    page.click(page.prev)
    await until(() => page.status.textContent === "1 of 3", "the first clip")
    page.click(page.next)
    await until(() => page.status.textContent === "2 of 3", "the second clip again")
    await until(() => page.mainSrc().startsWith("https://local.availabooks.org:5500/audio/blaw/b.mp3"), "the local copy to be used again")
    await tick()
    await tick()
    assert.equal(page.status.textContent, "2 of 3", "the clip was skipped as if it had failed")
    assert.doesNotMatch(page.status.textContent, /couldn't play|no audio/)
    assert.equal(productionLookups(), lookupsSoFar, "the missing production file was asked for again instead of using the copy already found")
  })
})

describe("a book served from its own Pages site", { skip: SKIP }, () => {
  const SITE = "https://availabooks.org/blaw"

  it("plays clips from the book's site, not the app", async () => {
    const page = await load({ url: `${SITE}/6.html`, clipBase: "audio/" })
    page.click(page.toggle)
    await until(() => page.clipEvents() >= 1, "narration to start")
    assert.equal(page.mainSrc(), `${SITE}/audio/a.mp3`)
  })

  it("finds the clips one folder up from a versioned book's pages", async () => {
    const page = await load({ url: `${SITE}/alpha/6.html`, clipBase: "../audio/" })
    page.click(page.toggle)
    await until(() => page.clipEvents() >= 1, "narration to start")
    assert.equal(page.mainSrc(), `${SITE}/audio/a.mp3`)
  })

  it("falls back to R2 for a clip the site doesn't have yet", async () => {
    const exists = (clipUrl) => clipUrl !== `${SITE}/audio/b.mp3`
    const page = await load({ url: `${SITE}/6.html`, clipBase: "audio/", exists })
    page.click(page.toggle)
    await until(() => page.clipEvents() >= 1, "narration to start")
    page.main.finish()
    await until(() => page.status.textContent === "2 of 3", "the second clip")
    await until(() => page.mainSrc() === `${PRODUCTION}/audio/blaw/b.mp3`, "the R2 copy to be used")
    await until(() => page.clipEvents() >= 2, "the R2 copy to play")
    assert.doesNotMatch(page.status.textContent, /couldn't play|no audio/)
  })

  it("shows the bar when only R2 has the opening clips", async () => {
    const exists = (clipUrl) => clipUrl.startsWith(PRODUCTION)
    const page = await load({ url: `${SITE}/6.html`, clipBase: "audio/", exists })
    assert.equal(page.status.textContent, "1 of 3")
  })
})

describe("a book on availabooks.org with a beta", { skip: SKIP }, () => {
  const BETA = "https://availabooks.github.io/blaw/audio/"

  it("plays a clip audio.availabooks.org lacks from the beta's copy", async () => {
    const exists = (clipUrl) => clipUrl !== `${PRODUCTION}/audio/blaw/b.mp3`
    const page = await load({ clipFallback: BETA, exists })
    page.click(page.toggle)
    await until(() => page.clipEvents() >= 1, "narration to start")
    assert.equal(page.mainSrc(), `${PRODUCTION}/audio/blaw/a.mp3`)
    page.main.finish()
    await until(() => page.status.textContent === "2 of 3", "the second clip")
    await until(() => page.mainSrc() === `${BETA}b.mp3`, "the beta's copy to be used")
    await until(() => page.clipEvents() >= 2, "the beta's copy to play")
    assert.doesNotMatch(page.status.textContent, /couldn't play|no audio/)
  })

  it("shows the bar when only the beta has the opening clips", async () => {
    const exists = (clipUrl) => clipUrl.startsWith(BETA)
    const page = await load({ clipFallback: BETA, exists })
    assert.equal(page.status.textContent, "1 of 3")
  })

  it("tries the beta, then this page, in a local preview", async () => {
    const url = "https://local.availabooks.org:5500/blaw/6.html"
    const exists = (clipUrl) => !clipUrl.includes("/b.mp3") || clipUrl.startsWith("https://local.availabooks.org:5500/")
    const page = await load({ url, clipFallback: BETA, exists })
    page.click(page.toggle)
    await until(() => page.clipEvents() >= 1, "narration to start")
    page.main.finish()
    await until(() => page.mainSrc() === "https://local.availabooks.org:5500/audio/blaw/b.mp3", "the local copy to be used")
    await until(() => page.clipEvents() >= 2, "the local copy to play")
  })
})

describe("giving up on clips that cannot play", { skip: SKIP }, () => {
  it("stops after a run of missing clips instead of racing through the chapter", async () => {
    // The first clip loads (so the bar appears); the rest are missing and there is no local copy.
    const page = await load({ count: 6, exists: (clipUrl) => clipUrl.endsWith("/a.mp3") })
    page.click(page.next)
    page.click(page.toggle)
    await until(() => /no audio for the next paragraphs yet/.test(page.status.textContent), "narration to give up")
    assert.equal(page.toggle.getAttribute("aria-pressed"), "false")
  })
})

describe("a tool asking narration to wait", { skip: SKIP }, () => {
  async function playing() {
    const page = await load()
    page.click(page.toggle)
    await until(() => page.clipEvents() >= 1, "narration to start")
    return page
  }

  it("pauses, and carries on at the next paragraph when the same tool says it is done", async () => {
    const page = await playing()
    page.pauseRequest({ by: "knowledge-check" })
    assert.equal(page.toggle.getAttribute("aria-pressed"), "false")
    page.resume({ by: "knowledge-check" })
    await until(() => page.status.textContent === "2 of 3", "narration to carry on")
    assert.equal(page.toggle.getAttribute("aria-pressed"), "true")
  })

  it("pairs requests that name no tool, as before", async () => {
    const page = await playing()
    page.pauseRequest()
    page.resume()
    await until(() => page.status.textContent === "2 of 3", "narration to carry on")
  })

  it("does not carry on because of a different tool finishing", async () => {
    const page = await playing()
    page.pauseRequest() // a lesson's tool was touched, which paused narration
    page.resume({ by: "knowledge-check" }) // a check the reader started on their own, then ended
    await tick()
    await tick()
    assert.equal(page.toggle.getAttribute("aria-pressed"), "false")
    assert.equal(page.status.textContent, "1 of 3")
  })

  it("does not carry on after the reader pressed play and pause themselves in between", async () => {
    const page = await playing()
    page.pauseRequest({ by: "knowledge-check" })
    page.click(page.toggle) // reader plays again by hand
    await until(() => page.main.playCalls >= 2, "narration to play again")
    page.click(page.toggle) // and pauses
    const stopped = page.status.textContent
    page.resume({ by: "knowledge-check" })
    await tick()
    await tick()
    assert.equal(page.status.textContent, stopped)
    assert.equal(page.toggle.getAttribute("aria-pressed"), "false")
  })

  it("ignores a request when narration was not playing", async () => {
    const page = await load()
    page.pauseRequest({ by: "knowledge-check" })
    page.resume({ by: "knowledge-check" })
    await tick()
    assert.equal(page.toggle.getAttribute("aria-pressed"), "false")
    assert.equal(page.main.playCalls, 0)
  })
})

describe("a request to start the paragraph over (Undo in a chapter act)", { skip: SKIP }, () => {
  it("takes the voice back to the start of the paragraph", async () => {
    const page = await load()
    page.click(page.toggle)
    await until(() => page.clipEvents() >= 1, "narration to start")
    page.main.currentTime = 2
    page.document.dispatchEvent(new page.window.CustomEvent("availaaudio:rewind"))
    assert.equal(page.main.currentTime, 0)
  })

  it("makes a paragraph that had ended playable from its start", async () => {
    const page = await load({ count: 2 })
    page.click(page.toggle)
    await until(() => page.clipEvents() >= 1, "narration to start")
    page.main.finish()
    await until(() => page.status.textContent === "2 of 2", "the last paragraph")
    await until(() => page.main.playCalls >= 2, "it to play")
    page.main.finish()
    await until(() => page.toggle.getAttribute("aria-pressed") === "false", "the end")
    page.document.dispatchEvent(new page.window.CustomEvent("availaaudio:rewind"))
    assert.equal(page.main.ended, false)
    assert.equal(page.toggle.getAttribute("aria-pressed"), "false", "undo leaves narration paused")
  })
})

describe("the page volume", { skip: SKIP }, () => {
  it("is set by the bar's slider and mute button, and shown back on them", async () => {
    const page = await load({ volume: true })
    const slider = page.document.querySelector(".audio-player-volume-slider")
    const mute = page.document.querySelector(".audio-player-volume")
    slider.value = "0.3"
    slider.dispatchEvent(new page.window.Event("input"))
    assert.equal(page.main.volume, 0.3)
    assert.deepEqual(JSON.parse(JSON.stringify(page.window.availaVolume.get())), { volume: 0.3, muted: false })
    page.click(mute)
    assert.equal(page.main.muted, true)
    assert.equal(mute.textContent, "volume_off")
    page.window.availaVolume.set({ muted: false, volume: 0.8 }) // changed elsewhere
    assert.equal(page.main.muted, false)
    assert.equal(page.main.volume, 0.8)
    assert.equal(slider.value, "0.8")
  })

  it("replaces the volume-only bar when the narration bar appears", async () => {
    const page = await load({ volume: true })
    assert.equal(page.document.getElementById("audio-volume-bar"), null)
  })

  it("still works as a plain slider on a page without the shared volume", async () => {
    const page = await load()
    const slider = page.document.querySelector(".audio-player-volume-slider")
    slider.value = "0.5"
    slider.dispatchEvent(new page.window.Event("input"))
    assert.equal(page.main.volume, 0.5)
  })
})
