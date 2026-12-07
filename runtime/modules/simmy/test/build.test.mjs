import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { describe, it } from "node:test"

import { bundle, outFile } from "../../scripts/build.js"

const file = outFile("simmy")

describe("generated bundle", () => {
    it("matches what src/ builds to", async () => {
        const files = await bundle("simmy", false)
        const js = files.find((item) => item.path.endsWith("simmy.js"))
        assert.equal(readFileSync(file, "utf8"), js.text,
            "system-files/dev/simmy.js is stale. Run `npm run build simmy` in tools/modules.")
        assert.equal(readFileSync(`${file}.map`, "utf8"), js.mapText,
            "system-files/dev/simmy.js.map is stale. Run `npm run build simmy` in tools/modules.")
    })

    it("starts with the do-not-edit banner", () => {
        assert.match(readFileSync(file, "utf8").slice(0, 300), /GENERATED from tools\/modules\/simmy\. Do not edit/)
    })
})
