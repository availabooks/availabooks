# availabooks.org Design

Dec 7, 2026 · @Gove Allen

This repo builds and deploys **availabooks.org**, the public home of AvailaBooks' free textbooks: every published
book, the reader's system files and the catalog home page. Each book lives in its own GitHub repo; this repo gathers
them into one static site on Cloudflare. A reader pays nothing, and so does AvailaBooks, however many people read.

Code: this repo (GitHub: `availabooks/site`). Its [README](https://github.com/availabooks/site/blob/main/README.md)
covers publishing, running it yourself, GitHub secrets and limits, as the code works today. This doc covers what the
site is for, the choices behind it, where it is heading, how it fits the other projects, and what is still open.
Status as of December 2026.

## Where it runs

| Address | What it serves | From |
| --- | --- | --- |
| `availabooks.org/` | Home page, generated from `catalog.json` | `scripts/pages.mjs` |
| `availabooks.org/catalog.json` | The published books, for other tools | `scripts/pages.mjs` |
| `availabooks.org/<slug>/` | Each book | The book repo's `site` branch, built by Author Tools (see Publishing a book) |
| `availabooks.org/dev/`, `/stable/` | The reader's system files (scripts, styles) | `runtime/system/` and `runtime/stable/` (frozen) in availabooks/availabooks |
| `audio.availabooks.org/audio/<slug>/<id>.mp3` | Narration clips | R2 bucket `availabooks-audio`, a copy of each book repo's `audio` branch |

The site is one Cloudflare Worker (`availabooks-site`) with static assets and **no script**, on the
availabooks@gmail.com Cloudflare account. Builds run on GitHub Actions.

## The pieces

| Piece | What it does |
| --- | --- |
| `catalog.json` | The list of published books: `{ slug, repository }`. Titles, authors and chapter counts come from each book's `site` branch (`build.json`) |
| `scripts/assemble.mjs` | Puts the whole site together in `dist/`: each listed book, the system files and the generated pages. It copies each book's `site` branch, adds a Pagefind index, and caches that per `site` commit and Pagefind version |
| `scripts/pages.mjs` | Renders the home page, the 404 page and the public `catalog.json` |
| `scripts/audio.mjs` | After each deploy, copies new narration clips to R2 and deletes clips a book's `audio` branch dropped, using a list kept beside them instead of listing the bucket |
| `.github/workflows/deploy.yml` | Assembles and deploys on a book publish, a change to the catalog, the scripts or the runtime, or by hand |

## Publishing a book

**Decided (December 2026): availabooks.org publishes each book's `site` branch.** The book is built once, by
[Author Tools](https://github.com/availabooks/author-tools/blob/main/docs/design.md), in the author's browser; that
same build is the author's preview and what readers get. This repo copies it rather than building the book again.

How it works once the change is made:

1. In Author Tools, the author merges their work into `manuscript` and clicks Publish. Author Tools builds
   `manuscript`, replaces the book repo's `site` branch with the result (one commit, no history), and starts the book
   repo's `availabooks.yml` workflow, which only records the publish.
2. Every 10 minutes the deploy workflow compares what it would publish (each listed book's `site` and `audio` commits,
   and this repo's `site/` and `runtime/` trees) with the live `/deploy.json`, and goes on only if they differ. A push
   that changes the deployer or the runtime deploys straight away.
3. The deploy workflow runs `assemble.mjs`, which copies each listed book's `site` branch into `dist/<slug>/`, adds
   the search index, the system files and the generated pages, and checks the file limits.
4. `wrangler deploy` publishes `dist/` as static assets, then `audio.mjs` brings R2 in step with the `audio` branches.

**Status.** Built in December 2026, when this repo moved into availabooks/availabooks (`site/`): `assemble.mjs`
copies each book's `site` branch and caches it per `site` commit, refuses a listed book with no `site` branch or one
built for GitHub Pages or another slug (its `build.json` says), and adds the Pagefind index the books' own GitHub
Pages get. The system files come from `runtime/` in the same repository, so the deploy needs neither book-tools nor
pandoc. Each listed book must be published once from Author Tools before the first deploy that uses this.

Listing a new book is still a pull request adding it to `catalog.json`; taking one down is removing it.

## Design choices

- **Static assets with no Worker script.** Requests never invoke a Worker, so they're free and don't count toward the
  Workers Free plan's 100,000 requests a day. The limits that matter are 20,000 files per deploy and 25 MiB per file;
  `assemble.mjs` stops above 19,000 files.
- **One build per book, made by Author Tools.** The preview an author approves is byte for byte what readers get, and
  this repo needs no book build tools of its own. Books are built in the author's browser rather than on Actions.
- **Books live in their own repos.** Authors work in a book repo and publish from Author Tools; anyone who can push to
  the book repo can publish it. This repo only decides which books are listed.
- **The whole site is reassembled on every deploy,** so it always matches the catalog, but unchanged books are reused
  from the cache, so a deploy stays fast.
- **Narration lives in git, served from R2.** A book's `audio` branch is the source; R2 holds a copy because the site's
  assets can't hold every clip within the file limits. Clip ids are content hashes, so a clip never changes and can be
  cached for a year.
- **Per-repo secrets.** On GitHub's free plan, organization secrets don't reach private repos, so each book repo carries
  its own dispatch token.

## How it fits the other projects

- **[Author Tools](https://github.com/availabooks/author-tools/blob/main/docs/design.md)** (`availabooks/author-tools`,
  author.availabooks.org) builds and publishes each book to its `site` branch, which this repo picks up. It also
  replaces audio-manager (`availabooks/audio-manager`) for narration.
- **The rest of AvailaBooks.** The reader's system files are `runtime/` in the same repository (they used to come from
  `availabooks/book-tools`). The platform app (`availabooks/app`,
  app.availabooks.com) handles accounts and courses. These haven't joined the family yet.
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
| 7 Dec | Moved into availabooks/availabooks as `site/`. Deploys on a 10-minute schedule when a book's `site` or `audio` branch changes, so book repos need no secret (a dispatch token would have let any listed book's repo push to the platform). Publishes each book's `site` branch, built by Author Tools, with a Pagefind index; system files from `runtime/` |

Listed books: Interpretation (`availabooks/interpretation`) and Fithian's Journal & Letters (`availabooks/fithian`).
Each needs a first publish from Author Tools, so it has a `site` branch, before the first deploy from the new repo.

## Open questions

- **Old book workflows.** Books set up with `availabooks ci setup` have a `publish.yml` that sends `book-published` to
  the old availabooks/site on every push to `manuscript`, using a `SITE_DISPATCH_TOKEN` secret. Nothing here listens
  for it; remove both from each book once availabooks/site is archived.
- **Growth.** Past roughly 190 typical books the site nears Cloudflare's 20,000-file limit per deploy. What then: fewer
  files per book, a paid plan, or serving books from R2?
