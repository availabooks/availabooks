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
