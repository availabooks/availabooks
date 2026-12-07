        const codeEditors = {}
        const environments = {
            "javascript": {
                language: {
                    label: "JavaScript",
                    syntax: "javascript",
                }
            },
            "browser": {
                language: {
                    label: "JavaScript",
                    syntax: "javascript",
                }
            },
            "none": {
                language: {
                    label: "JavaScript",
                    syntax: "javascript",
                }
            },
            "html": {
                language: {
                    label: "HTML",
                    syntax: "html",
                }
            },
            "appsscript": {
                message:"To run this code, copy and paste it into the Google Apps Script editor: https://script.google.com/",
                language: {
                    label: "Google Apps Script",
                    syntax: "javascript",
                }
            },
            "appsscriptsheets": {
                message:"To run this code, copy and paste it into the Google Apps Script editor that is built into Google Sheets: Extensions > Apps Script",
                language: {
                    label: "Google Apps Script",
                    syntax: "javascript",
                }
            },
            "nodejs": {
                message:"To run this code, copy and paste it into your node js console on your computer",
                language: {
                    label: "Node.js",
                    syntax: "javascript",
                }
            },
            "jade": {
                message:"To run this code, copy and paste it into the editor of the JADE add-in for Excel",
                language: {
                    label: "JADE",
                    syntax: "javascript",
                }
            },
            "officescriptexcel": {
                message:"To run this code, copy and paste it into the Automate system of Excel",
                language: {
                    label: "Office Script (Excel)",
                    syntax: "javascript",
                }
            },
            "officescriptword": {
                message:"To run this code, copy and paste it into the Automate system of Word",
                language: {
                    label: "Office Script (Word)",
                    syntax: "javascript",
                }
            },
        }

        // Pinned to the same Monaco build the SQL query boxes (websql.js, loaded
        // from pglite.blogspot.com) use: a page with both shares one AMD loader,
        // and a different version here breaks every editor on that page.
        const MONACO_BASE = "https://cdn.jsdelivr.net/npm/monaco-editor@0.52.2/min/"

        function initMonaco() {
            if (typeof require !== "function") {
                setTimeout(initMonaco, 100)
                return
            }
            require.config({ paths: { 'vs': MONACO_BASE + 'vs' } });
            window.MonacoEnvironment = { getWorkerUrl: () => proxy() };

            function proxy() {
                return URL.createObjectURL(new Blob([`
                    self.MonacoEnvironment = {
                        baseUrl: '${MONACO_BASE}'
                    };
                    importScripts('${MONACO_BASE}vs/base/worker/workerMain.js');
                `], { type: 'text/javascript' }));
            }

            require(["vs/editor/editor.main"], function () {



                // process original code blocks
                let pres = document.querySelectorAll("pre.code")
                for (let x = 0; x < pres.length; x++) {
                    const pre = pres[x]
                    const environment = pre.getAttribute("data-environment") || "browser"
                    //console.log("Environment:", environment)
                    if (environment === "message") continue

                    hideOriginalCode(pre, x)
                    insertMonaco(pre, x, environment)

                }

                // process triple backtick code blocks
                pres = document.querySelectorAll("pre")
                for (let x = 0; x < pres.length; x++) {
                    // learner profiles (pre.learner-profile-text) are prose, not code
                    if (pres[x].classList.length===1 && pres[x].classList[0].includes("-") && !pres[x].classList.contains("learner-profile-text")) {
                        // this is a code block to replace with monaco
                        const pre = pres[x]
                        hideOriginalCode(pre, x)
                        insertMonaco(pre, x)
                    }

                }


            });

            function hideOriginalCode(elemToHide, sequence){
                // hides the code block that holds the code before monaco is initialized, and gives it an id so that we can reference it later to reset the code
                elemToHide.id = "original-code" + sequence
                elemToHide.style.display = "none"
                let code = elemToHide.innerText.trim()

                // in some cases, pandoc adds extra new line at the end of each line, so we trim the code to remove those
                const codeArray= code.split("\n\n")
                let hasLinesWithLineFeed = false
                for(let i=0; i<codeArray.length; i++){
                    if(codeArray[i].includes("\n")){
                        hasLinesWithLineFeed=true
                        break
                    }
                }
                if(!hasLinesWithLineFeed){
                    elemToHide.innerHTML = code.split("\n\n").join("\n")
                }


            }

            function insertMonaco(pre, x, forcedEnvironment){

                const classData = pre.classList[0].split("-")
                const environment = forcedEnvironment || classData[0]
                const example = classData[1]==="example"

                const container = document.createElement("div")
                container.className = "monaco"
                container.id = "code" + x
                container.dataset.environment = environment

                let code = pre.innerText.trim()

                const editorHolder = document.createElement("div")
                editorHolder.className = "editor-holder"

                const editorDiv = document.createElement("div")
                editorDiv.className = "editor"
                editorHolder.appendChild(editorDiv)

                const monacoBar = document.createElement("div")
                monacoBar.className = "monaco-bar"

                const label = document.createElement("span")
                label.className = "monaco-bar-label"
                label.textContent = environments[environment].language.label
                monacoBar.appendChild(label)

                // WCAG 2.1.2: Tab indents inside the editor, so say how to make
                // Tab leave it. Shown while the editor has keyboard focus.
                const keyHint = document.createElement("span")
                keyHint.className = "monaco-keyhint"
                keyHint.textContent = tabFocusShortcut() + " to make Tab leave the editor"
                monacoBar.appendChild(keyHint)

                const wrapBtn = addTool("wrap_text", toggleWrap, "Line wrap")
                wrapBtn.setAttribute("aria-pressed", "true")
                const fitBtn  = addTool("fit_screen", fitCode, "Fit to content")
                const copyBtn = addTool("content_copy", copyCode, "Copy code")
                const resetBtn = addTool("refresh", resetCode, "Reset")
                const runBtn = addTool("play_arrow", runCode, "Run")
                runBtn.dataset.action = "run"

                const funcSelect = document.createElement("select")
                funcSelect.className = "monaco-func-select"
                funcSelect.title = "Select function to run"
                funcSelect.setAttribute("aria-label", "Function to run")
                funcSelect.style.cssText = "background:#3c3c3c;color:#d1d5db;border:1px solid rgba(255,255,255,0.12);border-radius:4px;padding:0 4px;height:24px;font-size:11px;cursor:pointer;margin-right:2px;max-width:140px;"
                populateFuncSelect(funcSelect, code)

                monacoBar.appendChild(wrapBtn)
                monacoBar.appendChild(fitBtn)
                monacoBar.appendChild(copyBtn)
                monacoBar.appendChild(resetBtn)
                if (!example) {
                    const isJsRunnable = !environments[environment].message && environments[environment].language.syntax !== "html"
                    if (isJsRunnable) monacoBar.appendChild(funcSelect)
                    monacoBar.appendChild(runBtn)
                }

                const con = document.createElement("div")
                con.className = "console"
                con.style.display = "none"

                con.setAttribute("role", "log")
                con.setAttribute("aria-label", "Output")

                const span = document.createElement("button")
                span.type = "button"
                span.className = "exitButton"
                span.classList.add("material-symbols-outlined")
                span.setAttribute("aria-label", "Clear output")
                span.appendChild(document.createTextNode("close"))
                span.addEventListener("click", clearConsole)
                con.appendChild(span)

                container.replaceChildren(monacoBar)
                container.appendChild(editorHolder)
                container.appendChild(con)
                pre.after(container)

                defineReaderTheme()
                codeEditors["code" + x] = monaco.editor.create(editorDiv, {
                    value: code,
                    language: environments[environment].language.syntax,
                    theme: 'ab-dark',
                    lineHeight: 22,
                    fontSize: 14,
                    folding: false,
                    minimap: { enabled: false },
                    scrollBeyondLastLine: false,
                    padding: { top: 4, bottom: 4 },
                    renderLineHighlight: 'none',
                    overviewRulerLanes: 0,
                    fontFamily: "'Cascadia Code', 'Fira Code', Consolas, 'Courier New', monospace",
                    fontLigatures: false,
                    wordWrap: "on",
                    ariaLabel: `${environments[environment].language.label} code editor. Press ${tabFocusShortcut()} to make the Tab key move focus out of the editor.`,
                    //automaticLayout: true,
                });
                const editor = codeEditors["code" + x]  
                let lines = editor.getModel().getLineCount() + 2
                const contentHeight = lines * 22
                const editorElement = editor.getDomNode()
                editorElement.style.height = `${contentHeight}px`
                editor.layout({ width: editorElement.clientWidth, height: contentHeight })

                editor.onDidContentSizeChange((e) => {
                    const contentHeight = Math.min(1000, e.contentHeight)
                    const margin = tag("code" + x).offsetHeight - parseInt(editorElement.style.height.slice(0, -2)) + 20
                    if(window.innerHeight > contentHeight + margin){
                        editorElement.style.height = `${contentHeight}px`;
                        editor.layout({ height: contentHeight, width: editorElement.clientWidth });
                        const rect = tag("code" + x).getBoundingClientRect();
                        if(editor.hasTextFocus() && rect.bottom > window.innerHeight){
                            tag("code" + x).scrollIntoView({behavior:"smooth", block:"end"})
                        }
                    }
                });

                editor.getModel().onDidChangeContent(() => {
                    populateFuncSelect(funcSelect, editor.getValue())
                })
            }

        }


        function addTool(label, fn, title) {
            const tool = document.createElement("button")
            tool.type = "button"
            tool.className = "monaco-tool material-symbols-outlined"
            tool.title = title || label
            tool.setAttribute("aria-label", title || label)
            tool.appendChild(document.createTextNode(label))
            tool.addEventListener("click", fn)
            return tool
        }

        // vs-dark with comments lightened from #608b4e (4.2:1) to #6a9955 (5.0:1) on the
        // #1e1e1e editor background, for WCAG 1.4.3.
        function defineReaderTheme() {
            if (defineReaderTheme.done) return
            monaco.editor.defineTheme('ab-dark', {
                base: 'vs-dark',
                inherit: true,
                rules: [{ token: 'comment', foreground: '6a9955' }],
                colors: {},
            })
            defineReaderTheme.done = true
        }

        // Monaco's built-in toggle for "Tab moves focus" (editor.action.toggleTabFocusMode).
        function tabFocusShortcut() {
            return /Mac|iPhone|iPad/.test(navigator.platform) ? "Ctrl+Shift+M" : "Ctrl+M"
        }

        function extractFunctions(code) {
            const names = [], seen = new Set()
            const re1 = /\bfunction\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*\(/g
            const re2 = /\b(?:const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*=\s*(?:async\s*)?(?:\(|function\s*\()/g
            let m
            while ((m = re1.exec(code)) !== null) if (!seen.has(m[1])) { seen.add(m[1]); names.push(m[1]) }
            while ((m = re2.exec(code)) !== null) if (!seen.has(m[1])) { seen.add(m[1]); names.push(m[1]) }
            return names
        }

        function populateFuncSelect(select, code) {
            const prev = select.value
            const initialized = select.dataset.initialized === "true"
            select.innerHTML = ""
            const allOpt = document.createElement("option")
            allOpt.value = ""
            allOpt.textContent = "Run as written"
            select.appendChild(allOpt)
            const funcs = extractFunctions(code)
            for (const fn of funcs) {
                const opt = document.createElement("option")
                opt.value = fn
                opt.textContent = fn + "()"
                select.appendChild(opt)
            }
            if (prev && [...select.options].some(o => o.value === prev)) {
                select.value = prev
            } else if (funcs.length > 0 && (prev || !initialized)) {
                select.value = funcs[0]
                select.dataset.initialized = "true"
            }
            select.style.display = funcs.length > 0 ? "" : "none"
        }

        function toggleWrap(evt) {
            let elem = evt.target
            while (!elem.classList.contains("monaco")) elem = elem.parentElement
            const editor = codeEditors[elem.id]
            const current = editor.getOption(monaco.editor.EditorOption.wordWrap)
            const next = current === "off" ? "on" : "off"
            editor.updateOptions({ wordWrap: next })
            evt.target.classList.toggle("active", next === "on")
            evt.target.setAttribute("aria-pressed", String(next === "on"))
        }

        function fitCode(evt) {
            let elem = evt.target
            while (!elem.classList.contains("monaco")) elem = elem.parentElement
            const editor = codeEditors[elem.id]
            const contentHeight = editor.getContentHeight()
            const editorElement = editor.getDomNode()
            editorElement.style.height = `${contentHeight}px`
            editor.layout({ height: contentHeight, width: editorElement.clientWidth })
        }

        function copyCode(evt) {
            let elem = evt.target
            while (!elem.classList.contains("monaco")) elem = elem.parentElement
            navigator.clipboard.writeText(codeEditors[elem.id].getValue())
        }

        function clearConsole(evt) {
            let elem = evt.target
            while (!elem.classList.contains("monaco")) elem = elem.parentElement
            const con = elem.querySelector(".console")
            con.style.display = "none"
            con.querySelectorAll(".console-line").forEach(line => line.remove())
            con.querySelectorAll(".html-preview").forEach(f => f.remove())

        }

        function resetCode(evt) {
            let elem = evt.target
            while (!elem.classList.contains("monaco")) elem = elem.parentElement
            window.newConsole.exampleOutput = elem.querySelector(".console")
            codeEditors[elem.id].setValue(tag("original-" + elem.id).innerText)
            clearConsole(evt)
        }

        function runCode(evt) {
            let elem = evt.target
            while (!elem.classList.contains("monaco")) elem = elem.parentElement
            window.newConsole.exampleOutput = elem.querySelector(".console")
            const envKey = elem.dataset.environment
            if (environments[envKey]?.language?.syntax === "html") {
                const con = elem.querySelector(".console")
                con.style.backgroundColor = "#fff"
              //  con.querySelectorAll(".html-preview").forEach(f => f.remove())
                const iframe = document.createElement("iframe")
                iframe.className = "html-preview"
                iframe.srcdoc = codeEditors[elem.id].getValue()
                let css="width:100%;border:none;min-height:100px;display:block;"
                if(con.querySelectorAll(".html-preview").length > 0){                    
                    css += "border-top:5px solid #ccc;"
                }
                iframe.style.cssText = css
                iframe.onload = () => {
                    iframe.style.height = iframe.contentDocument.body.scrollHeight + "px"
                }
                con.appendChild(iframe)
                con.style.display = "block"
                return
            }
            if(environments[envKey].message){
                    const con = elem.querySelector(".console")
                    const div = document.createElement("div")
                    div.className = "console-line"
                    div.appendChild(document.createTextNode(environments[envKey].message))
                    con.appendChild(div)
                    con.style.display = "block"
                    return
            }
            const code = codeEditors[elem.id].getValue()
            const funcSelect = elem.querySelector(".monaco-func-select")
            const selectedFunc = funcSelect ? funcSelect.value : ""
            const s = document.createElement("script")
            const callLine = selectedFunc ? "\n" + selectedFunc + "()" : ""
            const fullCode = "function deltaGammaBetaZeta(){" + code + callLine + "\n}deltaGammaBetaZeta()"

            s.replaceChildren(fullCode)
            try{
              document.head.appendChild(s)
            }catch(e){
                console.log(e)
            }
        }

        function print(...args) {
            window.newConsole.log.apply(console, [...args]);
        }

        // Formats a console.log argument for the on-page console the way Apps Script's
        // execution log does: strings as-is, arrays and objects with their structure
        // visible, and anything longer than one line split one element per line.
        function formatLogValue(value) {
            return typeof value === "string" ? value : formatNested(value, "", new Set())
        }

        function formatNested(value, indent, seen) {
            if (typeof value === "string") return "'" + value.replace(/'/g, "\\'") + "'"
            if (value === null || typeof value !== "object") return String(value)
            if (value instanceof Date) return isNaN(value) ? "Invalid Date" : value.toISOString()
            if (value instanceof Error) return value.stack || String(value)
            if (seen.has(value)) return "[Circular]"
            seen.add(value)
            const inner = indent + "  "
            const isArray = Array.isArray(value)
            const parts = isArray
                ? value.map(item => formatNested(item, inner, seen))
                : Object.keys(value).map(key => {
                    const label = /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key) ? key : "'" + key + "'"
                    return label + ": " + formatNested(value[key], inner, seen)
                })
            seen.delete(value)
            const [open, close] = isArray ? ["[", "]"] : ["{", "}"]
            if (parts.length === 0) return open + close
            const oneLine = open + " " + parts.join(", ") + " " + close
            if (oneLine.length <= 72 && !oneLine.includes("\n")) return oneLine
            return open + "\n" + parts.map(part => inner + part).join(",\n") + "\n" + indent + close
        }

        function init() {
            if (!(window.require && window.require.config)) {
                const s = document.createElement("script")
                s.src = MONACO_BASE + "vs/loader.js"
                document.head.appendChild(s)
            }

            window.newConsole = {}
            initMonaco()

            window.newConsole.log = console.log;
            console.log = function (...args) {
                window.newConsole.log.apply(console, [...args]);
                try {
                    const div = document.createElement("div")
                    div.className = "console-line"
                    div.appendChild(document.createTextNode(args.map(formatLogValue).join(" ")))
                    window.newConsole.exampleOutput.appendChild(div)
                    window.newConsole.exampleOutput.style.display = "block"
                } catch (e) {}
            };

            window.addEventListener('error', (event) => {
                if (typeof window.newConsole.exampleOutput === "object" && event.lineno>0) {
                    const div = document.createElement("div")
                    div.className = "console-line error"
                    div.appendChild(document.createTextNode(`[line ${event.lineno}] ${event.message}`))
                    window.newConsole.exampleOutput.appendChild(div)
                    window.newConsole.exampleOutput.style.display = "block"
                }
            });
        }

        // ---- availaTutor adapter ----------------------------------------------------
        // Lets a ::: {.tutor} lesson placed after a code block drive its editor: the
        // tutor's cursor points at code, types it, and presses the real Run button.
        // See tutor.js for the adapter contract.

        function registerTutorAdapter(name, adapter) {
            if (window.availaTutor) window.availaTutor.registerAdapter(name, adapter)
            else (window.availaTutorQueue = window.availaTutorQueue || []).push([name, adapter])
        }

        // The editor is created asynchronously (after Monaco loads), and the block's
        // original <pre> only gets its "original-code<N>" id then.
        function waitForTutorEditor(pre) {
            return new Promise((resolve, reject) => {
                const started = Date.now()
                const check = () => {
                    const found = /^original-code(\d+)$/.exec(pre.id)
                    const editor = found && codeEditors["code" + found[1]]
                    const container = found && document.getElementById("code" + found[1])
                    if (editor && container) return resolve({ editor, container })
                    if (Date.now() - started > 60000) return reject(new Error("the code editor never appeared"))
                    setTimeout(check, 100)
                }
                check()
            })
        }

        async function attachMonacoTutor(pre) {
            const { editor, container } = await waitForTutorEditor(pre)
            const model = editor.getModel()
            let userChanged = null
            let tutorEditing = 0

            // Edits the tutor makes must not count as the student's work.
            const quietly = (fn) => {
                tutorEditing += 1
                try { return fn() } finally { tutorEditing -= 1 }
            }
            model.onDidChangeContent(() => {
                if (!tutorEditing && userChanged) userChanged()
            })

            const consoleEl = () => container.querySelector(".console")
            const consoleLines = () => Array.from(container.querySelectorAll(".console-line"))
            const runButton = () => container.querySelector('[data-action="run"]')

            // Edits go through the model, not editor.executeEdits, because executeEdits
            // is refused while the editor is read-only (which it is during playback).
            function insertAt(position, text) {
                const at = model.getOffsetAt(position)
                const range = new monaco.Range(position.lineNumber, position.column, position.lineNumber, position.column)
                quietly(() => model.applyEdits([{ range, text, forceMoveMarkers: true }]))
                return model.getPositionAt(at + text.length)
            }

            function findText(text) {
                const match = model.findMatches(text, false, false, true, null, false)[0]
                return match ? match.range : null
            }

            function resolvePosition(spec) {
                if (!spec || spec === "end" || spec === "newline") return model.getFullModelRange().getEndPosition()
                if (spec === "start") return new monaco.Position(1, 1)
                if (typeof spec === "object" && spec.after) {
                    const range = findText(spec.after)
                    if (range) return range.getEndPosition()
                    console.warn('availaTutor: could not find "' + spec.after + '" in the code; typing at the end.')
                    return model.getFullModelRange().getEndPosition()
                }
                const line = Math.min(Math.max(1, Number(spec.line) || 1), model.getLineCount())
                const column = spec.col ? Number(spec.col) : model.getLineMaxColumn(line)
                return model.validatePosition(new monaco.Position(line, column))
            }

            // A viewport point for the mouse to aim at, scrolling the editor if needed.
            function pointAt(position) {
                editor.revealPositionInCenterIfOutsideViewport(position, monaco.editor.ScrollType.Immediate)
                const visible = editor.getScrolledVisiblePosition(position)
                if (!visible) return null
                const box = editor.getDomNode().getBoundingClientRect()
                return { x: box.left + visible.left + 3, y: box.top + visible.top + visible.height / 2 }
            }

            async function typeText(text, ctx) {
                const eol = model.getEOL()
                const typed = String(text).replace(/\r?\n/g, eol)
                if (ctx.turbo) {
                    editor.setPosition(insertAt(editor.getPosition(), typed))
                    return
                }
                editor.focus()
                // The tutor's own insertion point is tracked by the model, not read from the
                // caret: a student who pauses mid-sentence, clicks elsewhere or edits, and then
                // chooses "keep my changes" still gets the rest of the sentence typed right
                // after what the tutor had already typed.
                const start = editor.getPosition()
                const marker = model.deltaDecorations([], [{
                    range: new monaco.Range(start.lineNumber, start.column, start.lineNumber, start.column),
                    options: { stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges },
                }])
                try {
                    for (const char of typed) {
                        ctx.check()
                        const here = model.getDecorationRange(marker[0]).getStartPosition()
                        const next = insertAt(here, char)
                        editor.setPosition(next)
                        editor.revealPositionInCenterIfOutsideViewport(next, monaco.editor.ScrollType.Immediate)
                        await ctx.sleep(char === "\n" ? 150 : 28 + Math.random() * 22)
                    }
                } finally {
                    model.deltaDecorations(marker, [])
                }
            }

            async function goTo(position, ctx) {
                if (!ctx.turbo) {
                    const point = pointAt(position)
                    if (point) await ctx.moveTo(point)
                }
                editor.setPosition(position)
            }

            const actions = {
                async type(args, ctx) {
                    const options = typeof args === "string" ? { text: args } : args || {}
                    let text = options.text || ""
                    // No "at" (or "newline") means a fresh line at the end, so code doesn't
                    // get glued onto a last line like "// your code here". "end" is literal.
                    const freshLine = !options.at || options.at === "newline"
                    if (freshLine && model.getLineMaxColumn(model.getLineCount()) > 1) text = "\n" + text
                    await goTo(resolvePosition(options.at), ctx)
                    await typeText(text, ctx)
                },

                async point(args, ctx) {
                    const line = Number((args && args.line) || 1)
                    const column = (args && args.col) || model.getLineFirstNonWhitespaceColumn(line) || 1
                    const point = pointAt(model.validatePosition(new monaco.Position(line, column)))
                    if (point) await ctx.moveTo(point)
                },

                async select(args, ctx) {
                    let from, to
                    if (args && args.lines) {
                        const [first, last] = [].concat(args.lines)
                        from = new monaco.Position(first, 1)
                        to = new monaco.Position(last == null ? first : last, model.getLineMaxColumn(last == null ? first : last))
                    } else {
                        from = resolvePosition(args && args.from)
                        to = resolvePosition(args && args.to)
                    }
                    if (!ctx.turbo) {
                        const start = pointAt(from)
                        if (start) await ctx.moveTo(start)
                        const end = pointAt(to)
                        if (end) await ctx.moveTo(end)
                    }
                    editor.setSelection(new monaco.Selection(from.lineNumber, from.column, to.lineNumber, to.column))
                },

                async replace(args, ctx) {
                    const range = findText(args.find)
                    if (!range) {
                        console.warn('availaTutor: could not find "' + args.find + '" to replace.')
                        return
                    }
                    await goTo(range.getStartPosition(), ctx)
                    editor.setSelection(range)
                    await ctx.sleep(450)
                    quietly(() => model.applyEdits([{ range, text: "" }]))
                    editor.setPosition(range.getStartPosition())
                    await typeText(args.text || "", ctx)
                },

                async pickFunction(name, ctx) {
                    const select = container.querySelector(".monaco-func-select")
                    if (!select) return
                    if (!ctx.turbo) {
                        const box = select.getBoundingClientRect()
                        await ctx.moveTo({ x: box.left + box.width / 2, y: box.top + box.height / 2 })
                        await ctx.press()
                    }
                    select.value = String(name)
                    select.dispatchEvent(new Event("change", { bubbles: true }))
                },

                // Presses the real Run button, then waits for the output to show up.
                async run(args, ctx) {
                    const button = runButton()
                    if (!button) {
                        console.warn("availaTutor: this code block has no Run button.")
                        return
                    }
                    const before = consoleLines().length
                    const hadPreview = container.querySelectorAll(".html-preview").length
                    await ctx.click(button)
                    for (let i = 0; i < 20; i += 1) {
                        if (consoleLines().length > before || container.querySelectorAll(".html-preview").length > hadPreview) break
                        await ctx.sleep(100)
                    }
                    if (!ctx.turbo) {
                        const output = consoleEl()
                        if (output && output.style.display !== "none") {
                            const box = output.getBoundingClientRect()
                            await ctx.moveTo({ x: box.left + Math.min(box.width / 2, 120), y: box.top + Math.min(box.height / 2, 30) })
                        }
                    }
                },

                async reset(args, ctx) {
                    const button = container.querySelector('.monaco-tool[title="Reset"]')
                    if (button) await ctx.click(button)
                },
            }

            return {
                root: container,
                actions,

                nominalMs(action, args) {
                    if (action === "type" || action === "replace") {
                        const text = String((args && args.text) || (typeof args === "string" ? args : ""))
                        return 700 + text.length * 40 + (text.split("\n").length - 1) * 110
                    }
                    if (action === "run") return 2200
                    return 1000
                },

                snapshot() {
                    const selection = editor.getSelection()
                    const select = container.querySelector(".monaco-func-select")
                    const output = consoleEl()
                    return {
                        value: model.getValue(),
                        selection: selection && {
                            startLineNumber: selection.selectionStartLineNumber,
                            startColumn: selection.selectionStartColumn,
                            endLineNumber: selection.positionLineNumber,
                            endColumn: selection.positionColumn,
                        },
                        scrollTop: editor.getScrollTop(),
                        func: select ? select.value : "",
                        console: consoleLines().map((line) => ({ className: line.className, text: line.textContent })),
                        consoleShown: Boolean(output) && output.style.display !== "none",
                    }
                },

                restore(state) {
                    quietly(() => {
                        if (model.getValue() !== state.value) model.setValue(state.value)
                    })
                    if (state.selection) {
                        const s = state.selection
                        editor.setSelection(new monaco.Selection(s.startLineNumber, s.startColumn, s.endLineNumber, s.endColumn))
                    }
                    editor.setScrollTop(state.scrollTop)
                    const select = container.querySelector(".monaco-func-select")
                    if (select && state.func) select.value = state.func
                    const output = consoleEl()
                    if (output) {
                        output.querySelectorAll(".console-line, .html-preview").forEach((node) => node.remove())
                        state.console.forEach((line) => {
                            const div = document.createElement("div")
                            div.className = line.className
                            div.appendChild(document.createTextNode(line.text))
                            output.appendChild(div)
                        })
                        output.style.display = state.consoleShown ? "block" : "none"
                    }
                },

                setLocked(locked) {
                    editor.updateOptions({ readOnly: locked, domReadOnly: locked })
                },

                onUserChange(callback) {
                    userChanged = callback
                },
            }
        }

        registerTutorAdapter("monaco", {
            // The lesson's tool is the block's original <pre>, which monaco.js hides
            // once it has built the editor.
            match(el) {
                if (el.tagName !== "PRE" || el.getAttribute("data-environment") === "message") return false
                return el.classList.contains("code") || (el.classList.length === 1 && el.classList[0].includes("-"))
            },
            attach: attachMonacoTutor,
        })

// Do not paste away this bottom part ---------------------------------------------             
              
              
    init()                                             