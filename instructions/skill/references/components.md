## Components

The interactive pieces a chapter can use. Each says how to turn it on and gives an
example; where another reference file has the full format, it's named.

### Inline quiz (`a-quiz`)

A multiple-choice quiz in the chapter that checks each answer as the reader goes.

Turn it on: add `a-quiz` to the chapter's `_$_import` front matter line.

A fenced code block with the info string a-quiz. One question per '1. ...' line; choices 'a) ...', with '*' before the correct one; an optional '> ...' line is the explanation shown after answering.

````markdown
```a-quiz {randomize="true"}
1. What score do you need to pass?
a) 60%
*b) 75%
> You need 75% to pass.
```
````

- `randomize`: Optional. Present: questions come in random order.

Note: Practice only: answers are checked as the reader goes, and nothing is graded or saved. The old submit, assessment-id and origin attributes are ignored.

### Circuit lab (Andy Labs) (`andy`)

Interactive electrical wiring labs, in a chapter or as a graded assignment.

Turn it on: add `andy` to the chapter's `_$_import` front matter line.

In a chapter: a Pandoc div with class circuit-lab whose body is the lab's YAML. As an assignment: assessments JSON with assessmentType "andy" and either lab (inline YAML) or schema (a lab catalog id), plus text and tasks (one task gives the points).

```markdown
::: {.circuit-lab height="800"}
title: Doorbell Demo Lab
passMessage: Pass
wires:
  - { from: buttonFront.sig, to: chime.front, color: red }
:::
```

- `height`: Optional. The lab's height in pixels.
- `YAML keys`: Read by the Andy library (andy.cotc.workers.dev). Copy the shape of an existing lab; the full format isn't documented here.

Needs: The Andy library at andy.cotc.workers.dev. Assignments: a signed-in reader in a course.

### Spreadsheets for Apps Script examples (`appsscript`)

Editable Google Sheets look-alike tables, so Apps Script examples in code editors can read and change cells on the page.

Turn it on: add `appsscript` to the chapter's `_$_import` front matter line.

A fenced code block with class spreadsheet whose body is JSON describing the sheet. Code in monaco code blocks with environment appsscript or appsscriptsheets runs against the nearest sheet above it. Import it together with monaco.

````markdown
```{.spreadsheet}
{"sheetName": "Members", "rows": 16, "columns": 8, "data": [{"range": "A1:B2", "values": [["First Name", "Hours"], ["Maya", 24]]}], "formats": [{"range": "A1:B1", "fontWeight": "bold"}]}
```
````

- `sheetName`: The sheet's name (for getSheetByName).
- `rows, columns`: The grid's size.
- `data`: A list of { range, values }.
- `formats`: A list of { range, fontWeight | numberFormat | ... }.

Needs: monaco, in the same _$_import line: _$_import: monaco, appsscript

### Conversation practice (`conversation`)

A spoken role-play the reader runs with their own AI assistant, then pastes back a scored results card.

Turn it on: add `conversation` to the chapter's `_$_import` front matter line.

A Pandoc div with class conversation and a unique id, with optional child divs scene, speech, evaluate and notes. Its reference file has the full format.

```markdown
::: {.conversation #minutemen place="A farm in rural Connecticut" date="May 30, 1775" ai-role="Josiah, a neighbor" learner-role="A young man not yet decided"}
::: scene
Two neighbors argue over enlisting.
:::
::: evaluate
- **Historical argument**: what to look for.
:::
:::
```

- `#id`: Required and unique in the book; saved results are keyed by it, so never rename it after publishing.
- `language, place, date, ai-role, learner-role`: Optional; they go into the prompt.
- `ends`: Optional. What the reader says to end; default 'end scene'.

Note: Its reference file says new scenarios are better on conversations.availabooks.org; the in-book block still works.

Needs: The reader's own AI assistant (ChatGPT, Claude, Gemini, ...).

Full format: references/conversation-practice.md.

### Interview practice (`interview`)

The reader interviews a character their own AI assistant plays, then pastes back a debrief card scoring their interviewing.

Turn it on: add `interview` to the chapter's `_$_import` front matter line.

In the chapter, an empty Pandoc div with class interview and the interview's id. The full block (situation, interviewee, reveal, record, ...) goes in interviews/<id>.md, which is published to EPIC with the book. Its reference file has the full format.

```markdown
::: {.interview #napkin-deal}
:::
```

- `#id`: Required and unique; names interviews/<id>.md. Never rename it after publishing.
- `interviewee, learner-role, place, date`: On the full block in interviews/<id>.md.

Needs: interviews/<id>.md holding the full block. The reader's own AI assistant.

Full format: references/interview-practice.md.

### Code editor (`monaco`)

Turns code blocks into editable code editors, most with a Run button and the output below.

Turn it on: add `monaco` to the chapter's `_$_import` front matter line.

A fenced code block with class code and an optional environment. Environments: browser (default, runs in the page), javascript, nodejs, html, appsscript, appsscriptsheets, officescriptexcel, officescriptword, jade, none (no Run button), message (plain text). Give it an #id when a tutor lesson should drive it.

````markdown
```{.code environment="nodejs"}
console.log("hi")
```
````

- `environment`: Optional. Default browser.
- `#id`: Optional. Lets a tutor lesson (target="#id") or a chapter-walk act refer to it.

Needs: Monaco from cdn.jsdelivr.net.

Full format: references/tutor-lessons.md.

### Muse simulator (`muse-simulator`)

A practice Muse phone in the chapter that readers can tap around in, which a tutor lesson can drive step by step.

Turn it on: add `muse-simulator` to the chapter's `_$_import` front matter line.

A Pandoc div with class simulator, an id and a setup, holding an italic fallback line; usually followed by a tutor lesson targeting it. Its reference file has the setups and actions.

```markdown
::: {.simulator #simulator-data-controls setup="data-controls"}
*The interactive simulator appears here.*
:::
```

- `#id`: How a tutor lesson finds the phone.
- `setup`: A scenario name or catalog id (see its reference file).
- `guide`: Optional. "external" hides the built-in note.

Needs: Tutor lessons are added by the build when the chapter has a ::: {.tutor} block.

Full format: references/muse-simulator.md.

### RECAP spoken review (`recap`)

A spoken end-of-section review (Reflect, Explain, Check, Apply, Progress) the reader runs with their own AI, with a saved results card.

Turn it on: add `recap` to the chapter's `_$_import` front matter line.

A Pandoc div with class recap and a unique id, with an optional (recommended) child div focus that only the AI sees.

```markdown
::: {.recap #offer-and-acceptance-recap scope="section" questions="5"}
::: focus
Make sure they can tell an offer from an invitation to negotiate.
:::
:::
```

- `#id`: Required and unique; never rename it after publishing.
- `questions`: Optional. How many Check questions; default 6, at most 12.
- `scope`: Optional. section, subsection, or left out for the whole chapter.

Note: knowledge-check is its old name: _$_import: knowledge-check and ::: {.knowledge-check} still work.

Needs: The reader's own AI assistant.

Full format: references/recap.md.

### Excel simulator (Simmy) (`simmy`)

An embedded Excel practice simulator that grades tasks and gives a copyable AI prompt for the ones the reader missed.

Turn it on: add `simmy` to the chapter's `_$_import` front matter line.

A Pandoc div with class simmy, an id and a src pointing at a published Simmy module, holding an italic fallback line.

```markdown
::: {.simmy #ch02-practice src="https://simmy-modules.cotc.workers.dev/ch02-managing-workbooks/config.yaml"}
*The interactive Excel simulator appears here.*
:::
```

- `src`: Required. A module's config.yaml URL on simmy-modules.cotc.workers.dev.
- `mode`: Optional. movie or kiosk.
- `ribbon`: Optional. open or collapsed.
- `fit-screen`: Optional. "true".

Needs: A Simmy module already published (modules are made in the simmy repository, not in the book).

Full format: references/excel-simulator.md.

### Tutor lesson (`tutor`)

A narrated, hands-on lesson where a cursor drives a tool on the page (a code editor, the Muse simulator) while a voice explains.

A Pandoc div with class tutor whose body is a YAML list of steps, each with a say and/or one action, right after the tool it drives (or with target="#id"). Don't list tutor in _$_import: the build adds it. Its reference file lists every action.

```markdown
::: {.tutor}
- type: { text: "console.log(\"Hello from JavaScript\")" }
  say: "Let's start with one statement."
- run: {}
  say: "Press Run. The greeting appears under the editor."
:::
```

- `target`: Optional. The tool's selector, e.g. "#first-editor"; default is the block just before.
- `steps`: say, wait, and the tool's actions (monaco: type, point, select, replace, run, pickFunction, reset; Muse: see its reference file).

Needs: A tool that supports lessons: monaco or muse-simulator. Narration is made when the book is published.

Full format: references/tutor-lessons.md.

### SQL query box (`websql`)

Runnable SQL query boxes backed by a PostgreSQL database in the reader's browser.

Turn it on: add `websql` to the chapter's `_$_import` front matter line.

A fenced code block with the language sql and class websql.

````markdown
```sql {.websql .data-art}
SELECT name
FROM   museum;
```
````

- `.data-art`: Optional. Appears to pick the artist/work/museum sample database. Copy existing chapters of the SQL book for other databases.

Note: The engine's code isn't in this repository, so options beyond what existing chapters use are unknown.

Needs: The query engine loads from pglite.blogspot.com.
