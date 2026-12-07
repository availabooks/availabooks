/* global assessmentReviewPayload, loadCss -- defined by assessment.js */
// ##############################################################################
// ##### Excel (ee-atlas) result engine                                      #####
// ##### Draws a submitted Excel assignment's result into div.post-body:     #####
// ##### score, one card per task with its points, the instruction, ee-     #####
// ##### atlas's feedback and the hints, the workbook download, and         #####
// ##### (instructors only) each rule's outcome and the process report.     #####
// ##### Review only: there is nothing to answer here, so it never mounts    #####
// ##### the assessment toolbar. The work itself is done in Excel, through   #####
// ##### JET and ee-atlas; Availabooks stores what ee-atlas sent back.       #####
// #####                                                                    #####
// ##### Page contract (the Availabooks page embeds both as JSON):          #####
// #####   #availabooks-assessment        {id, title, assessmentType:"atlas"}#####
// #####   #availabooks-submission-review the payload below, read through    #####
// #####                                  assessmentReviewPayload()          #####
// #####   {kind:"completed", assessmentId, submittedAt, attempt, viewer,    #####
// #####    studentLabel?, workbook:{href,filename,size}|null,               #####
// #####    submission:{score, submittedAt, state}}                          #####
// #####   state is the server's cut for this viewer (type:"atlas"): a       #####
// #####   student's has no rule names and no process report, because       #####
// #####   everything in the page source can be read. This file draws what   #####
// #####   it is given and never asks for more.                              #####
// #####                                                                    #####
// ##### Text fields are HTML from ee-atlas, which a student's own browser   #####
// ##### produced and sent, so they are scrubbed with DOMPurify (loaded by  #####
// ##### the page) down to the plain markup ee-atlas uses, returned as DOM   #####
// ##### nodes (no string round trip), and styled by this file. Without     #####
// ##### DOMPurify they are shown as plain text, never as HTML.             #####
// ##############################################################################

/**
 * The markup kept from ee-atlas's HTML. It only ever uses simple text markup (lists, paragraphs, b, i,
 * font color); its classes are hooks for CSS that isn't part of a submission, so they go too.
 */
const ATLAS_ALLOWED_TAGS = [
  "p", "br", "hr", "div", "span", "b", "strong", "i", "em", "u", "s", "sub", "sup", "code", "pre", "blockquote",
  "ul", "ol", "li", "table", "thead", "tbody", "tfoot", "tr", "th", "td", "caption", "h3", "h4", "h5", "h6", "a", "font",
]
const ATLAS_ALLOWED_ATTRS = ["href", "type", "start", "color", "colspan", "rowspan"]

/**
 * A function that turns ee-atlas's HTML into safe DOM nodes: DOMPurify when the page loaded it, otherwise the
 * text only (parsed in an inert template, so nothing in it runs or loads).
 * @returns {{ toNodes: (html: string) => DocumentFragment, safe: boolean }}
 */
function atlasScrubber(){
  const purify = /** @type {any} */ (window).DOMPurify
  if(purify && typeof purify.sanitize === "function"){
    if(!purify.atlasLinksHooked && typeof purify.addHook === "function"){
      // Links open in a new tab and can't reach back to this page.
      purify.addHook("afterSanitizeAttributes", node => {
        if(node.tagName === "A" && node.hasAttribute("href")){
          node.setAttribute("target", "_blank")
          node.setAttribute("rel", "noopener noreferrer")
        }
      })
      purify.atlasLinksHooked = true
    }
    return {
      safe: true,
      toNodes: html => purify.sanitize(String(html), {
        ALLOWED_TAGS: ATLAS_ALLOWED_TAGS,
        ALLOWED_ATTR: ATLAS_ALLOWED_ATTRS,
        ALLOW_DATA_ATTR: false,
        ALLOWED_URI_REGEXP: /^https?:/i,
        ADD_ATTR: ["target", "rel"],
        RETURN_DOM_FRAGMENT: true,
      }),
    }
  }
  return {
    safe: false,
    toNodes: html => {
      const template = document.createElement("template")
      template.innerHTML = String(html)
      const fragment = document.createDocumentFragment()
      fragment.append(document.createTextNode(atlasInertText(template.content)))
      return fragment
    },
  }
}

/**
 * The text of nodes still inside an inert <template>, read without moving them into the page (where an
 * <img onerror> would load and fire). Text inside script and style is left out.
 */
function atlasInertText(node){
  if(node.nodeType === 3){ return node.nodeValue || "" }
  if(node.nodeType === 1 && /^(SCRIPT|STYLE|TEMPLATE|NOSCRIPT)$/.test(node.tagName)){ return "" }
  let text = ""
  for(const child of node.childNodes){ text += atlasInertText(child) }
  return text
}

/**
 * Small element builder: atlasEl("div", {class: "x"}, "text", childNode).
 * Strings become text nodes, so nothing passes through HTML parsing here.
 */
function atlasEl(tag, attrs, ...children){
  const node = document.createElement(tag)
  for(const [name, value] of Object.entries(attrs || {})){
    if(value === null || value === undefined || value === false){ continue }
    node.setAttribute(name, value === true ? "" : String(value))
  }
  for(const child of children.flat()){
    if(child === null || child === undefined || child === false){ continue }
    node.append(child.nodeType ? child : document.createTextNode(String(child)))
  }
  return node
}

/** A block of ee-atlas's HTML, scrubbed, in a div. */
function atlasHtml(className, html, scrub){
  return atlasEl("div", {class: className}, scrub(html))
}

/** 2026-10-15T175127Z (the stamp in a submission's key) as a Date, or null. */
function atlasParseStamp(stamp){
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(String(stamp || ""))
  return match ? new Date(Date.UTC(+match[1], +match[2] - 1, +match[3], +match[4], +match[5], +match[6])) : null
}

function atlasNumber(value){
  return typeof value === "number" && Number.isFinite(value) ? value : null
}

/** 5.6 -> "5.6", 1.2000000000000002 -> "1.2", 20 -> "20". */
function atlasPoints(value){
  const n = atlasNumber(value)
  return n === null ? "–" : String(Math.round(n * 100) / 100)
}

/** "full-credit", "partial-credit", "no-credit" or "unscored" for a task. */
function atlasCredit(task){
  const earned = atlasNumber(task.pointsEarned)
  const points = atlasNumber(task.points)
  if(earned === null || points === null || points === 0){ return "unscored" }
  if(earned >= points){ return "full-credit" }
  return earned <= 0 ? "no-credit" : "partial-credit"
}

function atlasFileSize(bytes){
  const n = atlasNumber(bytes)
  if(n === null){ return "" }
  return n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / (1024 * 1024)).toFixed(1)} MB`
}

/** How many rules a task has in the stored result (a student's cut may list fewer, see ruleCount). */
function atlasRuleCount(task){
  return typeof task.ruleCount === "number" ? task.ruleCount : (task.rules || []).length
}

/**
 * ee-atlas's own feedback for each task. Its combined feedback (grade-feedback-html.js) is one top-level
 * block per task that has rules, in task order; a task without rules gets no block. Each block starts with a
 * header ("Task 8 0/1 points", or the task's own title) and then the list of what was found, e.g.
 * <ul><li>[-1] <p>The grader found the following:<p>Cell C36 is blank.</li></ul>. The pieces are only used
 * when the blocks line up exactly with the tasks that have rules; otherwise this returns null and the
 * per-rule feedback is shown.
 * @returns {(Node[] | null)[] | null} The block's nodes without its header, per task (null for a task with no block).
 */
function atlasTaskFeedback(feedbackHtml, tasks, scrub){
  if(!feedbackHtml || !tasks.length){ return null }
  const blocks = [...scrub(feedbackHtml).childNodes].filter(node => node.nodeType === 1 && node.tagName === "DIV")
  const withRules = tasks.filter(task => atlasRuleCount(task) > 0)
  if(!withRules.length || blocks.length !== withRules.length){ return null }
  let next = 0
  return tasks.map(task => {
    if(atlasRuleCount(task) === 0){ return null }
    const nodes = [...blocks[next++].childNodes]
    // Our task card already shows the task's name and points, so ee-atlas's header (the first element) goes.
    if(nodes.length && nodes[0].nodeType === 1){ nodes.shift() }
    const kept = nodes.filter(node => node.nodeType !== 3 || (node.textContent || "").trim())
    return kept.length ? kept : null
  })
}

/**
 * Turns ee-atlas's leading "[-1.2]" on a finding into a badge, so each deduction reads as its own row.
 * Only the marker's text node is touched; the rest of the item stays as ee-atlas wrote it.
 */
function atlasMarkDeductions(container){
  for(const item of container.querySelectorAll("li")){
    const first = item.firstChild
    if(!first || first.nodeType !== 3){ continue }
    const match = /^\s*\[-([\d.]+)\]\s*/.exec(first.textContent || "")
    if(!match){ continue }
    first.textContent = (first.textContent || "").slice(match[0].length)
    item.classList.add("atlas-deduction-item")
    item.prepend(atlasEl("span", {class: "atlas-deduction"}, `−${match[1]} pts`))
  }
  return container
}

const ATLAS_PROCESS_LABELS = {
  work_minutes: "Minutes of editing",
  open_minutes: "Minutes the workbook was open",
  copied_cells: "Copied cells",
  range_edits: "Range edits",
  required_edits: "Required edits",
  required_edits_missing: "Required edits missing",
  edit_before_display: "Edits before the task was shown",
  task_count: "Tasks in the module",
  tasks_shown: "Tasks shown",
  sheets_edited_out_of_sequence: "Sheets edited out of order",
  open_workbook_violations: "Opened with other workbooks",
}

function atlasScoreBlock(review, state){
  const score = atlasNumber(review.submission && review.submission.score)
  const percent = score === null ? "–" : `${Math.round(score * 1000) / 10}%`
  const counts = {"full-credit": 0, "partial-credit": 0, "no-credit": 0}
  for(const task of state.tasks){
    const credit = atlasCredit(task)
    if(credit in counts){ counts[credit] += 1 }
  }
  const fill = score === null ? 0 : Math.round(Math.max(0, Math.min(100, score * 100)) * 10) / 10
  const children = [
    atlasEl("div", {class: "atlas-score-line"},
      atlasEl("span", {class: "atlas-score-percent"}, percent),
      atlasEl("span", {class: "atlas-score-points"}, `${atlasPoints(state.pointsEarned)} of ${atlasPoints(state.points)} points`)),
    atlasEl("div", {class: "atlas-score-bar"}, atlasEl("span", {style: `width: ${fill}%`})),
  ]
  if(state.tasks.length){
    children.push(atlasEl("div", {class: "atlas-score-counts"},
      atlasEl("span", {class: "atlas-count full-credit"}, `${counts["full-credit"]} full credit`),
      atlasEl("span", {class: "atlas-count partial-credit"}, `${counts["partial-credit"]} partial`),
      atlasEl("span", {class: "atlas-count no-credit"}, `${counts["no-credit"]} none`)))
  }
  return atlasEl("div", {class: "atlas-score", "data-atlas": "score"}, children)
}

function atlasMeta(review){
  const when = atlasParseStamp(review.submittedAt)
  const rows = []
  if(review.studentLabel){ rows.push(["Student", review.studentLabel]) }
  rows.push(["Submission", String(review.attempt || 1)])
  rows.push(["Submitted", when ? when.toLocaleString() : String(review.submittedAt || "")])
  const items = rows.map(([label, value]) => atlasEl("div", {}, atlasEl("dt", {}, label), atlasEl("dd", {}, value)))
  if(review.workbook && review.workbook.href){
    items.push(atlasEl("div", {},
      atlasEl("dt", {}, "Workbook"),
      atlasEl("dd", {},
        atlasEl("a", {href: review.workbook.href, download: review.workbook.filename || "", "data-atlas": "workbook"},
          "Download the submitted workbook"),
        review.workbook.size ? ` (${atlasFileSize(review.workbook.size)})` : "")))
  }
  return atlasEl("dl", {class: "atlas-meta"}, items)
}

/** An instructor's one-line outcome for a grading rule: its name, whether it passed, and its points. */
function atlasRuleLine(rule){
  const mark = rule.succeeded === true ? "✓" : rule.succeeded === false ? "✗" : "·"
  return atlasEl("div", {class: `atlas-rule-head ${rule.succeeded === false ? "failed" : ""}`},
    `${mark} ${rule.name || "Rule"} — ${atlasPoints(rule.pointsEarned)} earned, ${atlasPoints(rule.pointsLost)} lost`)
}

/**
 * One task as a card: name and points, the instruction, the feedback (ee-atlas's own when it could be
 * matched, otherwise each rule's), the hints, and for instructors each rule's outcome.
 * @param {Node[] | null} eeAtlasFeedback - ee-atlas's own feedback nodes for this task.
 */
function atlasTask(task, index, viewer, scrub, eeAtlasFeedback){
  const credit = atlasCredit(task)
  const lost = credit === "no-credit" || credit === "partial-credit" || (atlasNumber(task.pointsLost) || 0) > 0
  const header = atlasEl("summary", {class: "atlas-task-header"},
    atlasEl("span", {class: "atlas-task-name"}, `Task ${index + 1}${task.name ? ` · ${task.name}` : ""}`),
    atlasEl("span", {class: `atlas-task-points ${credit}`}, `${atlasPoints(task.pointsEarned)} / ${atlasPoints(task.points)}`))

  const body = []
  if(task.text){ body.push(atlasHtml("atlas-task-text", task.text, scrub)) }

  const ruleFeedback = (task.rules || []).filter(rule => rule.feedback)
  if(eeAtlasFeedback || ruleFeedback.length){
    const content = eeAtlasFeedback
      ? atlasEl("div", {class: "atlas-feedback-body", "data-atlas": "ee-feedback"}, eeAtlasFeedback)
      : atlasEl("div", {class: "atlas-feedback-body"}, ruleFeedback.map(rule => atlasHtml("atlas-rule-feedback", rule.feedback, scrub)))
    body.push(atlasEl("div", {class: "atlas-feedback", "data-atlas": "feedback"},
      atlasEl("div", {class: "atlas-section-title"}, "Feedback"),
      atlasMarkDeductions(content)))
  }
  if(viewer === "instructor"){
    const lines = (task.rules || []).map(atlasRuleLine)
    if(lines.length){
      body.push(atlasEl("div", {class: "atlas-rules"}, atlasEl("div", {class: "atlas-section-title"}, "Rules"), lines))
    }
  }
  if(task.details){
    // Hints are for learning: open on tasks that lost points, folded away on the rest.
    body.push(atlasEl("details", {class: "atlas-hints", open: lost},
      atlasEl("summary", {}, "Hints"),
      atlasHtml("atlas-hints-body", task.details, scrub)))
  }
  return atlasEl("details", {class: `atlas-task ${credit}`, open: lost, "data-atlas": "task"},
    header, atlasEl("div", {class: "atlas-task-body"}, body))
}

function atlasProcess(process){
  const rows = Object.entries(process || {}).map(([key, value]) => {
    const shown = typeof value === "boolean" ? (value ? "yes" : "no") : String(value)
    return atlasEl("div", {}, atlasEl("dt", {}, ATLAS_PROCESS_LABELS[key] || key), atlasEl("dd", {}, shown))
  })
  if(!rows.length){ return null }
  return atlasEl("details", {class: "atlas-process", "data-atlas": "process"},
    atlasEl("summary", {}, "Process report (signals about how the work was done, not a verdict)"),
    atlasEl("dl", {class: "atlas-meta"}, rows))
}

/**
 * Draws one Excel result into `root`.
 * @param {Element} root - Where to draw (it is emptied first).
 * @param {object} review - The page's review payload (see the contract at the top).
 * @param {(html: string) => DocumentFragment} scrub - Turns ee-atlas's HTML into safe DOM nodes.
 */
function atlasRenderResult(root, review, scrub){
  const state = review && review.submission && review.submission.state
  root.replaceChildren()
  if(!state || state.type !== "atlas"){
    root.append(atlasEl("p", {class: "atlas-empty"}, "This submission has no result to show."))
    return
  }
  const tasks = Array.isArray(state.tasks) ? state.tasks : []
  const view = Object.assign({}, state, {tasks})
  const viewer = review.viewer === "instructor" ? "instructor" : "student"

  const children = [
    atlasEl("h1", {class: "atlas-title"}, view.title || /** @type {any} */ (window).globals?.assessment?.name || "Result"),
    atlasScoreBlock(review, view),
    atlasMeta(review),
  ]
  if(view.text){
    children.push(atlasEl("details", {class: "atlas-scenario"},
      atlasEl("summary", {}, "Scenario"),
      atlasHtml("atlas-scenario-text", view.text, scrub)))
  }
  const pieces = atlasTaskFeedback(view.feedbackHtml, tasks, scrub)
  if(tasks.length){
    children.push(atlasEl("div", {class: "atlas-tasks"},
      tasks.map((task, index) => atlasTask(task, index, viewer, scrub, pieces && pieces[index]))))
  }
  const anyRuleFeedback = tasks.some(task => (task.rules || []).some(rule => rule.feedback))
  if(view.feedbackHtml && !pieces && !anyRuleFeedback){
    // Nothing could be matched to a task: ee-atlas's own combined feedback, whole.
    children.push(atlasEl("div", {class: "atlas-feedback", "data-atlas": "feedback"},
      atlasEl("div", {class: "atlas-section-title"}, "Feedback"),
      atlasMarkDeductions(atlasHtml("atlas-feedback-body atlas-combined-feedback", view.feedbackHtml, scrub))))
  }
  if(viewer === "instructor"){
    const process = atlasProcess(view.process)
    if(process){ children.push(process) }
  }
  root.append(atlasEl("section", {class: "atlas-result", "data-viewer": viewer}, children))
}

/** Boots the result page once assessment.js has loaded this module. */
function atlasassessmentTypeInit(){
  const body = document.querySelector("div.post-body")
  if(!body){
    console.error("atlasassessmentTypeInit - no div.post-body")
    return
  }
  // @ts-ignore -- assessment.js defines it
  const review = typeof assessmentReviewPayload === "function" ? assessmentReviewPayload() : null
  if(!review){
    body.replaceChildren(atlasEl("p", {class: "atlas-empty"}, "Nothing to show: this page has no stored submission."))
    return
  }
  atlasRenderResult(body, review, atlasScrubber().toNodes)
}

// @ts-ignore -- assessment.js defines it
if(typeof loadCss === "function"){
  // @ts-ignore -- assessment.js defines it
  loadCss(`
    section.atlas-result { max-width: 52rem; }
    .atlas-title { margin: 0 0 0.75rem; }

    .atlas-score { margin: 0 0 1.25rem; padding: 1rem 1.25rem; border: 1px solid var(--border, #dbe3ee); border-radius: 10px; background: var(--surface, #fff); }
    .atlas-score-line { display: flex; flex-wrap: wrap; align-items: baseline; gap: 0.25rem 1rem; }
    .atlas-score-percent { font-size: 2.4rem; font-weight: 700; line-height: 1.1; }
    .atlas-score-points { font-size: 1.1rem; color: var(--text-muted, #64748b); }
    .atlas-score-bar { height: 8px; margin: 0.6rem 0; border-radius: 999px; background: var(--surface-muted, #e2e8f0); overflow: hidden; }
    .atlas-score-bar > span { display: block; height: 100%; border-radius: 999px; background: var(--accent, #2563eb); }
    .atlas-score-counts { display: flex; flex-wrap: wrap; gap: 0.4rem; font-size: 0.9rem; }
    .atlas-count { padding: 0.1rem 0.55rem; border-radius: 999px; }
    .atlas-count.full-credit, .atlas-task-points.full-credit { background: #e7f5e9; color: #1b5e20; }
    .atlas-count.partial-credit, .atlas-task-points.partial-credit { background: #fff4d6; color: #8a5a00; }
    .atlas-count.no-credit, .atlas-task-points.no-credit { background: #fde8e8; color: #a61b1b; }
    .atlas-task-points.unscored { background: var(--surface-muted, #e2e8f0); color: var(--text-muted, #64748b); }

    dl.atlas-meta { display: grid; grid-template-columns: max-content 1fr; gap: 0.25rem 1rem; margin: 0 0 1.25rem; }
    dl.atlas-meta > div { display: contents; }
    dl.atlas-meta dt { color: var(--text-muted, #64748b); }
    dl.atlas-meta dd { margin: 0; }

    details.atlas-scenario, details.atlas-process { margin: 0 0 1.25rem; padding: 0.6rem 0.9rem; border: 1px solid var(--border, #dbe3ee); border-radius: 8px; background: var(--surface, #fff); }
    details.atlas-scenario > summary, details.atlas-process > summary { cursor: pointer; font-weight: 600; }
    .atlas-scenario-text { margin-top: 0.5rem; }

    div.atlas-tasks { display: flex; flex-direction: column; gap: 0.6rem; }
    details.atlas-task { border: 1px solid var(--border, #dbe3ee); border-left: 5px solid #90a4ae; border-radius: 8px; background: var(--surface, #fff); }
    details.atlas-task.full-credit { border-left-color: #2e7d32; }
    details.atlas-task.partial-credit { border-left-color: #f0a500; }
    details.atlas-task.no-credit { border-left-color: #c62828; }
    summary.atlas-task-header { display: flex; justify-content: space-between; align-items: center; gap: 1rem; padding: 0.6rem 0.9rem; cursor: pointer; font-weight: 600; }
    .atlas-task-points { white-space: nowrap; font-size: 0.9rem; padding: 0.1rem 0.6rem; border-radius: 999px; }
    .atlas-task-body { padding: 0 0.9rem 0.8rem; }
    .atlas-task-text { color: var(--text-muted, #64748b); }
    .atlas-section-title { font-size: 0.8rem; font-weight: 700; letter-spacing: 0.04em; text-transform: uppercase; color: var(--text-muted, #64748b); margin: 0.8rem 0 0.3rem; }

    .atlas-feedback-body ul { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 0.4rem; }
    .atlas-feedback-body li { padding: 0.5rem 0.7rem; border-radius: 6px; background: #fdf2f2; border: 1px solid #f5d0d0; }
    .atlas-feedback-body li.atlas-deduction-item { display: grid; grid-template-columns: max-content 1fr; column-gap: 0.6rem; align-items: start; }
    .atlas-feedback-body li.atlas-deduction-item > :not(.atlas-deduction) { grid-column: 2; }
    .atlas-deduction { grid-row: 1 / span 9; font-size: 0.8rem; font-weight: 700; color: #a61b1b; background: #fff; border: 1px solid #f5d0d0; border-radius: 999px; padding: 0.05rem 0.5rem; white-space: nowrap; }
    .atlas-feedback-body p { margin: 0 0 0.2rem; }
    .atlas-feedback-body p:last-child { margin-bottom: 0; }
    .atlas-rule-feedback { padding: 0.5rem 0.7rem; border-radius: 6px; background: #fdf2f2; border: 1px solid #f5d0d0; margin-bottom: 0.4rem; }

    details.atlas-hints { margin-top: 0.8rem; padding: 0.5rem 0.75rem; border-radius: 6px; background: var(--accent-soft, #dbeafe); }
    details.atlas-hints > summary { cursor: pointer; font-weight: 600; color: var(--accent-strong, #1d4ed8); }
    .atlas-hints-body { margin-top: 0.4rem; }
    .atlas-hints-body ol, .atlas-hints-body ul { margin: 0.25rem 0 0 1.25rem; padding: 0; }

    .atlas-rules { margin-top: 0.2rem; }
    .atlas-rule-head { font-size: 0.9rem; color: var(--text-muted, #64748b); }
    .atlas-rule-head.failed { color: #a61b1b; }
    .atlas-empty { color: var(--text-muted, #64748b); }
  `)
}

/** @type {any} */ (window).atlasReview = {renderResult: atlasRenderResult, scrubber: atlasScrubber, credit: atlasCredit}

atlasassessmentTypeInit()
