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

Add a `#fig:<id>` attribute right after the image to make it a **numbered** figure:

```markdown
![The old ledger, showing double-entry accounts.](images/ledger.png){#fig:a1b2}
```

The build numbers formal figures in order within each chapter and prefixes the
chapter number, so this renders as "Figure 6.1: The old ledger..." in chapter 6,
"Figure 1.1" in chapter 1, and so on (in an appendix, "Figure A.1"). Reference it
from anywhere else in the *same* chapter with:

```markdown
As shown in [@fig:a1b2], double-entry bookkeeping was standard.
```

which renders as a real hyperlink reading "fig. 6.1" pointing back at the figure.
`[@Fig:a1b2]` reads "Fig. 6.1" (for the start of a sentence), `[-@fig:a1b2]` gives
just the number, and `[@fig:a1b2; @fig:c3d4]` reads "figs. 6.1, 6.2".

**Pick ids carefully.** Make each id a short random token of 4 lowercase letters
and digits (`a1b2`, `k7mq`), unique within the book, and never reuse one. The id
must be a single token with no whitespace or punctuation other than hyphens —
`{#fig:Some FIle}` (a space) doesn't error, it silently breaks: Pandoc rejects the
*entire* attribute list as malformed and leaves literal, broken text
(`{#fig:Some FIle}` verbatim) in the built page, with the figure reverting to a plain
unnumbered image and any `[@fig:Some FIle]` reference resolving to nothing. A
reference to an id that doesn't exist renders as a bold "¿fig:id?"; the preview's
check in Author Tools lists both problems.

### Referencing a figure in another chapter

A `[@fig:...]` reference only resolves within its own chapter. To point at a figure
in another chapter, write a plain link to the target chapter's id plus the figure
id, tagged `{.figure-link}`:

```markdown
See [the ledger](building-the-ledger#fig:a1b2){.figure-link}.
```

The build resolves it in a second pass, once every chapter has been built and its
figures' real numbers are known, so it lands on the right figure and reads
"fig. 3.2" the same way a same-chapter reference does.
