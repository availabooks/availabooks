## Callout boxes

A fenced div, `::: {.class} ... :::`, tagged with one of these classes:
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

A div can also carry arbitrary attributes beyond a class, e.g. an AI-conversation
block: `::: {.ai-conversation prompt="Write a SQL statement..."} ... :::` — the
`prompt` text becomes a clickable "send to AI" affordance on the block's first
blockquote at build time.

A GitHub alert (`> [!NOTE]`, `[!TIP]`, `[!IMPORTANT]`, `[!WARNING]`, `[!CAUTION]`)
also becomes a box: NOTE and IMPORTANT a `.note`, TIP a `.tip`, WARNING and CAUTION
a `.caution`. Write the `:::` form in new text.
