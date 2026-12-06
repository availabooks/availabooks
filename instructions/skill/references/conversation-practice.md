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
