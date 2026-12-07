// ##############################################################################
// ##### Andy Labs                                                           #####
// ##### Chapter pages (`_$_import: andy`): load the published circuit-lab    #####
// ##### library from Andy's Worker so inline `pre.circuit-lab` blocks mount.#####
// ##### Assignment pages: same library, plus the assessment.js contract     #####
// ##### (getDocument / putDocument / gradeDocument + toolbar) mounted into  #####
// ##### div.post-body. Assessment document fields:                          #####
// #####   assessmentType: "andy"                                            #####
// #####   lab?: string        — inline circuit-lab YAML                     #####
// #####   schema?: string     — catalog id (fetches /labs/{id}.yaml)        #####
// #####   text?: string       — prompt above the lab                        #####
// #####   tasks[]             — one task supplies points (and optional text)#####
// ##############################################################################

const ANDY_ORIGIN = "https://andy.cotc.workers.dev"
const ANDY_LIB_URL = ANDY_ORIGIN + "/andy.js"
const ANDY_SUBMIT_HEADERS = {Accept: "application/json", "Content-Type": "application/json"}
const ANDY_ASSESSMENT_CSS = `
  div.andy-assessment-lab {
    margin: 1rem 0 1.5rem;
    min-height: 560px;
  }
  div.andy-assessment-lab .circuit-lab {
    display: block;
    width: 100%;
    height: 560px;
  }
  p.andy-assessment-status.is-error,
  p.andy-submit-status.is-error {
    color: #b71c1c;
  }
  div.andy-assessment-feedback {
    margin: 1.5rem 0 1rem;
    padding: 0.65rem 0.75rem;
    border-radius: 4px;
    border: 1px solid transparent;
    font-size: 0.95rem;
  }
  div.andy-assessment-feedback.is-pass {
    border-color: #a5d6a7;
    background: #e8f5e9;
    color: #1b5e20;
  }
  div.andy-assessment-feedback.is-fail {
    border-color: #ef9a9a;
    background: #ffebee;
    color: #b71c1c;
  }
  div.andy-assessment-feedback ul {
    margin: 0.5rem 0 0;
    padding-left: 1.25rem;
  }
  p.andy-assessment-feedback-header {
    margin: 0;
    font-weight: 600;
  }
`

/** @type {HTMLElement | null} */
let andyLabHost = null

/**
 * True when assessment.js loaded this module onto a graded Andy assignment.
 */
function isAndyAssessmentPage(){
  const data = window.globals && window.globals.assessment && window.globals.assessment.data
  return !!data && typeof data === "object"
}

/**
 * Injects assignment-only CSS. Uses assessment.js's loadCss when present.
 */
function applyAndyAssessmentCss(){
  if(typeof loadCss === "function"){
    loadCss(ANDY_ASSESSMENT_CSS)
    return
  }
  if(!document.head){ return }
  const style = document.createElement("style")
  style.setAttribute("data-andy-assessment", "1")
  style.textContent = ANDY_ASSESSMENT_CSS
  document.head.appendChild(style)
}

/**
 * Boots a graded assignment, or mounts inline chapter labs.
 */
function andyassessmentTypeInit(){
  if(isAndyAssessmentPage()){
    applyAndyAssessmentCss()
    void bootAndyAssessment()
    return
  }
  void bootInlineCircuitLabs()
}

/**
 * Loads the published circuit-lab client so chapter `pre.circuit-lab` blocks
 * (and leftover `div.circuit-lab` markup) mount. Does not touch post-body.
 */
async function bootInlineCircuitLabs(){
  if(typeof document === "undefined" || typeof document.querySelector !== "function"){
    return
  }
  if(!document.querySelector("pre.circuit-lab, div.circuit-lab")){
    return
  }
  try{
    await loadAndyLibrary()
    const labApi = window.AndyCircuitLab
    if(labApi && typeof labApi.scanAndMountLabs === "function"){
      labApi.scanAndMountLabs()
    }
  }catch(error){
    console.error("andy.js - could not load inline circuit lab:", error)
  }
}

/**
 * Renders the prompt, loads the published library, mounts the lab, then restores work.
 */
async function bootAndyAssessment(){
  const bodyTag = document.querySelector("div.post-body")
  if(!bodyTag){
    console.error("andyassessmentTypeInit - no div.post-body")
    return
  }

  const runtime = window.globals
  const data = runtime && runtime.assessment && runtime.assessment.data
  if(!data){
    console.error("andyassessmentTypeInit - globals.assessment.data is missing")
    bodyTag.replaceChildren()
    const missing = document.createElement("p")
    missing.className = "andy-assessment-status is-error"
    missing.textContent = "Could not load the circuit lab: assessment data is missing."
    bodyTag.appendChild(missing)
    return
  }

  const vanApi = window.van
  if(!vanApi || !vanApi.tags){
    bodyTag.replaceChildren()
    const missing = document.createElement("p")
    missing.className = "andy-assessment-status is-error"
    missing.textContent = "Could not load the circuit lab: van.js is not available."
    bodyTag.appendChild(missing)
    return
  }

  const {div, h2, p} = vanApi.tags
  const title = (runtime.assessment && runtime.assessment.name) || data.title || "Circuit lab"
  bodyTag.replaceChildren()
  bodyTag.appendChild(h2({style: "margin-top:0"}, title))
  if(typeof data.text === "string" && data.text.trim()){
    bodyTag.appendChild(p({class: "andy-assessment-prompt"}, data.text))
  }
  for(const task of Array.isArray(data.tasks) ? data.tasks : []){
    if(task && typeof task.text === "string" && task.text.trim()){
      bodyTag.appendChild(p({class: "andy-assessment-task"}, task.text))
    }
  }

  const status = p({class: "andy-assessment-status"}, "Loading circuit lab…")
  bodyTag.appendChild(status)

  try{
    const yaml = await resolveAndyLabYaml(data)
    await loadAndyLibrary()
    const labApi = window.AndyCircuitLab
    if(!labApi || typeof labApi.mountCircuitLab !== "function"){
      throw new Error("AndyCircuitLab.mountCircuitLab is not available after loading " + ANDY_LIB_URL)
    }

    status.remove()
    const mountPoint = div({class: "andy-assessment-lab"})
    bodyTag.appendChild(mountPoint)

    const pre = document.createElement("pre")
    pre.className = "circuit-lab"
    pre.setAttribute("data-mode", "lab")
    pre.setAttribute("height", "560")
    const code = document.createElement("code")
    code.textContent = yaml
    pre.appendChild(code)
    mountPoint.appendChild(pre)

    const viewOnly = typeof assessmentViewOnly === "function" && assessmentViewOnly()
    andyLabHost = labApi.mountCircuitLab(pre, {
      initialMode: "lab",
      viewOnly: viewOnly,
    })
    if(!andyLabHost || !andyLabHost.andy){
      throw new Error("Mounted lab is missing host.andy (publish a newer Andy library).")
    }
    if(viewOnly){
      andyLabHost.andy.setViewOnly(true)
    }

    addAssessmentToolbar()
    await restoreAndySubmission()
    markAndyWorkSavedOnceLoaded()
  }catch(error){
    const message = error && error.message ? error.message : String(error)
    console.error("andyassessmentTypeInit - failed:", error)
    status.textContent = "Could not load the circuit lab: " + message
    status.classList.add("is-error")
  }
}

/**
 * Snapshots the restored lab as saved, so leaving the page only warns about
 * wiring changed after this. Andy has no drafts: that wiring is lost unless
 * it is submitted. Signed-out readers have no server copy to warn about.
 */
function markAndyWorkSavedOnceLoaded(){
  if(typeof assessmentViewOnly === "function" && assessmentViewOnly()){ return }
  const runtime = window.globals
  if(!runtime || !runtime.user || !runtime.user.id){ return }
  markAssessmentWorkSaved()
}

/**
 * Resolves lab YAML from the assessment document or the published catalog.
 * @param {{ lab?: string, schema?: string }} data - Assessment payload.
 */
async function resolveAndyLabYaml(data){
  if(typeof data.lab === "string" && data.lab.trim()){
    return data.lab
  }
  const labId = typeof data.schema === "string" ? data.schema.trim() : ""
  if(!labId){
    throw new Error('Andy assessments need a "lab" YAML string or a "schema" lab id (e.g. "single-pole-lamp").')
  }
  if(!/^[a-z0-9][a-z0-9-]*$/i.test(labId)){
    throw new Error('Invalid Andy lab id in schema: "' + labId + '"')
  }
  const response = await fetch(ANDY_ORIGIN + "/labs/" + encodeURIComponent(labId) + ".yaml", {
    headers: {Accept: "text/yaml, text/plain, */*"},
  })
  if(!response.ok){
    throw new Error("Could not fetch lab YAML for \"" + labId + "\" (" + response.status + ").")
  }
  const yaml = await response.text()
  if(!yaml.trim()){
    throw new Error("Lab YAML for \"" + labId + "\" was empty.")
  }
  return yaml
}

/**
 * Loads the published Andy IIFE once. Resolves when window.AndyCircuitLab exists.
 */
function loadAndyLibrary(){
  if(window.AndyCircuitLab && typeof window.AndyCircuitLab.mountCircuitLab === "function"){
    return Promise.resolve()
  }
  return new Promise((resolve, reject) => {
    const existing = document.querySelector('script[data-andy-lib="1"]')
    if(existing){
      const started = Date.now()
      ;(function wait(){
        if(window.AndyCircuitLab && typeof window.AndyCircuitLab.mountCircuitLab === "function"){
          resolve()
          return
        }
        if(Date.now() - started > 20000){
          reject(new Error("Timed out waiting for AndyCircuitLab"))
          return
        }
        setTimeout(wait, 50)
      })()
      return
    }
    const script = document.createElement("script")
    script.src = ANDY_LIB_URL
    script.async = true
    script.dataset.andyLib = "1"
    script.onload = () => {
      if(window.AndyCircuitLab && typeof window.AndyCircuitLab.mountCircuitLab === "function"){
        resolve()
      }else{
        reject(new Error("Andy script loaded but AndyCircuitLab was not defined"))
      }
    }
    script.onerror = () => reject(new Error("Failed to load " + ANDY_LIB_URL))
    document.head.appendChild(script)
  })
}

/**
 * Current student work for Upload / Download / draft tooling.
 */
function getDocument(){
  const wires = andyLabHost && andyLabHost.andy && typeof andyLabHost.andy.getWires === "function"
    ? andyLabHost.andy.getWires()
    : []
  return {wires: Array.isArray(wires) ? wires : []}
}

/**
 * Restores student work from an uploaded file or a saved submission state.
 * @param {{ wires?: unknown } | null | undefined} document_ - Answers object.
 */
function putDocument(document_){
  if(!andyLabHost || !andyLabHost.andy || typeof andyLabHost.andy.setWires !== "function"){
    console.warn("putDocument - Andy lab is not ready")
    return
  }
  const wires = document_ && Array.isArray(document_.wires) ? document_.wires : []
  andyLabHost.andy.setWires(wires)
}

/**
 * Runs Check, shows score feedback, and POSTs the attempt to Pro.
 */
async function gradeDocument(){
  if(!andyLabHost || !andyLabHost.andy || typeof andyLabHost.andy.check !== "function"){
    alert("The circuit lab hasn't finished loading yet. Please wait a moment and try Submit again.")
    return
  }
  if(typeof assessmentViewOnly === "function" && assessmentViewOnly()){
    throw new Error("Assessment is view only")
  }

  const result = andyLabHost.andy.check()
  if(!result){
    alert("Open Lab mode and try Submit again.")
    return
  }

  const assessmentData = window.globals && window.globals.assessment && window.globals.assessment.data
  const task = (assessmentData && assessmentData.tasks && assessmentData.tasks[0]) || {points: 1, text: ""}
  const points = typeof task.points === "number" ? task.points : 1
  const pointsEarned = result.pass ? points : 0
  const failures = Array.isArray(result.failures) ? result.failures.slice() : []
  const wires = getDocument().wires

  renderAndyFeedback(result.pass, pointsEarned, points, failures)
  const submitted = await submitAndyGradeReport({
    pass: !!result.pass,
    points,
    pointsEarned,
    failures,
    wires,
    prompt: typeof task.text === "string" ? task.text : "",
  })
  if(submitted){
    markAssessmentWorkSaved({wires})
  }
}

/**
 * Builds the state blob Pro stores with a completed Andy attempt.
 * @param {{ pass: boolean, points: number, pointsEarned: number, failures: string[], wires: object[], prompt: string }} report
 */
function andySubmissionState(report){
  return {
    type: "andy",
    correct: report.pointsEarned,
    total: report.points,
    pass: report.pass,
    failures: report.failures,
    wires: report.wires,
    answers: [{
      index: 0,
      prompt: report.prompt,
      points: report.points,
      pointsEarned: report.pointsEarned,
      credit: report.pass ? "full-credit" : "no-credit",
      label: report.pass ? "Pass" : "Needs work",
      failures: report.failures,
    }],
  }
}

/**
 * Learner-facing message for a failed Pro submit, matching sql.js wording.
 * @param {number} status - HTTP status.
 * @param {string} errorCode - Pro error code.
 */
function messageForAndySubmitError(status, errorCode){
  if(status === 401 || errorCode === "unauthenticated"){ return "Sign in to submit your work." }
  switch(errorCode){
    case "missing_organization": return "Select a course before submitting your work."
    case "not_enrolled": return "You are not enrolled in this course."
    case "course_archived": return "This course is archived; submissions are closed."
    case "attempt_limit_reached": return "You have used all attempts for this assessment."
    default: return `Could not submit assessment (${errorCode}).`
  }
}

/**
 * Posts the graded Andy attempt to Pro and updates the on-page submit status.
 * Resolves true once Pro has stored the attempt.
 * @param {{ pass: boolean, points: number, pointsEarned: number, failures: string[], wires: object[], prompt: string }} report
 */
async function submitAndyGradeReport(report){
  const runtime = window.globals
  const assessmentId = runtime && runtime.assessment && runtime.assessment.id
  if(!assessmentId){ return false }

  const score = report.points ? report.pointsEarned / report.points : (report.pass ? 1 : 0)
  const state = andySubmissionState(report)
  const appUrl = (runtime && runtime.appUrl) || location.origin

  try{
    const response = await courseFetch(appUrl + "/api/submissions/complete", {
      method: "POST",
      headers: ANDY_SUBMIT_HEADERS,
      body: JSON.stringify({assessmentId, score, state}),
    })
    const payload = await response.json().catch(() => null)
    if(!response.ok){
      const errorCode = payload && typeof payload === "object" && "error" in payload ? String(payload.error) : `HTTP ${response.status}`
      renderAndySubmitStatus(messageForAndySubmitError(response.status, errorCode), true)
      return false
    }
    renderAndySubmitStatus("Your work has been submitted.", false)
    return true
  }catch(e){
    const message = (e && e.message) ? e.message : String(e)
    renderAndySubmitStatus(`Could not reach Pro (${message}).`, true)
    return false
  }
}

/**
 * Shows pass/fail feedback above the assessment toolbar.
 * @param {boolean} pass - Whether Check passed.
 * @param {number} pointsEarned - Points awarded.
 * @param {number} points - Points possible.
 * @param {string[]} failures - Check failure messages.
 */
function renderAndyFeedback(pass, pointsEarned, points, failures){
  const {div, p, ul, li} = van.tags
  const bodyTag = document.querySelector("div.post-body")
  if(!bodyTag){ return }

  const existing = bodyTag.querySelector("div.andy-assessment-feedback")
  if(existing){ existing.remove() }

  const className = pass ? "andy-assessment-feedback is-pass" : "andy-assessment-feedback is-fail"
  const header = pass
    ? `Pass — earned ${pointsEarned} of ${points} points`
    : `Needs work — earned ${pointsEarned} of ${points} points`
  const children = [p({class: "andy-assessment-feedback-header"}, header)]
  if(!pass && failures.length){
    children.push(ul(...failures.map((msg) => li(msg))))
  }
  const pane = div({class: className}, ...children)
  const toolbar = bodyTag.querySelector("div.assessment-toolbar")
  if(toolbar){ toolbar.insertAdjacentElement("beforebegin", pane) }
  else{ bodyTag.appendChild(pane) }
  // Screen readers don't notice the new pane by itself (announce() is in system.js).
  if(typeof announce === "function"){
    announce(pass ? header : `${header}. ${failures.length} item${failures.length === 1 ? "" : "s"} to fix, listed above the toolbar.`)
  }
}

/**
 * Shows a submit status line under the feedback pane.
 * @param {string} message - Status text.
 * @param {boolean} isError - True for error styling.
 */
function renderAndySubmitStatus(message, isError){
  const {p} = van.tags
  const bodyTag = document.querySelector("div.post-body")
  if(!bodyTag){ return }
  const existing = bodyTag.querySelector("p.andy-submit-status")
  if(existing){ existing.remove() }
  const status = p({class: isError ? "andy-submit-status is-error" : "andy-submit-status"}, message)
  if(typeof announce === "function"){ announce(message, isError ? "assertive" : "polite") }
  const feedback = bodyTag.querySelector("div.andy-assessment-feedback")
  if(feedback){ feedback.insertAdjacentElement("afterend", status) }
  else{
    const toolbar = bodyTag.querySelector("div.assessment-toolbar")
    if(toolbar){ toolbar.insertAdjacentElement("beforebegin", status) }
    else{ bodyTag.appendChild(status) }
  }
}

/**
 * Restores a draft or completed attempt (or an instructor review payload).
 */
async function restoreAndySubmission(){
  if(!(await waitForGlobals())){
    console.warn("restoreAndySubmission - globals never became available")
    return
  }

  const embedded = typeof assessmentReviewPayload === "function" ? assessmentReviewPayload() : null
  let current = embedded
  if(!current){
    const runtime = window.globals
    if(!runtime){ return }
    if(runtime.userReady){ await runtime.userReady }
    if(!runtime.user || !runtime.user.id){ return }
    try{
      const appUrl = runtime.appUrl || location.origin
      const response = await courseFetch(
        appUrl + "/api/submissions/current?assessmentId=" + encodeURIComponent(runtime.assessment.id),
        {headers: {Accept: "application/json"}},
      )
      if(!response.ok){ return }
      current = await response.json()
    }catch(error){
      console.warn("restoreAndySubmission - could not load current submission:", error)
      return
    }
  }

  if(!current || current.kind === "none"){ return }

  if(current.kind === "draft"){
    const state = current.draft && current.draft.state
    if(state && Array.isArray(state.wires)){
      putDocument({wires: state.wires})
    }
    return
  }

  const submission = current.submission
  const state = submission && submission.state
  if(state && Array.isArray(state.wires)){
    putDocument({wires: state.wires})
  }
  if(state && typeof state.pass === "boolean"){
    const points = typeof state.total === "number" ? state.total : 1
    const pointsEarned = typeof state.correct === "number" ? state.correct : (state.pass ? points : 0)
    const failures = Array.isArray(state.failures) ? state.failures : []
    renderAndyFeedback(!!state.pass, pointsEarned, points, failures)
  }
  if(typeof assessmentViewOnly === "function" && assessmentViewOnly() && andyLabHost && andyLabHost.andy){
    andyLabHost.andy.setViewOnly(true)
  }
}

andyassessmentTypeInit()
