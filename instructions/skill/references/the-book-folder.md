## The book folder

```text
<book repository>/
  AGENTS.md        instructions for AI assistants, for this book only
  CLAUDE.md        one line: @AGENTS.md
  config.json
  chapters/
    01-some-slug.md
    02-another-slug.md
  images/
    some-figure.png
  assessments/     graded assignments, if the book has any
  .claude/skills/availabooks/   this guide (kept current by Author Tools)
  .github/workflows/            publishing workflows (installed by Author Tools)
```

- `config.json`'s `versions.<name>.chapters` array declares each chapter's `id`,
  `title`, and published `filename` (e.g. `"4.html"`). `id` just needs to be a unique
  **suffix** of that chapter's `.md` basename — `"introduction"` matches
  `01-introduction.md`. This `id` is what `.book-link` references and `config.json`
  itself key off of; renaming a chapter file without updating a stranded `id` breaks
  both silently, so when you rename a chapter file, check its `id` still matches.
- **Appendices.** Add `"appendix": true` to a chapter entry to make it an appendix.
  Appendices are lettered by their order among the version's appendices ("Appendix A",
  "Appendix B"), not numbered, so their `filename` can be anything (e.g.
  `"appendix-a.html"`). Their `##` sections are left unnumbered, their formal figures
  read "Figure A.1", and a `.book-link` to one reads "Appendix A. Title". List them
  after the regular chapters.
- **Narration voices.** A book that reads itself aloud (`"audioEnabled": true`) names the
  voices it is narrated with in `config.json`:
  `"narration": { "voices": { "heading": "<voice id>", "body": "<voice id>" }, "speed": 1 }`.
  `heading` reads headings, callouts and learning objectives; `body` reads everything
  else; `speed` (0.5 to 2) is optional. The ids name their voice service
  (`"voicewave:<id>"`) and are chosen in Author Tools' Narration tab, so leave them to
  the author rather than guessing one. A new
  voice is used for clips made from then on; existing clips keep the voice they were
  made with until they are made again.
- **Never write a real `# H1`** in a chapter body — the build injects its own
  top-level heading from `config.json`'s chapter `title`. Start straight into prose or
  a `##` section.
- `##` (H2) headings become that chapter's sub-navigation entries and get
  auto-numbered at build time — so a
  chapter's H2s render as "4.1", "4.2", etc. Don't number them yourself. Use them
  generously for anything a reader would want to jump straight to.
- **About the Author(s).** Every book's table of contents ends with an "About the Author"
  (or "Authors") section: each name in `config.json`'s `authors`, in that order, with a
  photo and bio from `authorBios`, keyed by the same name:
  `"authorBios": { "Ada Lovelace": { "photo": "ada-lovelace.jpg", "bio": "Ada teaches ..." } }`.
  `photo` is a file in `images/` (a square-ish head shot; it's shown in a circle); `bio` is
  markdown (paragraphs, *emphasis*, links), a few sentences in the third person. Both are
  optional: an author without them gets a silhouette and just their name. The name must
  match the `authors` entry exactly. Never invent a bio: ask the author for the facts,
  draft it, and let them check it. Author Tools' Book details edits these too.
- Images referenced from chapter markdown live in the book's own `images/` folder and
  are written as `images/<fileName>` (relative, no leading `./` or `/`) — see
  "Images and figures" below. (An older convention in some imported books hotlinks
  external URLs directly instead; don't use that for new content.)

### Book-specific instructions (`AGENTS.md`)

Every book has its own `AGENTS.md` in its root, with instructions for AI assistants
that apply to that book only. **Read it before writing or editing anything in the
book.** Where it and this guide disagree, `AGENTS.md` wins for that book.

- It's the place for anything true of one book and not the platform: who the book is
  for, its tone, its terminology, how its chapters are structured, its running cases
  or examples, which files are reference material (outlines, case data), and things
  never to do.
- `CLAUDE.md` next to it contains just `@AGENTS.md`, so Claude Code loads the same
  file other assistants (Cursor, Codex, Copilot) read. Keep it that one line, and put
  everything in `AGENTS.md`.
- Author Tools' New Book creates both files with a short starter `AGENTS.md`. If a
  book is missing them, create them the same way.
- A brand-new book's starter `AGENTS.md` opens with a "Start here" section: interview
  the author (title, description, number of chapters, the class it supports and how
  many weeks that runs, and how AI should be used in the book), then create one
  chapter file per planned chapter holding just a summary of what it will cover.
  Follow it before anything else, and delete the section once it's done.
- When an author gives you a rule that should hold for the whole book ("always call
  them *learners*", "every chapter ends with a summary"), offer to add it to that
  book's `AGENTS.md` so the next session follows it too.
- Neither file is published. The build reads only `chapters/`, `assessments/` and
  `images/`, so other working files (an outline, a `reference/` folder) can sit in
  the book root as well. Mention them in `AGENTS.md` so assistants know they exist.
