// Chapter door for a graded AbilityBy oral: a Pandoc div
// `{.abby-assignment ref="sql/oral-debrief"}` becomes a link to that
// Availabooks assignment when this tab has a course. The public
// ```abby book=…``` embed stays in abby.js and does not post a grade.
(function () {
    "use strict"

    const MOUNTED = "data-abby-assignment-mounted"
    const COURSE_STORAGE_KEY = "availabooks-course-id"

    /**
     * Encodes an assessment ref for a URL path, keeping folder slashes.
     * Twin of `assignmentRefPath` in the app assignment component.
     * @param {string} ref - Assessment path (`sql/oral-debrief`).
     */
    function assignmentRefPath(ref) {
        return ref
            .split("/")
            .map((segment) => encodeURIComponent(segment))
            .join("/")
    }

    /**
     * Course-home path for an assignment, with folder slashes preserved.
     * @param {string} courseId - Selected course / organization id.
     * @param {string} ref - Assessment path.
     */
    function assignmentWorkHref(courseId, ref) {
        return `/assignments/${assignmentRefPath(ref)}?courseId=${encodeURIComponent(courseId)}`
    }

    /**
     * This tab's selected course, the same id `courseFetch` sends as `X-Course-Id`.
     */
    function selectedCourseId() {
        const api = window.AvailabooksCourseSession
        if (api && typeof api.getSelectedCourseId === "function") {
            const fromApi = api.getSelectedCourseId()
            if (fromApi) {
                return String(fromApi).trim()
            }
        }
        try {
            return window.sessionStorage.getItem(COURSE_STORAGE_KEY)?.trim() || ""
        } catch {
            return ""
        }
    }

    /**
     * Pro app origin chapter scripts use for assignment links.
     */
    function appUrl() {
        const raw = window.globals && window.globals.appUrl
        return typeof raw === "string" && raw.trim() ? raw.replace(/\/$/, "") : "https://app.availabooks.org"
    }

    /**
     * Replaces one `div.abby-assignment` with a link to the assignment page,
     * or a note to open it from the course when none is selected.
     * @param {HTMLElement} element - Pandoc div with `data-ref`.
     */
    function mountAbbyAssignment(element) {
        if (element.getAttribute(MOUNTED) != null) {
            return
        }
        element.setAttribute(MOUNTED, "")
        const ref = (element.getAttribute("data-ref") || "").trim()
        const wrap = document.createElement("div")
        wrap.className = "abby-assignment"
        if (!ref) {
            wrap.textContent = "This assignment is missing its path."
            element.replaceWith(wrap)
            return
        }
        const courseId = selectedCourseId()
        if (!courseId) {
            wrap.textContent = "Open this assignment from your course."
            element.replaceWith(wrap)
            return
        }
        const link = document.createElement("a")
        link.className = "abby-assignment-link"
        link.href = `${appUrl()}${assignmentWorkHref(courseId, ref)}`
        link.textContent = "Open assignment"
        wrap.append(link)
        element.replaceWith(wrap)
    }

    /**
     * Mounts every `div.abby-assignment` under `root`.
     * @param {ParentNode} [root] - Document or subtree; defaults to `document`.
     */
    function scanAbbyAssignments(root) {
        const scope = root || document
        if (!scope || !("querySelectorAll" in scope)) {
            return
        }
        for (const element of scope.querySelectorAll("div.abby-assignment")) {
            if (element instanceof HTMLElement) {
                mountAbbyAssignment(element)
            }
        }
    }

    if (typeof document !== "undefined") {
        scanAbbyAssignments()
    }
})()
