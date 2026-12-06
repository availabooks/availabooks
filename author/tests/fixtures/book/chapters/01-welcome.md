---
_$_import: monaco, knowledge-check, abby
---

::: {.objectives}
- Read a chapter
- Follow a [link to figures](figures){.book-link}
:::

## Getting started

This paragraph has a footnote.[^1] It's "quoted" -- with dashes, and [Latin text]{lang=la}.

::: {.k7m}
Variables hold values. You change a variable's value with =.
:::

::: {.note}
A note callout with **bold** text.
:::

::: {.full}
Only the full version shows this paragraph.
:::

::: {.short}
Only the short version shows this paragraph.
:::

See the coat in [fig. 1](figures#fig:coat){.figure-link} for details.

```{.code #greet environment="browser"}
// Write a function called add
```

::: {.tutor}
- say: "Let's write a function that adds two numbers."
- type: { text: "function add(a, b) {\n  return a + b;\n}" }
  say: "We start with the function keyword, then name it add."
- run: {}
:::

::: {.act}
- type: { on: "#greet", text: "console.log(1)" }
- run: { on: "#greet" }
:::

## Second section

Mr. Smith arrived at 3 p.m. on the train. He was tired. Dr. Jones met him at the station, and they walked to the inn together while it rained.

[^1]: The footnote's text.
