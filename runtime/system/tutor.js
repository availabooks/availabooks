// availaTutor — narrated, hands-on lessons that run inside a tool on the page.
//
// A lesson (written in a chapter as a `::: {.tutor}` div, see
// author/core/html.js's injectTutorLessons) is a list of steps. Each step has
// a `say` line (narrated by an MP3 made at build time) and optionally one
// action for the tool to perform: type, point, run, ... A fake cursor moves
// to where the action happens, really clicks real buttons, and the tool is
// driven through an ADAPTER that the tool's own module registers:
//
//   window.availaTutor.registerAdapter("monaco", {
//     match(el)  → true when el is a tool this adapter can drive,
//     attach(el) → Promise of an instance:
//       {
//         root,                          // the visible element (bar goes after it)
//         actions: { type(args, ctx), run(args, ctx), ... },
//         nominalMs(action, args),       // optional: how long an action takes
//         snapshot(), restore(state),    // the tool's state, for rewind and undo
//         setLocked(bool),               // read-only while the tutor drives
//         onUserChange(cb),              // call cb when the STUDENT changes things
//       }
//   })
//
// Every tutored tool gets its own Tutor (engine + movie bar + cursor + audio),
// so several tools on one page keep separate state. A small coordinator makes
// sure only one of them plays at a time.
//
// The timeline always has a length: a step lasts as long as its clip, or an
// estimate when it has no clip. Playback is clocked by timers, not by the
// audio element, so a lesson with no audio at all plays the same way (just
// silently) and the scrubber works.
//
// Rewind uses a snapshot of the tool's state taken before every step.
//
// A chapter walk is separate from those lessons. Books that read the chapter
// aloud can put an `::: {.act}` after a paragraph. While that paragraph's clip
// plays, the walk scrolls, draws attention, and drives any tool on the page
// whose adapter matches. It has no voice and no movie bar of its own.
(function () {
  "use strict"

  var CANCELLED = { cancelled: true }
  var MIN_SCALE = 0.45
  var MAX_SCALE = 2.5
  var SLICE_MS = 50 // timeline milliseconds slept per tick (keeps pause responsive)
  var SPEEDS = [0.5, 1, 1.25, 1.5, 2]
  // Author Tools pads every narration clip with 500 ms of silence (author/js/audio/generate.js,
  // END_SILENCE_MS) so decoders don't clip the last word. Waiting all of it out before the
  // next line, on top of the voice's own lead-in, left a dead gap between lines. A step ends
  // this much before its clip does; the rest of the padding is the breath between lines.
  var CLIP_TAIL_MS = 300
  // How long to wait for a late voice to catch up before giving up on it (a stalled stream).
  var CATCH_UP_STALL_MS = 1500

  // ---------------------------------------------------------------------------
  // Pure timeline helpers
  // ---------------------------------------------------------------------------

  function clamp(n, lo, hi) {
    return Math.min(hi, Math.max(lo, n))
  }

  /** A clock that moves while a tool waits, so a step can tell real time from slept time. */
  function now() {
    return typeof performance !== "undefined" && performance.now ? performance.now() : Date.now()
  }

  /** A step whose narration clip is known to exist and has a measured length. */
  function hasClip(step) {
    return Boolean(step.clip) && step.ms > 0
  }

  /** A step with no narration on purpose: its action runs at normal speed, with no voice to fit. */
  function isSilent(step) {
    return Boolean(step.silent) || (!step.say && !step.clip)
  }

  /**
   * CSS height that fills the screen under the book header, leaving room for the lesson bar.
   * @param {number} headerPx - How far that header reaches down from the top of the viewport.
   * @param {number} [reservedPx] - Lesson bar and the margins around the phone, in pixels.
   */
  function heightBelowHeader(headerPx, reservedPx) {
    var px = Math.max(0, Math.round(Number(headerPx) || 0) + Math.max(0, Math.round(Number(reservedPx) || 0)))
    return "calc(100dvh - " + px + "px)"
  }

  /** How long a spoken line takes when there is no clip to measure. */
  function estimateSayMs(say) {
    return Math.max(1500, 65 * String(say || "").length)
  }

  /** How long a step's action takes at normal speed. */
  function nominalActionMs(step, adapter) {
    if (!step.action) return 0
    if (step.action === "wait") return Math.max(0, Number(step.args) || 0)
    if (adapter && typeof adapter.nominalMs === "function") {
      var n = adapter.nominalMs(step.action, step.args)
      if (n > 0) return n
    }
    return 800
  }

  /** A step's length on the timeline, in milliseconds. */
  function stepDuration(step, adapter) {
    if (hasClip(step)) return Math.max(Math.min(step.ms, 300), step.ms - CLIP_TAIL_MS)
    if (isSilent(step)) return Math.max(300, nominalActionMs(step, adapter))
    return Math.max(estimateSayMs(step.say), nominalActionMs(step, adapter) + 400)
  }

  /** The step a time falls in, and how far into it. Past the end is the last step's end. */
  function locateTime(durations, t) {
    var acc = 0
    var last = durations.length - 1
    for (var i = 0; i <= last; i += 1) {
      if (t < acc + durations[i] || i === last) {
        return { index: i, offset: clamp(t - acc, 0, durations[i]) }
      }
      acc += durations[i]
    }
    return { index: 0, offset: 0 }
  }

  /** The time a step starts at. */
  function startOf(durations, index) {
    var acc = 0
    for (var i = 0; i < index; i += 1) acc += durations[i]
    return acc
  }

  /** "m:ss" for a millisecond count. */
  function formatTime(ms) {
    var total = Math.max(0, Math.round(ms / 1000))
    var s = total % 60
    return Math.floor(total / 60) + ":" + (s < 10 ? "0" : "") + s
  }

  // Narration clips live in R2 at audio.availabooks.org, a copy of each book
  // repo's `audio` branch, so every page loads them from there.
  var CLIP_ORIGIN = "https://audio.availabooks.org"

  /**
   * Where a book served from its own Pages site keeps its clips, from
   * <meta name="availabooks-clip-base"> (tools/author/core/audioHost.js), or
   * "" for a book served from R2.
   */
  function pagesClipBase() {
    if (typeof document === "undefined") return ""
    var meta = document.querySelector('meta[name="availabooks-clip-base"]')
    return meta ? new URL(meta.getAttribute("content") || "audio/", document.baseURI).href : ""
  }

  /**
   * The book's Pages copy of its clips, from
   * <meta name="availabooks-clip-fallback">, or "" when the page names none.
   */
  function fallbackClipBase() {
    if (typeof document === "undefined") return ""
    var meta = document.querySelector('meta[name="availabooks-clip-fallback"]')
    return meta ? meta.getAttribute("content") || "" : ""
  }

  /**
   * Where to try a lesson clip when clipUrl's copy fails: R2 for a book served
   * from its own site, the book's Pages copy for one served from R2, or "".
   * @param {string} src - Root-relative clip path, or an already-absolute URL.
   */
  function fallbackClipUrl(src) {
    if (!src || src.charAt(0) !== "/") return ""
    if (pagesClipBase()) return CLIP_ORIGIN + src
    var base = fallbackClipBase()
    return base ? base + src.split("/").pop() : ""
  }

  /**
   * Resolves a lesson clip path to audio.availabooks.org.
   * @param {string} src - Root-relative clip path, or an already-absolute URL.
   */
  function r2ClipUrl(src) {
    if (!src || src.charAt(0) !== "/") return src
    return CLIP_ORIGIN + src
  }

  /**
   * Where a lesson clip plays from: the book's own site when it serves its
   * clips, otherwise audio.availabooks.org.
   * @param {string} src - Root-relative clip path, or an already-absolute URL.
   */
  function clipUrl(src) {
    if (!src || src.charAt(0) !== "/") return src
    var base = pagesClipBase()
    return base ? base + src.split("/").pop() : CLIP_ORIGIN + src
  }

  // ---------------------------------------------------------------------------
  // Coordinator: only one tutor plays at a time
  // ---------------------------------------------------------------------------

  function makeCoordinator(dispatch) {
    return {
      active: null,
      /** `tutor` is about to play: pause whichever other tutor is playing. */
      request: function (tutor) {
        var previous = this.active
        if (previous && previous !== tutor) previous.pause()
        this.active = tutor
        if (dispatch) dispatch("availatutor:play")
      },
      release: function (tutor) {
        if (this.active === tutor) this.active = null
      },
    }
  }

  /**
   * Builds the object an adapter action uses to sleep, move the cursor, and click.
   * @param {{
   *   turbo: boolean, scale: number, cursor?: object,
   *   rate: function(): number, check: function(), sleep: function(number): Promise,
   * }} deps
   */
  function makeActionCtx(deps) {
    var cursor = deps.cursor
    var ctx = {
      turbo: deps.turbo,
      scale: deps.scale,
      /** Sleeps `ms` of action time (stretched to fit the narration). */
      sleep: function (ms) { return deps.sleep(ms * deps.scale) },
      check: function () { deps.check() },
      /**
       * Real milliseconds of voice left in this step. A tool that waits on its own
       * scripted pauses should fit them inside this, so the action ends with the line.
       * Infinity when nothing is being narrated.
       */
      remainingMs: function () { return deps.remaining ? deps.remaining() : Infinity },
      /** Glides the cursor to a viewport point {x, y}. */
      moveTo: async function (point) {
        if (!cursor) return
        // A short line used to speed the pointer up. Keep a steady glide, and
        // only stretch it when the narration itself is longer than the move.
        var glide = clamp(420 + cursor.distanceTo(point) * 1.5, 560, 1700)
        var ms = deps.turbo ? 0 : glide * Math.max(1, deps.scale)
        cursor.moveTo(point, deps.turbo ? 0 : ms / deps.rate())
        await deps.sleep(ms)
      },
      /**
       * Glides the cursor through viewport points, evenly, without scrolling.
       * @param {{ x: number, y: number }[]} points
       * @param {number} ms - How long the whole path takes before speed scaling.
       */
      trace: async function (points, ms) {
        if (!cursor || !points || !points.length) return
        if (deps.turbo) {
          cursor.moveTo(points[points.length - 1], 0, false)
          return
        }
        var slice = (ms / points.length) * deps.scale
        if (cursor.linear) cursor.linear(true)
        try {
          for (var i = 0; i < points.length; i += 1) {
            deps.check()
            cursor.moveTo(points[i], slice / deps.rate(), false)
            await deps.sleep(slice)
          }
        } finally {
          if (cursor.linear) cursor.linear(false)
        }
      },
      press: async function () {
        if (cursor && !deps.turbo) cursor.press()
        await ctx.sleep(deps.turbo ? 0 : 110)
      },
      /** Moves to an element, presses, and fires the real events a click does. */
      click: async function (el) {
        var rect = el.getBoundingClientRect()
        var x = rect.left + rect.width / 2
        var y = rect.top + rect.height / 2
        await ctx.moveTo({ x: x, y: y })
        await ctx.press()
        ctx.check()
        if (typeof PointerEvent === "function") {
          var init = { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, pointerType: "mouse", isPrimary: true }
          el.dispatchEvent(new PointerEvent("pointerdown", init))
          el.dispatchEvent(new MouseEvent("mousedown", init))
          el.dispatchEvent(new PointerEvent("pointerup", init))
          el.dispatchEvent(new MouseEvent("mouseup", init))
        }
        el.click()
        await ctx.sleep(deps.turbo ? 0 : 180)
      },
    }
    return ctx
  }

  /**
   * Pulls a tool selector out of an act step's args. `on` is routing, not an
   * argument the tool's action should see.
   * @param {*} args - The step's action value.
   */
  function splitActArgs(args) {
    if (!args || typeof args !== "object" || Array.isArray(args)) return { on: null, args: args }
    if (!Object.prototype.hasOwnProperty.call(args, "on")) return { on: null, args: args }
    var on = args.on
    var rest = {}
    for (var key in args) {
      if (key !== "on") rest[key] = args[key]
    }
    return { on: on, args: rest }
  }

  /**
   * One clockwise lap around a box, just outside its edges, kept on screen.
   * The lap starts at the top. The last point repeats the first.
   * @param {{ left: number, top: number, width: number, height: number }} box
   * @param {{ width: number, height: number }} view - Viewport size.
   * @param {number} [steps] - How many segments the lap is split into.
   */
  function orbitPoints(box, view, steps) {
    var count = steps > 0 ? steps : 48
    var pad = 18
    var margin = 36
    var cx = box.left + box.width / 2
    var cy = box.top + box.height / 2
    var rx = Math.max(24, box.width / 2 + pad)
    var ry = Math.max(24, box.height / 2 + pad)
    var maxRx = Math.min(cx - margin, view.width - margin - cx)
    var maxRy = Math.min(cy - margin, view.height - margin - cy)
    if (maxRx > 0) rx = Math.min(rx, maxRx)
    if (maxRy > 0) ry = Math.min(ry, maxRy)
    var points = []
    for (var i = 0; i <= count; i += 1) {
      var angle = -Math.PI / 2 + (i / count) * Math.PI * 2
      points.push({ x: cx + rx * Math.cos(angle), y: cy + ry * Math.sin(angle) })
    }
    return points
  }

  /**
   * The narrated block an act belongs to: the nearest earlier element that
   * carries a chapter-audio id.
   * @param {Element} el - An `.availatutor-act` element.
   */
  function precedingAudioId(el) {
    var prev = el.previousElementSibling
    while (prev) {
      if (prev.getAttribute && prev.getAttribute("data-audio-id")) return prev.getAttribute("data-audio-id")
      // A long paragraph narrated in parts: the act follows its last part.
      var parts = prev.querySelectorAll ? prev.querySelectorAll(":scope > .audio-chunk[data-audio-id]") : []
      if (parts.length) return parts[parts.length - 1].getAttribute("data-audio-id")
      prev = prev.previousElementSibling
    }
    return null
  }

  // ---------------------------------------------------------------------------
  // The engine: runs one lesson against one adapter. No DOM in here.
  // ---------------------------------------------------------------------------

  /**
   * @param {{
   *   steps: object[], adapter: object,
   *   env: { wait(ms): Promise, audio: object, cursor?: object, reveal?: Function },
   *   coordinator?: object, onChange?: Function, rate?: number, muted?: boolean,
   * }} options
   */
  function TutorEngine(options) {
    this.steps = options.steps
    this.adapter = options.adapter
    this.env = options.env
    this.coordinator = options.coordinator || null
    this.onChange = options.onChange || function () {}
    this.rate = options.rate || 1
    this.muted = Boolean(options.muted)
    this.volume = options.volume === undefined ? 1 : clamp(Number(options.volume) || 0, 0, 1)

    var adapter = this.adapter
    this.durations = this.steps.map(function (step) { return stepDuration(step, adapter) })
    this.total = this.durations.reduce(function (a, b) { return a + b }, 0)

    this.index = 0
    this.stepElapsed = 0
    this.playing = false
    this.ended = false
    this.started = false
    this.dirty = false // the student has changed the tool since the tutor last set it

    this.snapshots = []
    this.finalState = undefined
    this._token = 0
    this._waiters = []
    this._clipActive = false
    this._running = false
    this._warned = {}

    var self = this
    if (typeof this.adapter.onUserChange === "function") {
      this.adapter.onUserChange(function () {
        self.dirty = true
        self._notify()
      })
    }
  }

  TutorEngine.prototype = {
    /** Captures the tool's starting state. Call once, before the first play. */
    init: async function () {
      this.snapshots[0] = await this.adapter.snapshot()
      this._primeAt(this.index)
    },

    /**
     * Starts loading step i's clip, so pressing play (or jumping there) does not wait
     * on the network and leave the voice behind the lesson clock.
     */
    _primeAt: function (i) {
      var step = this.steps[i]
      if (step && hasClip(step) && typeof this.env.audio.prime === "function") {
        this.env.audio.prime(step.clip.src)
      }
    },

    /** Where the playhead is, in timeline milliseconds. */
    get position() {
      if (this.ended) return this.total
      return startOf(this.durations, this.index) + Math.min(this.stepElapsed, this.durations[this.index] || 0)
    },

    play: function () {
      if (this.ended) {
        this.restart()
        return
      }
      if (this._heldFrom) {
        this._stepHeld = (this._stepHeld || 0) + (now() - this._heldFrom)
        this._heldFrom = 0
      }
      if (this.coordinator) this.coordinator.request(this)
      this.started = true
      this.playing = true
      if (this.adapter.setLocked) this.adapter.setLocked(true)
      if (this.env.reveal) this.env.reveal()
      if (this.env.cursor) this.env.cursor.resume()
      if (this._clipActive) this.env.audio.resume()
      this._wake()
      if (!this._running) this._start(this.index, this.index, undefined)
      this._notify()
    },

    /** Stops the tutor and hands the tool to the student. */
    pause: function () {
      if (this.playing && this._stepOrigin && !this._heldFrom) this._heldFrom = now()
      this.playing = false
      if (this._clipActive) this.env.audio.pause()
      if (this.env.cursor) this.env.cursor.freeze()
      if (this.adapter.setLocked) this.adapter.setLocked(false)
      if (this.coordinator) this.coordinator.release(this)
      this._notify()
    },

    /** Jumps to a step's start, restoring the tool to how the lesson had it there. */
    seekToStep: function (i, opts) {
      opts = opts || {}
      var target = clamp(i, 0, this.steps.length - 1)
      var from = target
      var state = this.snapshots[target]
      if (state === undefined) {
        // Not reached yet: restore the nearest earlier snapshot and fast-forward.
        for (var k = target - 1; k >= 0; k -= 1) {
          if (this.snapshots[k] !== undefined) {
            from = k
            state = this.snapshots[k]
            break
          }
        }
      }
      var wantPlay = opts.play === undefined ? this.playing : opts.play
      this.started = true
      this.ended = false
      this.index = target
      this.stepElapsed = 0
      this._primeAt(target)
      this._start(from, target, state)
      if (wantPlay) this.play()
      else if (this.playing) this.pause()
      this._notify()
    },

    seekToTime: function (ms) {
      this.seekToStep(locateTime(this.durations, ms).index)
    },

    nextStep: function () {
      this.seekToStep(this.index + 1)
    },

    /** Back to the start of this step, or the one before when already near its start. */
    prevStep: function () {
      this.seekToStep(this.stepElapsed > 1500 ? this.index : this.index - 1)
    },

    restart: function () {
      this.seekToStep(0, { play: true })
    },

    /**
     * Puts the tool back the way the lesson left it at the current step, so the
     * tutor can carry on cleanly. Stays paused (or ended) until play is pressed.
     */
    undo: async function () {
      this.dirty = false
      if (this.ended) {
        this._cancel()
        if (this.finalState !== undefined) await this.adapter.restore(this.finalState)
        this._notify()
        return
      }
      var wasPlaying = this.playing
      this._start(this.index, this.index, this.snapshots[this.index])
      this.stepElapsed = 0
      if (wasPlaying) this.pause()
      this._notify()
    },

    setRate: function (rate) {
      this.rate = rate
      this.env.audio.setRate(rate)
      this._notify()
    },

    setMuted: function (muted) {
      this.muted = muted
      this.env.audio.setMuted(muted)
      this._notify()
    },

    setVolume: function (volume) {
      this.volume = clamp(Number(volume) || 0, 0, 1)
      this.env.audio.setVolume(this.volume)
      if (this.volume > 0 && this.muted) {
        this.muted = false
        this.env.audio.setMuted(false)
      }
      this._notify()
    },

    // -- internals --------------------------------------------------------

    _notify: function () {
      this.onChange(this)
    },

    _check: function (token) {
      if (token !== this._token) throw CANCELLED
    },

    _wake: function () {
      var waiters = this._waiters
      this._waiters = []
      for (var i = 0; i < waiters.length; i += 1) waiters[i]()
    },

    _cancel: function () {
      this._token += 1
      if (this._clipActive) {
        this.env.audio.stop()
        this._clipActive = false
      }
      this._wake()
    },

    _gate: async function (token) {
      while (!this.playing) {
        var self = this
        await new Promise(function (resolve) { self._waiters.push(resolve) })
        this._check(token)
      }
    },

    /**
     * Timeline milliseconds already used by this step, including waits the
     * tool took outside ctx.sleep. Paused time is not counted.
     */
    _stepSpent: function () {
      if (!this._stepOrigin) return this.stepElapsed
      var held = this._stepHeld || 0
      if (this._heldFrom) held += now() - this._heldFrom
      var wall = Math.max(0, (now() - this._stepOrigin - held) * this.rate)
      return Math.max(this.stepElapsed, wall)
    },

    /** Sleeps `tms` timeline milliseconds (real time is tms / rate), pausing when paused. */
    _sleep: async function (token, tms, turbo) {
      var left = Math.max(0, tms)
      if (turbo) {
        this.stepElapsed += left
        await this.env.wait(0)
        this._check(token)
        return
      }
      while (left > 0) {
        this._check(token)
        if (!this.playing) {
          await this._gate(token)
          continue
        }
        var slice = Math.min(left, SLICE_MS)
        await this.env.wait(slice / this.rate)
        this._check(token)
        if (!this.playing) continue // paused mid-slice: don't count it
        left -= slice
        this.stepElapsed += slice
        this._notify()
      }
    },

    _start: function (from, turboUntil, restoreState) {
      this._cancel()
      var token = this._token
      this._running = true
      this._run(token, from, turboUntil, restoreState).catch(function (error) {
        if (error !== CANCELLED) console.error("availaTutor:", error)
      })
    },

    _run: async function (token, from, turboUntil, restoreState) {
      try {
        if (restoreState !== undefined) {
          await this.adapter.restore(restoreState)
          this._check(token)
          this.dirty = false
        }
        for (var i = from; i < this.steps.length; i += 1) {
          this._check(token)
          this.index = i
          this.stepElapsed = 0
          // Step 0's snapshot is the pristine starting state taken by init().
          if (!(i === 0 && this.snapshots[0] !== undefined)) {
            this.snapshots[i] = await this.adapter.snapshot()
            this._check(token)
          }
          await this._playStep(token, i, i < turboUntil)
        }
        this._check(token)
        await this._finish(token)
      } catch (error) {
        if (error !== CANCELLED) throw error
      } finally {
        if (token === this._token) this._running = false
      }
    },

    _finish: async function (token) {
      this.finalState = await this.adapter.snapshot()
      this._check(token)
      this.ended = true
      this.playing = false
      this.stepElapsed = this.durations[this.durations.length - 1] || 0
      if (this.adapter.setLocked) this.adapter.setLocked(false)
      if (this.env.cursor) this.env.cursor.hide()
      if (this.coordinator) this.coordinator.release(this)
      this._notify()
    },

    _playStep: async function (token, i, turbo) {
      var step = this.steps[i]
      var duration = this.durations[i]
      if (!turbo) await this._gate(token)
      this._check(token)

      if (!turbo && hasClip(step)) {
        this._clipActive = true
        this.env.audio.play(step.clip.src, { rate: this.rate, muted: this.muted, volume: this.volume })
        var upcoming = this.steps[i + 1]
        if (upcoming && hasClip(upcoming) && typeof this.env.audio.prime === "function") {
          this.env.audio.prime(upcoming.clip.src)
        }
      }
      // Time the step from here, so a pause does not eat the rest of the line.
      this._stepOrigin = turbo ? 0 : now()
      this._stepHeld = 0
      this._heldFrom = 0
      // Stretch or squeeze the action so it fits the narration.
      var nominal = nominalActionMs(step, this.adapter) + 300
      var quiet = isSilent(step)
      var scale = turbo || quiet ? 1 : clamp(duration / nominal, MIN_SCALE, MAX_SCALE)
      var ctx = this._makeCtx(token, turbo, scale, quiet ? 0 : duration)
      this._notify()

      if (step.action === "wait") {
        await this._sleep(token, Number(step.args) || 0, turbo)
      } else if (step.action) {
        var fn = this.adapter.actions && this.adapter.actions[step.action]
        if (typeof fn !== "function") {
          if (!this._warned[step.action]) {
            this._warned[step.action] = true
            console.warn('availaTutor: this tool has no "' + step.action + '" action; step ' + (i + 1) + " is narration only.")
          }
        } else {
          try {
            await fn.call(this.adapter.actions, step.args, ctx)
          } catch (error) {
            if (error === CANCELLED) throw error
            console.warn("availaTutor: step " + (i + 1) + ' "' + step.action + '" failed:', error)
          }
        }
      }

      // The phone's own reply waits in real time and does not move stepElapsed.
      // Padding from stepElapsed alone played the quiet part of the line twice.
      // A silent step ends when its action does. Nothing waits for a voice.
      if (quiet) {
        this.stepElapsed = Math.max(this.stepElapsed, duration)
        this._notify()
        return
      }
      var spent = turbo ? this.stepElapsed : this._stepSpent()
      var remaining = duration - spent
      if (remaining > 0) {
        if (turbo || !this._clipActive) await this._sleep(token, remaining, turbo)
        else await this._sleepUntilVoiceEnds(token, remaining)
      }
      // The clock started when play() was asked for, but a clip that loaded slowly started
      // later. Let it finish its words before the next line cuts it off.
      if (!turbo && this._clipActive && hasClip(step)) await this._catchUpVoice(token, step)
      if (this._clipActive) {
        this.env.audio.stop()
        this._clipActive = false
      }
    },

    /**
     * Sleeps out the rest of a spoken step, but stops early once its clip has played to the end.
     * A step's length comes from the clip's measured `ms`; a book built without it estimates the
     * length from the file size, and a clip at a higher bitrate than the estimate assumes left
     * seconds of silence after every line.
     */
    _sleepUntilVoiceEnds: async function (token, tms) {
      var audio = this.env.audio
      var left = tms
      while (left > 0) {
        if (typeof audio.ended === "function" && audio.ended()) return
        var slice = Math.min(left, SLICE_MS)
        var before = this.stepElapsed
        await this._sleep(token, slice, false)
        left -= this.stepElapsed - before
      }
    },

    /**
     * Waits until the clip playing for `step` has reached the end of its words (its length
     * less the padded silence), when the audio is behind the step's clock. Gives up when the
     * clip failed or ended, or has not moved for CATCH_UP_STALL_MS.
     */
    _catchUpVoice: async function (token, step) {
      var audio = this.env.audio
      if (typeof audio.position !== "function" || typeof audio.failed !== "function") return
      var target = step.ms - CLIP_TAIL_MS
      var last = -1
      var still = 0
      for (;;) {
        this._check(token)
        if (audio.failed() || (typeof audio.ended === "function" && audio.ended())) return
        var pos = audio.position()
        if (pos == null || pos >= target) return
        if (!this.playing) {
          await this._gate(token)
          continue
        }
        if (pos === last) {
          still += SLICE_MS
          if (still >= CATCH_UP_STALL_MS) return
        } else {
          still = 0
          last = pos
        }
        await this.env.wait(SLICE_MS)
      }
    },

    /** What an adapter's action gets to move the cursor, click and wait with. */
    _makeCtx: function (token, turbo, scale, duration) {
      var self = this
      return makeActionCtx({
        turbo: turbo,
        scale: scale,
        cursor: this.env.cursor,
        rate: function () { return self.rate },
        check: function () { self._check(token) },
        sleep: function (ms) { return self._sleep(token, ms, turbo) },
        remaining: function () {
          if (turbo || !(duration > 0)) return Infinity
          return Math.max(0, (duration - self._stepSpent()) / self.rate)
        },
      })
    },
  }

  // ---------------------------------------------------------------------------
  // Chapter walk: one narration clip can drive every adapted tool on the page.
  // The audio player is the clock. No movie bar and no second voice.
  // ---------------------------------------------------------------------------

  /**
   * Runs act steps in time with chapter narration.
   * @param {{
   *   clips: { id: string }[],
   *   actsById: Object<string, { action: string, args: * }[]>,
   *   openTool: function(string): Promise,
   *   page: object,
   *   env: { wait: function(number): Promise },
   *   cursor?: object,
   *   rate?: number,
   *   onDirty?: function(),
   *   rewind?: function(),
   * }} options
   */
  function ChapterWalk(options) {
    this.clips = options.clips || []
    this.actsById = options.actsById || {}
    this.openTool = options.openTool
    this.page = options.page || null
    this.env = options.env
    this.cursor = options.cursor || null
    this.rate = options.rate || 1
    this.onDirty = options.onDirty || function () {}
    // Asks the narration to go back to the start of the current paragraph (see undo).
    this.rewind = options.rewind || function () {}
    this.snapshots = Object.create(null)
    this.instances = []
    this.hooked = []
    this.pristine = new Map()
    this.dirty = false
    this.playing = false
    this.clipId = this.clips.length ? this.clips[0].id : null
    this._token = 0
    this._waiters = []
    this._runPromise = null
    // True from the moment a paragraph's steps start until they finish or are cancelled.
    this._running = false
    this._startedFor = null
    this._gen = 0
    this._pendingGen = 0
    this._queuedLive = null
    this._awaitingClip = false
    this._warned = {}
  }

  ChapterWalk.prototype = {
    /**
     * A clip became current, or playback started on the clip already current.
     * @param {{ id: string, index?: number, duration?: number, playing?: boolean, rate?: number }} detail
     */
    onClip: function (detail) {
      if (!detail || !detail.id) return
      if (detail.rate) this.rate = detail.rate
      if (this._pendingGen) {
        this.clipId = detail.id
        this.playing = Boolean(detail.playing)
        if (detail.playing) this._queuedLive = detail
        return
      }
      // A skip while playing waits for the clip event so the step timing uses
      // the new paragraph's real duration, not the previous file's.
      if (this._awaitingClip && detail.id === this.clipId) {
        this._awaitingClip = false
        this.playing = Boolean(detail.playing)
        if (this.playing) {
          this._setPlaying(true)
          this._startLive(detail)
        }
        return
      }
      // Narration is on a different paragraph while the last one's steps never finished (it was
      // paused, say for a knowledge check, and then moved on). Those steps can't finish in time
      // with the voice any more, and waking them would run them alongside this paragraph's. Treat
      // it as a skip: put the tools where this paragraph begins, then perform it.
      if (this._running && this._startedFor && this._startedFor !== detail.id && typeof detail.index === "number") {
        this.onSkip(detail).catch(function (error) { console.error("availaTutor:", error) })
        if (detail.playing) this._queuedLive = detail
        return
      }
      this._awaitingClip = false
      var same = detail.id === this.clipId && this._startedFor === detail.id
      this.clipId = detail.id
      this.playing = Boolean(detail.playing)
      if (same) {
        this._setPlaying(this.playing)
        return
      }
      if (this.playing) {
        this._setPlaying(true)
        this._startLive(detail)
      } else {
        this._setPlaying(false)
      }
    },

    /**
     * The reader jumped to another paragraph. Tools catch up to that paragraph's start.
     * @param {{ id: string, index: number, duration?: number, playing?: boolean, rate?: number }} detail
     */
    onSkip: async function (detail) {
      if (!detail || !detail.id) return
      if (detail.rate) this.rate = detail.rate
      var gen = ++this._gen
      this._pendingGen = gen
      this._queuedLive = null
      this._awaitingClip = false
      this._cancel()
      this._startedFor = null
      this.clipId = detail.id
      this.playing = Boolean(detail.playing)
      try {
        await this._resync(detail.index)
      } catch (error) {
        if (gen === this._gen) this._pendingGen = 0
        if (error !== CANCELLED) throw error
        return
      }
      if (gen !== this._gen) return
      this._pendingGen = 0
      var live = this._queuedLive
      this._queuedLive = null
      if (live && live.playing) {
        this.playing = true
        if (live.rate) this.rate = live.rate
        this._setPlaying(true)
        this._startLive(live)
      } else if (this.playing) {
        this._awaitingClip = true
      } else {
        this._setPlaying(false)
      }
    },

    /** The narration bar paused. In-flight steps wait. */
    onPause: function () {
      this.playing = false
      this._setPlaying(false)
    },

    /**
     * Narration speed changed. Later waits follow it.
     * @param {number} rate - Playback rate, 1 is normal.
     */
    onRate: function (rate) {
      if (rate > 0) this.rate = rate
    },

    /** Promise that settles when the current clip's steps finish. */
    hold: function () {
      return this._runPromise || Promise.resolve()
    },

    /**
     * Puts every tool back to how this paragraph started, and stays paused. The narration goes
     * back to the start of the paragraph too: pressing play would otherwise resume the voice
     * mid-sentence while every step ran again from the top.
     */
    undo: async function () {
      this._cancel()
      this._pendingGen = 0
      this._queuedLive = null
      this._awaitingClip = false
      this._startedFor = null
      this.playing = false
      this._setPlaying(false)
      this.rewind()
      if (this.snapshots[this.clipId]) await this._restore(this.snapshots[this.clipId])
      this.dirty = false
      this.onDirty()
    },

    _setPlaying: function (playing) {
      this.playing = playing
      this._lock(playing)
      if (this.cursor) {
        if (playing && this.cursor.resume) this.cursor.resume()
        else if (!playing && this.cursor.freeze) this.cursor.freeze()
      }
      if (playing) this._wake()
    },

    _lock: function (locked) {
      for (var i = 0; i < this.instances.length; i += 1) {
        var inst = this.instances[i]
        if (typeof inst.setLocked === "function") inst.setLocked(locked)
      }
    },

    _cancel: function () {
      this._token += 1
      this._lock(false)
      this._wake()
    },

    _check: function (token) {
      if (token !== this._token) throw CANCELLED
    },

    _wake: function () {
      var waiters = this._waiters
      this._waiters = []
      for (var i = 0; i < waiters.length; i += 1) waiters[i]()
    },

    _gate: async function (token) {
      while (!this.playing) {
        var self = this
        await new Promise(function (resolve) { self._waiters.push(resolve) })
        this._check(token)
      }
    },

    /**
     * Sleeps `ms` timeline milliseconds. Turbo skips the wait. Pause holds it.
     * @param {number} token - Run id from `_cancel`.
     * @param {number} ms - Timeline milliseconds.
     * @param {boolean} turbo - Skip the wait when catching up after a skip.
     */
    _sleep: async function (token, ms, turbo) {
      if (turbo) {
        await this.env.wait(0)
        this._check(token)
        return
      }
      var left = Math.max(0, ms)
      while (left > 0) {
        this._check(token)
        if (!this.playing) {
          await this._gate(token)
          continue
        }
        var slice = Math.min(left, SLICE_MS)
        await this.env.wait(slice / (this.rate || 1))
        this._check(token)
        if (!this.playing) continue
        left -= slice
      }
    },

    /**
     * Remembers a tool and its untouched state the first time an act uses it.
     * @param {object} inst - An adapter instance.
     */
    _adopt: async function (inst) {
      if (!inst || this.hooked.indexOf(inst) >= 0) return
      this.hooked.push(inst)
      this.instances.push(inst)
      var self = this
      if (typeof inst.onUserChange === "function") {
        inst.onUserChange(function () {
          self.dirty = true
          self.onDirty()
        })
      }
      if (typeof inst.snapshot === "function") this.pristine.set(inst, await inst.snapshot())
    },

    /**
     * Opens every tool this clip names, then records the before-state once.
     * @param {string} id - Narration clip id.
     */
    _prepare: async function (id) {
      var steps = this.actsById[id] || []
      for (var i = 0; i < steps.length; i += 1) {
        var split = splitActArgs(steps[i].args)
        if (!split.on) continue
        var inst = await Promise.resolve(this.openTool(split.on))
        await this._adopt(inst)
      }
      if (!this.snapshots[id]) this.snapshots[id] = await this._capture()
    },

    _capture: async function () {
      var entries = []
      for (var i = 0; i < this.instances.length; i += 1) {
        var inst = this.instances[i]
        if (typeof inst.snapshot === "function") entries.push({ inst: inst, data: await inst.snapshot() })
      }
      return entries
    },

    /**
     * Puts tools back. A tool this snapshot never saw returns to its untouched state.
     * @param {{ inst: object, data: * }[]} entries
     */
    _restore: async function (entries) {
      var seen = []
      for (var i = 0; i < entries.length; i += 1) {
        seen.push(entries[i].inst)
        if (typeof entries[i].inst.restore === "function") await entries[i].inst.restore(entries[i].data)
      }
      for (var j = 0; j < this.instances.length; j += 1) {
        var inst = this.instances[j]
        if (seen.indexOf(inst) < 0 && this.pristine.has(inst) && typeof inst.restore === "function") {
          await inst.restore(this.pristine.get(inst))
        }
      }
    },

    /**
     * Fast-forwards so the tools match the start of clip `index`.
     * @param {number} index - Clip index in the chapter manifest.
     */
    _resync: async function (index) {
      if (!this.clips.length) return
      var token = this._token
      if (this.page && typeof this.page.clear === "function") this.page.clear()
      var last = this.clips.length - 1
      var target = clamp(Number(index) || 0, 0, last)
      var from = -1
      for (var i = target; i >= 0; i -= 1) {
        if (this.snapshots[this.clips[i].id]) { from = i; break }
      }
      if (from >= 0) await this._restore(this.snapshots[this.clips[from].id])
      this._check(token)
      var start = from >= 0 ? from : 0
      for (var k = start; k < target; k += 1) {
        this._check(token)
        await this._runClip(this.clips[k].id, true, 0)
      }
      this._check(token)
      if (!this.snapshots[this.clips[target].id]) await this._prepare(this.clips[target].id)
      this.dirty = false
      this.onDirty()
    },

    /**
     * Runs one clip's steps. Turbo performs them with no cursor delay.
     * @param {string} id - Narration clip id.
     * @param {boolean} turbo - Catch-up after a skip, rather than a live performance.
     * @param {number} duration - Clip length in milliseconds. 0 means don't squeeze the steps.
     */
    _runClip: async function (id, turbo, duration) {
      var token = this._token
      if (this.page && typeof this.page.clear === "function") this.page.clear()
      await this._prepare(id)
      this._check(token)
      var steps = this.actsById[id] || []
      var resolved = []
      var nominal = 0
      for (var i = 0; i < steps.length; i += 1) {
        var split = splitActArgs(steps[i].args)
        var inst = this.page
        if (split.on) inst = await Promise.resolve(this.openTool(split.on))
        if (inst) await this._adopt(inst)
        resolved.push({ step: steps[i], split: split, inst: inst })
        nominal += nominalActionMs({ action: steps[i].action, args: split.args }, inst)
      }
      var scale = turbo || !(duration > 0) ? 1 : clamp(duration / Math.max(nominal, 1), MIN_SCALE, MAX_SCALE)
      if (!turbo) this._lock(true)
      try {
        for (var j = 0; j < resolved.length; j += 1) {
          this._check(token)
          await this._perform(token, resolved[j], turbo, scale)
        }
      } finally {
        if (!turbo && token === this._token) this._lock(false)
      }
    },

    /**
     * Runs one step against the page or the tool `on` named.
     * @param {number} token - Run id from `_cancel`.
     * @param {{ step: object, split: { on: string | null, args: * }, inst: object }} item
     * @param {boolean} turbo
     * @param {number} scale
     */
    _perform: async function (token, item, turbo, scale) {
      var self = this
      var fn = item.inst && item.inst.actions && item.inst.actions[item.step.action]
      if (typeof fn !== "function") {
        if (!this._warned[item.step.action]) {
          this._warned[item.step.action] = true
          console.warn('availaTutor: no "' + item.step.action + '" action for this act.')
        }
        return
      }
      var ctx = makeActionCtx({
        turbo: turbo,
        scale: scale,
        cursor: this.cursor,
        rate: function () { return self.rate },
        check: function () { self._check(token) },
        sleep: function (ms) { return self._sleep(token, ms, turbo) },
      })
      try {
        await fn.call(item.inst.actions, item.split.args, ctx)
      } catch (error) {
        if (error === CANCELLED) throw error
        console.warn('availaTutor: act "' + item.step.action + '" failed:', error)
      }
    },

    /**
     * Plays the clip's steps while its narration is running.
     * @param {{ id: string, duration?: number }} detail
     */
    _startLive: function (detail) {
      var self = this
      var id = detail.id
      this._startedFor = id
      var promise = this._runClip(id, false, detail.duration).catch(function (error) {
        if (error !== CANCELLED) console.error("availaTutor:", error)
      })
      this._runPromise = promise
      this._running = true
      promise.then(function () {
        if (self._runPromise === promise) self._running = false
      })
      return promise
    },
  }

  var core = {
    TutorEngine: TutorEngine,
    makeCoordinator: makeCoordinator,
    locateTime: locateTime,
    startOf: startOf,
    stepDuration: stepDuration,
    estimateSayMs: estimateSayMs,
    formatTime: formatTime,
    clipUrl: clipUrl,
    fallbackClipUrl: fallbackClipUrl,
    CANCELLED: CANCELLED,
    MIN_SCALE: MIN_SCALE,
    MAX_SCALE: MAX_SCALE,
    makeActionCtx: makeActionCtx,
    orbitPoints: orbitPoints,
    splitActArgs: splitActArgs,
    precedingAudioId: precedingAudioId,
    ChapterWalk: ChapterWalk,
    heightBelowHeader: heightBelowHeader,
  }
  if (typeof module !== "undefined" && module.exports) module.exports = core
  if (typeof document === "undefined") return

  // ===========================================================================
  // Browser side: cursor, audio, movie bar, mounting
  // ===========================================================================

  var STYLE_ID = "availatutor-styles"
  var PREFS_KEY = "availatutor-prefs"

  var CSS = [
    ".availatutor-lesson,.availatutor-act{display:none}",
    ".availatutor-focus{outline:2px solid #4f9cf9;outline-offset:3px;border-radius:4px}",
    "#audio-player .audio-player-undo{font:inherit;border:0;background:transparent;color:inherit;cursor:pointer;white-space:nowrap;padding:0 .4rem}",
    ".availatutor-cursor{position:absolute;left:0;top:0;z-index:100000;pointer-events:none;opacity:0;",
    "  transition:transform 600ms cubic-bezier(0.4,0,0.2,1),opacity 320ms ease;will-change:transform,opacity}",
    ".availatutor-cursor svg{display:block;margin:-3px 0 0 -5px;",
    "  filter:drop-shadow(0 0 3px #4f9cf9) drop-shadow(0 0 8px rgba(79,156,249,.95)) drop-shadow(0 0 18px rgba(79,156,249,.8));",
    "  transition:transform 110ms}",
    ".availatutor-cursor i{position:absolute;left:-14px;top:-14px;width:28px;height:28px;border-radius:50%;",
    "  border:2px solid rgba(79,156,249,.9);opacity:0;transform:scale(.4);transition:opacity 110ms,transform 110ms}",
    ".availatutor-cursor.is-down svg{transform:scale(.84)}",
    ".availatutor-cursor.is-down i{opacity:1;transform:scale(1)}",
    ".availatutor-frame{margin:1.5rem 0;border-radius:var(--radius-md,0.8rem);overflow:hidden;",
    "  box-shadow:var(--shadow-lg,0 24px 60px rgba(15,23,42,.18));outline:1px solid rgba(148,163,184,.22)}",
    ".availatutor-frame>.monaco{margin:0;border:0;border-radius:0;box-shadow:none}",
    ".availatutor-bar{box-sizing:border-box;margin:0;padding:8px 10px;background:#111827;color:#d4d4d4;",
    "  border-top:1px solid rgba(255,255,255,.08);font:13px/1.4 system-ui,sans-serif}",
    ".availatutor-bar *{box-sizing:border-box}",
    // Three lines tall whatever it shows, so the phone above (sized to the space left) never jumps.
    ".availatutor-bar .at-caption{height:58.8px;margin:6px 0 0;overflow:hidden;font-size:14px;line-height:1.4}",
    ".availatutor-bar .at-caption.is-long{font-size:12px;line-height:1.2;overflow-y:auto}",
    ".availatutor-bar .at-track{display:block}",
    ".availatutor-bar .at-caption:not(.is-transcript) .at-track{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}",
    ".availatutor-bar .at-volume{width:4.5rem;min-width:4.5rem;accent-color:#4f9cf9;cursor:pointer}",
    ".availatutor-bar .at-row{display:flex;flex-wrap:wrap;align-items:center;gap:6px}",
    ".availatutor-bar button,.availatutor-bar select{font:inherit;color:inherit;background:#3c3c3c;",
    "  border:1px solid rgba(255,255,255,.14);border-radius:4px;padding:3px 9px;min-height:30px;cursor:pointer}",
    ".availatutor-bar button:hover:not(:disabled){background:#4a4a4a}",
    ".availatutor-bar button:disabled{opacity:.45;cursor:default}",
    ".availatutor-bar button:focus-visible,.availatutor-bar select:focus-visible,.availatutor-bar input:focus-visible{outline:2px solid #4f9cf9;outline-offset:2px}",
    ".availatutor-bar .at-play{min-width:42px;background:#4f9cf9;color:#0b1220;border-color:#4f9cf9;font-weight:600}",
    ".availatutor-bar .at-play:hover:not(:disabled){background:#6aaefb}",
    ".availatutor-bar .at-scrub{flex:1 1 140px;min-width:100px;accent-color:#4f9cf9}",
    ".availatutor-bar .at-time{font-variant-numeric:tabular-nums;white-space:nowrap}",
    ".availatutor-bar .at-prompt{margin-top:8px;padding:8px;border-radius:4px;background:#1e1e1e}",
    ".availatutor-bar .at-prompt p{margin:0 0 6px}",
    ".availatutor-bar .at-badge{font-size:11px;padding:1px 6px;border-radius:9px;background:#5a4a1a;color:#ffe08a}",
    "@media (max-width:520px){.availatutor-bar .at-scrub{order:9;flex-basis:100%}}",
  ].join("\n")

  function el(tag, attrs) {
    var node = document.createElement(tag)
    var children = Array.prototype.slice.call(arguments, 2)
    for (var key in attrs || {}) {
      if (key === "class") node.className = attrs[key]
      else if (key.slice(0, 2) === "on") node.addEventListener(key.slice(2), attrs[key])
      else node.setAttribute(key, attrs[key])
    }
    children.forEach(function (child) {
      if (child != null) node.appendChild(typeof child === "string" ? document.createTextNode(child) : child)
    })
    return node
  }

  function loadPrefs() {
    try {
      var saved = JSON.parse(localStorage.getItem(PREFS_KEY) || "{}")
      var volume = typeof saved.volume === "number" ? clamp(saved.volume, 0, 1) : 1
      return { rate: SPEEDS.indexOf(saved.rate) >= 0 ? saved.rate : 1, muted: Boolean(saved.muted), volume: volume }
    } catch (error) {
      return { rate: 1, muted: false, volume: 1 }
    }
  }

  function savePrefs(prefs) {
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify(prefs))
    } catch (error) { /* private window or blocked storage: the setting just won't stick */ }
  }

  /** The tutor's fake mouse pointer. Positions are in document coordinates. */
  function Cursor(home) {
    this.node = el("div", { class: "availatutor-cursor", "aria-hidden": "true" },
      el("i"))
    this.node.insertAdjacentHTML("afterbegin",
      '<svg width="22" height="22" viewBox="0 0 24 24"><path d="M5 3l14 8-6 2-3 6z" fill="#111" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg>')
    document.body.appendChild(this.node)
    this.home = home
    this.at = null
    this.target = null
    this._on = false
    this._wasOn = false
    this._fadeTimer = null
  }

  Cursor.prototype = {
    _place: function (doc, ms) {
      // Transform uses the move's own time. Opacity keeps the fade time.
      this.node.style.transitionDuration = (ms || 0) + "ms, 320ms"
      this.node.style.transform = "translate(" + doc.x + "px," + doc.y + "px)"
      this.at = doc
      this.target = doc
    },
    _toDoc: function (p) {
      return { x: p.x + window.pageXOffset, y: p.y + window.pageYOffset }
    },
    /** Drops a scheduled fade so a new move can keep the cursor up. */
    _clearFade: function () {
      if (!this._fadeTimer) return
      clearTimeout(this._fadeTimer)
      this._fadeTimer = null
    },
    /**
     * Fades the cursor out once `ms` of movement, plus a short hold, has passed.
     * @param {number} ms - How long the current move takes.
     */
    _arm: function (ms) {
      var self = this
      this._clearFade()
      this._fadeTimer = setTimeout(function () {
        self._fadeTimer = null
        self._on = false
        self.node.style.opacity = "0"
      }, Math.max(0, ms) + 160)
    },
    show: function () {
      this._clearFade()
      this._on = true
      this.node.style.opacity = "1"
    },
    hide: function () {
      this._clearFade()
      this._on = false
      this.node.style.opacity = "0"
    },
    distanceTo: function (point) {
      if (!this.at) return 600
      var doc = this._toDoc(point)
      return Math.hypot(doc.x - this.at.x, doc.y - this.at.y)
    },
    /** Uses even steps for a traced path, then restores the usual ease. */
    linear: function (on) {
      this.node.style.transitionTimingFunction = on ? "linear" : ""
    },
    /** Glides to a viewport point. Pass false to keep the page from scrolling. */
    moveTo: function (point, ms, scroll) {
      var y = point.y
      if (scroll !== false && (y < 80 || y > window.innerHeight - 80)) {
        var before = window.pageYOffset
        window.scrollBy({ top: y - window.innerHeight / 2, behavior: "instant" })
        y -= window.pageYOffset - before
      }
      var doc = this._toDoc({ x: point.x, y: y })
      if (!(ms > 0)) {
        this._place(doc, 0)
        return
      }
      this.show()
      if (!this.at) {
        var start = this._toDoc(this.home())
        this._place(start, 0)
        void this.node.offsetWidth // commit the start position before animating
      }
      this._place(doc, ms)
      this._arm(ms)
    },
    press: function () {
      var node = this.node
      this.show()
      node.classList.add("is-down")
      setTimeout(function () { node.classList.remove("is-down") }, 110)
      this._arm(110)
    },
    /** Stops mid-flight and fades out: the student has the tool now. */
    freeze: function () {
      this._wasOn = this._on
      if (this.at) {
        var matrix = getComputedStyle(this.node).transform
        this.node.style.transitionDuration = "0ms, 320ms"
        if (matrix && matrix !== "none") this.node.style.transform = matrix
      }
      this.node.classList.remove("is-down")
      this.hide()
    },
    /** Fades back in and finishes a move that was interrupted. */
    resume: function () {
      if (!this._wasOn) return
      this._wasOn = false
      this.show()
      if (!this.target) this._place(this._toDoc(this.home()), 0)
      else this._place(this.target, 220)
      this._arm(220)
    },
  }

  function makeAudio() {
    // One element plays every line. The reader's Play click unlocks it, and browsers that
    // only allow sound from a gesture (Safari, iOS) keep letting that element play. A fresh
    // element per line, started from a timer, can be refused there, and the refusal was
    // swallowed: the line played as silence for its whole length.
    var audio = new Audio()
    audio.preload = "auto"
    // Fetches the next line while this one plays so the browser has it cached (as
    // audio-player.js does). Muted, and never played.
    var preloader = new Audio()
    preloader.preload = "auto"
    preloader.muted = true
    var swallow = function () {}
    var wantPlaying = false
    var failed = false
    audio.addEventListener("playing", function () { failed = false })
    /**
     * When a clip fails, tries it once from fallbackClipUrl.
     * @param {HTMLAudioElement} el
     * @param {string} src - The lesson's clip path.
     */
    var armFallback = function (el, src) {
      // The element is reused for the next clip, so drop the last clip's listener first.
      if (el._clipFallback) el.removeEventListener("error", el._clipFallback)
      el._clipFallback = null
      var r2 = fallbackClipUrl(src)
      if (!r2 || r2 === clipUrl(src)) return
      var onError = function () {
        el.removeEventListener("error", onError)
        el._clipFallback = null
        if (el.src === r2) return
        el.src = r2
        if (el === audio && wantPlaying) {
          var restarted = el.play()
          if (restarted && restarted.catch) restarted.catch(swallow)
        }
      }
      el._clipFallback = onError
      el.addEventListener("error", onError)
    }
    // The lesson's own volume, scaled by the page's master volume (page-volume.js) so the narration
    // bar's slider and mute control tutor lessons too.
    var ownVolume = 1
    var pageVolume = typeof window !== "undefined" ? window.availaVolume : null
    var applyVolume = function () {
      audio.volume = ownVolume * (pageVolume ? pageVolume.effective() : 1)
    }
    if (pageVolume) {
      pageVolume.ensurePanel()
      pageVolume.subscribe(applyVolume)
    }
    return {
      /** Fetches the next line while this one is still playing, so the handoff is not a reload. */
      prime: function (src) {
        var url = clipUrl(src)
        if (!url || preloader.src === url || audio.src === url) return
        preloader.src = url
      },
      play: function (src, opts) {
        var url = clipUrl(src)
        failed = false
        armFallback(audio, src)
        if (audio.src === url) {
          try { audio.currentTime = 0 } catch (error) { /* nothing loaded yet */ }
        } else {
          audio.src = url
        }
        wantPlaying = true
        audio.playbackRate = opts.rate
        ownVolume = opts.volume === undefined ? 1 : opts.volume
        applyVolume()
        audio.muted = opts.muted
        var started = audio.play()
        if (started && started.catch) {
          started.catch(function (error) {
            // Aborted by the next src change or a pause is normal; anything else means no voice.
            if (error && error.name === "AbortError") return
            failed = true
            console.warn("availaTutor: a narration line could not play.", error)
          })
        }
      },
      /** True once the current line has played to its end. */
      ended: function () { return Boolean(audio.src) && audio.ended },
      /** True when the current line could not play, so the lesson should not wait on it. */
      failed: function () { return failed || Boolean(audio.error && !audio._clipFallback) },
      pause: function () { wantPlaying = false; audio.pause() },
      resume: function () {
        if (!audio.ended && audio.src) {
          var started = audio.play()
          if (started && started.catch) started.catch(swallow)
        }
      },
      stop: function () {
        wantPlaying = false
        audio.pause()
        try { audio.currentTime = 0 } catch (error) { /* nothing loaded yet */ }
      },
      setRate: function (rate) { audio.playbackRate = rate },
      setMuted: function (muted) { audio.muted = muted },
      setVolume: function (volume) { ownVolume = volume; applyVolume() },
      /** Milliseconds into the clip, or null when nothing is loaded. */
      position: function () {
        if (!audio.src) return null
        var ms = audio.currentTime * 1000
        return isFinite(ms) ? ms : null
      },
    }
  }

  var wait = (function () {
    var calls = 0
    return function (ms) {
      if (ms > 0) return new Promise(function (resolve) { setTimeout(resolve, ms) })
      // Fast-forwarding: mostly microtasks, but hand the browser a turn now and then.
      calls += 1
      if (calls % 25 === 0) return new Promise(function (resolve) { setTimeout(resolve, 0) })
      return Promise.resolve()
    }
  })()

  var coordinator = makeCoordinator(function (name) {
    document.dispatchEvent(new CustomEvent(name))
  })
  // Chapter narration asks the tutor to stop talking when it starts.
  document.addEventListener("availatutor:pause-request", function () {
    if (coordinator.active) coordinator.active.pause()
  })

  // -- movie bar -------------------------------------------------------------

  function buildBar(engine, lesson, api) {
    var steps = engine.steps
    var playBtn = el("button", { type: "button", class: "at-play" })
    var prevBtn = el("button", { type: "button", "aria-label": "Previous step", title: "Previous step" }, "⏮")
    var nextBtn = el("button", { type: "button", "aria-label": "Next step", title: "Next step" }, "⏭")
    var restartBtn = el("button", { type: "button", "aria-label": "Start over", title: "Start over" }, "↻")
    var scrub = el("input", {
      type: "range", class: "at-scrub", min: "0", max: String(Math.round(engine.total)), step: "1", value: "0",
      "aria-label": "Lesson timeline",
    })
    var time = el("span", { class: "at-time" })
    var muteBtn = el("button", { type: "button", "aria-label": "Mute narration", title: "Mute narration" })
    var volume = el("input", {
      type: "range", class: "at-volume", min: "0", max: "1", step: "0.05", value: String(engine.volume),
      "aria-label": "Narration volume", title: "Narration volume",
    })
    var speed = el("select", { "aria-label": "Playback speed", title: "Playback speed" })
    SPEEDS.forEach(function (s) { speed.appendChild(el("option", { value: String(s) }, s + "×")) })
    speed.value = String(engine.rate)
    var undoBtn = el("button", { type: "button", title: "Put the code back the way the lesson has it at this point" }, "Undo my work")
    var track = el("span", { class: "at-track" })
    var caption = el("p", { class: "at-caption", "aria-live": "polite" }, track)
    var promptBox = el("div", { class: "at-prompt", hidden: "" })
    var silent = steps.some(function (s) { return !hasClip(s) && !isSilent(s) })
    var badge = silent
      ? el("span", { class: "at-badge", title: "Some steps have no narration yet. Build the book signed in, with edge-tts installed, to generate it." },
          "no narration")
      : null

    var bar = el("div", { class: "availatutor-bar", role: "group", "aria-label": "Tutor lesson controls" },
      el("div", { class: "at-row" }, restartBtn, prevBtn, playBtn, nextBtn, scrub, time, muteBtn, volume, speed, undoBtn, badge),
      caption,
      promptBox)

    var scrubbing = false
    var message = ""

    function showPrompt(text, buttons) {
      promptBox.textContent = ""
      promptBox.appendChild(el("p", {}, text))
      var row = el("div", { class: "at-row" })
      buttons.forEach(function (b) {
        row.appendChild(el("button", { type: "button", onclick: function () { hidePrompt(); b.run() } }, b.label))
      })
      promptBox.appendChild(row)
      promptBox.hidden = false
      var first = row.querySelector("button")
      if (first) first.focus()
    }
    function hidePrompt() {
      promptBox.hidden = true
      promptBox.textContent = ""
    }

    function pressPlay() {
      if (engine.playing) {
        engine.pause()
        message = "Paused. The code is yours. Press play to continue."
        return
      }
      message = ""
      if (engine.ended) {
        if (engine.dirty) {
          showPrompt("Starting over puts the lesson's starting code back and replaces your changes.", [
            { label: "Start over", run: function () { engine.restart() } },
            { label: "Cancel", run: function () {} },
          ])
        } else {
          engine.restart()
        }
        return
      }
      if (engine.dirty) {
        showPrompt("You've changed the code since the lesson last set it.", [
          { label: "Undo my changes & continue", run: function () { engine.undo().then(function () { engine.play() }) } },
          { label: "Keep my changes & continue", run: function () { engine.play() } },
        ])
        return
      }
      engine.play()
    }

    function persist() {
      savePrefs({ rate: engine.rate, muted: engine.muted, volume: engine.volume })
    }

    playBtn.addEventListener("click", pressPlay)
    restartBtn.addEventListener("click", function () { hidePrompt(); message = ""; engine.restart() })
    prevBtn.addEventListener("click", function () { hidePrompt(); engine.prevStep() })
    nextBtn.addEventListener("click", function () { hidePrompt(); engine.nextStep() })
    undoBtn.addEventListener("click", function () {
      hidePrompt()
      engine.undo().then(function () {
        message = engine.ended ? "Your changes are undone." : "Undone. Press play and the lesson picks up from this step."
        render()
      })
    })
    muteBtn.addEventListener("click", function () {
      engine.setMuted(!engine.muted)
      persist()
    })
    volume.addEventListener("input", function () {
      engine.setVolume(Number(volume.value))
      persist()
    })
    speed.addEventListener("change", function () {
      engine.setRate(Number(speed.value))
      persist()
    })
    scrub.addEventListener("input", function () {
      scrubbing = true
      time.textContent = formatTime(Number(scrub.value)) + " / " + formatTime(engine.total)
    })
    scrub.addEventListener("change", function () {
      scrubbing = false
      hidePrompt()
      engine.seekToTime(Number(scrub.value))
    })

    function render() {
      var step = steps[engine.index]
      playBtn.textContent = engine.playing ? "⏸" : engine.ended ? "↻" : "▶"
      var playLabel = engine.playing ? "Pause and try it yourself" : engine.ended ? "Play again" : "Play"
      playBtn.setAttribute("aria-label", playLabel)
      playBtn.title = playLabel
      if (!scrubbing) {
        scrub.value = String(Math.round(engine.position))
        time.textContent = formatTime(engine.position) + " / " + formatTime(engine.total)
      }
      scrub.setAttribute("aria-valuetext", time.textContent)
      var quiet = engine.muted || engine.volume === 0
      muteBtn.textContent = quiet ? "🔇" : engine.volume < 0.5 ? "🔉" : "🔊"
      muteBtn.setAttribute("aria-label", engine.muted ? "Unmute narration" : "Mute narration")
      if (document.activeElement !== volume) volume.value = String(engine.volume)
      undoBtn.disabled = !engine.dirty
      var transcript = engine.playing ? (step && step.say) || "" : ""
      var text = transcript || statusText()
      caption.classList.toggle("is-transcript", Boolean(transcript))
      if (text !== shown) {
        shown = text
        track.textContent = text
        if (text) caption.setAttribute("title", text)
        else caption.removeAttribute("title")
        // A long line on a narrow screen gets smaller text so the whole line still fits.
        caption.classList.remove("is-long")
        if (transcript && caption.scrollHeight > caption.clientHeight + 1) caption.classList.add("is-long")
      }
    }

    var shown = ""

    /** The one line under the controls when narration is not playing. */
    function statusText() {
      if (message) return message
      if (engine.ended) return "Lesson finished. The tool is yours to try."
      if (!engine.started) return "Press play. Pause any time to try it yourself."
      return ""
    }

    var pending = false
    engine.onChange = function () {
      if (pending) return
      pending = true
      requestAnimationFrame(function () {
        pending = false
        render()
      })
    }
    render()
    return { bar: bar, playButton: playBtn }
  }

  // -- registry and mounting -------------------------------------------------

  var adapters = []
  var pending = []
  var tutors = []

  /**
   * Puts the movie bar under the tool and frames them as one player.
   * @param {HTMLElement} root - The tool the lesson drives.
   * @param {HTMLElement} bar - The movie bar.
   */
  function surroundTool(root, bar) {
    var parent = root.parentNode
    if (!parent) {
      root.insertAdjacentElement("afterend", bar)
      return
    }
    var frame = el("div", { class: "availatutor-frame" })
    parent.insertBefore(frame, root)
    frame.appendChild(root)
    frame.appendChild(bar)
  }

  function resolveTarget(lessonEl, lesson) {
    if (lesson.target) return document.querySelector(lesson.target)
    return lessonEl.previousElementSibling
  }

  function tryMount(lessonEl) {
    if (lessonEl.hasAttribute("data-availatutor-mounted")) return
    var lesson
    try {
      lesson = JSON.parse(lessonEl.getAttribute("data-lesson"))
    } catch (error) {
      console.warn("availaTutor: a lesson on this page could not be read.", error)
      lessonEl.setAttribute("data-availatutor-mounted", "error")
      return
    }
    var target = resolveTarget(lessonEl, lesson)
    if (!target) return
    var entry = null
    for (var i = 0; i < adapters.length && !entry; i += 1) {
      try {
        if (adapters[i].adapter.match(target)) entry = adapters[i]
      } catch (error) {
        console.warn("availaTutor: adapter " + adapters[i].name + " failed to match.", error)
      }
    }
    if (!entry) return
    lessonEl.setAttribute("data-availatutor-mounted", "1")
    Promise.resolve(entry.adapter.attach(target))
      .then(function (instance) { return mountTutor(lessonEl, lesson, target, instance) })
      .catch(function (error) {
        lessonEl.setAttribute("data-availatutor-mounted", "error")
        console.warn("availaTutor: the " + entry.name + " adapter could not attach to its tool.", error)
      })
  }

  async function mountTutor(lessonEl, lesson, target, instance) {
    var root = instance.root || target
    var prefs = loadPrefs()
    var homeButton = null
    var cursor = new Cursor(function () {
      var rect = (homeButton || root).getBoundingClientRect()
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
    })
    var env = {
      wait: wait,
      audio: makeAudio(),
      cursor: cursor,
      reveal: function () {
        var rect = root.getBoundingClientRect()
        if (rect.bottom < 0 || rect.top > window.innerHeight) {
          root.scrollIntoView({ block: "center", behavior: "instant" })
        }
      },
    }
    var engine = new TutorEngine({
      steps: lesson.steps, adapter: instance, env: env, coordinator: coordinator,
      rate: prefs.rate, muted: prefs.muted, volume: prefs.volume,
    })
    await engine.init()
    var built = buildBar(engine, lesson)
    homeButton = built.playButton
    surroundTool(root, built.bar)

    // The student touching the tool while the tutor drives it takes over. The
    // tutor's own events are synthetic (isTrusted is false) so they never do.
    function takeOver(event) {
      if (event.isTrusted && engine.playing) engine.pause()
    }
    root.addEventListener("pointerdown", takeOver, true)
    root.addEventListener("keydown", takeOver, true)

    tutors.push(engine)
    api.tutors = tutors
  }

  function mountPending() {
    var still = []
    pending.forEach(function (lessonEl) {
      tryMount(lessonEl)
      if (!lessonEl.hasAttribute("data-availatutor-mounted")) still.push(lessonEl)
    })
    pending = still
  }

  function scan() {
    var found = document.querySelectorAll(".availatutor-lesson:not([data-availatutor-mounted])")
    for (var i = 0; i < found.length; i += 1) {
      if (pending.indexOf(found[i]) < 0) pending.push(found[i])
    }
    mountPending()
  }

  function registerAdapter(name, adapter) {
    adapters.push({ name: name, adapter: adapter })
    mountPending()
  }

  function warnAboutUnclaimed() {
    pending.forEach(function (lessonEl) {
      if (!lessonEl.hasAttribute("data-availatutor-mounted")) {
        console.warn("availaTutor: no adapter claimed the tool this lesson belongs to, so it will not play.", lessonEl.previousElementSibling)
      }
    })
  }

  var api = window.availaTutor = {
    registerAdapter: registerAdapter,
    tutors: tutors,
    coordinator: coordinator,
    TutorEngine: TutorEngine,
  }

  // Adapters that registered before this script loaded queued themselves up.
  var queued = window.availaTutorQueue
  window.availaTutorQueue = { push: function (entry) { registerAdapter(entry[0], entry[1]) } }
  if (Array.isArray(queued)) queued.forEach(function (entry) { adapters.push({ name: entry[0], adapter: entry[1] }) })

  /**
   * Page moves for an act step that does not name a tool: scroll and draw_attention.
   */
  function makePageAdapter() {
    var focused = null
    /**
     * The element selector names, or null when it matches nothing.
     * @param {string | null} selector
     */
    function find(selector) {
      if (!selector) return null
      var node = null
      try { node = document.querySelector(selector) } catch (error) {
        console.warn("availaTutor: \"" + selector + "\" is not a valid selector.", error)
        return null
      }
      if (!node) console.warn('availaTutor: nothing on the page matches "' + selector + '".')
      return node
    }
    /**
     * Outlines selector and forgets the previous outline. A null selector only clears.
     * @param {string | null} selector
     */
    function focus(selector) {
      if (focused) focused.classList.remove("availatutor-focus")
      focused = null
      var node = find(selector)
      if (!node) return null
      node.classList.add("availatutor-focus")
      focused = node
      return node
    }
    return {
      clear: function () { focus(null) },
      actions: {
        /**
         * Scrolls selector into view and outlines it.
         * @param {{ selector?: string }} args
         * @param {{ turbo: boolean, sleep: function(number): Promise }} ctx
         */
        scroll: async function (args, ctx) {
          var node = focus(args && args.selector)
          if (!node) return
          node.scrollIntoView({ block: "center", behavior: ctx.turbo ? "instant" : "smooth" })
          await ctx.sleep(ctx.turbo ? 0 : 400)
        },
        /**
         * Sends the cursor around selector in one clockwise lap, with no outline.
         * @param {{ selector?: string }} args
         * @param {{ turbo: boolean, sleep: function(number): Promise, moveTo: function(object): Promise, trace: function(object[], number): Promise }} ctx
         */
        draw_attention: async function (args, ctx) {
          var node = find(args && args.selector)
          if (focused) focused.classList.remove("availatutor-focus")
          focused = null
          if (!node || ctx.turbo) return
          var box = node.getBoundingClientRect()
          if (box.bottom < 100 || box.top > window.innerHeight - 100) {
            node.scrollIntoView({ block: "center", behavior: "smooth" })
            await ctx.sleep(450)
            box = node.getBoundingClientRect()
          }
          var points = orbitPoints(box, { width: window.innerWidth, height: window.innerHeight })
          await ctx.moveTo(points[0])
          await ctx.trace(points.slice(1), 1500)
        },
      },
      /**
       * How long a page action takes at normal speed.
       * @param {string} action
       */
      nominalMs: function (action) {
        if (action === "draw_attention") return 2200
        return 700
      },
    }
  }

  /**
   * Attaches the adapter that matches selector, once, and pauses narration if the student uses the tool.
   * @param {string} selector - CSS selector from the act step's `on`.
   * @param {Map<Element, Promise>} cache
   * @param {ChapterWalk} walk
   */
  function openActTool(selector, cache, walk) {
    var target = null
    try { target = document.querySelector(selector) } catch (error) {
      console.warn("availaTutor: \"" + selector + "\" is not a valid selector.", error)
      return Promise.resolve(null)
    }
    if (!target) {
      console.warn('availaTutor: nothing on the page matches "' + selector + '".')
      return Promise.resolve(null)
    }
    if (cache.has(target)) return cache.get(target)
    var entry = null
    for (var i = 0; i < adapters.length && !entry; i += 1) {
      try {
        if (adapters[i].adapter.match(target)) entry = adapters[i]
      } catch (error) {
        console.warn("availaTutor: adapter " + adapters[i].name + " failed to match.", error)
      }
    }
    if (!entry) {
      console.warn('availaTutor: no adapter claimed "' + selector + '", so this act cannot drive it.')
      var missing = Promise.resolve(null)
      cache.set(target, missing)
      return missing
    }
    var pending = Promise.resolve(entry.adapter.attach(target)).then(function (instance) {
      var root = (instance && instance.root) || target
      function takeOver(event) {
        if (event.isTrusted && walk.playing) {
          document.dispatchEvent(new CustomEvent("availaaudio:pause-request"))
        }
      }
      root.addEventListener("pointerdown", takeOver, true)
      root.addEventListener("keydown", takeOver, true)
      return instance
    })
    cache.set(target, pending)
    return pending
  }

  /**
   * Listens to the chapter narration bar and performs every `.availatutor-act` on its clip.
   * Does nothing when the page has no acts or no narration manifest.
   */
  function startChapterWalk() {
    var actEls = document.querySelectorAll(".availatutor-act")
    if (!actEls.length) return
    var manifestEl = document.getElementById("audio-manifest")
    if (!manifestEl) return
    var manifest
    try { manifest = JSON.parse(manifestEl.textContent) } catch (error) {
      console.warn("availaTutor: the chapter audio manifest could not be read.", error)
      return
    }
    if (!Array.isArray(manifest) || !manifest.length) return

    var actsById = {}
    for (var i = 0; i < actEls.length; i += 1) {
      var data
      try { data = JSON.parse(actEls[i].getAttribute("data-act") || "") } catch (error) {
        console.warn("availaTutor: an act on this page could not be read.", error)
        continue
      }
      // A say line is the act's own clip. Otherwise the act rides the paragraph before it.
      var audioId = (data && data.clip && data.clip.id) || precedingAudioId(actEls[i])
      if (!audioId) {
        console.warn("availaTutor: an act has no narrated block before it, so it will not play.", actEls[i])
        continue
      }
      var steps = (data && data.steps) || []
      if (!actsById[audioId]) actsById[audioId] = []
      actsById[audioId] = actsById[audioId].concat(steps)
    }
    if (!Object.keys(actsById).length) return

    var cursor = new Cursor(function () {
      var bar = document.getElementById("audio-player")
      var rect = (bar || document.body).getBoundingClientRect()
      return { x: rect.left + rect.width / 2, y: rect.top + Math.min(rect.height / 2, 20) }
    })
    var cache = new Map()
    var undoBtn = null
    var walk
    /** Adds Undo to the narration bar the first time that bar exists. */
    function ensureUndo() {
      var bar = document.getElementById("audio-player")
      if (!bar || undoBtn) return
      undoBtn = el("button", {
        type: "button",
        class: "audio-player-undo",
        hidden: "",
        title: "Put the page back the way this paragraph started",
      }, "Undo my work")
      undoBtn.addEventListener("click", function () {
        document.dispatchEvent(new CustomEvent("availaaudio:pause-request"))
        walk.undo()
      })
      bar.appendChild(undoBtn)
    }
    /** Shows Undo only after the student has changed a tool the walk is driving. */
    function updateUndo() {
      ensureUndo()
      if (undoBtn) undoBtn.hidden = !walk.dirty
    }
    walk = new ChapterWalk({
      clips: manifest.map(function (clip) { return { id: clip.id } }),
      actsById: actsById,
      cursor: cursor,
      env: { wait: wait },
      page: makePageAdapter(),
      openTool: function (selector) { return openActTool(selector, cache, walk) },
      onDirty: updateUndo,
      rewind: function () { document.dispatchEvent(new CustomEvent("availaaudio:rewind")) },
    })

    document.addEventListener("availaaudio:clip", function (event) {
      ensureUndo()
      walk.onClip(event.detail)
    })
    document.addEventListener("availaaudio:skip", function (event) {
      ensureUndo()
      walk.onSkip(event.detail)
    })
    document.addEventListener("availaaudio:paused", function () { walk.onPause() })
    document.addEventListener("availaaudio:rate", function (event) {
      if (event.detail) walk.onRate(event.detail.rate)
    })
    document.addEventListener("availaaudio:before-advance", function (event) {
      if (event.detail && typeof event.detail.waitUntil === "function") event.detail.waitUntil(walk.hold())
    })

    var reading = document.querySelector(".now-reading")
    if (reading && reading.getAttribute("data-audio-id")) {
      var currentId = reading.getAttribute("data-audio-id")
      var currentIndex = 0
      for (var n = 0; n < manifest.length; n += 1) {
        if (manifest[n].id === currentId) currentIndex = n
      }
      var toggle = document.querySelector(".audio-player-toggle")
      walk.onClip({
        id: currentId,
        index: currentIndex,
        playing: Boolean(toggle && toggle.getAttribute("aria-pressed") === "true"),
        duration: 0,
        rate: 1,
      })
    }
  }

  /**
   * How far the book header reaches down the viewport, or null when the page has none.
   */
  function bookHeaderOffset() {
    var nodes = document.querySelectorAll("header.entry-header, header.site-header")
    var offset = 0
    var found = false
    for (var i = 0; i < nodes.length; i += 1) {
      var box = nodes[i].getBoundingClientRect()
      if (box.height <= 0) continue
      found = true
      if (box.bottom > offset) offset = box.bottom
    }
    return found ? offset : null
  }

  /**
   * Pixels the lesson bar and the frame's margins take up around one phone.
   * @param {Element} phoneEl
   */
  function chromeAroundPhone(phoneEl) {
    var frame = phoneEl.closest(".availatutor-frame")
    if (!frame) return 0
    var style = getComputedStyle(frame)
    var margin = (parseFloat(style.marginTop) || 0) + (parseFloat(style.marginBottom) || 0)
    var bar = frame.querySelector(".availatutor-bar")
    var barH = bar ? bar.getBoundingClientRect().height : 0
    var gaps = frame.getBoundingClientRect().height - phoneEl.getBoundingClientRect().height - barH
    return Math.max(0, Math.round(margin + barH + Math.max(0, gaps) + 12))
  }

  /**
   * Sets each phone's height to the screen under the book header, above the lesson bar.
   * The simulator reads --muse-sim-height and otherwise keeps its own size.
   */
  function fitMuseSimulators() {
    var offset = bookHeaderOffset()
    if (offset == null) return
    var phones = document.querySelectorAll("muse-simulator")
    for (var i = 0; i < phones.length; i += 1) {
      var height = heightBelowHeader(offset, chromeAroundPhone(phones[i]))
      if (phones[i].style.getPropertyValue("--muse-sim-height") !== height) {
        phones[i].style.setProperty("--muse-sim-height", height)
      }
    }
  }

  /** Keeps phone heights in step with the header as the window changes. */
  function watchSimulatorHeight() {
    var pending = false
    function schedule() {
      if (pending) return
      pending = true
      requestAnimationFrame(function () {
        pending = false
        fitMuseSimulators()
      })
    }
    schedule()
    window.addEventListener("resize", schedule)
    if (typeof ResizeObserver === "function") {
      var observer = new ResizeObserver(schedule)
      document.querySelectorAll("header.entry-header, header.site-header").forEach(function (header) {
        observer.observe(header)
      })
    }
    if (typeof MutationObserver === "function" && document.body) {
      var added = new MutationObserver(schedule)
      added.observe(document.body, { childList: true, subtree: true })
    }
  }

  function start() {
    if (!document.getElementById(STYLE_ID)) {
      var style = el("style", { id: STYLE_ID })
      style.textContent = CSS
      document.head.appendChild(style)
    }
    scan()
    startChapterWalk()
    watchSimulatorHeight()
    window.addEventListener("load", function () { setTimeout(warnAboutUnclaimed, 5000) })
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start)
  else start()
})()
