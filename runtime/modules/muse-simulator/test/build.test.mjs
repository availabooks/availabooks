import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { describe, it } from "node:test"

import { bundle, outFile } from "../../scripts/build.js"

const file = outFile("muse-simulator")

describe("generated bundle", () => {
    it("matches what src/ builds to", async () => {
        const files = await bundle("muse-simulator", false)
        const js = files.find((item) => item.path.endsWith("muse-simulator.js"))
        assert.equal(readFileSync(file, "utf8"), js.text,
            "runtime/system/muse-simulator.js is stale. Run `npm run build muse-simulator` in runtime/modules.")
        assert.equal(readFileSync(`${file}.map`, "utf8"), js.mapText,
            "runtime/system/muse-simulator.js.map is stale. Run `npm run build muse-simulator` in runtime/modules.")
    })

    it("starts with the do-not-edit banner", () => {
        assert.match(readFileSync(file, "utf8").slice(0, 300), /GENERATED from runtime\/modules\/muse-simulator\. Do not edit/)
    })
})
