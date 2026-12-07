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
        checkForSavedStudioWork(qnum, task, studio)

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
      div.sql-feedback-pane.partial-credit summary.sql-feedback-header { background: #b8860b; }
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
      div.sql-restore-banner {
        display: flex;
        align-items: center;
        gap: 0.6rem;
        margin-bottom: 0.5rem;
        padding: 0.4rem 0.75rem;
        border-radius: 4px;
        border: 1px solid #90caf9;
        background: #e3f2fd;
        color: #0d47a1;
        font-size: 0.9rem;
      }
      div.sql-restore-banner button.btn {
        padding: 0.25rem 0.75rem;
        font-size: 0.85rem;
        font-weight: 600;
        border-radius: 4px;
        border: 1px solid #1976d2;
        background: #1976d2;
        color: #fff;
        cursor: pointer;
      }
      div.sql-restore-banner button.icon-btn {
        margin-left: auto;
        border: none;
        background: transparent;
        cursor: pointer;
        font-size: 0.9rem;
        color: #0d47a1;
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
   startStudioWorkAutosave()
   startDraftAutosave()
   console.log("about to restore current submission----")
   restoreCurrentSubmission()
}

// ##############################################################################
// ##### In-progress work autosave & restore banner                          #####
// ##############################################################################

// This used to live in tools/references/pglite/embed.js as its studioId
// option (sessionStorage key "websql-studio-work:<id>", wired to
// editor.onDidChangeModelContent and a banner baked into that module's own
// template) - moved here because it's an assessment-specific concern
// (remembering a student's in-progress SQL per task), not something the
// generic editor widget should own. The widget's public API is just
// getQuery()/setQuery()/runQuery() with no change event, so autosaving here
// has to poll (see startStudioWorkAutosave) rather than react to keystrokes
// the way the old in-module version did.
function studioWorkKey(qnum){
  return `sql-studio-work:${globals.assessment.id}-${qnum}`
}

const STUDIO_WORK_SAVE_INTERVAL_MS = 1000

// Started once from sqlassessmentTypeInit. Only saves once window.pgliteStudios
// exists, and simply no-ops per tick until it does.
function startStudioWorkAutosave(){
  setInterval(() => {
    if(!window.pgliteStudios){ return }
    let qnum = 0
    for(const task of globals.assessment.data.tasks){
      qnum++
      const studio = window.pgliteStudios[qnum - 1]
      if(!studio){ continue }
      try{
        sessionStorage.setItem(studioWorkKey(qnum), studio.getQuery())
      }catch(err){
        console.warn("startStudioWorkAutosave - could not save query studio work:", err)
      }
    }
  }, STUDIO_WORK_SAVE_INTERVAL_MS)
}

// Banner elements from checkForSavedStudioWork, keyed by qnum, so
// restoreCurrentSubmission/restoreDraftAttempt can dismiss one once server
// data has overwritten that same studio (see dismissSavedWorkBanner).
const savedWorkBanners = new Map()

// Called for each task right as its studio div is built (see
// sqlassessmentTypeInit). Shows a small banner offering to restore
// sessionStorage's saved text for that studio, same signal the old
// embed.js feature showed inline in its own template. restoreCurrentSubmission
// dismisses this banner if it later overwrites the same studio with
// authoritative server data - see dismissSavedWorkBanner.
function checkForSavedStudioWork(qnum, task, studioEl){
  let saved
  try{
    saved = sessionStorage.getItem(studioWorkKey(qnum))
  }catch{
    saved = null
  }
  if(!saved || saved === (task.start || "")){ return }

  const {div, span, button} = van.tags
  const banner = div({class: "sql-restore-banner"},
    span({}, "A previous version of this query was found."),
    button({class: "btn", onclick: () => {
      const studio = window.pgliteStudios && window.pgliteStudios[qnum - 1]
      if(studio){ studio.setQuery(saved) }
      dismissSavedWorkBanner(qnum)
    }}, "Restore"),
    button({class: "icon-btn", "aria-label": "Dismiss", title: "Dismiss", onclick: () => dismissSavedWorkBanner(qnum)}, "✕"),
  )
  studioEl.insertAdjacentElement("beforebegin", banner)
  savedWorkBanners.set(qnum, banner)
}

// Removes a still-showing "previous version found" banner for one task, if
// any - called when the student dismisses/restores it themselves, and by
// restoreCurrentSubmission/restoreDraftAttempt once server data (a draft or
// completed attempt) has overwritten that same studio, since offering to
// restore the now-superseded local browser copy at that point would just be
// a second, conflicting prompt.
function dismissSavedWorkBanner(qnum){
  const banner = savedWorkBanners.get(qnum)
  if(!banner){ return }
  banner.remove()
  savedWorkBanners.delete(qnum)
}

// ##############################################################################
// ##### Restoring existing work (GET /api/submissions/current) into view    #####
// ##############################################################################

// Every render of this assessment checks the server for existing work on it -
// an in-progress draft if the student kept working past a submission,
// otherwise their most recent completed attempt - and replays it into the
// studios. This runs unconditionally, regardless of how the student got to
// this page (a fresh "Begin Assessment" click included): GET
// /api/submissions/current is keyed only on assessmentId, so there's no URL
// state to check first.
async function restoreCurrentSubmission(){
  if(!(await waitForGlobals())){
    console.warn("restoreCurrentSubmission - globals never became available, giving up")
    return
  }
  if(globals.userReady){ await globals.userReady }
  if(!globals.user || !globals.user.id){
    console.warn("restoreCurrentSubmission - no signed-in user, giving up. globals.user:", globals.user)
    return
  }

  // Use system.js's courseFetch (not a raw sessionStorage.getItem read) so a
  // tab with no course selected omits X-Course-Id entirely instead of
  // sending the literal string "null" - that string passes the server's
  // course-id format check and gets looked up as a real (nonexistent)
  // course, which the enrollment check then rejects as a 403.
  const options = {
    headers: {
      Accept: "application/json",
    },
  }

  let current
  try{
    const url = `https://app.availabooks.org/api/submissions/current?assessmentId=${encodeURIComponent(globals.assessment.id)}`
    console.log("restoreCurrentSubmission - fetching current submission:", url)
    const response = await courseFetch(url, options)
    if(!response.ok){ throw new Error(`HTTP error! Status: ${response.status}`) }
    current = await response.json()
  }catch(e){
    console.error("restoreCurrentSubmission - could not load current submission:", e)
    return
  }
  console.log("restoreCurrentSubmission - got current submission:", current)

  if(!current || current.kind === "none"){ return }

  // A draft's payload is shaped {kind: "draft", assessmentId, key, draft:
  // {assessmentId, state}} - draft.state is exactly what saveDraft() posted -
  // rather than a completed submission's {kind, assessmentId, submittedAt,
  // key, attempt, submission: {score, state}}. Draft answers also carry raw
  // displayed feedback (see buildDraftState), not a structured grade, so
  // they need their own restore path rather than renderStoredTaskFeedback's
  // steps/percent/label handling.
  if(current.kind === "draft"){
    restoreDraftAttempt(current)
    return
  }

  // A completed submission nests the render engine's saved state under
  // `submission.state` ({kind, assessmentId, submittedAt, key, attempt,
  // submission: {score, state}}), not at the top level.
  const state = current.submission && current.submission.state
  const answers = Array.isArray(state?.answers) ? state.answers : null
  if(!answers){
    console.warn("restoreCurrentSubmission - current submission has no state.answers to restore:", current)
    return
  }

  const studiosReady = await waitForStudios(globals.assessment.data.tasks.length)
  console.log("restoreCurrentSubmission - studios ready:", studiosReady, "pgliteStudios:", window.pgliteStudios)
  const studioEls = document.querySelectorAll("div.query-studio")
  for(const answer of answers){
    const studio = window.pgliteStudios && window.pgliteStudios[answer.index]
    console.log("restoreCurrentSubmission - restoring answer", answer.index, "studio found:", !!studio, answer)
    if(studio && typeof answer.studentSql === "string"){ studio.setQuery(answer.studentSql) }
    dismissSavedWorkBanner(answer.index + 1)

    const studioEl = studioEls[answer.index]
    if(studioEl){
      renderStoredTaskFeedback(answer)
    }else{
      console.warn("restoreCurrentSubmission - could not render feedback for answer", answer.index, "studioEl found:", !!studioEl)
    }
  }

  if(typeof state.correct === "number" && typeof state.total === "number"){
    renderAssessmentScoreSummary(null, state.correct, state.total)
  }
}

// Restores a draft: student SQL for every task, plus whatever feedback pane
// (if any) was on screen for that task the moment it was last autosaved -
// there's no score to show, since a draft is never graded on its own.
async function restoreDraftAttempt(current){
  const state = current && current.draft && current.draft.state
  const answers = Array.isArray(state?.answers) ? state.answers : null
  if(!answers){
    console.warn("restoreDraftAttempt - draft has no state.answers to restore:", current)
    return
  }

  const studiosReady = await waitForStudios(globals.assessment.data.tasks.length)
  console.log("restoreDraftAttempt - studios ready:", studiosReady, "pgliteStudios:", window.pgliteStudios)
  const studioEls = document.querySelectorAll("div.query-studio")
  for(const answer of answers){
    const studio = window.pgliteStudios && window.pgliteStudios[answer.index]
    console.log("restoreDraftAttempt - restoring answer", answer.index, "studio found:", !!studio, answer)
    if(studio && typeof answer.studentSql === "string"){ studio.setQuery(answer.studentSql) }
    dismissSavedWorkBanner(answer.index + 1)

    const studioEl = studioEls[answer.index]
    if(studioEl && answer.feedbackHtml){
      renderStoredDraftFeedback(answer)
    }
  }
}

// Same poll-until-ready pattern as assessment.js's waitForGlobals - the pglite
// embed module (loaded via loadCrossOrigin above) builds window.pgliteStudios
// asynchronously as its own script runs, with no ready event to hook into.
function waitForStudios(count, timeoutMs = 15000){
  return new Promise(resolve => {
    const start = Date.now()
    ;(function check(){
      if(window.pgliteStudios && window.pgliteStudios.length >= count){ resolve(true); return }
      if(Date.now() - start >= timeoutMs){
        console.warn("waitForStudios - studios never became available, giving up")
        resolve(false)
        return
      }
      setTimeout(check, 100)
    })()
  })
}

// ##############################################################################
// ##### Draft autosave to Pro (POST/PUT /api/submissions/drafts)            #####
// ##### Saves the student's current SQL for every task, plus whatever      #####
// ##### feedback pane is currently on screen for each task, each time a    #####
// ##### studio actually runs a query - i.e. the student clicked that       #####
// ##### studio's own "Play" button. The pglite embed widget dispatches a   #####
// ##### bubbling "pglite-query" CustomEvent on its .query-studio container  #####
// ##### after every run (detail: {instanceId, sql, ok, ...}) - listening   #####
// ##### on document catches it for every studio on the page without       #####
// ##### needing a reference to each container. gradeDocument() calls the   #####
// ##### exact same studio.runQuery() internally - many times per task,     #####
// ##### against solution SQL the student never typed - so it still fires   #####
// ##### this event; draftAutosaveSuppressed gates those calls out so only  #####
// ##### an event that lands while grading is NOT in progress triggers a    #####
// ##### save.                                                              #####
// ##############################################################################

let draftAutosaveSuppressed = false
let draftSaveInFlight = false

function startDraftAutosave(){
  document.addEventListener("pglite-query", () => {
    if(draftAutosaveSuppressed){ return }
    saveDraft()
  })
}

// One answer per task, in the same {index, prompt, studentSql, points, ...}
// shape sqlSubmissionState()'s answers use, so a draft and a completed
// submission read the same way. credit/feedback/steps/errorMessage come from
// whatever feedback pane (if any) is currently on screen for that task -
// rendered either by a fresh gradeDocument() run or by restoreCurrentSubmission -
// not recomputed here, since a draft has no grade of its own.
function buildDraftState(){
  const answers = []
  let qnum = 0
  for(const task of globals.assessment.data.tasks){
    qnum++
    const studioId = globals.assessment.id + "-" + qnum
    const studio = window.pgliteStudios && window.pgliteStudios[qnum - 1]
    const studentSql = studio ? studio.getQuery() : (task.start || "")
    const displayed = readDisplayedFeedback(studioId)
    answers.push({
      index: qnum - 1,
      prompt: task.text,
      studentSql,
      points: task.points,
      credit: displayed.credit,
      headerText: displayed.headerText,
      feedbackHtml: displayed.feedbackHtml,
    })
  }
  return {type: "sql", answers}
}

// Reads whatever renderTaskFeedback/renderStoredTaskFeedback already put on
// screen for this studio - draft autosave never grades on its own, it only
// records what's currently displayed.
function readDisplayedFeedback(studioId){
  const pane = document.querySelector('div.sql-feedback-pane[data-studio-id="' + studioId + '"]')
  if(!pane){ return {credit: null, headerText: null, feedbackHtml: null} }
  const header = pane.querySelector("summary.sql-feedback-header")
  const body = pane.querySelector("div.sql-feedback-body")
  const credit = ["full-credit", "partial-credit", "no-credit"].find(c => pane.classList.contains(c)) || null
  return {
    credit,
    headerText: header ? header.textContent : null,
    feedbackHtml: body ? body.innerHTML : null,
  }
}

async function sha256Hex(text){
  const bytes = new TextEncoder().encode(text)
  const digest = await crypto.subtle.digest("SHA-256", bytes)
  return Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2, "0")).join("")
}

function draftHashStorageKey(assessmentId){
  return `sql-draft-hash:${assessmentId}`
}

function draftCreatedStorageKey(assessmentId){
  return `sql-draft-created:${assessmentId}`
}

// Skips the network round-trip entirely when nothing has changed since the
// last saved draft - compares a SHA-256 of the draft state against the hash
// stashed in localStorage the last time a save actually succeeded, so a
// failed save leaves the old hash in place and the next run retries it.
// draftSaveInFlight is a simple non-queuing guard: if a save is already in
// flight when another Play click comes in, this call is dropped rather than
// stacked - the studio's next run (or a state-changing edit) will trigger
// another attempt with the now-current hash anyway.
async function saveDraft(){
  if(draftSaveInFlight){ return }
  const assessmentId = globals.assessment.id
  if(!assessmentId){ return }
  if(!(await waitForGlobals())){ return }
  if(globals.userReady){ await globals.userReady }
  if(!globals.user || !globals.user.id){ return }

  const state = buildDraftState()
  const hash = await sha256Hex(JSON.stringify(state))
  const hashKey = draftHashStorageKey(assessmentId)
  let lastHash
  try{ lastHash = localStorage.getItem(hashKey) }catch{ lastHash = null }
  if(hash === lastHash){ return }

  draftSaveInFlight = true
  try{
    const createdKey = draftCreatedStorageKey(assessmentId)
    let created
    try{ created = localStorage.getItem(createdKey) === "1" }catch{ created = false }

    const url = created
      ? `${globals.appUrl}/api/submissions/drafts/${encodeURIComponent(assessmentId)}`
      : `${globals.appUrl}/api/submissions/drafts`
    const method = created ? "PUT" : "POST"

    const response = await courseFetch(url, {
      method,
      headers: SQL_SUBMIT_HEADERS,
      body: JSON.stringify({assessmentId, state}),
    })
    if(!response.ok){
      console.warn("saveDraft - could not save draft:", response.status)
      return
    }

    try{
      localStorage.setItem(hashKey, hash)
      localStorage.setItem(createdKey, "1")
    }catch(err){
      console.warn("saveDraft - could not persist draft hash:", err)
    }
  }catch(e){
    console.warn("saveDraft - draft save failed:", e)
  }finally{
    draftSaveInFlight = false
  }
}

// Called by assessment.js's Submit/Download toolbar buttons. window.pgliteStudios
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
// ##### Grading. Called by assessment.js's submitAssessment() (see the      #####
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
    alert("The grading engine hasn't finished loading yet. Please wait a moment and try Submit again.")
    return
  }

  // Grading calls each studio's (wrapped, see installDraftAutosave) runQuery()
  // many times per task against solution SQL the student never typed - none of
  // that is "the student ran a query", so suppress draft autosave for the
  // duration. submitGradeReport below deletes any existing draft on success
  // anyway, so there's nothing for autosave to usefully save here even on failure.
  draftAutosaveSuppressed = true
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
    await submitGradeReport(report, totalEarned, totalPossible)
    return report
  }finally{
    draftAutosaveSuppressed = false
  }
}

// Same shape a-quiz.js's buildState() uses ({type, correct, total, answers}),
// so Pro's submissions API sees one consistent state envelope regardless of
// which render engine graded the assessment. `answers` carries the per-task
// student SQL plus everything renderTaskFeedback's pane is built from (see
// feedbackForGrade for className/label/percent/summary, and grade.path/
// error_message for the mechanical trace) - not the answer key itself - so
// restoreCurrentSubmission can hand it to buildSqlFeedbackPane and reproduce
// the exact same pane the student saw when they originally submitted.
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

const SQL_SUBMIT_HEADERS = {Accept: "application/json", "Content-Type": "application/json"}

// Same status/error-code -> learner-facing message mapping a-quiz.js uses for
// Pro submission failures (messageForSubmitError), kept in sync so students see
// consistent wording no matter which render engine they submitted through.
function messageForSqlSubmitError(status, errorCode){
  if(status === 401 || errorCode === "unauthenticated"){ return "Sign in to submit your work." }
  switch(errorCode){
    case "missing_organization": return "Select a course before submitting your work."
    case "not_enrolled": return "You are not enrolled in this course."
    case "course_archived": return "This course is archived; submissions are closed."
    case "attempt_limit_reached": return "You have used all attempts for this assessment."
    default: return `Could not submit assessment (${errorCode}).`
  }
}

// Posts the already-graded report to Pro the same way a-quiz.js's submitQuiz()
// does - score as a 0-1 fraction plus a state blob - but via courseFetch/
// globals.appUrl (system.js) rather than a standalone fetch, since this render
// engine runs inside the same page as system.js and should carry this tab's
// course header like every other Pro call there. Grading has already rendered
// locally by the time this runs, so a submission failure here only surfaces as
// a soft status message - it never erases the score the student already sees.
async function submitGradeReport(report, totalEarned, totalPossible){
  const assessmentId = globals.assessment.id
  if(!assessmentId){ return }

  const score = totalPossible ? totalEarned / totalPossible : 0
  const state = sqlSubmissionState(report, totalEarned, totalPossible)

  try{
    const response = await courseFetch(globals.appUrl + "/api/submissions/complete", {
      method: "POST",
      headers: SQL_SUBMIT_HEADERS,
      body: JSON.stringify({assessmentId, score, state}),
    })
    const payload = await response.json().catch(() => null)
    if(!response.ok){
      const errorCode = payload && typeof payload === "object" && "error" in payload ? String(payload.error) : `HTTP ${response.status}`
      renderSubmitStatus(messageForSqlSubmitError(response.status, errorCode), true)
      return
    }
    renderSubmitStatus("Your work has been submitted.", false)
  }catch(e){
    const message = (e && e.message) ? e.message : String(e)
    renderSubmitStatus(`Could not reach Pro (${message}).`, true)
  }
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

// Restores one answer from a past submission (see restoreCurrentSubmission)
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

  const headerText = "Prior attempt: " + answer.label + " — Earned " + answer.pointsEarned + " of " + answer.points + " points" + (answer.percent != null ? " (" + answer.percent + "%)" : "")
  const steps = Array.isArray(answer.steps) ? answer.steps : []

  // Reviewing a prior attempt: start every pane collapsed regardless of
  // credit, so the page reads as a summary the student can drill into
  // rather than an already-exploded wall of past feedback.
  const pane = buildSqlFeedbackPane(studioId, answer.credit, headerText, steps, answer.errorMessage, answer.feedback, false)
  studioEl.insertAdjacentElement("afterend", pane)
}

// Restores one answer from a draft (see restoreDraftAttempt). Draft answers
// carry raw display strings from buildDraftState/readDisplayedFeedback
// (headerText, feedbackHtml already rendered - feedbackHtml is literally a
// past div.sql-feedback-body's innerHTML) rather than a completed
// submission's structured grade, so this replays them directly instead of
// going through buildSqlFeedbackPane's steps/errorMessage/summary assembly.
function renderStoredDraftFeedback(answer){
  const qnum = answer.index + 1
  const studioId = globals.assessment.id + "-" + qnum
  const studioEl = document.querySelectorAll("div.query-studio")[answer.index]
  if(!studioEl){ return }

  const existing = studioEl.parentElement && studioEl.parentElement.querySelector('div.sql-feedback-pane[data-studio-id="' + studioId + '"]')
  if(existing){ existing.remove() }

  const {div, details, summary} = van.tags
  // Same collapsed-by-default convention renderStoredTaskFeedback uses for
  // reviewing past work.
  const pane = div({class: "sql-feedback-pane " + (answer.credit || ""), "data-studio-id": studioId},
    details({class: "sql-feedback-steps"},
      summary({class: "sql-feedback-header"}, answer.headerText || "Feedback"),
      div({class: "sql-feedback-body", innerHTML: answer.feedbackHtml})
    )
  )
  studioEl.insertAdjacentElement("afterend", pane)
}

// Shared by renderAssessmentScoreSummary (what the student sees on the page)
// and submitGradeReport (what Pro is told the score was) so both always agree.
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