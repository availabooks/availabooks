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
