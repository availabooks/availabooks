## Footnotes

Standard Pandoc footnotes, scoped to one chapter: `[^1]` inline, `[^1]: definition
text` grouped at the bottom of the *same* chapter file (after a `---` thematic break
if there's other trailing content). Renumber locally per chapter (1, 2, 3, ...), not
against the source's global numbering. Keep every `[^n]` paired with exactly one
`[^n]:` in the same file.
