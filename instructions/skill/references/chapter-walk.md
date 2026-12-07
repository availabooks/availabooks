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
