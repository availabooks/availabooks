function sqlassessmentTypeInit(){
    console.log("at sqlassessmentTypeInit==============")
    const {button, div, p, h2,pre,code, span} = van.tags
    const parser = new DOMParser();
    ;

    console.log("I'm rendering!")
    bodyTag = document.querySelector("div.post-body")
    //bodyTag.innerHTML = JSON.stringify(globals.assessment)
    let doc = parser.parseFromString("<p>" +globals.assessment.data.text + "</p>", 'text/html')
    console.log("assessmentText =--->",doc)

    bodyTag.replaceChildren(h2({style:"margin-top:0"},globals.assessment.name),doc.querySelector("p"))
    let qnum=0
    for(const task of globals.assessment.data.tasks){
        qnum ++
        console.log("task:",task)
        const studio=          div({
            class:"query-studio",
            "data-initial-sql": task.start || "empty",
            "data-studio-id": globals.assessment.id + "-" + qnum
          }
        )

        if(qnum===1){
            studio.dataset.schema = globals.assessment.data.schema
            studio.dataset.theme = "dark"
        }
        document.querySelector("div.post-body").appendChild(div({marginBottom:"2rem"},div({class:"sql-question"},span({class:"question-number"},qnum+". "),task.text),studio)
        )
    }
    addAssessmentToolbar()

    // now, the queries are here, let's load websql
   loadCss(`
      div.query-studio {
        margin-bottom:1rem;
      }
      div.sql-feedback-pane {
        margin: -0.75rem 0 1rem;
        border-radius: 0 0 6px 6px;
        border: 1px solid transparent;
        font-size: 0.95rem;
        overflow: hidden;
      }
      summary.sql-feedback-header {
        padding: 0.35rem 0.75rem;
        font-weight: 600;
        color: #fff;
        cursor: pointer;
        list-style: none;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 0.5rem;
      }
      summary.sql-feedback-header::marker { content: ""; }
      summary.sql-feedback-header::-webkit-details-marker { display: none; }
      summary.sql-feedback-header::after {
        content: "";
        width: 0;
        height: 0;
        flex: none;
        border-left: 5px solid transparent;
        border-right: 5px solid transparent;
        border-top: 6px solid currentColor;
        transition: transform 0.15s ease;
      }
      details.sql-feedback-steps[open] > summary.sql-feedback-header::after {
        transform: rotate(180deg);
      }
      div.sql-feedback-body {
        padding: 0.5rem 0.75rem;
      }
      div.sql-feedback-body ol {
        margin: 0;
        padding-left: 1.25rem;
      }
      div.sql-feedback-pane.full-credit { border-color: #a5d6a7; }
      div.sql-feedback-pane.full-credit summary.sql-feedback-header { background: #2e7d32; }
      div.sql-feedback-pane.partial-credit { border-color: #e0c04a; }
      div.sql-feedback-pane.partial-credit summary.sql-feedback-header { background: #8a6100; }
      div.sql-feedback-pane.no-credit { border-color: #ef9a9a; }
      div.sql-feedback-pane.no-credit summary.sql-feedback-header { background: #c62828; }
      div.assessment-score-summary {
        margin-top: 2.5rem;
        margin-bottom: 2.5rem;
        padding: 0.65rem 0.75rem;
        border-radius: 4px;
        border: 1px solid #a5d6a7;
        background: #e8f5e9;
        color: #2e7d32;
        font-weight: 600;
      }
   `)
   console.log("about to load cross origin----")
   loadCrossOrigin(`https://pglite.blogspot.com/feeds/posts/default/-/embed?alt=json-in-script&max-results=1&callback=loadCode`)
   if(window.SYSTEM_FILES_BASE){
     // Cloudflare-hosted: plain static file, no JSONP wrapper needed.
     loadCrossOrigin(`${window.SYSTEM_FILES_BASE}/${window.SYSTEM_VERSION}/sql-grader.js`)
   }else{
     loadCrossOrigin(`${globals.systemUrl}/feeds/posts/default/-/${globals.systemVersion}/sql-grader?alt=json-in-script&max-results=1&callback=loadCode`)
   }
   if(!assessmentViewOnly()){
     startDraftAutosave()
   }
   restoreThenMarkSaved()
}

// ##############################################################################
// ##### The reader's work, kept in synced storage (assessment.js's           #####
// ##### openPracticeStore): a draft of every task's SQL, saved a second      #####
// ##### after it changes and on each Play, and the checks the reader ran.    #####
// ##### It stays on this device for everyone and follows a signed-in reader #####
// ##### to their other devices.                                              #####
// ##############################################################################

let sqlStore = null

function sqlPracticeStore(){
  if(!sqlStore){ sqlStore = openPracticeStore(globals.assessment.id) }
  return sqlStore
}

// Drafts are only written once the saved work is back on screen, so the
// starter SQL never overwrites a saved draft.
let sqlWorkRestored = false
// The answers last saved or restored, as JSON: nothing to save while they match.
let lastSavedAnswers = null

// Snapshot even when restore fails, or leaving would never warn.
function restoreThenMarkSaved(){
  return restoreCurrentSubmission()
    .catch(err => console.warn("restoreCurrentSubmission failed:", err))
    .then(markSqlWorkSavedOnceLoaded)
}

// Once restore settles, what's on screen is what's saved (or the starter SQL
// when there's nothing yet), so leaving only warns about edits made after
// this, and drafts can start.
async function markSqlWorkSavedOnceLoaded(){
  if(assessmentViewOnly()){ return }
  if(!(await waitForStudios(globals.assessment.data.tasks.length))){ return }
  lastSavedAnswers = JSON.stringify(currentAnswers())
  sqlWorkRestored = true
  markAssessmentWorkSaved()
  // another device saved this exercise: show it, unless the reader has edited since
  sqlPracticeStore().subscribe(() => {
    if(JSON.stringify(currentAnswers()) !== lastSavedAnswers){ return }
    showSavedWork(sqlPracticeStore().get())
    lastSavedAnswers = JSON.stringify(currentAnswers())
    markAssessmentWorkSaved()
  })
}

// assessment.js calls this as the leave-page prompt appears: save now and
// send it on, so a reader who leaves anyway keeps the edit.
function saveDraftBeforeLeaving(){
  saveDraft()
  if(window.syncedStorage && typeof window.syncedStorage.flush === "function"){
    window.syncedStorage.flush()
  }
}

/** Every task's SQL as it is on screen: [{index, studentSql}]. */
function currentAnswers(){
  return globals.assessment.data.tasks.map((task, index) => {
    const studio = window.pgliteStudios && window.pgliteStudios[index]
    return {index, studentSql: studio ? studio.getQuery() : (task.start || "")}
  })
}

// ##############################################################################
// ##### Restoring the reader's work into view                                #####
// ##############################################################################

// Shows the reader's saved work: the last check's feedback and score, and in
// the editors the draft if it's newer than that check, else the checked SQL.
// An instructor review page embeds a completed attempt instead
// (assessmentReviewPayload()), which is shown the same way.
async function restoreCurrentSubmission(){
  if(!(await waitForGlobals())){
    console.warn("restoreCurrentSubmission - globals never became available, giving up")
    return
  }
  const embedded = assessmentReviewPayload()
  const value = embedded ? reviewAsPractice(embedded) : sqlPracticeStore().get()
  if(!value || (!value.draft && !(value.checks && value.checks.length))){ return }
  await waitForStudios(globals.assessment.data.tasks.length)
  showSavedWork(value)
}

/** An embedded completed attempt in the saved-work shape. */
function reviewAsPractice(review){
  const state = review && review.submission && review.submission.state
  if(!state || !Array.isArray(state.answers)){
    console.warn("restoreCurrentSubmission - review has no state.answers to show:", review)
    return null
  }
  return {draft: null, checks: [{...state, at: review.submittedAt || ""}]}
}

function showSavedWork(value){
  const last = (value.checks && value.checks[0]) || null
  const draft = value.draft
  if(last){
    for(const answer of last.answers || []){ renderStoredTaskFeedback(answer) }
    if(typeof last.correct === "number" && typeof last.total === "number"){
      renderAssessmentScoreSummary(null, last.correct, last.total)
    }
  }
  const useDraft = draft && (!last || String(draft.at) > String(last.at))
  const answers = useDraft ? draft.answers : (last ? last.answers : [])
  for(const answer of answers || []){
    const studio = window.pgliteStudios && window.pgliteStudios[answer.index]
    if(studio && typeof answer.studentSql === "string"){
      try{
        studio.setQuery(answer.studentSql)
      }catch(error){
        reportQueryRestoreFailure(answer.index, error, "restoreCurrentSubmission")
      }
    }
  }
}

/**
 * Logs a failed query restore and tells the viewer to reload.
 * @param {number} index - Zero-based task index.
 * @param {unknown} error - Failure from studio.setQuery.
 * @param {string} source - Restore path name, for the console warning.
 */
function reportQueryRestoreFailure(index, error, source){
  console.warn(source + " - could not set query for answer", index, error)
  const question = index + 1
  alert("Question " + question + "'s saved SQL could not be loaded into the editor. Reload the page to try again.")
}

// The embed script registers window.pgliteStudios before Monaco creates the
// editor. Each studio's `ready` promise resolves once that editor exists.
// setQuery before then throws, and the rest of the restore (feedback and
// score) never runs. A reload often hits that window because the embed
// script is already cached.
function waitForStudios(count, timeoutMs = 15000){
  return new Promise(resolve => {
    const start = Date.now()
    ;(function check(){
      const studios = window.pgliteStudios
      if(studios && studios.length >= count){
        const remaining = Math.max(0, timeoutMs - (Date.now() - start))
        waitForStudioEditors(studios.slice(0, count), remaining).then(() => resolve(true))
        return
      }
      if(Date.now() - start >= timeoutMs){
        console.warn("waitForStudios - studios never became available, giving up")
        resolve(false)
        return
      }
      setTimeout(check, 100)
    })()
  })
}

/**
 * Resolves when each studio editor exists, or when time runs out.
 * @param {Array<{ ready?: Promise<void> }>} studios - Studios from window.pgliteStudios.
 * @param {number} timeoutMs - How long to wait for studio.ready.
 */
function waitForStudioEditors(studios, timeoutMs){
  const pending = studios.map(studio => {
    if(studio && studio.ready && typeof studio.ready.then === "function"){
      return studio.ready.catch(error => {
        console.warn("waitForStudios - studio failed to become ready:", error)
      })
    }
    return Promise.resolve()
  })
  return Promise.race([
    Promise.all(pending),
    new Promise(resolve => setTimeout(resolve, timeoutMs)),
  ])
}

// ##############################################################################
// ##### Draft autosave. Each studio's own Play button fires a bubbling      #####
// ##### "pglite-query" event, and edits are noticed by checking once a      #####
// ##### second (the editor widget has no change event). gradeDocument()     #####
// ##### runs queries too, against the answer key, so draftAutosaveSuppressed #####
// ##### keeps those from counting.                                          #####
// ##############################################################################

const DRAFT_CHECK_MS = 1000
let draftAutosaveSuppressed = false

function startDraftAutosave(){
  document.addEventListener("pglite-query", () => saveDraft())
  setInterval(saveDraft, DRAFT_CHECK_MS)
}

/**
 * Saves every task's SQL as the draft when it changed since the last save.
 * Returns true when it saved.
 */
function saveDraft(){
  if(!sqlWorkRestored || draftAutosaveSuppressed || assessmentViewOnly()){ return false }
  if(!globals.assessment.id || !window.pgliteStudios){ return false }
  const answers = currentAnswers()
  const json = JSON.stringify(answers)
  if(json === lastSavedAnswers){ return false }
  const store = sqlPracticeStore()
  const value = store.get() || {draft: null, checks: []}
  store.set({...value, draft: {at: new Date().toISOString(), answers}})
  lastSavedAnswers = json
  markAssessmentWorkSaved()
  return true
}

// Called by assessment.js's Check my work/Download toolbar buttons. window.pgliteStudios
// is built in the same order as the .query-studio divs above, so studio index
// (qnum - 1) lines up with task order - each studio's getQuery() returns its
// editor's current text live, straight from Monaco, no debounce/staleness.
function getDocument(){
  const document_ = {}
  let qnum = 0
  for(const task of globals.assessment.data.tasks){
    qnum++
    const studioId = globals.assessment.id + "-" + qnum
    const studio = window.pgliteStudios && window.pgliteStudios[qnum - 1]
    document_[studioId] = studio ? studio.getQuery() : (task.start || "")
  }
  return document_
}

// Called by assessment.js's Upload toolbar button with a document in the same
// shape getDocument() above produces (studio id -> query text). Mirrors
// getDocument()'s use of setQuery() on each live studio, so this only reaches
// studios that have already been created - anything else in the uploaded
// document is silently ignored.
function putDocument(document_){
  let qnum = 0
  for(const task of globals.assessment.data.tasks){
    qnum++
    const studioId = globals.assessment.id + "-" + qnum
    if(!Object.prototype.hasOwnProperty.call(document_, studioId)){ continue }
    const studio = window.pgliteStudios && window.pgliteStudios[qnum - 1]
    if(studio){ studio.setQuery(document_[studioId]) }
  }
}

// ##############################################################################
// ##### Checking. Called by assessment.js's submitAssessment() (see the     #####
// ##### getDocument/putDocument contract note above - gradeDocument() is    #####
// ##### the same kind of optional hook, called only if this render engine   #####
// ##### module defines it). Runs each task's student query and its answer   #####
// ##### key against that task's own pglite studio connection (so both see   #####
// ##### the same schema/data the student was working against), compares    #####
// ##### result sets via window.sql_grader.gradeQuery() (built from          #####
// ##### tools/modules-builder/src/modules/sql-grader/, a port of            #####
// ##### sql-book's QueryGrader), and renders per-task feedback plus an      #####
// ##### aggregate score.                                                    #####
// ##############################################################################

async function gradeDocument(){
  if(!window.sql_grader || typeof window.sql_grader.gradeQuery !== "function"){
    alert("The checker hasn't finished loading yet. Please wait a moment and try Check my work again.")
    return
  }

  // Checking calls each studio's runQuery() many times per task against
  // solution SQL the reader never typed - none of that is "the reader ran a
  // query", so suppress draft autosave for the duration. Saving the check
  // below clears the draft anyway.
  draftAutosaveSuppressed = true
  const submittedDocument = getDocument()
  try{
    const report = []
    let qnum = 0
    for(const task of globals.assessment.data.tasks){
      qnum++
      // gradeQuery() already degrades a student query that fails to execute
      // into partial credit on its own - this try/catch is for everything
      // outside that (decryption failing, the studio never having loaded,
      // anything unforeseen), so one task's trouble can't stop the rest of
      // the assessment from being graded or hide the total score at the end.
      try{
        const studio = window.pgliteStudios && window.pgliteStudios[qnum - 1]
        const studentSql = studio ? studio.getQuery() : (task.start || "")
        const key = await decryptTaskKey(task, globals.assessment.id)
        const solutionSqlSet = Array.isArray(key) ? key : [key]

        const runQuery = async (sql) => {
          if(!studio){ return { error: "This question's SQL studio isn't loaded." } }
          try{
            const result = await studio.runQuery(sql)
            return { fields: result.fields, rows: result.rows }
          }catch(e){
            return { error: (e && e.message) ? e.message : String(e) }
          }
        }

        const grade = await window.sql_grader.gradeQuery(solutionSqlSet, studentSql, task.requiredTerms, runQuery)
        const pointsEarned = pointsEarnedForTask(task, grade)
        report.push({ task, qnum, studentSql, grade, pointsEarned })
        renderTaskFeedback(qnum, task, studentSql, grade, pointsEarned)
      }catch(e){
        const message = (e && e.message) ? e.message : String(e)
        const grade = { zero_credit: true, complexity_index: -1, error_message: message, path: [`Grading could not be completed for this question: ${message}`] }
        report.push({ task, qnum, studentSql: "", grade, pointsEarned: 0 })
        renderTaskFeedback(qnum, task, "", grade, 0)
      }
    }

    const { totalEarned, totalPossible } = computeReportTotals(report)
    renderAssessmentScoreSummary(report, totalEarned, totalPossible)
    if(await submitGradeReport(report, totalEarned, totalPossible)){
      markAssessmentWorkSaved(submittedDocument)
    }
    return report
  }finally{
    draftAutosaveSuppressed = false
  }
}

// One check: {type, correct, total, answers}. `answers` carries the per-task
// student SQL plus everything renderTaskFeedback's pane is built from (see
// feedbackForGrade for className/label/percent/summary, and grade.path/
// error_message for the mechanical trace) - not the answer key itself - so
// restoreCurrentSubmission can hand it to buildSqlFeedbackPane and reproduce
// the exact same pane the reader saw when they checked.
function sqlSubmissionState(report, totalEarned, totalPossible){
  return {
    type: "sql",
    correct: totalEarned,
    total: totalPossible,
    answers: report.map(r => {
      const { className, label, percent, summary } = feedbackForGrade(r.studentSql, r.grade)
      return {
        index: r.qnum - 1,
        prompt: r.task.text,
        studentSql: r.studentSql,
        points: r.task.points,
        pointsEarned: r.pointsEarned,
        credit: className,
        label,
        percent,
        feedback: summary,
        steps: Array.isArray(r.grade.path) ? r.grade.path.slice() : [],
        errorMessage: r.grade.error_message || null,
      }
    }),
  }
}

// Saves the check with the reader's work (assessment.js's savePracticeCheck),
// which also clears the draft. Checking has already drawn its feedback.
// Resolves true once it's saved.
async function submitGradeReport(report, totalEarned, totalPossible){
  if(!globals.assessment.id){ return false }
  const state = sqlSubmissionState(report, totalEarned, totalPossible)
  savePracticeCheck(sqlPracticeStore(), {...state, at: new Date().toISOString()})
  lastSavedAnswers = JSON.stringify(currentAnswers())
  const signedIn = Boolean(globals.user && globals.user.id)
  renderSubmitStatus(signedIn
    ? "Checked and saved to your account."
    : "Checked and saved on this device. Sign in to keep your work on all your devices.", false)
  return true
}

function renderSubmitStatus(message, isError){
  const {p} = van.tags
  const bodyTag = document.querySelector("div.post-body")
  const existing = bodyTag.querySelector("p.submit-status")
  if(existing){ existing.remove() }

  const status = p({class: isError ? "submit-status is-error" : "submit-status"}, message)
  const summary = bodyTag.querySelector("div.assessment-score-summary")
  if(summary){ summary.insertAdjacentElement("afterend", status) }else{ bodyTag.appendChild(status) }
}

// sql-book's QueryGrader.grade_query() only ever awards full task.points when
// grade.full_credit is set (exact-text match, or a matched result set with no
// column/order deductions) - any other truthy percent (grade.full_percent from
// a correct-but-imperfect result set, or grade.percent from the AST partial
// credit fallback) gets scaled by the key query's complexity_index, same as
// sql-book's per-task scoring in system-book-specific-js. Shared by
// pointsEarnedForTask() and feedbackForGrade() so the percentage students see
// always matches the percentage their points were actually computed from.
function weightedPercent(grade){
  const gradePercent = grade.full_percent || grade.percent
  if(!gradePercent){ return 0 }
  return Math.round(grade.complexity_index * gradePercent * 100) / 100
}

function pointsEarnedForTask(task, grade){
  if(grade.full_credit){ return task.points }
  return Math.round(task.points * weightedPercent(grade) * 100) / 100
}

const FULL_CREDIT_MESSAGES = ["Great job!", "Outstanding!", "Nicely done!", "That's exactly right."]

// Returns everything renderTaskFeedback needs to build the pane: the header's
// label and (for partial credit only) percent, plus `summary` - the one
// human-readable takeaway sentence for this grade, which renderTaskFeedback
// appends as the closing entry in "How this was scored" rather than showing
// it as its own separate block. `summary` carries the same professor/system-
// authored markup grade.feedback always has (<p>/<br>), never student input.
function feedbackForGrade(studentSql, grade){
  if(grade.full_credit){
    return { className: "full-credit", label: "Full Credit", percent: null, summary: FULL_CREDIT_MESSAGES[randomIndex(FULL_CREDIT_MESSAGES.length)] }
  }
  const gradePercent = grade.full_percent || grade.percent
  if(gradePercent){
    const pct = Math.round(weightedPercent(grade) * 10000) / 100
    return { className: "partial-credit", label: "Partial Credit", percent: pct, summary: grade.feedback || "" }
  }
  const summary = (studentSql && studentSql.trim().length > 0) ? (grade.feedback || "That result doesn't match what this question is asking for.") : "It appears that you did not enter a solution."
  return { className: "no-credit", label: "Incorrect", percent: null, summary }
}

// Math.random() reads fine here - feedback copy is cosmetic, not part of grading.
function randomIndex(length){
  return Math.floor(Math.random() * length)
}

// Builds the actual sql-feedback-pane DOM node from its raw ingredients -
// shared by renderTaskFeedback (a fresh grade, just computed) and
// renderStoredTaskFeedback (a past submission's saved answer, restored by
// restoreCurrentSubmission) so a subsequent attempt shows the identical pane
// the student saw the moment they originally submitted, not a lookalike.
function buildSqlFeedbackPane(studioId, className, headerText, steps, errorMessage, summaryText, startOpen){
  const {div, details, summary, ol, li} = van.tags

  // Every description of how the grade was reached lives in "How this was
  // scored" now, not scattered across the pane - the mechanical trace
  // (steps, plain professor-authored strings - never the answer key's SQL
  // text or anything student-supplied, so plain text children are fine)
  // followed by the raw database error (if the query failed to run) and
  // finally the one-sentence human takeaway, in that order since that's the
  // order a student would actually want to read them: what ran, why it
  // failed (if it did), then what it means for their score.
  const stepItems = steps.map(step => li(step))
  if(errorMessage){ stepItems.push(li("Database error: " + errorMessage)) }
  if(summaryText){ stepItems.push(li({innerHTML: summaryText})) }

  // The header IS the disclosure control now (summary.sql-feedback-header,
  // arrow drawn by CSS via ::after) - no separate "How this was scored"
  // label.
  return div({class: "sql-feedback-pane " + className, "data-studio-id": studioId},
    details({class: "sql-feedback-steps", open: startOpen},
      summary({class: "sql-feedback-header"}, headerText),
      div({class: "sql-feedback-body"}, ol(...stepItems))
    )
  )
}

function renderTaskFeedback(qnum, task, studentSql, grade, pointsEarned){
  const studioId = globals.assessment.id + "-" + qnum
  // window.pgliteStudios is built in the same DOM order as these
  // .query-studio divs (see getDocument()/putDocument() above), so index by
  // qnum - 1 instead of selecting on data-studio-id, same as everywhere else
  // in this file that maps a task to its studio.
  const studioEl = document.querySelectorAll("div.query-studio")[qnum - 1]
  if(!studioEl){ return }

  const existing = studioEl.parentElement && studioEl.parentElement.querySelector('div.sql-feedback-pane[data-studio-id="' + studioId + '"]')
  if(existing){ existing.remove() }

  const { className, label, percent, summary: summaryText } = feedbackForGrade(studentSql, grade)
  const headerText = label + " — Earned " + pointsEarned + " of " + task.points + " points" + (percent != null ? " (" + percent + "%)" : "")
  const steps = Array.isArray(grade.path) ? grade.path.slice() : []

  // Full credit starts collapsed since there's nothing a student needs to
  // dig into; anything less than full credit starts open since that detail
  // is the whole point.
  const pane = buildSqlFeedbackPane(studioId, className, headerText, steps, grade.error_message, summaryText, !grade.full_credit)
  studioEl.insertAdjacentElement("afterend", pane)
}

// Restores one answer from the last check (see restoreCurrentSubmission)
// into the same pane shape renderTaskFeedback builds for a fresh grade - `answer`
// already carries everything needed (see sqlSubmissionState), so this is
// just header text plus a straight pass-through to buildSqlFeedbackPane.
function renderStoredTaskFeedback(answer){
  const qnum = answer.index + 1
  const studioId = globals.assessment.id + "-" + qnum
  const studioEl = document.querySelectorAll("div.query-studio")[answer.index]
  if(!studioEl){ return }

  const existing = studioEl.parentElement && studioEl.parentElement.querySelector('div.sql-feedback-pane[data-studio-id="' + studioId + '"]')
  if(existing){ existing.remove() }

  const headerText = "Last check: " + answer.label + " — Earned " + answer.pointsEarned + " of " + answer.points + " points" + (answer.percent != null ? " (" + answer.percent + "%)" : "")
  const steps = Array.isArray(answer.steps) ? answer.steps : []

  // Reviewing a past check: start every pane collapsed regardless of
  // credit, so the page reads as a summary the reader can drill into
  // rather than an already-exploded wall of past feedback.
  const pane = buildSqlFeedbackPane(studioId, answer.credit, headerText, steps, answer.errorMessage, answer.feedback, false)
  studioEl.insertAdjacentElement("afterend", pane)
}

// Totals for renderAssessmentScoreSummary and the saved check, so both agree.
function computeReportTotals(report){
  const totalPossible = report.reduce((sum, r) => sum + (r.task.points || 0), 0)
  const totalEarned = Math.round(report.reduce((sum, r) => sum + r.pointsEarned, 0) * 100) / 100
  return {totalEarned, totalPossible}
}

function renderAssessmentScoreSummary(report, totalEarned, totalPossible){
  const pct = totalPossible ? Math.round((totalEarned / totalPossible) * 10000) / 100 : 0
  renderScoreSummary(`Total Score: ${totalEarned} / ${totalPossible} (${pct}%)`)
}

// Used by both a freshly-graded attempt and a restored past attempt (see
// restoreCurrentSubmission, which calls renderAssessmentScoreSummary directly
// with the saved state's correct/total) so there's only one place that owns the
// summary's placement/replace-on-rerun behavior, and a restored attempt shows
// the exact same "Total Score" text the student saw originally.
function renderScoreSummary(text){
  const {div} = van.tags
  const bodyTag = document.querySelector("div.post-body")
  const existing = bodyTag.querySelector("div.assessment-score-summary")
  if(existing){ existing.remove() }

  const summary = div({class: "assessment-score-summary"}, text)
  const toolbar = bodyTag.querySelector("div.assessment-toolbar")
  if(toolbar){ toolbar.insertAdjacentElement("beforebegin", summary) }else{ bodyTag.appendChild(summary) }
  return summary
}




sqlassessmentTypeInit()