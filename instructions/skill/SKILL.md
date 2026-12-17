---
name: availabooks
description: How to write and edit an Availabooks book (Pandoc-markdown chapters, config.json, figures, callouts, quizzes, simulators, tutor lessons, narration). Use whenever you change anything in this book repository's chapters/, images/, assessments/ or config.json, or plan new chapters.
---

# Writing and editing an Availabooks book

This repository is one book. Its chapters are **Pandoc markdown with a small set of
house conventions**, and the author turns them into the finished, interactive book
with **Author Tools** (https://author.availabooks.org), a web app that previews,
checks, stages and publishes it. You write; the author previews and publishes.

Before writing or editing anything, read the book's own `AGENTS.md` in the
repository root. Where it and this guide disagree, `AGENTS.md` wins for this book.

## How the work flows

- **Branches.** `manuscript` is the book's main branch. Do your work on your own
  branch (Claude Code on the web makes one for each session) and push it. The
  author opens that branch in Author Tools to preview it, merges it into
  `manuscript` there, and stages `manuscript`: Author Tools builds it and puts it
  on the book's GitHub Pages. For a book on availabooks.org that's a staged copy
  the author can review and share, and Publish then puts it on availabooks.org.
- **Pushing publishes nothing.** Only the author's Stage and Publish buttons in
  Author Tools build the book and put it online. A push, even to `manuscript`,
  changes only the source.
- **Don't touch these** unless the author asks you to, by name:
  - the `site` branch (the staged build, which Stage replaces each time) and the
    `published` branch (the build on availabooks.org, which Publish moves);
  - the `audio` branch (recorded narration, managed in Author Tools' Audio tab);
  - merging into `manuscript`, which the author does in Author Tools;
  - `.claude/skills/availabooks/` (this guide, which Author Tools keeps current;
    a change here is overwritten by the next update, so put book-specific rules in
    `AGENTS.md`);
  - `.github/workflows/` (installed by Author Tools to put the book on GitHub Pages).
- **You can't build the book here.** The build runs in the author's browser. So
  check your own work against the list below before you finish, and then tell the
  author what you changed and that they can preview the branch in Author Tools,
  whose Check panel lists any problem with the file and line.

## Silent breakages to check for

These don't stop the build; they just come out wrong on the page. Check every one
you might have touched:

- every `.book-link` href is a chapter `id` in `config.json` (see
  `references/cross-chapter-references.md`);
- every `[@fig:id]` has a matching `{#fig:id}` image **in the same chapter**, and
  every figure id is a single token of letters, digits and hyphens (see
  `references/images-and-figures.md`);
- every `{.figure-link}` points at a real chapter id and figure id;
- every `[^n]` has exactly one `[^n]:` definition in the same file;
- every image path (`images/...`) names a file that exists, with the same case;
- no chapter has a `# H1` heading (the build adds the title);
- a renamed chapter file still ends with its `id` from `config.json`;
- every component a chapter uses is listed in its `_$_import` front matter line.

## The essentials

- Chapters live in `chapters/` as `NN-slug.md`, and `config.json` lists them under
  `versions.<name>.chapters` with an `id` (a suffix of the file name), a `title` and
  an output `filename`. See `references/the-book-folder.md`.
- Start a chapter with prose or a `##` section, never a `#` heading. `##` sections
  are numbered by the build (4.1, 4.2, ...), so don't number them yourself.
- Images go in `images/` and are written `images/<name>` (no `./`, no leading `/`).
  Keep each one small (well under 1 MB): the published book must stay under 1 GB.
- Readers' interactive pieces (quizzes, code editors, SQL, simulators, spoken
  practice) are turned on per chapter in front matter:

  ```markdown
  ---
  _$_import: monaco, recap
  ---
  ```

## Markdown you may write out of habit

The build also reads markdown that AI assistants commonly write, so these don't
break a chapter. Prefer the house form in the second column when you write new text:

| You wrote | It becomes | House form |
| --- | --- | --- |
| `> [!NOTE]`, `> [!TIP]`, `> [!IMPORTANT]`, `> [!WARNING]`, `> [!CAUTION]` | A note, tip or caution box (IMPORTANT is a note; WARNING and CAUTION are cautions) | `::: {.note}`, `::: {.tip}`, `::: {.caution}` (see `references/callout-boxes.md`) |
| `\(…\)` and `\[…\]` holding TeX | Math, like `$…$` and `$$…$$` | `$…$` and `$$…$$` |
| `- [ ]` and `- [x]` | A checklist | the same |
| `~~words~~` | Struck-out words | the same |
| `Term` then `: definition` | A definition list | the same |
| A `mermaid` code fence | Shown as code, not drawn | an image in `images/` |

Citations (`[@smith2020]`, other than `[@fig:…]`), raw LaTeX blocks and grid tables
aren't supported: write the reference out, and use pipe tables (or an HTML table when
cells span rows or columns).

## References

Read the file for whatever you're about to write; each one has the full format.

| File | Covers |
| --- | --- |
| `references/the-book-folder.md` | The repository's files, `config.json` chapters, appendices, headings, `AGENTS.md` |
| `references/components.md` | Every interactive component, how to turn it on, with an example |
| `references/callout-boxes.md` | `:::` divs: objectives, notes, warnings, AI conversation blocks |
| `references/footnotes.md` | Footnotes |
| `references/images-and-figures.md` | Images, numbered figures, figure references |
| `references/cross-chapter-references.md` | Links to other chapters (`.book-link`) |
| `references/conversation-practice.md` | Spoken conversation practice blocks |
| `references/interview-practice.md` | Interview practice (EPIC) |
| `references/recap.md` | RECAP knowledge checks, and writing them when asked |
| `references/muse-simulator.md` | The Muse phone simulator |
| `references/excel-simulator.md` | The Excel simulator (Simmy) |
| `references/tutor-lessons.md` | Narrated tutor lessons that drive a tool |
| `references/chapter-walk.md` | Acts that move the page while narration plays |
| `references/other-languages.md` | Text in other languages |
