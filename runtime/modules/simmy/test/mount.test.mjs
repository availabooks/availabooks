import assert from "node:assert/strict"
import { describe, it } from "node:test"

import { buildMissedPrompt } from "../src/mount.js"

describe("buildMissedPrompt", () => {
    const mod = {
        assignment: { title: "Managing Workbooks" },
        tasks: [
            { id: "freeze", name: "Freeze panes", text: "Keep row 1 and column A visible." },
            { id: "qat", name: "Quick Access Toolbar", text: "Add Sort Ascending." },
        ],
    }

    it("returns empty when every task is clean", () => {
        const prompt = buildMissedPrompt(mod, {
            earned: 10,
            points: 10,
            tasks: [
                { taskId: "freeze", earned: 6, points: 6, deductions: [] },
                { taskId: "qat", earned: 4, points: 4, deductions: [] },
            ],
        })
        assert.equal(prompt, "")
    })

    it("includes missed task wording and grader messages", () => {
        const prompt = buildMissedPrompt(mod, {
            earned: 4,
            points: 10,
            tasks: [
                {
                    taskId: "freeze",
                    earned: 0,
                    points: 6,
                    deductions: [{ message: "Freeze panes at B2 so row 1 and column A stay visible.", points: 6 }],
                },
                { taskId: "qat", earned: 4, points: 4, deductions: [] },
            ],
        })
        assert.match(prompt, /Assignment: Managing Workbooks/)
        assert.match(prompt, /Score: 4\/10/)
        assert.match(prompt, /## Freeze panes \(0\/6\)/)
        assert.match(prompt, /Task: Keep row 1 and column A visible\./)
        assert.match(prompt, /Freeze panes at B2/)
        assert.doesNotMatch(prompt, /Quick Access Toolbar/)
    })
})
