# Writing and editing Availabooks chapters

For a Claude Code session asked to write, edit, or extend a chapter in an existing
Availabooks book (`books/<slug>/chapters/*.md`). This is about ongoing authoring —
for bringing a brand-new public-domain book into the repo, see
`IMPORTING-PUBLIC-DOMAIN-BOOKS.md` in the monorepo root instead; the two overlap on
some conventions but that one is scoped to the one-time import pipeline.

Chapter markdown is **Pandoc markdown with a small set of house conventions**,
authored either by hand or through the "Availabooks" chapter editor (a WYSIWYG panel
in the `tools/author/vscode` extension). Where a convention below has a sharp
edge if hand-typed, that's called out explicitly — prefer the editor for those.

The interactive components a chapter can use (quizzes, code editors, SQL boxes,
simulators, spoken practice) are listed by `availabooks components` (and the authoring
connector's `list_components`), from `author/shared/components.json` in book-tools.
Each entry says how to turn the component on and gives an example; the sections below
have the full formats for the bigger ones.

## The book folder

```text
books/<slug>/
  AGENTS.md        instructions for AI assistants, for this book only
  CLAUDE.md        one line: @AGENTS.md
  config.json
  chapters/
    01-some-slug.md
    02-another-slug.md
  images/
    some-figure.png
```

- `config.json`'s `versions.<name>.chapters` array declares each chapter's `id`,
  `title`, and published `filename` (e.g. `"4.html"`). `id` just needs to be a unique
  **suffix** of that chapter's `.md` basename — `"introduction"` matches
  `01-introduction.md`. This `id` is what `.book-link` references and `config.json`
  itself key off of; renaming a chapter file without updating a stranded `id` breaks
  both silently (the chapter editor's own rename field warns about this).
- **Appendices.** Add `"appendix": true` to a chapter entry to make it an appendix.
  Appendices are lettered by their order among the version's appendices ("Appendix A",
  "Appendix B"), not numbered, so their `filename` can be anything (e.g.
  `"appendix-a.html"`). Their `##` sections are left unnumbered, their formal figures
  read "Figure A.1", and a `.book-link` to one reads "Appendix A. Title". List them
  after the regular chapters.
- **Never write a real `# H1`** in a chapter body — the build injects its own
  top-level heading from `config.json`'s chapter `title`. Start straight into prose or
  a `##` section.
- `##` (H2) headings become that chapter's sub-navigation entries and get
  auto-numbered at build time (`pandoc -N --number-offset=<chapterNumber>`) — so a
  chapter's H2s render as "4.1", "4.2", etc. Don't number them yourself. Use them
  generously for anything a reader would want to jump straight to.
- Images referenced from chapter markdown live in the book's own `images/` folder and
  are written as `images/<fileName>` (relative, no leading `./` or `/`) — see
  "Images and figures" below. (An older convention in some imported books hotlinks
  external URLs directly instead; don't use that for new content.)

### Book-specific instructions (`AGENTS.md`)

Every book has its own `AGENTS.md` in its root, with instructions for AI assistants
that apply to that book only. **Read it before writing or editing anything in the
book.** Where it and this guide disagree, `AGENTS.md` wins for that book.

- It's the place for anything true of one book and not the platform: who the book is
  for, its tone, its terminology, how its chapters are structured, its running cases
  or examples, which files are reference material (outlines, case data), and things
  never to do.
- `CLAUDE.md` next to it contains just `@AGENTS.md`, so Claude Code loads the same
  file other assistants (Cursor, Codex, Copilot) read. Keep it that one line, and put
  everything in `AGENTS.md`.
- Initialize New Book creates both files with a short starter `AGENTS.md`. If a book
  is missing them, create them the same way.
- A brand-new book's starter `AGENTS.md` opens with a "Start here" section: interview
  the author (title, description, number of chapters, the class it supports and how
  many weeks that runs, and how AI should be used in the book), then create one
  chapter file per planned chapter holding just a summary of what it will cover.
  Follow it before anything else, and delete the section once it's done.
- When an author gives you a rule that should hold for the whole book ("always call
  them *learners*", "every chapter ends with a summary"), offer to add it to that
  book's `AGENTS.md` so the next session follows it too.
- Neither file is published. The build reads only `chapters/`, `assessments/` and
  `images/`, so other working files (an outline, a `reference/` folder) can sit in
  the book root as well. Mention them in `AGENTS.md` so assistants know they exist.

## Footnotes

Standard Pandoc footnotes, scoped to one chapter: `[^1]` inline, `[^1]: definition
text` grouped at the bottom of the *same* chapter file (after a `---` thematic break
if there's other trailing content). Renumber locally per chapter (1, 2, 3, ...), not
against the source's global numbering. The chapter editor's footnote tool keeps a
footnote's definition text inline at its point of use and renumbers everything in
document order on save — hand-editing is fine too, just keep every `[^n]` paired with
exactly one `[^n]:` in the same file.

## Callout boxes

A pandoc fenced div, `::: {.class} ... :::`, tagged with one of these classes:
`learning`, `objectives`, `term`, `note`, `tip`, `caution`, `review`. For example:

```markdown
::: {.note}
> A useful test for telling first and third person apart in the moment: ...
:::
```

The house convention for a chapter's opening objectives box is a `.learning` div
titled "Learning Objectives" wrapping a nested `.objectives` div with a numbered
list — used in every chapter of the 18ce book:

```markdown
::: {.learning}
Learning Objectives

::: {.objectives}
1. First objective.
2. Second objective.
:::
:::
```

(The chapter editor's toolbar has a one-click "🎯 Objectives" button that inserts
this exact shape pre-filled with three placeholders.)

A div can also carry arbitrary attributes beyond a class, e.g. an AI-conversation
block: `::: {.ai-conversation prompt="Write a SQL statement..."} ... :::` — the
`prompt` text becomes a clickable "send to AI" affordance on the block's first
blockquote at build time.

## Conversation practice

The preferred home for a spoken practice scenario is the public library at
[conversations.availabooks.org](https://conversations.availabooks.org): build it on the Create page (your own
AI can help), publish it, and link to its `/s/<id>` page from the chapter. Learners get the same prompt,
results card, and history there, plus reviews. The in-book block below is still available when a scenario
belongs inside the chapter.

A `.conversation` div sets up a spoken role-play between the reader and the reader's
own AI assistant (ChatGPT, Claude, Gemini, Meta AI, or any other with a voice mode).
Add `_$_import: conversation` to the chapter's front matter. The block builds a prompt
from its settings. The reader pastes the prompt into their assistant, holds the scene
by voice, types "results", and pastes the assistant's results card back into the
block. The block then shows a score and comment for each criterion and keeps past
attempts in the reader's synced storage. The platform makes no server or AI calls
for any of this.

```markdown
::: {.conversation #minutemen language="18th-century English" place="A farm in rural Connecticut" date="May 30, 1775" ai-role="Josiah, a neighbor eager to enlist" learner-role="A young man not yet decided" ends="end scene"}

::: scene
What the scene is about: the situation, and what the two speakers disagree over.
:::

::: speech
- How the assistant's character should talk, one habit per item.
:::

::: evaluate
- **Historical argument**: what to look for.
- **Period idiom and structure**: what to look for.
:::

::: notes
Optional extra instructions for the assistant, such as what its character knows.
:::

:::
```

- The `#id` is required and must be unique in the book. Saved results are keyed by
  it, so renaming it starts the reader's history over.
- Write the `scene` and `notes` in the third person ("Two neighbors argue…",
  "Josiah knows…"). The reader sees them, but they also go into the prompt, where
  "you" would mean the assistant.
- Every attribute is optional. A missing one is left out of the prompt. `ends` is the
  phrase that ends the scene and defaults to "end scene".
- The optional `speech` list goes into the prompt as "How your character speaks", and
  the assistant also judges the reader by it. Use it to head off the assistant's
  stage-archaic habits; without it, assistants tend to overdo *thee* and *thou*.
  Readers don't see it in the block, only in the prompt.
- The prompt already warns the assistant that the reader's words come through
  speech recognition. Speech recognition turns unfamiliar words into modern
  look-alikes (*aye* arrives as "I"), so list the likely ones for your scene in
  `notes`, as the 18ce chapter 10 scene does.
- Each `evaluate` item is one criterion. Its bold lead is the criterion's name, and
  the rest says what the assistant should look for. Without an `evaluate` div, the
  assistant scores use of the language and staying in character.
- Without JavaScript, the block reads as a plain scene description.

The results come from the reader's own assistant, so they are practice feedback, not
a grade. Readers can edit or invent them.

## Interview practice

An `.interview` div sets up an interview that the reader *conducts*: their own AI assistant
plays the person being interviewed (a client, a witness, a historical figure), the way
[epic.availabooks.org](https://epic.availabooks.org) practice scenes work. Add
`_$_import: interview` to the chapter's front matter. The reader copies the prompt into their
assistant, which replies with short instructions; they switch to voice mode, say "Begin interview",
run the interview, say "End interview", leave voice mode, type "Feedback", and paste the
debrief card back. The block shows a score per criterion plus what they did well, what to
work on, the facts they never drew out, claims to check, and questions to be ready for, and
keeps past attempts in synced storage. Like `.conversation`, it makes no server or AI calls.
The Business Law book's chapter 6 (*Lucy v. Zehmer* napkin deal) and its
`interviews/napkin-deal.md` are a full example.

The interview itself runs on its own page on EPIC, not in the chapter. It takes two files:

- **In the chapter**, an empty block with the interview's id. It shows an *Open the
  interview* button and the box where the reader pastes the debrief card:

  ```markdown
  ::: {.interview #napkin-deal}
  :::
  ```

- **In `interviews/napkin-deal.md`** (the file is named for the id), the whole block below,
  with the page's title in front matter (`title: "Apply Lucy v. Zehmer to a Client's Napkin
  Deal"`). The build never ships `interviews/`, so the persona, the facts the interviewee
  holds back, and the record stay off the chapter page. **Publish Manuscript to Web**
  publishes these files to `https://epic.availabooks.org/interviews/<appSlug>/<id>/`, and
  **Availabooks: Publish Interviews to EPIC** publishes them on their own. The pages are
  unlisted: only the book links to them.

A full block written straight into a chapter still works, and runs the whole interview in
the chapter.

```markdown
::: {.interview #napkin-deal interviewee="Dale Pruitt, a small-business owner" learner-role="A business student interning at a law office" place="A law office conference room" date="October 28, 2026"}

::: situation
What is going on when the interview starts, in the third person. Shown and sent to the AI.
:::

::: interviewee
You are Dale Pruitt… Who the AI plays: history, views, worries, how they talk.
:::

::: reveal
- A fact the interviewee shares only when the reader asks about it.
:::

::: record
The case or source material. It overrides the assistant's own memory of it.
:::

::: prepare
Study notes for the reader: how to run the interview, what to watch out for.
:::

::: evaluate
- **Fact-gathering**: what to look for.
:::

::: debrief
What the debrief should pay most attention to.
:::

:::
```

- The `#id` is required and must be unique in the book. Saved debriefs are keyed by it.
- What the reader sees: the attributes, `situation`, `prepare`, and the `evaluate`
  criteria. `prepare` never goes into the prompt.
- `interviewee`, `reveal`, `record`, and `debrief` go only into the prompt, and `css.css`
  hides them until the script runs, so readers don't glimpse what the interviewee is
  holding back. (A reader who opens *See the prompt* can still read them.) Write
  `interviewee` to the assistant ("You are…").
- `reveal` is what makes it an interview: the assistant gives each fact only to a
  question aimed at it, and the debrief lists any the reader never drew out.
- Every part is optional. Without `evaluate`, the debrief scores Questioning, Listening,
  Explaining, Accuracy, and Closing.
- Don't put `#` headings inside the block: they would land in the chapter's table of
  contents. Use bold leads instead.

## RECAP

A `.recap` div adds a RECAP at the end of a chapter or section: a spoken review the reader
runs with their own AI assistant. RECAP stands for Reflect, Explain, Check, Apply, Progress.
The assistant asks the reader what stood out (Reflect), has them explain a key idea in their
own words (Explain), asks a set of questions one at a time (Check), gives them one new
situation to work through (Apply), and ends with a results card (Progress). The reader
pastes the card back into the block, and the result is saved.

The block shows buttons that copy a prompt (with the chapter's text) and open ChatGPT,
Claude, Gemini or Meta AI, and **Open on your phone** after them shows a QR code that opens just this
RECAP on a phone, because a phone assistant's voice mode works best.

Add `recap` to the chapter's `_$_import` line, keeping any modules already listed
(`_$_import: interview, recap`), and put the block where the RECAP should appear:

```markdown
::: {.recap #offer-and-acceptance-recap scope="section" questions="5"}

::: focus
Make sure they can tell an offer from an invitation to negotiate, and apply the mirror
image rule to a counteroffer.
:::

:::
```

- The `#id` is required, must be unique in the book, and must never change once the
  chapter is published: readers' saved results are kept under it.
- `questions` is how many Check questions the assistant asks (default 6, at most 12).
- `focus` is optional but should almost always be there. It is sent to the assistant and
  never shown to readers.
- `scope` sets how much of the chapter the RECAP covers. The prompt gets only that text:
  - `scope="section"`: the block's `##` section, from the nearest `##` heading above the
    block down to the block. Subsections inside it are included.
  - `scope="subsection"`: the block's `###` subsection, from the nearest `###` (or higher)
    heading above it down to the block.
  - No `scope`: the whole chapter, wherever the block sits.

  A scoped block covers what comes *before* it in its section, so put it at the end of the
  section. One placed above the chapter's first `##` heading covers the chapter's opening.
- Don't put `#` headings inside the block: they would land in the chapter's table of
  contents.
- The older name `.knowledge-check` (and `_$_import: knowledge-check`) still works. Use
  `.recap` in new writing.

### Adding RECAP blocks when asked

Authors often ask something like "add a recap block to the end of each section in chapter 6;
you decide how many questions and what to cover". Follow these rules unless the request or
the book's `AGENTS.md` says otherwise.

**Where and what scope.** "The end of a section" means just before the next heading of the
same or a higher level (for a `##` section: before the next `##` or `#`), or at the end of
the chapter for the last one. Use the chapter's `##` sections with `scope="section"` unless
the author names another level (`###` sections take `scope="subsection"`). Skip
sections that teach nothing to check, such as Learning Objectives, a chapter summary, key
terms, review questions, or a references list. If a section already ends with a `.recap`
or `.knowledge-check` block, leave it alone. When a section ends with other practice (an
`.interview`, a tutor lesson, end-of-chapter questions), put the RECAP after it. "At the
end of the chapter" means one block covering the whole chapter, placed after the last
teaching section and before any summary, key terms, or questions at the very end, with no
`scope`.

**Ids.** Make ids from the section heading in lowercase words joined by hyphens, ending in
`-recap` (`offer-and-acceptance-recap`), short enough to read. A whole-chapter RECAP uses
the chapter's id from `config.json` (`contract-formation-recap`). Check the book for an id
that is already taken and change yours if so. Never rename an existing block's id.

**How many questions.** Size it to the section, not a fixed number:

- 3 for a short section with one or two ideas;
- 4 to 5 for a typical section;
- 6 to 8 for a long section or a whole chapter of moderate length;
- up to 10 for a long whole-chapter RECAP. Use 12 only if the author asks.

Reflect, Explain and Apply add three or four more turns, so a section RECAP with 4
questions is already a ten-minute conversation.

**What to cover (the `focus`).** Write two or three plain sentences to the assistant. The
`scope` already limits the text it sees, so don't repeat which section it is:

1. Name the two or three ideas that matter most, taken from that section and, when the
   chapter has them, the Learning Objectives they serve. Prefer ideas a reader must be
   able to *use* over terms to recite.
2. Name one mistake readers commonly make there, if the section points one out or one is
   well known, and ask the assistant to probe it.
3. Optionally, suggest the kind of new situation for Apply (for example, "a small
   business owner who emails a price quote").

Write the focus only from what the block's section (or chapter) itself says, so the assistant isn't asked to
check something the reader was never taught. Don't give the answers or write the
questions. The assistant writes its own from the chapter text.

**Afterward.** Make sure the chapter's front matter imports `recap`, and tell the author
which blocks you added, with each id and question count.

### Starting a RECAP from a chapter walk

A chapter walk can introduce the RECAP and start it. Put an act with its own `say` just
before the block. That line is not chapter text: the narration bar speaks it, then `start`
moves the cursor to the block's **Copy the prompt** button (the reader presses it).

```markdown
::: {.act}
say: "Let's pause here and check your understanding of what a contract is."
steps:
  - scroll: { selector: "#what-is-a-contract-recap" }
  - draw_attention: { selector: "#what-is-a-contract-recap" }
  - start: { on: "#what-is-a-contract-recap" }
:::
```

The block's script is `system-files/dev/recap.js`.

## Muse simulator

A `.simulator` div embeds a practice Muse phone. The phone is free to use: a
reader can open any tab, send any message, and open the sidebar. A tutor lesson
hands that phone a script, then performs the moves. Nothing in it is a real account.

Add `_$_import: muse-simulator` to the chapter's front matter:

```markdown
**Simulator: First Five Minutes.** Send a first message and visit each tab.

::: {.simulator #simulator-first-five-minutes setup="first-five-minutes"}
*The interactive simulator appears here.*
:::

::: {.tutor target="#simulator-first-five-minutes"}
- script: first-five-minutes
  say: "This is a practice Muse. Nothing here is your account."
- do: {}
  say: "I will say hello. The agent answers in the chat."
- do: {}
  say: "Open the Feed tab. Short posts from the agent land here."
:::
```

A lesson can hand Muse its own lines instead of a catalog scenario. Each beat
is what someone does, then what Muse says:

```markdown
- script:
    - user: "Hello!"
      muse: "Hello. This chat is where the work happens."
    - tab: feed
      muse: "The Feed is where I post short updates."
  say: "This lesson's Muse follows a script I just handed it."
- do: {}
  say: "I said hello, and it answered with this lesson's line."
```

`user` is a message the tutor types. `tab` is `chat`, `feed`, `ideas`, `goals`,
or `library`. `button` is a control id such as `create-goal`. `allow` and `deny`
name an approval card. `idea` is `{ id, want }` with `want` of `accept` or
`dismiss`. `drawer` opens the menu. `nav` is a sidebar destination such as
`settings`. `row` is a settings row id such as `data`. `toggle` is a switch id,
or `{ id, want }` with `want` of `off` or `on` (it defaults to off). `space`, `share`, `publish` and `delete` take the `id` of a Library Space (an item with `html` or `src`): the learner opens it, opens its Share sheet, approves a publish, or confirms a delete. See "Spaces" in `tools/modules/muse-simulator/README.md` for `kind`, `updateSpace` and the chat card. `muse` is
one line or a list of lines. A beat that does not match falls through to free
use: the tap still happens, and a typed line gets the small explore reply.

- The `#id` is how the lesson finds the phone. One lesson per phone.
- `setup` is the scenario already on the phone before Play. Chapter names
  (`first-five-minutes`, `daily-watch`, `connect-email`, `shopping-with-approval`,
  `job-on-a-website`, `draft-approve-send`, `set-your-goal`, `ideas-and-the-feed`,
  `scope-and-build`, `share-and-ship-again`, `run-the-business-day`,
  `data-controls`) and catalog
  ids (`ch1-first-five-minutes`, and the rest) both work. `script:` in the lesson
  is what Muse follows once the lesson is playing, and it can name a different
  scenario than the one the phone started with.
- `guide="external"` hides the note above the phone.
- The caption is a normal paragraph before the block. The block itself has no caption.
- The italic "appears here" line is the fallback if the script does not load.
  The phone replaces it. Any other paragraph left inside the block is moved out
  in front of it.

**Actions** the tutor can use on this phone:

| Action | What it does |
| --- | --- |
| `script:` | Sets the script Muse follows. A catalog name, or a list of beats. |
| `do: {}` | Performs the next line of that script (types it, or taps the real control), then waits for the reply. |
| `point: { at }` | Moves the cursor. `at` is `next`, a target such as `tab-feed`, or a button label. |
| `tap: { at }` | Taps that control. Same `at` values. |
| `type: { text }` | Types into the composer and presses Send. |
| `tab: { id }` | Opens `chat`, `feed`, `ideas`, `goals`, or `library`. |
| `goals: {}` | Toggles the goal list when that panel is on screen. |
| `setup: { id }` | Loads another setup. |
| `reset: {}` | Starts the current setup over. |

`script` then `do` is the pair a lesson uses. The `say` line is the teaching, and
`do` performs the next line of the script. A chapter walk uses the same actions,
with `on` naming the phone: `do: { on: "#simulator-first-five-minutes" }`.

The script is built from `tools/modules/muse-simulator`. Setups and screens are
`src/engine.js`. The tutor's hands are `src/tutor.js` and `src/control.js`.
Don't edit `system-files/dev/muse-simulator.js`; change the source and run
`npm run build muse-simulator` in `tools/modules`.

## Excel simulator (Simmy)

A `.simmy` div embeds the Availabooks Excel simulator (`<simmy-app>` from
`cdn.availabooks.org/simmy/simmy.js`). The chapter supplies a YAML module URL;
after the reader submits, missed tasks get a copyable AI prompt under the
simulator.

Add `_$_import: simmy` to the chapter's front matter:

```markdown
::: {.simmy #ch02-practice src="https://simmy-modules.cotc.workers.dev/ch02-managing-workbooks/config.yaml"}
*The interactive Excel simulator appears here.*
:::
```

- `src` is required: the published module URL on the simmy modules host
  (e.g. `https://simmy-modules.cotc.workers.dev/<name>/config.yaml`).
- The host always loads the Windows Excel UI (MO exams are Windows-only).
- Optional attributes: `mode` (`movie`, `kiosk`), `ribbon` (`open`,
  `collapsed`), `fit-screen="true"`, `cdn` (override the simmy.js URL).
- The italic "appears here" line is the fallback if the script does not load.
  The simulator replaces it.
- Module format and `simmy validate` live in the simmy repo
  (`~/myeducator/simmy`, skill `skill/simmy`). Don't edit
  `system-files/dev/simmy.js`; change `tools/modules/simmy` and run
  `npm run build simmy` in `tools/modules`.

## Tutor lessons

A `.tutor` div turns a tool on the page into a narrated lesson. A cursor moves around
the tool, types and clicks for real, and a voice explains each step, while a movie bar
underneath lets the reader play, pause, scrub, change speed, and take over at any
point to try it themselves. The code editor (`_$_import: monaco`) and the Muse
simulator (`_$_import: muse-simulator`) both support it.

Put the div right after the block it teaches. The lesson is a YAML list of steps:

````markdown
```{.code environment="browser"}
// Write a function called add
```

::: {.tutor}
- say: "Let's write a function that adds two numbers."
- type: { text: "function add(a, b) {\n  return a + b;\n}" }
  say: "We start with the function keyword, then name it add."
- point: { line: 2 }
  say: "This line hands the sum back to whoever called add."
- type: { text: "console.log(add(2, 3))" }
  say: "Now call it."
- run: {}
  say: "Press Run and watch the console."
:::
````

- A step has a `say` (the line that is spoken and shown as a caption), an action, or
  both, and at most one action.
  - **`say` and an action:** the action is squeezed or stretched to fit the voice, so
    both end together.
  - **An action and no `say`:** the step is **silent**. No audio plays, the action runs
    at its normal speed, with no squeezing or stretching, and the step ends when the
    action does.
  - **`say` and no action:** just narration.
- When an action is too long to squeeze into its line without rushing, split the task
  in two: a narrated step does the part that fits the voice, then a silent step
  finishes the rest at normal speed.
- `wait: 1500` pauses for that many milliseconds. Every other action belongs to the
  tool, so what is available depends on the tool.
- The lesson belongs to the block just before it. To attach it elsewhere, write
  `::: {.tutor target="#some-id"}`. A tool can have only one lesson.
- Several tools on a page can each have a lesson. Each gets its own movie bar, and
  starting one pauses any other.
- The reader can pause at any time and edit the tool. **Undo my work** puts it back
  the way the lesson has it at that point, so the lesson can carry on cleanly.

**Code editor actions**

| Action | What it does |
| --- | --- |
| `type: {at, text}` | Types `text` where `at` says. Left out (or `newline`), it starts a fresh line at the end of the code. Other places: `end` (the very end, continuing the last line), `start`, `{line: 3, col: 5}`, or `{after: "some text"}`. |
| `point: {line, col}` | Moves the pointer to a spot in the code without changing it. |
| `select: {lines: [2, 4]}` | Selects lines (or `{from, to}` positions). |
| `replace: {find, text}` | Selects `find`, then types `text` over it. |
| `run: {}` | Presses the block's real Run button and waits for the output. |
| `pickFunction: name` | Chooses the function the Run button calls. |
| `reset: {}` | Presses Reset, which puts the starting code back. |

**Narration.** Each `say` is voiced when you build the book, using the
`en-US-AndrewMultilingualNeural` voice, and uploaded to the book's audio. Set
`narration.tutorVoice` in `config.json` to use another edge-tts voice (`narration.rate`
sets the speed). This needs edge-tts installed (`pip install edge-tts`) and you signed
in to publish. A line is only voiced again when its wording changes. Without audio the
lesson still plays, silently, with the same timeline, and the movie bar shows a "no
narration" badge.

**Adding a new tool** takes an adapter: the tool's module calls
`window.availaTutor.registerAdapter(name, { match, attach })` (see the comment at the
top of `tutor.js`, the end of `monaco.js`, and `tools/modules/muse-simulator/src/tutor.js`
for worked examples). The adapter says
how to point at things, what its actions do, and how to save and restore the tool's
state. If the page loads the tool before `tutor.js`, push `[name, adapter]` onto
`window.availaTutorQueue` instead.

## Chapter walk

A chapter that already reads itself aloud (`audioEnabled` in `config.json`) can also
move the page while a paragraph plays. The narration bar is the only player: the same
voice, the same highlight, the same clips. Put an act immediately after the sentence
that should be speaking while the page moves. To have the tutor say something that
is not in the chapter, give the act its own `say` and put the steps under `steps`.
That line is voiced in the chapter's body voice and played by this same bar.

````markdown
Type a greeting, then press Run. The words appear under the editor.

::: {.act}
- type: { on: "#greet", text: "console.log(\"Hello from JavaScript\")" }
- run: { on: "#greet" }
:::

```{.code #greet}
```
````

- Each step is one action. `on` names the tool (a CSS selector). The tool's adapter
  must already be registered; the code editor's adapter is `monaco`.
- A step with no `on` moves the page. `scroll` and `draw_attention` take `{ selector }`.
  `scroll` outlines that element. `draw_attention` sends the cursor around it once
  and clears any outline. The sentence being read is still highlighted and scrolled
  by the narration bar.
- Several acts after the same sentence run in order, on that sentence's clip.
- An act has to sit directly in the chapter, after the paragraph it goes with. Inside a
  callout, a list or a quote the build stops with an error naming the act, because narration
  works on the chapter's own blocks and the act would never play.
- Acts only run in a book with narration on (`"audioEnabled": true` in `config.json`).
  Without it the build skips their clips and warns.
- Skipping ahead performs the acts in between immediately, so the tools match the
  paragraph you landed on. Skipping back restores them to the start of that
  paragraph. Editing a tool pauses the voice; **Undo my work** on the narration
  bar puts it back and takes the voice back to the start of the paragraph, so play
  begins both together.
- Adding an act does not change the words of the paragraph, so an existing
  recording stays valid. A clip is re-recorded only when its wording changes.
  An act's own `say` is a separate clip. Changing that line voices only that line.
- A RECAP's `start` action points to its Copy the prompt button. See RECAP.
- `::: {.tutor}` lessons are separate. A page can still have those. Starting one
  pauses the chapter voice.

## Cross-chapter references

```markdown
[Building a Persona from the Ground Up](building-the-persona){.book-link}
```

The link text is whatever you want displayed; the href is a bare chapter **id**
(matching `config.json`'s `versions.<name>.chapters[].id`), not a URL, tagged with
`.book-link`. At build time this gets rewritten to that chapter's real filename plus
an anchor, prefixed with "Chapter N. Title" — and if the link text already equals the
target's title, the redundant repeat is dropped automatically. A `.book-link` whose
href doesn't match any declared chapter id is left untouched (silently broken), so
double-check the id against `config.json` after adding one by hand.

## Images and figures

A plain, uncaptioned image:

```markdown
![](images/some-photo.jpg)
```

Give it visible alt text and it becomes a captioned (but unnumbered) figure —
Pandoc's `implicit_figures` extension wraps any image that's alone in its own
paragraph, with non-empty alt text, in a `<figure>/<figcaption>`:

```markdown
![A short caption for this image.](images/some-photo.jpg)
```

### Formal (numbered, cross-referenced) figures

Add a `#fig:<id>` attribute right after the image to make it a **numbered** figure,
built via the [pandoc-crossref](https://github.com/lierdakil/pandoc-crossref) filter:

```markdown
![The old ledger, showing double-entry accounts.](images/ledger.png){#fig:a1b2}
```

Pandoc-crossref itself numbers this "Figure 1" (restarting at 1 every chapter, same
as section numbers — each chapter is its own separate pandoc invocation), but the
static-site build then prefixes that number with the chapter it's in, so it actually
renders as "Figure 6.1: The old ledger..." in chapter 6, "Figure 1.1" in chapter 1,
and so on. Reference it from anywhere else in the *same* chapter with:

```markdown
As shown in [@fig:a1b2], double-entry bookkeeping was standard.
```

which renders as a real hyperlink reading "fig. 6.1" pointing back at the figure.

**Strongly prefer the chapter editor's Image tool for anything formal-figure
related**, rather than hand-typing `{#fig:...}`. The id must be a single token with
no whitespace or punctuation — `{#fig:Some FIle}` (a space) doesn't error, it
silently breaks: Pandoc rejects the *entire* attribute list as malformed and leaves
literal, broken text (`{#fig:Some FIle}` verbatim) in the built page, with the figure
reverting to a plain unnumbered image and any `[@fig:Some FIle]` reference resolving
to nothing. The editor auto-generates a safe 4-character id and lets you insert a
reference by picking the figure's caption from a list, rather than typing the id
anywhere. If you must hand-type one, keep it to lowercase letters, digits, and
hyphens only.

### Referencing a figure in another chapter

The "Figure ref" popover's chapter dropdown isn't limited to "This chapter" — pick
any other chapter first, then pick one of its figures, the same way you'd pick a
figure in the current chapter. This produces a real link that jumps to the target
chapter's page and lands on the right figure, reading "fig. 3.2" the same way a
same-chapter reference does. Don't hand-type this form: unlike a same-chapter
`[@fig:a1b2]`, it isn't pandoc-crossref citation syntax (pandoc-crossref can only
resolve a label within its own chapter's single pandoc invocation) — it's a plain
link tagged `{.figure-link}` that the static-site build resolves in a second pass,
once every chapter (including the target) has been built and its figures' real
numbers are known.

## Other languages

Mark any passage that isn't in English so screen readers pronounce it in the right
language (WCAG 3.1.2). For a phrase, use a span; for whole paragraphs, a fenced div:

```markdown
As Cicero put it, [Nam ipsum *Latine* loqui]{lang=la} is no great thing.

::: {lang=fr}
Mettez votre nez dans vos affaires.
:::
```

Use the most specific language code: `la` Latin, `grc` Ancient Greek, `el` Modern Greek,
`fr`, `de`, `it`, `es`, `he`. Don't mark loanwords that are normal in English (et cetera,
faux pas), proper names, or the titles of works.

## Building and previewing

Use the "Availabooks" panel's **Build Preview** (or the Command Palette equivalent)
after saving chapter edits — it doesn't auto-rebuild on save. From a terminal (or an
AI agent without VS Code), the `availabooks` CLI in `tools/author/cli` does the same:
`availabooks check` lints for the silent breakages described above (unknown
`.book-link` ids, dangling `[@fig:...]` references, malformed `{#fig:...}` ids,
unpaired footnotes, missing images), `availabooks render <chapter>` prints one
chapter as built, and `availabooks build` builds the whole site (`availabooks serve`
then serves it at a local URL). The CLI also covers the rest of the extension:
`publish` puts the book online, `draft save|merge|discard` shares your
work, and `chapter`, `image`, `assessment`, `info`, `audio` and `access` manage the
book — run `availabooks --help`. **pandoc-crossref must
be installed and on PATH, matching your pandoc version exactly** (release binaries
are pinned to a specific pandoc + pandoc-types version — see
[pandoc-crossref's releases](https://github.com/lierdakil/pandoc-crossref/releases)),
or *every* chapter build fails outright, not just ones with figures — the filter runs
unconditionally on every chapter.
