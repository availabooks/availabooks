# availabooks.org Design

Dec 7, 2026 · @Gove Allen

This repo builds and deploys **availabooks.org**, the public home of AvailaBooks' free textbooks: every published
book, the reader's system files and the catalog home page. Each book lives in its own GitHub repo; this repo gathers
them into one static site on Cloudflare. A reader pays nothing, and so does AvailaBooks, however many people read.

Code: this repo (GitHub: `availabooks/site`). Its [README](https://github.com/availabooks/site/blob/main/README.md)
covers publishing, running it yourself, GitHub secrets and limits. This doc covers what the site is for, the choices
behind it, how it fits the other projects, and what is still open. Status as of December 2026.

## Where it runs

| Address | What it serves | From |
| --- | --- | --- |
| `availabooks.org/` | Home page, generated from `catalog.json` | `scripts/pages.mjs` |
| `availabooks.org/catalog.json` | The published books, for other tools | `scripts/pages.mjs` |
| `availabooks.org/<slug>/` | Each book | The book repo's `manuscript` branch, built with `availabooks ci-build` |
| `availabooks.org/dev/`, `/stable/` | The reader's system files (scripts, styles) | `availabooks/book-tools` |
| `audio.availabooks.org/audio/<slug>/<id>.mp3` | Narration clips | R2 bucket `availabooks-audio`, a copy of each book repo's `audio` branch |

The site is one Cloudflare Worker (`availabooks-site`) with static assets and **no script**, on the
availabooks@gmail.com Cloudflare account. Builds run on GitHub Actions.

## The pieces

| Piece | What it does |
| --- | --- |
| `catalog.json` | The list of published books: `{ slug, repository }`. Titles, authors and chapter counts come from each book's own `config.json` |
| `scripts/assemble.mjs` | Builds the whole site into `dist/`: each listed book, the system files and the generated pages. Reuses a book's cached build when neither its `manuscript` commit nor the tools that build it have changed |
| `scripts/pages.mjs` | Renders the home page, the 404 page and the public `catalog.json` |
| `scripts/audio.mjs` | After each deploy, copies new narration clips to R2 and deletes clips a book's `audio` branch dropped, using a list kept beside them instead of listing the bucket |
| `.github/workflows/deploy.yml` | Assembles and deploys on a book publish, a system-files update, a change to this repo's catalog or scripts, or by hand |

## How it works

1. An author pushes to a book repo's `manuscript` branch. The book repo's `publish.yml` workflow sends
   `book-published` to this repo (`repository_dispatch`, with a `SITE_DISPATCH_TOKEN` secret in the book repo).
   book-tools sends `system-files-updated` the same way when the reader's files change.
2. The deploy workflow checks out book-tools (with `BOOKS_TOKEN`, which can read every book repo and book-tools),
   installs pandoc and pandoc-crossref, and runs `assemble.mjs`. Builds are cached per book, `manuscript` commit and
   tools hash.
3. `wrangler deploy` publishes `dist/` as static assets, then `audio.mjs` brings R2 in step with the `audio` branches.

Listing a new book is a pull request adding it to `catalog.json`; taking one down is removing it.

## Design choices

- **Static assets with no Worker script.** Requests never invoke a Worker, so they're free and don't count toward the
  Workers Free plan's 100,000 requests a day. The limits that matter are 20,000 files per deploy and 25 MiB per file;
  `assemble.mjs` stops above 19,000 files.
- **Books live in their own repos.** Authors work in a book repo and publish by pushing its `manuscript` branch; anyone
  who can push there can publish. This repo only decides which books are listed.
- **The whole site is rebuilt on every deploy,** so it always matches the catalog, but unchanged books reuse their
  cached build, so a deploy stays fast.
- **Narration lives in git, served from R2.** A book's `audio` branch is the source; R2 holds a copy because the site's
  assets can't hold every clip within the file limits. Clip ids are content hashes, so a clip never changes and can be
  cached for a year.
- **Per-repo secrets.** On GitHub's free plan, organization secrets don't reach private repos, so each book repo carries
  its own dispatch token.

## How it fits the other projects

- **The rest of AvailaBooks.** book-tools (`availabooks/book-tools`) provides the author tools that build each book and
  the reader's system files. author-tools (`availabooks/author-tools`, author.availabooks.org) is the web app where
  authors preview, publish and manage narration; it replaces audio-manager (`availabooks/audio-manager`), which records
  narration into a book's `audio` branch. The platform app
  (`availabooks/app`, app.availabooks.com) handles accounts and courses. None of these has joined the family yet.
- **[Teather](https://github.com/availabooks/teather/blob/main/docs/design.md).** availabooks.org is a registered
  Teather site (with AvailaBooks' GitHub Pages betas), so the reader can save readers' notes and settings in their own
  Google Drive.
- **[Free Study Tools](https://github.com/theGove/ed-tech-design/blob/master/free-study-tools.md)** plans study features
  for the reader on students' useMyCloud hubs, with Teather as the second free option.
- **[AvailaBooks and PrivaCourse](https://github.com/theGove/ed-tech-design/blob/master/availabooks-privacourse-integration.md)**
  covers AvailaBooks licensing its books to courseware providers.

## Status and history

| Date | What changed |
| --- | --- |
| 4 Dec 2026 | availabooks.org as a static site built from book repos; `authoring-chapters.md` at the site root; rebuild a book when its build tools change |
| 5 Dec | Narration copied from book repos' `audio` branches to R2 after each deploy; Fithian's Journal & Letters listed |

Listed books: Interpretation (`availabooks/interpretation`) and Fithian's Journal & Letters (`availabooks/fithian`).

## Open questions

- **Build from `manuscript` or copy `site`?** [Author Tools](https://github.com/availabooks/author-tools/blob/main/docs/design.md)
  now builds each book in the browser, publishes the result to the book's `site` branch, and its `availabooks.yml`
  workflow expects availabooks.org to copy and index that branch. `assemble.mjs` still builds `manuscript` with
  book-tools' `availabooks ci-build`, so a listed book is built twice, by two builders, and the published copy may
  differ from the author's preview.
- **Running it locally needs book-tools at `../tools`** (or `--tools <path>`). The default assumes a sibling checkout;
  should it be a dependency instead, or fetched by the script?
- **Growth.** Past roughly 190 typical books the site nears Cloudflare's 20,000-file limit per deploy. What then: fewer
  files per book, a paid plan, or serving books from R2?
