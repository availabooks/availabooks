

async function initializeAssignments() {
  addCss()

  // check to see if we have an id param, if so load that assessment
  const urlParams = new URLSearchParams(window.location.search);

  if(urlParams.has('id')){
    // A "Begin Assessment" link can land here as the very first script on the
    // page, before system.js has defined `globals` - wait for it rather than
    // assuming it's already there (see waitForGlobals below).
    await waitForGlobals()
    globals.assessment.id = urlParams.get('id')
    getAssessmentJson(urlParams.get('id'))
    return
  }


  const {a, div, details, summary} = van.tags
  console.log("i'm initializing!")
  for(const el of document.querySelectorAll("div.assessment-sql")){
    const data = JSON.parse(el.innerText)
    console.log("================================, data")
    console.log(data)

    el.replaceChildren(
      div({class:"assignment-pane", "data-assessment-id": data.assessment},
        details({class:"assignment-details"},
          summary({class:"assignment-header"}, data.name),
          div({class:"assignment-body"}, a({target: "_blank",class:"assignment-begin", href: assessmentHref(data.assessment)},"Begin Assessment"))
        )
      )
    )
    el.classList.remove("hidden")
  }

  // the reader's past checks under each link
  loadUserSubmissions()
}

// Depending on how this module got loaded (e.g. dev.js's local-dev
// getSystemModule -> injectJs path), assessment.js's own script can start
// running before system.js has finished defining `globals` - poll briefly
// rather than assume it's already there. `typeof globals` is safe to read
// even when `globals` was never declared at all (unlike `globals` itself,
// which throws a ReferenceError).
function waitForGlobals(timeoutMs = 3000){
  return new Promise(resolve => {
    const start = Date.now()
    ;(function check(){
      if(typeof globals !== "undefined"){ resolve(true); return }
      if(Date.now() - start >= timeoutMs){
        console.warn("waitForGlobals - globals never became available, giving up")
        resolve(false)
        return
      }
      setTimeout(check, 50)
    })()
  })
}

// ##############################################################################
// ##### The reader's practice work. Nothing is graded or sent anywhere:     #####
// ##### each exercise keeps one item in synced storage (synced-storage.js), #####
// ##### so it stays on this device for everyone and follows a signed-in     #####
// ##### reader to their other devices (Google Drive or useMyCloud):         #####
// #####   practice:<book>:<assessmentId> -> {                                #####
// #####     draft: {at, answers: [{index, studentSql}]} | null,              #####
// #####     checks: [{at, correct, total, answers: [...]}]  newest first     #####
// #####   }                                                                  #####
// ##### A check's answers are the engine's own (sql.js's                     #####
// ##### sqlSubmissionState). Engines open the item with openPracticeStore.   #####
// ##############################################################################

const PRACTICE_MAX_CHECKS = 10

/** A storage-key segment: letters, digits, "_" and "-" only. */
function practiceKeySegment(text){
  return String(text || "").replace(/[^_a-zA-Z0-9-]/g, "-").replace(/^-+/, "") || "x"
}

/** This book's slug, for storage keys: book.json's appSlug, else the first path segment. */
function practiceBookSlug(){
  const info = typeof globals !== "undefined" && globals.bookInfo
  return practiceKeySegment((info && info.appSlug) || location.pathname.split("/")[1] || "book")
}

function emptyPractice(){
  return {draft: null, checks: []}
}

function validPractice(value){
  return Boolean(value) && typeof value === "object" && Array.isArray(value.checks)
}

/**
 * Combines this device's copy with the account's: the newer draft wins, and
 * checks from both are kept (each once, by time), newest first, at most
 * PRACTICE_MAX_CHECKS.
 */
function mergePractice(local, account){
  const drafts = [local && local.draft, account && account.draft].filter(Boolean)
  const draft = drafts.sort((a, b) => String(b.at).localeCompare(String(a.at)))[0] || null
  const byTime = new Map()
  for(const check of [...((account && account.checks) || []), ...((local && local.checks) || [])]){
    if(check && check.at){ byTime.set(String(check.at), check) }
  }
  const checks = [...byTime.values()]
    .sort((a, b) => String(b.at).localeCompare(String(a.at)))
    .slice(0, PRACTICE_MAX_CHECKS)
  return {draft, checks}
}

const practiceStores = new Map()

/**
 * The saved work for one exercise: {get, set, subscribe} from syncedStorage,
 * or an in-memory stand-in when synced storage isn't on the page.
 * @param {string} assessmentId
 */
function openPracticeStore(assessmentId){
  const key = `practice:${practiceBookSlug()}:${practiceKeySegment(assessmentId)}`
  if(practiceStores.has(key)){ return practiceStores.get(key) }
  let store
  if(typeof window !== "undefined" && window.syncedStorage){
    store = window.syncedStorage.define(key, {initial: emptyPractice, merge: mergePractice, validate: validPractice})
  }else{
    let value = emptyPractice()
    store = {get: () => value, set: (next) => { value = next }, subscribe: () => () => {}}
  }
  practiceStores.set(key, store)
  return store
}

/** Adds a check to the front of an exercise's saved checks and clears its draft. */
function savePracticeCheck(store, check){
  const value = store.get() || emptyPractice()
  store.set({draft: null, checks: [check, ...(value.checks || [])].slice(0, PRACTICE_MAX_CHECKS)})
}

// The chapter's "Begin" links show the reader's past checks under each one,
// and keep them current when another device adds one.
async function loadUserSubmissions(){
  if(!(await waitForGlobals())){ return }
  for(const pane of document.querySelectorAll("div.assignment-pane")){
    const assessmentId = pane.getAttribute("data-assessment-id")
    const store = openPracticeStore(assessmentId)
    const show = () => renderPastChecks(pane, store.get())
    show()
    store.subscribe(show)
  }
}

function renderPastChecks(pane, value){
  const body = pane.querySelector("div.assignment-body")
  if(!body){ return }
  const old = body.querySelector("div.assignment-submissions")
  if(old){ old.remove() }
  const checks = (value && value.checks) || []
  const beginButton = body.querySelector("a.assignment-begin")
  if(beginButton){ beginButton.textContent = checks.length ? "Try Again" : "Begin Assessment" }
  if(!checks.length){ return }
  const {div} = van.tags
  body.appendChild(div({class:"assignment-submissions"}, ...checks.map(checkRow)))
}

/** One past check: date and score, with each answer when opened. */
function checkRow(check){
  const {details, summary, div} = van.tags
  const when = new Date(check.at)
  const dateLabel = isNaN(when) ? "Unknown date" : when.toLocaleString()
  const scoreLabel = typeof check.correct === "number" && check.total
    ? `${Math.round((check.correct / check.total) * 100)}%`
    : "No score"
  const body = div({class:"submission-body"})
  const row = details({class:"submission-details"},
    summary({class:"submission-header"}, `${dateLabel} — ${scoreLabel}`),
    body
  )
  let shown = false
  row.addEventListener("toggle", () => {
    if(!row.open || shown){ return }
    shown = true
    renderCheckDetail(body, check)
  })
  return row
}

/** Every answer of one check, drawn by its engine's type (raw JSON for any other). */
function renderCheckDetail(body, check){
  const {div} = van.tags
  body.replaceChildren()
  const answers = Array.isArray(check && check.answers) ? check.answers : null
  if(!answers){
    body.appendChild(div({class:"submission-answer"}, JSON.stringify(check, null, 2)))
    return
  }
  const renderAnswer = check.type === "a-quiz" ? renderQuizAnswer
    : check.type === "sql" || !check.type ? renderSqlAnswer
    : renderUnknownAnswer
  if(typeof check.correct === "number" && typeof check.total === "number"){
    body.appendChild(div({class:"submission-detail-summary"}, `${check.correct} / ${check.total} points`))
  }
  body.appendChild(div({class:"submission-answers"}, ...answers.map(renderAnswer)))
}

function renderSqlAnswer(answer){
  const {div, details, summary, pre, code} = van.tags
  const header = `Q${answer.index + 1}: ${answer.label} — ${answer.pointsEarned} / ${answer.points} points`
    + (answer.percent != null ? ` (${answer.percent}%)` : "")

  const children = [
    div({class:"submission-answer-header"}, header),
    div({class:"submission-answer-prompt"}, answer.prompt),
  ]
  if(answer.feedback){ children.push(div({class:"submission-answer-feedback", innerHTML: answer.feedback})) }
  if(answer.studentSql){
    children.push(
      details({class:"submission-answer-sql"},
        summary({}, "Your SQL"),
        pre(code(answer.studentSql))
      )
    )
  }
  return div({class:`submission-answer ${answer.credit || ""}`}, ...children)
}

function renderQuizAnswer(answer){
  const {div} = van.tags
  const children = [
    div({class:"submission-answer-header"}, `Q${answer.index + 1}: ${answer.correct ? "Correct" : "Incorrect"}`),
    div({class:"submission-answer-prompt"}, answer.prompt),
    div({class:"submission-answer-selection"}, `Your answer: ${answer.selectedKey ?? "(none)"}`),
  ]
  if(!answer.correct && answer.correctKey != null){
    children.push(div({class:"submission-answer-selection"}, `Correct answer: ${answer.correctKey}`))
  }
  return div({class:`submission-answer ${answer.correct ? "full-credit" : "no-credit"}`}, ...children)
}

function renderUnknownAnswer(answer){
  const {div} = van.tags
  return div({class:"submission-answer"}, JSON.stringify(answer, null, 2))
}

// Same collapsible summary/button pattern sql.js's sql-feedback-pane uses,
// just a single medium-blue color instead of the credit-based palette -
// the assignment title is the disclosure control and stays collapsed until
// clicked, so "Begin Assessment" isn't visible on the page by default.
function addCss(){
  loadCss(`
    div.assignment-pane {
      margin-bottom: 1rem;
      border-radius: 6px;
      border: 1px solid #64b5f6;
      overflow: hidden;
    }
    summary.assignment-header {
      padding: 0.35rem 0.75rem;
      font-weight: 600;
      color: #fff;
      cursor: pointer;
      list-style: none;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.5rem;
      background: #1976d2;
    }
    summary.assignment-header::marker { content: ""; }
    summary.assignment-header::-webkit-details-marker { display: none; }
    summary.assignment-header::after {
      content: "";
      width: 0;
      height: 0;
      flex: none;
      border-left: 5px solid transparent;
      border-right: 5px solid transparent;
      border-top: 6px solid currentColor;
      transition: transform 0.15s ease;
    }
    details.assignment-details[open] > summary.assignment-header::after {
      transform: rotate(180deg);
    }
    div.assignment-body {
      padding: 0.5rem 0.75rem;
      display: flex;
      flex-direction: column;
      gap: 0.75rem;
    }
    a.assignment-begin {
      align-self: flex-end;
      display: inline-block;
      background: #001b88;
      color: #fff;
      border: none;
      border-radius: 4px;
      padding: 0.45rem 1rem;
      font-weight: 600;
      font-size: 0.9rem;
      text-decoration: none;
      cursor: pointer;
      transition: background 0.15s ease;
    }
    a.assignment-begin:hover {
      background: #125ea8;
    }
    div.assignment-submissions {
      margin-top: 0.75rem;
      display: flex;
      flex-direction: column;
      gap: 0.5rem;
    }
    details.submission-details {
      border: 1px solid #bbdefb;
      border-radius: 4px;
      overflow: hidden;
    }
    summary.submission-header {
      padding: 0.3rem 0.6rem;
      font-size: 0.9rem;
      font-weight: 500;
      color: #0d47a1;
      background: #e3f2fd;
      cursor: pointer;
      list-style: none;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.5rem;
    }
    summary.submission-header::marker { content: ""; }
    summary.submission-header::-webkit-details-marker { display: none; }
    summary.submission-header::after {
      content: "";
      width: 0;
      height: 0;
      flex: none;
      border-left: 4px solid transparent;
      border-right: 4px solid transparent;
      border-top: 5px solid currentColor;
      transition: transform 0.15s ease;
    }
    details.submission-details[open] > summary.submission-header::after {
      transform: rotate(180deg);
    }
    div.submission-body {
      padding: 0.4rem 0.6rem;
      font-size: 0.9rem;
    }
    div.submission-detail-summary {
      font-weight: 600;
      margin-bottom: 0.5rem;
    }
    div.submission-answers {
      display: flex;
      flex-direction: column;
      gap: 0.5rem;
    }
    div.submission-answer {
      border: 1px solid #ccc;
      border-radius: 4px;
      padding: 0.4rem 0.6rem;
    }
    div.submission-answer.full-credit { border-color: #a5d6a7; background: #e8f5e9; }
    div.submission-answer.partial-credit { border-color: #e0c04a; background: #fff8e1; }
    div.submission-answer.no-credit { border-color: #ef9a9a; background: #ffebee; }
    div.submission-answer-header {
      font-weight: 600;
      margin-bottom: 0.25rem;
    }
    div.submission-answer.full-credit div.submission-answer-header { color: #2e7d32; }
    div.submission-answer.partial-credit div.submission-answer-header { color: #8a6100; }
    div.submission-answer.no-credit div.submission-answer-header { color: #c62828; }
    div.submission-answer-prompt {
      margin-bottom: 0.25rem;
    }
    div.submission-answer-feedback {
      font-style: italic;
    }
    div.submission-answer-sql pre {
      margin: 0.25rem 0 0;
      padding: 0.4rem;
      background: #f5f5f5;
      border-radius: 4px;
      overflow-x: auto;
    }
  `)
}

// Builds the href for a "Begin Assessment"/"Try Again" link: just the current
// page's URL with its "id" query param set to this assignment's id. No other
// state is passed along - the render engine (e.g. sql.js) restores the
// reader's saved work itself (openPracticeStore) once it loads, so
// "Begin Assessment" and "Try Again" only ever need to differ in label, not
// in href. A plain link (rather than a JS-driven navigation) means the
// browser handles the actual page load, and initializeAssignments'
// urlParams.has('id') branch takes it from there.
function assessmentHref(assessmentId){
  const url = new URL(location.href)
  url.searchParams.set("id", assessmentId)
  url.searchParams.delete("priorKey")
  return url.toString()
}

function getAssessmentJson(id){

  console.log("at getAssessmentJson", id)
  // Assessment posts now live on the current book's own blog (same as the
  // "book"/"toc" posts initialize() reads), not the separate assessments blog.
    if(window.SYSTEM_FILES_BASE){
      // Cloudflare-hosted (including local preview, where SYSTEM_FILES_BASE
      // falls back to location.origin — see staticSiteTemplate.html): a
      // plain static JSON file, no Blogger feed wrapper. Relative (not
      // root-relative) so it still resolves correctly when served under a
      // path prefix (e.g. availabooks.org/js/).
      fetch(`assessments/${id}.json`)
        .then(response => response.json())
        .then(doc => gotAssessment(doc))
    }else{
      loadCrossOrigin(`${location.origin}/feeds/posts/default/-/${id}?alt=json-in-script&max-results=1&callback=gotAssessment`)
    }

  }


async function gotAssessment(x){
  console.log("at got assessment",x)
  if(typeof x === "string"){
    globals.assessment.data = JSON.parse(x)
  }else if(x && x.feed){
    const doc = JSON.parse(x.feed.entry[0].content.$t)
    globals.assessment.data = await decryptAssessmentDoc(doc, globals.assessment.id)
  }else{
    // Cloudflare-hosted: x is already the encrypted-doc envelope
    // (`{crypt, published, data}`) that used to live inside a Blogger post's
    // content — no feed wrapper to unwrap first.
    globals.assessment.data = await decryptAssessmentDoc(x, globals.assessment.id)
  }
  globals.assessment.name = globals.assessment.data.title
  console.log("assessment", globals.assessment)
  // clear the current body
  document.querySelector("div.post-body").replaceChildren()
  // get the engine to render this assessment - same local-dev vs. production
  // branch as getAssessmentJson above.
  if(window.SYSTEM_FILES_BASE){
    // Cloudflare-hosted (including local preview, via the dev/stable
    // junction under local/ — see MIGRATION_NOTES.md): plain static file,
    // no JSONP wrapper needed.
    loadCrossOrigin(`${window.SYSTEM_FILES_BASE}/${window.SYSTEM_VERSION}/${globals.assessment.data.assessmentType}.js`)
  }else{
    const codeUrl = `${globals.systemUrl}/feeds/posts/default/-/${globals.systemVersion}/${globals.assessment.data.assessmentType}?alt=json-in-script&max-results=1&callback=loadCode`
    console.log(codeUrl)
    loadCrossOrigin(codeUrl);
  }


}


// ##############################################################################
// ##### Toolbar (Upload / Download / Check my work), below whatever the    #####
// ##### render engine module (e.g. sql.js) draws. It reads/writes the      #####
// ##### current work via two globals the render engine module defines:     #####
// #####   getDocument()          - current answers, keyed however the      #####
// #####                            engine likes (sql.js uses studio ids)   #####
// #####   putDocument(answers)   - same shape back into the engine's UI    #####
// ##### A render engine may optionally also define a third global:         #####
// #####   gradeDocument()        - checks the current answers in place AND #####
// #####                            keeps the result itself (feedback and   #####
// #####                            saving the check are the engine's own   #####
// #####                            business - see sql.js's gradeDocument   #####
// #####                            -> submitGradeReport).                  #####
// ##### submitAssessment() below just calls it if present and awaits it.   #####
// ##### a-quiz.js does NOT use this toolbar contract at all - it mounts    #####
// ##### itself as a self-contained embed that checks answers as the reader #####
// ##### goes and saves nothing.                                            #####
// ##### Render engine modules must call addAssessmentToolbar() themselves   #####
// ##### once they're done building their DOM into post-body - calling it   #####
// ##### any earlier means a later replaceChildren()/innerHTML in the       #####
// ##### engine would wipe it out.                                          #####
// #####                                                                    #####
// ##### View-only review is optional for the engine and forced for the     #####
// ##### toolbar. An instructor page embeds the stored attempt in           #####
// ##### #availabooks-submission-review. assessment.js owns that signal:    #####
// #####   assessmentViewOnly()      - true when that document is present.  #####
// #####                               addAssessmentToolbar() mounts         #####
// #####                               nothing, and submit/upload no-op, so  #####
// #####                               the shared chrome cannot accept work. #####
// #####   assessmentReviewPayload() - that document, or null:              #####
// #####                               {kind: "completed", assessmentId,     #####
// #####                                submission: {score, state}}.         #####
// ##### Engines keep drawing their normal UI. When assessmentViewOnly()    #####
// ##### is true they skip autosave and restore, and replay                 #####
// ##### assessmentReviewPayload() instead of the reader's saved work.      #####
// ##### sql.js is the implementation today.                                #####
// ##############################################################################

const {assessmentReviewPayload, assessmentViewOnly} = (() => {
  let assessmentReviewPayloadCache

  /**
   * Instructor review document embedded in `#availabooks-submission-review`, or null
   * when the viewer is working on their own attempt.
   */
  function assessmentReviewPayload(){
    if(assessmentReviewPayloadCache !== undefined){ return assessmentReviewPayloadCache }
    const node = document.getElementById("availabooks-submission-review")
    if(!node || !node.textContent){
      assessmentReviewPayloadCache = null
      return null
    }
    try {
      const payload = JSON.parse(node.textContent)
      assessmentReviewPayloadCache = payload && typeof payload === "object" ? payload : null
    } catch (error) {
      console.warn("assessmentReviewPayload - could not parse review JSON:", error)
      assessmentReviewPayloadCache = null
    }
    return assessmentReviewPayloadCache
  }

  /**
   * True when this page must show a stored attempt and must not accept new work.
   */
  function assessmentViewOnly(){
    return assessmentReviewPayload() != null
  }

  return {assessmentReviewPayload, assessmentViewOnly}
})()

function addAssessmentToolbar(){
  if(assessmentViewOnly()){ return }
  const {div, button, span} = van.tags
  const bodyTag = document.querySelector("div.post-body")
  if(!bodyTag){ return }

  const icon = (name) => span({class:"material-symbols-outlined"}, name)

  // Checking runs in the browser and is never graded, so one click does it.
  const submitButton = button({class:"assessment-submit"}, icon("task_alt"), "Check my work")
  submitButton.onclick = async () => {
    if(submitButton.disabled){ return }
    submitButton.disabled = true
    try{
      await submitAssessment()
    }finally{
      submitButton.disabled = false
    }
  }

  const toolbar = div({class:"assessment-toolbar"},
    button({class:"assessment-upload", onclick: uploadAssessment}, icon("upload_file"), "Upload"),
    button({class:"assessment-download", onclick: downloadAssessment}, icon("download"), "Download"),
    submitButton,
  )
  bodyTag.appendChild(toolbar)
  guardUnsavedAssessmentWork()
}

// ##############################################################################
// ##### Leave-page warning. A render engine calls                         #####
// ##### markAssessmentWorkSaved() whenever the reader's work is saved:     #####
// ##### after restoring it, after a draft save, after a check. If          #####
// ##### getDocument() differs from that snapshot when the reader leaves,   #####
// ##### the browser asks first. Until an engine marks a snapshot (still    #####
// ##### loading, view-only) there is nothing to warn about. An engine may  #####
// ##### also define saveDraftBeforeLeaving() to save as the prompt appears #####
// ##### (sql.js does).                                                     #####
// ##############################################################################

let savedAssessmentSnapshot = null
let unsavedWorkGuardInstalled = false

/**
 * Records work that is now saved. Defaults to what is on screen.
 * @param {object} [document_] - Same shape getDocument() returns.
 */
function markAssessmentWorkSaved(document_){
  savedAssessmentSnapshot = JSON.stringify(document_ === undefined ? getDocument() : document_)
}

/**
 * True when the reader changed their work since it was last saved.
 */
function assessmentHasUnsavedWork(){
  if(assessmentViewOnly() || savedAssessmentSnapshot === null){ return false }
  return JSON.stringify(getDocument()) !== savedAssessmentSnapshot
}

function guardUnsavedAssessmentWork(){
  if(unsavedWorkGuardInstalled){ return }
  unsavedWorkGuardInstalled = true
  window.addEventListener("beforeunload", (event) => {
    if(!assessmentHasUnsavedWork()){ return }
    if(typeof saveDraftBeforeLeaving === "function"){ saveDraftBeforeLeaving() }
    event.preventDefault()
    // Older browsers only show the prompt when returnValue is set.
    event.returnValue = ""
  })
}

async function submitAssessment(){
  if(assessmentViewOnly()){ throw new Error("Assessment is view only") }
  if(typeof gradeDocument === "function"){
    await gradeDocument()
  }
}

function downloadAssessment(){
  const submission = getDocument()
  console.log("downloadAssessment - document from render engine:", submission)

  const payload = {
    assessment: globals.assessment.id,
    name: globals.assessment.name,
    answers: submission,
  }

  // the signed-in reader (reader-store.js), if any
  if(globals.user && globals.user.id){
    const student = {}
    if(globals.user.label){ student.name = globals.user.label }
    if(globals.user.email){ student.email = globals.user.email }
    payload.student = student
  }

  const blob = new Blob([JSON.stringify(payload, null, 2)], {type: "application/json"})
  const url = URL.createObjectURL(blob)
  const link = document.createElement("a")
  link.href = url
  link.download = assessmentDownloadFilename()
  document.body.appendChild(link)
  link.click()
  link.remove()
  URL.revokeObjectURL(url)
}

function assessmentDownloadFilename(){
  const base = (globals.assessment.name || globals.assessment.id || "assessment").trim()
  const safe = base.replace(/[^a-z0-9]+/gi, "-").replace(/^-+|-+$/g, "") || "assessment"
  return `${safe}.json`
}

function uploadAssessment(){
  if(assessmentViewOnly()){ throw new Error("Assessment is view only") }
  // not attached to the DOM - creating it fresh each click means there's no
  // stale <input> hanging around holding on to a previous file/listener
  const input = document.createElement("input")
  input.type = "file"
  input.accept = "application/json,.json"
  input.addEventListener("change", () => {
    const file = input.files && input.files[0]
    if(file){ restoreAssessmentUpload(file) }
  })
  input.click()
}

async function restoreAssessmentUpload(file){
  let payload
  try{
    payload = JSON.parse(await file.text())
  }catch(err){
    console.error("uploadAssessment - could not parse file as JSON:", err)
    alert("That file isn't valid JSON.")
    return
  }

  if(!payload || typeof payload.answers !== "object" || payload.answers === null){
    console.error("uploadAssessment - file has no answers to restore:", payload)
    alert("That file doesn't look like a downloaded assessment.")
    return
  }

  if(payload.assessment && payload.assessment !== globals.assessment.id){
    console.warn("uploadAssessment - file is for assessment", payload.assessment, "but the current one is", globals.assessment.id, "- restoring anyway")
  }

  putDocument(payload.answers)
}


// ##############################################################################
// ##### Decryption of assessment posts (published encrypted by publish-assessment.py) #####
// ##############################################################################

// key is derived from the assessment's own id, matching generate_module_jwk() in tools/crypt.py.
// Task answer keys are re-encrypted after the initial decrypt (see encryptTaskKeys) so the
// plaintext answers never sit in globals.assessment.data - call decryptTaskKey() at the point
// where a task's key is actually needed, and don't store the result anywhere longer-lived.
async function decryptAssessmentDoc(doc, assessmentId){
  const data = await decryptJwe(doc.data, assessmentId)
  await encryptTaskKeys(data, assessmentId)
  return data
}

async function encryptTaskKeys(data, assessmentId){
  if(!Array.isArray(data.tasks)){ return }
  for(const task of data.tasks){
    if(task.key !== undefined){
      task.key = await encryptTaskSecret(task.key, assessmentId)
    }
  }
}

// task.key is only ever re-encrypted (see encryptTaskKeys) when the assessment doc
// came through decryptAssessmentDoc. Local/dev testing loads assessment JSON straight
// from disk (see gotAssessment's typeof x === "string" branch in this file) and never
// calls encryptTaskKeys, so task.key there is still the plaintext answer key from the
// JSON file - pass it through as-is rather than trying to decrypt it as a compact JWE.
async function decryptTaskKey(task, assessmentId){
  if(typeof task.key !== "string"){ return task.key }
  return decryptTaskSecret(task.key, assessmentId)
}

async function getKek(moduleId, usages){
  const kekBytes = blake2b(new TextEncoder().encode(String(moduleId)), 32)
  return crypto.subtle.importKey("raw", kekBytes, {name:"AES-KW"}, false, usages)
}

async function decryptJwe(compact, moduleId){
  const [protectedB64, encryptedKeyB64, ivB64, ciphertextB64, tagB64] = compact.split(".")

  const encryptedKey = base64UrlToBytes(encryptedKeyB64)
  const iv = base64UrlToBytes(ivB64)
  const ciphertext = base64UrlToBytes(ciphertextB64)
  const tag = base64UrlToBytes(tagB64)

  const kek = await getKek(moduleId, ["unwrapKey"])

  // A256CBC-HS512's content encryption key is 64 bytes: a 32-byte HMAC key
  // followed by a 32-byte AES key. Unwrap it as one opaque blob, then split it.
  const cekKey = await crypto.subtle.unwrapKey(
    "raw",
    encryptedKey,
    kek,
    {name:"AES-KW"},
    {name:"HMAC", hash:"SHA-512", length:512},
    true,
    ["sign"]
  )
  const rawCek = new Uint8Array(await crypto.subtle.exportKey("raw", cekKey))
  const macKeyBytes = rawCek.slice(0, 32)
  const encKeyBytes = rawCek.slice(32, 64)

  const macKey = await crypto.subtle.importKey("raw", macKeyBytes, {name:"HMAC", hash:"SHA-512"}, false, ["sign"])
  const aad = new TextEncoder().encode(protectedB64)
  const al = bigEndianBitLength(aad.length)
  const macInput = concatBytes(aad, iv, ciphertext, al)
  const computedMac = new Uint8Array(await crypto.subtle.sign("HMAC", macKey, macInput))
  const computedTag = computedMac.slice(0, 32)

  if(computedTag.length !== tag.length || !computedTag.every((b,i) => b === tag[i])){
    throw new Error("Authentication tag mismatch - assessment content may be corrupt or the key is wrong")
  }

  const encKey = await crypto.subtle.importKey("raw", encKeyBytes, {name:"AES-CBC"}, false, ["decrypt"])
  const plaintext = await crypto.subtle.decrypt({name:"AES-CBC", iv}, encKey, ciphertext)
  return JSON.parse(new TextDecoder().decode(plaintext))
}

// Simplified encrypted format for task keys: wrappedKey.iv.ciphertext.tag (no header
// segment). Unlike the top-level post, this never needs to round-trip through Python
// or be read by anything else - it exists only so a task's answer key doesn't sit as
// plaintext in globals.assessment.data, so there's no public algorithm header to carry.
async function encryptTaskSecret(data, moduleId){
  const cekBytes = crypto.getRandomValues(new Uint8Array(64))
  const macKeyBytes = cekBytes.slice(0, 32)
  const encKeyBytes = cekBytes.slice(32, 64)
  const iv = crypto.getRandomValues(new Uint8Array(16))

  const encKey = await crypto.subtle.importKey("raw", encKeyBytes, {name:"AES-CBC"}, false, ["encrypt"])
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt({name:"AES-CBC", iv}, encKey, new TextEncoder().encode(JSON.stringify(data))))

  const macKey = await crypto.subtle.importKey("raw", macKeyBytes, {name:"HMAC", hash:"SHA-512"}, false, ["sign"])
  const tag = new Uint8Array(await crypto.subtle.sign("HMAC", macKey, concatBytes(iv, ciphertext))).slice(0, 32)

  const kek = await getKek(moduleId, ["wrapKey"])
  const cekKey = await crypto.subtle.importKey("raw", cekBytes, {name:"HMAC", hash:"SHA-512", length:512}, true, ["sign"])
  const wrappedKey = new Uint8Array(await crypto.subtle.wrapKey("raw", cekKey, kek, {name:"AES-KW"}))

  return [base64UrlEncode(wrappedKey), base64UrlEncode(iv), base64UrlEncode(ciphertext), base64UrlEncode(tag)].join(".")
}

async function decryptTaskSecret(compact, moduleId){
  const [wrappedKeyB64, ivB64, ciphertextB64, tagB64] = compact.split(".")

  const encryptedKey = base64UrlToBytes(wrappedKeyB64)
  const iv = base64UrlToBytes(ivB64)
  const ciphertext = base64UrlToBytes(ciphertextB64)
  const tag = base64UrlToBytes(tagB64)

  const kek = await getKek(moduleId, ["unwrapKey"])
  const cekKey = await crypto.subtle.unwrapKey(
    "raw",
    encryptedKey,
    kek,
    {name:"AES-KW"},
    {name:"HMAC", hash:"SHA-512", length:512},
    true,
    ["sign"]
  )
  const rawCek = new Uint8Array(await crypto.subtle.exportKey("raw", cekKey))
  const macKeyBytes = rawCek.slice(0, 32)
  const encKeyBytes = rawCek.slice(32, 64)

  const macKey = await crypto.subtle.importKey("raw", macKeyBytes, {name:"HMAC", hash:"SHA-512"}, false, ["sign"])
  const computedMac = new Uint8Array(await crypto.subtle.sign("HMAC", macKey, concatBytes(iv, ciphertext)))
  const computedTag = computedMac.slice(0, 32)

  if(computedTag.length !== tag.length || !computedTag.every((b,i) => b === tag[i])){
    throw new Error("Authentication tag mismatch - task key may be corrupt or the key is wrong")
  }

  const encKey = await crypto.subtle.importKey("raw", encKeyBytes, {name:"AES-CBC"}, false, ["decrypt"])
  const plaintext = await crypto.subtle.decrypt({name:"AES-CBC", iv}, encKey, ciphertext)
  return JSON.parse(new TextDecoder().decode(plaintext))
}

function base64UrlToBytes(b64url){
  const b64 = b64url.replaceAll("-","+").replaceAll("_","/")
  const bin = atob(b64)
  const bytes = new Uint8Array(bin.length)
  for(let i=0; i<bin.length; i++){
    bytes[i] = bin.charCodeAt(i)
  }
  return bytes
}

function base64UrlEncode(bytes){
  let bin = ""
  for(const b of bytes){
    bin += String.fromCharCode(b)
  }
  return btoa(bin).replaceAll("+","-").replaceAll("/","_").replace(/=+$/,"")
}

function concatBytes(...arrays){
  const total = arrays.reduce((n, a) => n + a.length, 0)
  const out = new Uint8Array(total)
  let offset = 0
  for(const a of arrays){
    out.set(a, offset)
    offset += a.length
  }
  return out
}

function bigEndianBitLength(byteLength){
  const bits = BigInt(byteLength) * 8n
  const out = new Uint8Array(8)
  let v = bits
  for(let i=7; i>=0; i--){
    out[i] = Number(v & 0xffn)
    v >>= 8n
  }
  return out
}

// ---- BLAKE2b (RFC 7693), unkeyed, 32-byte digest - matches Python's
// hashlib.blake2b(id, digest_size=32) used by generate_module_jwk() in tools/crypt.py.
// Uses BigInt for the 64-bit words; assessment ids are short so this stays cheap.

const BLAKE2B_MASK64 = (1n << 64n) - 1n

const BLAKE2B_IV = [
  0x6a09e667f3bcc908n, 0xbb67ae8584caa73bn, 0x3c6ef372fe94f82bn, 0xa54ff53a5f1d36f1n,
  0x510e527fade682d1n, 0x9b05688c2b3e6c1fn, 0x1f83d9abfb41bd6bn, 0x5be0cd19137e2179n,
]

const BLAKE2B_SIGMA = [
  [0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15],
  [14,10,4,8,9,15,13,6,1,12,0,2,11,7,5,3],
  [11,8,12,0,5,2,15,13,10,14,3,6,7,1,9,4],
  [7,9,3,1,13,12,11,14,2,6,5,10,4,0,15,8],
  [9,0,5,7,2,4,10,15,14,1,11,12,6,8,3,13],
  [2,12,6,10,0,11,8,3,4,13,7,5,15,14,1,9],
  [12,5,1,15,14,13,4,10,0,7,6,3,9,2,8,11],
  [13,11,7,14,12,1,3,9,5,0,15,4,8,6,2,10],
  [6,15,14,9,11,3,0,8,12,2,13,7,1,4,10,5],
  [10,2,8,4,7,6,1,5,15,11,9,14,3,12,13,0],
  [0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15],
  [14,10,4,8,9,15,13,6,1,12,0,2,11,7,5,3],
]

function blake2bRotr64(x, n){
  return ((x >> BigInt(n)) | (x << BigInt(64 - n))) & BLAKE2B_MASK64
}

function blake2bReadWordsLE(block){
  const words = new Array(16)
  for(let i=0; i<16; i++){
    let w = 0n
    for(let j=7; j>=0; j--){
      w = (w << 8n) | BigInt(block[i*8 + j])
    }
    words[i] = w
  }
  return words
}

function blake2bCompress(h, block, t, isLast){
  const m = blake2bReadWordsLE(block)
  const v = new Array(16)
  for(let i=0; i<8; i++) v[i] = h[i]
  for(let i=0; i<8; i++) v[8+i] = BLAKE2B_IV[i]

  v[12] ^= t & BLAKE2B_MASK64
  v[13] ^= (t >> 64n) & BLAKE2B_MASK64 // always 0 for our short inputs
  if(isLast) v[14] = (~v[14]) & BLAKE2B_MASK64

  function G(a,b,c,d,x,y){
    v[a] = (v[a] + v[b] + x) & BLAKE2B_MASK64
    v[d] = blake2bRotr64(v[d] ^ v[a], 32)
    v[c] = (v[c] + v[d]) & BLAKE2B_MASK64
    v[b] = blake2bRotr64(v[b] ^ v[c], 24)
    v[a] = (v[a] + v[b] + y) & BLAKE2B_MASK64
    v[d] = blake2bRotr64(v[d] ^ v[a], 16)
    v[c] = (v[c] + v[d]) & BLAKE2B_MASK64
    v[b] = blake2bRotr64(v[b] ^ v[c], 63)
  }

  for(let round=0; round<12; round++){
    const s = BLAKE2B_SIGMA[round]
    G(0,4,8,12, m[s[0]], m[s[1]])
    G(1,5,9,13, m[s[2]], m[s[3]])
    G(2,6,10,14, m[s[4]], m[s[5]])
    G(3,7,11,15, m[s[6]], m[s[7]])
    G(0,5,10,15, m[s[8]], m[s[9]])
    G(1,6,11,12, m[s[10]], m[s[11]])
    G(2,7,8,13, m[s[12]], m[s[13]])
    G(3,4,9,14, m[s[14]], m[s[15]])
  }

  for(let i=0; i<8; i++){
    h[i] = (h[i] ^ v[i] ^ v[8+i]) & BLAKE2B_MASK64
  }
}

function blake2b(data, outlenBytes=32){
  const h = BLAKE2B_IV.slice()
  h[0] = (h[0] ^ 0x01010000n ^ BigInt(outlenBytes)) & BLAKE2B_MASK64

  const blockSize = 128
  let offset = 0
  let remaining = data.length

  if(remaining === 0){
    blake2bCompress(h, new Uint8Array(blockSize), 0n, true)
  }else{
    while(remaining > blockSize){
      const block = data.subarray(offset, offset + blockSize)
      offset += blockSize
      remaining -= blockSize
      blake2bCompress(h, block, BigInt(offset), false)
    }
    const lastBlock = new Uint8Array(blockSize)
    lastBlock.set(data.subarray(offset, offset + remaining))
    offset += remaining
    blake2bCompress(h, lastBlock, BigInt(offset), true)
  }

  const out = new Uint8Array(outlenBytes)
  let pos = 0
  for(let i=0; i<Math.ceil(outlenBytes/8) && pos<outlenBytes; i++){
    let w = h[i]
    for(let j=0; j<8 && pos<outlenBytes; j++){
      out[pos++] = Number(w & 0xffn)
      w >>= 8n
    }
  }
  return out
}

function loadCss(cssString){
  const style = document.createElement('style');
  style.textContent = cssString; 
  document.head.appendChild(style);
}


initializeAssignments()                                             