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
| `availabooks.org/<slug>/` | Each book | The build of the book that publish.availabooks.org approved when its author published it with an authorization code (a commit of the book repo's `site` branch, which `published` points at; see Publishing a book) |
| `availabooks.org/dev/`, `/stable/` | The reader's system files (scripts, styles) | `runtime/system/` and `runtime/stable/` (frozen) in availabooks/availabooks |
| `audio.availabooks.org/audio/<slug>/<id>.mp3` | Narration clips | R2 bucket `availabooks-audio`, a copy of each book repo's `audio` branch |
| `publish.availabooks.org` | Checks an author's authorization code, records the approved build and starts a deploy; `GET /approved` lists the approved builds | `publisher/`, a small Worker script with a KV namespace |

The site is one Cloudflare Worker (`availabooks-site`) with static assets and **no script**, on the
availabooks@gmail.com Cloudflare account. publish.availabooks.org is a second Worker there (`availabooks-publisher`),
called only when an author publishes, so reading never runs a script. Builds run on GitHub Actions.

## The pieces

| Piece | What it does |
| --- | --- |
| `catalog.json` | The list of published books: `{ slug, repository }`. Titles, authors and chapter counts come from each book's `published` branch (`build.json`) |
| `scripts/assemble.mjs` | Puts the whole site together in `dist/`: each listed book, the system files and the generated pages. It copies each book's approved commit (from publish.availabooks.org's `/approved`, else the commit the live `deploy.json` records), drops its own `audio/` folder (narration comes from R2), adds a Pagefind index, and caches that per commit and Pagefind version |
| `scripts/pages.mjs` | Renders the home page, the 404 page and the public `catalog.json` |
| `scripts/audio.mjs` | After each deploy, copies new narration clips to R2 and deletes clips a book's `audio` branch dropped, using a list kept beside them instead of listing the bucket |
| `scripts/changed.mjs` | Says whether anything changed since the live deploy (`/deploy.json`), so a checked run can stop early |
| `.github/workflows/deploy-site.yml` | Assembles and deploys when publish.availabooks.org starts it, every 30 minutes if anything changed, on a change to the catalog, the scripts or the runtime, or by hand |
| `publisher/` (publish.availabooks.org) | Author Tools calls it to publish a listed book: it checks the author's code, that the commit is the book's `site` or `published` head, records the approval (KV `APPROVALS`) and starts `deploy-site.yml`. Secrets: a GitHub token that can start workflow runs in availabooks/availabooks, and `PUBLISH_CODE_SECRET`, which makes and checks codes (`publisher/scripts/issue-code.mjs` issues them) |

## Publishing a book

**Decided (December 2026): availabooks.org publishes what the author published to their own cloud.** The book is
built once, by [Author Tools](author.md), in the author's browser; that same build is the author's preview, the book's
website in the author's own useMyCloud hub, and what readers get here. This repo copies it rather than building the
book again.

**Decided (16 Dec 2026): publishing here takes an authorization code, checked on a server.** An author's own cloud is
where their book is published by default; availabooks.org is an option for the books it lists, and each publish needs
a code from AvailaBooks.

1. In Author Tools the author clicks **Publish**. Author Tools builds `manuscript`, puts it on a website in the
   author's cloud, and replaces the book repo's `site` branch with the same build (one commit, no history).
2. The author enters their code and clicks **Publish to availabooks.org**. Author Tools posts the repository, the
   `site` commit and the code to publish.availabooks.org.
3. The publisher checks the book is in `catalog.json`, the code is right for it and hasn't expired, and the commit is
   the head of the book's `site` or `published` branch. It records the approval (`APPROVALS`, one per book), then,
   if the live `/deploy.json` has another commit for the book, starts `deploy-site.yml` with `check: true`, using a
   token that can start workflow runs and do nothing else. Only then does Author Tools point `published` at the
   commit. Every 30 minutes the workflow runs the same check, as a backup and to carry new narration to R2.
4. The deploy runs `assemble.mjs`: each listed book's approved commit, fetched by its id, into `dist/<slug>/`, minus
   its `audio/` folder, with the search index, the system files and the generated pages. `wrangler deploy` publishes
   `dist/`, then `audio.mjs` brings R2 in step with the `audio` branches. A listed book with no approval keeps the
   commit the live `deploy.json` records (books published before codes); one with neither is left off. If the
   approvals can't be read, nothing is deployed, rather than falling back to the branches.

**Codes.** A code is for one book (repository) and works until the end of the day it names (UTC), for any number of
publishes. It is 16 characters (`XXXX-XXXX-XXXX-XXXX`): the last day and the first 8 bytes of an HMAC-SHA256 of the
repository and that day, keyed with `PUBLISH_CODE_SECRET`. So the publisher needs no list of codes, a code for one
book is useless for another, and changing the secret ends every code. AvailaBooks makes them with
`PUBLISH_CODE_SECRET=… node publisher/scripts/issue-code.mjs owner/name --days 30`: a short code to look at each
publish, a long one for an author it trusts.

**Why on the server.** The author's GitHub token can move any branch of their book, and the browser runs whatever
the author likes, so a code checked only in Author Tools would stop nobody. availabooks.org therefore deploys only
commits the publisher approved; moving `published` by hand changes nothing here.

**Why the publisher.** Book repos hold no AvailaBooks secrets: GitHub's `repository_dispatch` needs a token with
Contents: write on this repo, which would let anyone who can write to a listed book push to the platform. Scheduled
workflows alone were too slow and unreliable (GitHub delays them, and on 7 Dec 2026 skipped them for hours), so
Author Tools calls a Worker that holds a narrow token instead. The publisher can only approve a listed book's build
with a valid code and start a deploy, and a deploy only ever copies approved builds of what `catalog.json` lists.

## Status and history

| Date | What changed |
| --- | --- |
| 4 Dec 2026 | availabooks.org as a static site built from book repos; `authoring-chapters.md` at the site root; rebuild a book when its build tools change |
| 5 Dec | Narration copied from book repos' `audio` branches to R2 after each deploy; Fithian's Journal & Letters listed |
| 7 Dec | Moved into availabooks/availabooks as `site/`. Publishes each book's build from Author Tools with a Pagefind index; system files from `runtime/`. Book repos need no secret (a dispatch token would have let any listed book's repo push to the platform). Books are staged on their own GitHub Pages and published by moving a `published` branch, which publish.availabooks.org deploys at once; a 30-minute check is the backup |
| 16 Dec | Publishing to availabooks.org needs an authorization code. publish.availabooks.org checks it and records the approved commit (KV `APPROVALS`, `GET /approved`); `assemble.mjs` copies only approved commits, keeping the live commit for books published before. Books' default home is now the author's own cloud (Author Tools), not GitHub Pages |

Listed books: Interpretation (`availabooks/interpretation`) and Fithian's Journal & Letters (`availabooks/fithian`).

## Open questions

- **Old book workflows.** Some books still carry `publish.yml` (from `availabooks ci setup`) or `availabooks.yml`
  (from the first Author Tools), and books staged before 16 Dec carry `pages.yml`. Nothing runs or listens to any of
  them now; should Author Tools delete them, or authors?
- **Narration isn't gated.** The `audio` branch of a listed book goes to audio.availabooks.org with every deploy, code
  or not. Should audio follow the approved build too?
- **Growth.** Past roughly 190 typical books the site nears Cloudflare's 20,000-file limit per deploy. What then: fewer
  files per book, a paid plan, or serving books from R2?
