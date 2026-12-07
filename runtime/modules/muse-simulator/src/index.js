// Muse simulator: a practice phone for Hire Your First Agent, driven by the
// chapter tutor. Source of the system file tools/system-files/dev/muse-simulator.js.
//
// A chapter imports it with `_$_import: muse-simulator` and places
//
//     ::: {.simulator #simulator-first-five-minutes setup="first-five-minutes"}
//     **Simulator: First Five Minutes.** Send a first message and visit each tab.
//     :::
//
// A `::: {.tutor target="#simulator-first-five-minutes"}` lesson after it can
// `script` what Muse follows, then `do` the next line of that script.
import { defineMuseSimulator, defineSetup, MUSE_SIM_SETUPS } from "./engine.js"
import { start } from "./mount.js"

defineMuseSimulator()

// Host pages can build any setup from script:
//   MuseSimulator.defineSetup("my-trip", { title, checklist, intro, steps, outro })
//   document.querySelector("muse-simulator").loadSetup("my-trip", spec)
// or a lesson can: `- setup: { id: "my-trip", define: { ... } }`.
if (typeof window !== "undefined") {
    window.MuseSimulator = Object.assign(window.MuseSimulator || {}, {
        defineSetup,
        setups: () => Object.keys(MUSE_SIM_SETUPS),
    })
}

if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start)
} else {
    start()
}
