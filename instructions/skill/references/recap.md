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
