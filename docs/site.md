# availabooks.org Design

Dec 7, 2026 · @Gove Allen

This repo builds and deploys **availabooks.org**, the public home of AvailaBooks' free textbooks: every published
book, the reader's system files and the catalog home page. Each book lives in its own GitHub repo; this repo gathers
them into one static site on Cloudflare. A reader pays nothing, and so does AvailaBooks, however many people read.

Code: `site/` in availabooks/availabooks (see [design.md](design.md) for the whole repo). Its [README](https://github.com/availabooks/availabooks/blob/main/site/README.md)
covers publishing, running it yourself, GitHub secrets and limits, as the code works today. This doc covers what the
site is for, the choices behind it, where it is heading, how it fits the other projects, and what is still open.
Status as of December 2026.

## Where it runs

| Address | What it serves | From |
| --- | --- | --- |
| `availabooks.org/` | Home page, generated from `catalog.json` | `scripts/pages.mjs` |
| `availabooks.org/catalog.json` | The published books, for other tools | `scripts/pages.mjs` |
| `availabooks.org/<slug>/` | Each book | The book repo's `published` branch: the build the author staged and then published in Author Tools (see Publishing a book) |
| `availabooks.org/dev/`, `/stable/` | The reader's system files (scripts, styles) | `runtime/system/` and `runtime/stable/` (frozen) in availabooks/availabooks |
| `audio.availabooks.org/audio/<slug>/<id>.mp3` | Narration clips | R2 bucket `availabooks-audio`, a copy of each book repo's `audio` branch |
| `publish.availabooks.org` | Starts a deploy when an author publishes | `publisher/`, a small Worker script |

The site is one Cloudflare Worker (`availabooks-site`) with static assets and **no script**, on the
availabooks@gmail.com Cloudflare account. publish.availabooks.org is a second Worker there (`availabooks-publisher`),
called only when an author publishes, so reading never runs a script. Builds run on GitHub Actions.

## The pieces

| Piece | What it does |
| --- | --- |
| `catalog.json` | The list of published books: `{ slug, repository }`. Titles, authors and chapter counts come from each book's `published` branch (`build.json`) |
| `scripts/assemble.mjs` | Puts the whole site together in `dist/`: each listed book, the system files and the generated pages. It copies each book's `published` branch, drops its own `audio/` folder (narration comes from R2), adds a Pagefind index, and caches that per commit and Pagefind version |
| `scripts/pages.mjs` | Renders the home page, the 404 page and the public `catalog.json` |
| `scripts/audio.mjs` | After each deploy, copies new narration clips to R2 and deletes clips a book's `audio` branch dropped, using a list kept beside them instead of listing the bucket |
| `scripts/changed.mjs` | Says whether anything changed since the live deploy (`/deploy.json`), so a checked run can stop early |
| `.github/workflows/deploy-site.yml` | Assembles and deploys when publish.availabooks.org starts it, every 30 minutes if anything changed, on a change to the catalog, the scripts or the runtime, or by hand |
| `publisher/` (publish.availabooks.org) | Author Tools calls it after a publish; it checks the book is listed and its `published` commit isn't live, then starts `deploy-site.yml`. Its only secret is a GitHub token that can start workflow runs in availabooks/availabooks |

## Publishing a book

**Decided (December 2026): availabooks.org publishes what the author staged.** The book is built once, by
[Author Tools](author.md), in the author's browser; that same build is the author's preview, the staged copy on the
book's GitHub Pages, and what readers get here. This repo copies it rather than building the book again.

1. In Author Tools the author merges their work into `manuscript` and clicks **Stage**. Author Tools builds
   `manuscript`, replaces the book repo's `site` branch with the result (one commit, no history), and starts the
   book's `pages.yml`, which puts it on the book's GitHub Pages: a staged copy to review and share.
2. The author clicks **Publish**. Author Tools points the book's `published` branch at the staged commit (with the
   author's own GitHub access) and posts the repository to publish.availabooks.org.
3. The publisher checks the book is in `catalog.json` and its `published` commit differs from the live
   `/deploy.json`, then starts `deploy-site.yml` with `check: true`, using a token that can start workflow runs and
   do nothing else. Every 30 minutes the workflow runs the same check, as a backup and to carry new narration to R2.
4. The deploy runs `assemble.mjs`: each listed book's `published` branch into `dist/<slug>/`, minus its `audio/`
   folder, with the search index, the system files and the generated pages. `wrangler deploy` publishes `dist/`,
   then `audio.mjs` brings R2 in step with the `audio` branches. A listed book with no `published` branch is left
   off until it's published.

**Why the publisher.** Book repos hold no AvailaBooks secrets: GitHub's `repository_dispatch` needs a token with
Contents: write on this repo, which would let anyone who can write to a listed book push to the platform. Scheduled
workflows alone were too slow and unreliable (GitHub delays them, and on 7 Dec 2026 skipped them for hours), so
Author Tools calls a Worker that holds a narrow token instead. The publisher can only start a deploy, and a deploy
only ever copies what `catalog.json` lists.

## Status and history

| Date | What changed |
| --- | --- |
| 4 Dec 2026 | availabooks.org as a static site built from book repos; `authoring-chapters.md` at the site root; rebuild a book when its build tools change |
| 5 Dec | Narration copied from book repos' `audio` branches to R2 after each deploy; Fithian's Journal & Letters listed |
| 7 Dec | Moved into availabooks/availabooks as `site/`. Publishes each book's build from Author Tools with a Pagefind index; system files from `runtime/`. Book repos need no secret (a dispatch token would have let any listed book's repo push to the platform). Books are staged on their own GitHub Pages and published by moving a `published` branch, which publish.availabooks.org deploys at once; a 30-minute check is the backup |

Listed books: Interpretation (`availabooks/interpretation`) and Fithian's Journal & Letters (`availabooks/fithian`).

## Open questions

- **Old book workflows.** Some books still carry `publish.yml` (from `availabooks ci setup`) or `availabooks.yml`
  (from the first Author Tools). Nothing runs or listens to either now; should Stage delete them, or authors?
- **Growth.** Past roughly 190 typical books the site nears Cloudflare's 20,000-file limit per deploy. What then: fewer
  files per book, a paid plan, or serving books from R2?
