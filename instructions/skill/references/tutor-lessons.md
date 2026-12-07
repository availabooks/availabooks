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

**Narration.** Each `say` line is narrated in Author Tools' Audio tab and stored on
the book's `audio` branch; the preview lists the lines that have no narration yet. A
line only needs narrating again when its wording changes. Without audio the lesson
still plays, silently, with the same timeline, and the movie bar shows a "no
narration" badge.

**Adding a new tool** takes an adapter, which is platform work: ask the Availabooks
team rather than writing one in a book.
