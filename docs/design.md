# AvailaBooks Design

Dec 7, 2026 · @Gove Allen

AvailaBooks is a nonprofit publisher of free textbooks. Authors write books for their own classes, with their own AI
assistant, in one GitHub repository per book; readers read them free at availabooks.org or on a book's own GitHub
Pages. AvailaBooks licenses book content to for-profit course providers for a fee that keeps it running and pays
authors a share when their course is licensed. AvailaBooks never grades: practice in a book is ungraded, and grading
belongs to a separate project.

Code: this repo (GitHub: `availabooks/availabooks`). Its [README](https://github.com/availabooks/availabooks/blob/main/README.md)
lists the folders, how to work on them and the workflows. This doc covers the whole repo: what it is for, the choices
behind it, how it fits the other projects, and what is still open. [author.md](author.md) covers the author app and
[site.md](site.md) availabooks.org; [reader-state.md](reader-state.md) is how the reader keeps a reader's data. Status
as of Dec 7, 2026.

## Where it runs

| Address | What | Hosting |
| --- | --- | --- |
| author.availabooks.org | The author app (`author/`) | This repo's GitHub Pages |
| availabooks.org | Every listed book, the reader's system files (`/dev/`, `/stable/`), the catalog | One assets-only Cloudflare Worker on the availabooks@gmail.com account, Workers Free plan |
| audio.availabooks.org | Narration clips | R2 bucket `availabooks-audio`, a copy of each book repo's `audio` branch |
| `<owner>.github.io/<book>/` | A book published to its own GitHub Pages | The book repo |

Readers' notes and settings live in their own Google Drive (through Teather) or their own useMyCloud hub; AvailaBooks
keeps none of it.

## The pieces

| Folder | What it does |
| --- | --- |
| `runtime/` | What every book page loads: the template, styles, `system.js`, the reader store, notes, narration and the practice components. `system/` is served as `/dev/`; `stable/` is a frozen copy of the last stable files from availabooks/book-tools; `modules/` holds the sources Vite bundles into `system/` |
| `build/` | The book build library: book files in, site files out, with pandoc.wasm. Runs in the author's browser and in Node |
| `author/` | The author app: preview any branch, merge into `manuscript`, publish, keep the book's AI instructions current, narrate ([author.md](author.md)) |
| `site/` | Assembles and deploys availabooks.org from the listed books' `site` branches ([site.md](site.md)) |
| `instructions/` | What AI assistants follow when writing a book, installed into book repos, and the workflows Publish installs |
| `extension/` | The VoiceWave Narration Chrome extension |

## How it works

1. The author's assistant pushes work to a branch of the book repo. In the author app the author previews it (the
   same build as publishing, in the browser) and merges it into `manuscript`.
2. **Publish** builds `manuscript` and replaces the book's `site` branch with the result, with a `build.json` saying
   what it was built from and for. A book not in the catalog then deploys to its own GitHub Pages.
3. For a book listed in `site/catalog.json`, availabooks.org's deploy workflow notices the new `site` commit at its
   next 10-minute check, copies the branch, adds a Pagefind index, deploys, and copies new narration to R2. The author
   app says when the next check is and when the book is live.

## Design choices

- **One repo for runtime, build, author app and deployer.** They change together; in three repos (book-tools,
  author-tools, site) that meant dev and stable copies, scripts reaching into each other's checkouts, and two
  builders. Books stay in their own repos because authors own them.
- **One build.** The browser build is the preview and what readers get; nothing rebuilds a book later.
- **Static, free at any size.** availabooks.org is static files with no Worker script, so reading costs no Worker
  requests on Cloudflare's Free plan. Nothing a reader does needs an AvailaBooks server.
- **The catalog is the gate, and book repos hold no AvailaBooks secrets.** Listing a book is a pull request to
  `site/catalog.json`. availabooks.org polls the listed books' public `site` branches instead of being told to deploy:
  GitHub's `repository_dispatch` needs a token with Contents: write here, which would have let anyone with write access
  to any listed book push to the runtime and the author app.
- **No grading.** Practice is checked in the browser and kept in the reader's own storage.

## How it fits the other projects

- **[Teather](https://github.com/availabooks/teather/blob/main/docs/design.md)** and
  **[useMyCloud](https://github.com/availabooks/useMyCloud/blob/main/docs/design.md)** are where readers keep their
  data (`runtime/system/reader-store.js`); the author app can keep an author's GitHub token, encrypted, in their
  useMyCloud hub.
- **[AvailaBooks and PrivaCourse](https://github.com/theGove/ed-tech-design/blob/master/availabooks-privacourse-integration.md)**
  covers licensing books to courseware providers, who run assessments on their own copies.
- **availabooks/app** (accounts and courses) is being retired once the grading project has what it needs;
  **availabooks/book-tools** is replaced by this repo and archived.

## Status and history

| Date | What changed |
| --- | --- |
| 7 Dec 2026 | Repo created from availabooks/author-tools and availabooks/site (with history) and book-tools' runtime. author.availabooks.org and availabooks.org deploy from here; availabooks.org publishes `site` branches on a 10-minute schedule. Book betas (a `beta` branch built by book-tools for GitHub Pages) dropped: the author app's preview and a quick publish do that job |

## Planned

- **Shareable drafts of a listed book** (wanted Dec 2026, not started). An author of a book destined for
  availabooks.org needs an address on GitHub to share before it's published there; today Preview works only in their
  own browser, and the old `beta` branch is gone. Sketch: an Author Tools action that builds a chosen branch with
  `target: "pages"` (narration from the `audio` branch) into a separate branch, say `draft-site`, and deploys it to
  the book repo's GitHub Pages with the existing `pages.yml` flow, so `<owner>.github.io/<book>/` shows the draft.
  The build should mark the pages as a draft (a banner, `noindex`) and link to the published copy. availabooks.org
  ignores it, since it only copies `site`. To settle: one draft per book or one per branch, and whether the deploy
  workflow takes the branch as an input or a second workflow file.

## Open questions

- **Self-contained books.** Copy a fixed version of `runtime/` into each `site` branch, so one build works on
  availabooks.org, GitHub Pages and at a course provider, and `/dev/` and `/stable/` go away?
- **Practice events.** What should the runtime announce (attempts, "check my work" results) so the grading project can
  wrap a licensed copy without AvailaBooks storing grades?
- **Licensing metadata.** Authors, revenue split and license terms in each book's `config.json`, and a `licensing.md`
  saying what a course provider receives.
