import assert from "node:assert/strict"
import { describe, it } from "node:test"

import { resolveSetup } from "../src/setups.js"

describe("setup names", () => {
    it("maps the chapter names onto the phone's catalog", () => {
        assert.equal(resolveSetup("first-five-minutes"), "ch1-first-five-minutes")
        assert.equal(resolveSetup("data-controls"), "ch1-data-controls")
        assert.equal(resolveSetup("set-your-goal"), "ch1-set-your-goal")
        assert.equal(resolveSetup("ideas-and-the-feed"), "ch1-ideas-and-feed")
        assert.equal(resolveSetup("connect-email"), "ch2-connect-email")
        assert.equal(resolveSetup("daily-watch"), "ch2-daily-watch")
        assert.equal(resolveSetup("shopping-with-approval"), "ch2-shopping-approval")
        assert.equal(resolveSetup("job-on-a-website"), "ch2-website-job")
        assert.equal(resolveSetup("draft-approve-send"), "ch2-draft-approve-send")
        assert.equal(resolveSetup("scope-and-build"), "ch3-scope-build")
        assert.equal(resolveSetup("share-and-ship-again"), "ch3-share-ship")
        assert.equal(resolveSetup("run-the-business-day"), "ch4-business-day")
    })

    it("leaves a catalog id alone and defaults when the attribute is empty", () => {
        assert.equal(resolveSetup("ch1-first-run"), "ch1-first-run")
        assert.equal(resolveSetup(""), "ch1-first-five-minutes")
        assert.equal(resolveSetup("not-a-setup"), "not-a-setup")
    })
})
