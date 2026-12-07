// Chapter attributes use short names (`setup="daily-watch"`). The phone's
// catalog uses the ids in engine.js (`ch2-daily-watch`). Add a row here when
// a chapter name and a setup id differ.

/** @type {Record<string, string>} */
export const SETUP_ALIASES = {
    "first-run": "ch1-first-run",
    "first-five-minutes": "ch1-first-five-minutes",
    "data-controls": "ch1-data-controls",
    "set-your-goal": "ch1-set-your-goal",
    "ideas-and-the-feed": "ch1-ideas-and-feed",
    "ideas-and-feed": "ch1-ideas-and-feed",
    "connect-email": "ch2-connect-email",
    "daily-watch": "ch2-daily-watch",
    "draft-approve-send": "ch2-draft-approve-send",
    "shopping-with-approval": "ch2-shopping-approval",
    "shopping-approval": "ch2-shopping-approval",
    "muse-shops-online": "ch2-browser-shopping",
    "browser-shopping": "ch2-browser-shopping",
    "job-on-a-website": "ch2-website-job",
    "website-job": "ch2-website-job",
    "scope-and-build": "ch3-scope-build",
    "scope-build": "ch3-scope-build",
    "share-and-ship-again": "ch3-share-ship",
    "share-ship": "ch3-share-ship",
    "run-the-business-day": "ch4-business-day",
    "business-day": "ch4-business-day",
}

/**
 * Turns a chapter setup name into the id the phone loads.
 * An unknown name is returned as-is so the phone can show its not-built screen.
 * @param {string} name - `setup` attribute from the chapter, or a catalog id.
 */
export function resolveSetup(name) {
    const raw = String(name || "").trim()
    if (!raw) return "ch1-first-five-minutes"
    return SETUP_ALIASES[raw] || raw
}
