# AvailaBooks Author Tools Design

Dec 7, 2026 · @Gove Allen

Author Tools is a web app at **author.availabooks.org** for writing an AvailaBooks book with nothing installed. The
author writes with their own AI assistant (such as Claude Code on the web), which edits the book's GitHub repository.
In Author Tools the author previews any branch, merges and publishes, keeps the book's AI instructions current, and
records narration. It replaces the VS Code extension (`book-tools/author/vscode`) and the audio manager.

Code: this repo (GitHub: `availabooks/author-tools`). Its [README](https://github.com/availabooks/author-tools/blob/main/README.md)
covers the publish flow step by step, the files, the AI instructions and how to work on it; `build/index.js` describes
the build library. This doc covers what the app is for, the choices behind it, how it fits the other projects, and
what is still open. Status as of December 2026.

## Where it runs

- **author.availabooks.org**: static files on GitHub Pages, deployed by `.github/workflows/deploy.yml` on pushes to
  `main` that change anything outside `docs/` and `AGENTS.md`.
- Everything runs in the author's browser. It talks only to GitHub (REST and Git Data APIs, with the author's own
  token), to availabooks.org for page templates and the catalog, and optionally to the author's useMyCloud hub.

## The pieces

| Piece | What it does |
| --- | --- |
| The app (`index.html`, `js/app.js`) | Sign-in with a GitHub token; book list; a book's Preview, Publish, AI instructions and Audio tabs; New book |
| `build/` | **The book build library**: book files in, site files out, with pandoc.wasm. Runs unchanged in a browser (a Web Worker here) and in Node (tests, `scripts/build-local.mjs`) |
| `sw.js` | A service worker that serves built previews from Cache Storage to an iframe |
| `js/publish.js`, `js/github.js` | The publish flow: merge into `manuscript`, build, replace the `site` branch in one commit, start the book's workflow |
| `instructions/` | What AI assistants follow: the house writing guide (`skill/`, installed in each book as `.claude/skills/availabooks/`), the managed block of each book's `AGENTS.md`, and a new book's starter files |
| `templates/workflows/` | The workflows Author Tools installs in book repos: `pages.yml` (GitHub Pages for any book) and `availabooks.yml` (for listed books: records the publish; availabooks.org picks up the `site` branch on its own) |
| `js/audio/`, `extension/` | Narration: the clip list and commit queue for a book's `audio` branch, and the VoiceWave Narration Chrome extension that sends clips to the Audio tab |
| `js/vault.js` | Optionally keeps the author's GitHub token in their own useMyCloud hub (below) |

## How it works

1. The author's AI assistant pushes its work to a branch of the book repo.
2. **Preview** downloads that branch, builds the whole book in a Web Worker, and shows it; a check panel lists broken
   links, figure references and missing images, linked to their lines.
3. **Merge into manuscript** is a separate step on the Publish tab.
4. **Publish** builds `manuscript` the same way, replaces the `site` branch with the result (one commit, no history;
   unchanged files reuse their blobs), then starts the book repo's workflow: `pages.yml` deploys the book's own GitHub
   Pages with a search index; for a listed book, availabooks.org picks up the `site` branch within about 15 minutes.

## Design choices

- **Nothing to install.** Authors need a browser, a GitHub account and an AI assistant. The VS Code extension and the
  separate audio manager were retired in favour of this one page.
- **One build for every copy.** The build that makes the preview is the build that's published, to the book's own
  GitHub Pages and to availabooks.org alike, so the preview is exact and no CI runs pandoc. The `site` branch is the
  hand-off: Author Tools writes it, and every host copies it. Golden tests compare the build with the old pandoc +
  pandoc-crossref builder's output.
- **The author's AI does the writing.** Author Tools doesn't edit prose; it keeps the house guide and each book's
  `AGENTS.md` block current (versioned, so books show "out of date" and update with one commit), and checks and
  publishes what the assistant wrote.
- **GitHub is the backend.** Books, their built sites and their narration are branches of the book repo (`manuscript`,
  `site`, `audio`). The app has no server and no database of its own.
- **The token stays with the author.** It is kept in the browser, or encrypted in the author's own useMyCloud hub, never
  on an AvailaBooks server.
- **Docs don't deploy the app.** The deploy workflow ignores `docs/**` and `AGENTS.md`, so design-doc edits never
  republish author.availabooks.org.

## How it fits the other projects

- **[availabooks.org](https://github.com/availabooks/site/blob/main/docs/design.md)** (`availabooks/site`). For listed
  books, availabooks.org notices the new `site` branch within about 15 minutes (it checks every 10) and publishes the book's `site` branch: the build made here (decided December 2026; see One build for
  every copy).
- **[useMyCloud](https://github.com/availabooks/useMyCloud/blob/main/docs/design.md).** `js/vault.js` uses the
  useMyCloud client SDK (vendored in `js/vendor/usemycloud.js`, version 0.5.0) with `encrypt: true`, so the author's
  GitHub token follows them to any browser while their hub stores only ciphertext. The grant is tied to the origin
  https://author.availabooks.org, which serves nothing else. Pasting a token stays the main way in.
- **book-tools** (`availabooks/book-tools`, not joined yet) provides the reader's system files and the component
  registry that `scripts/write-components.mjs` turns into the guide's `references/components.md`. Its author tools
  (`availabooks ci-build`) are a second, older book builder, which availabooks.org still uses.
- **audio-manager** (`availabooks/audio-manager`, not joined yet) is replaced by the Audio tab; both write the same
  `audio` branch layout (`<id>.mp3` clips plus `clips.json`).

## Status and history

| Date | What changed |
| --- | --- |
| 5 Dec 2026 | Author Tools: preview, publish and narrate books in the browser; New book chooses the owner; merging separated from publishing; voice recorded per narration clip; useMyCloud SDK 0.5.0 (connect with a phone) |
| 7 Dec | Joined the project family; deploys skip doc-only changes. Decided: the `site` branch is what every host publishes |

## Still to do elsewhere

- **availabooks.org must switch to the `site` branch.** Decided December 2026, not built yet: its `assemble.mjs` still
  clones each book's `manuscript` branch and builds it with book-tools' `availabooks ci-build`. Until it switches, a
  listed book is built twice and readers may see a copy that differs from the preview. The work is listed in
  availabooks.org's design doc (Publishing a book). Nothing changes in Author Tools.

## Open questions

- **Retiring the old paths.** When do the VS Code extension in book-tools and the audio manager stop being supported?
