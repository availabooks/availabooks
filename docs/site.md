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
| `availabooks.org/<slug>/` | Each book | The build of the book that publish.availabooks.org approved when its author published it to availabooks.org, once an admin authorized the book (a commit of the book repo's `site` branch, which `published` points at; see Publishing a book) |
| `availabooks.org/dev/`, `/stable/` | The reader's system files (scripts, styles) | `runtime/system/` and `runtime/stable/` (frozen) in availabooks/availabooks |
| `audio.availabooks.org/audio/<slug>/<id>.mp3` | Narration clips | R2 bucket `availabooks-audio`, a copy of each book repo's `audio` branch |
| `publish.availabooks.org` | Approves an authorized book's build when its author publishes it and starts a deploy; `GET /approved` and `GET /catalog` list the approved builds and the listed books | `publisher/`, a small Worker script with a KV namespace |
| `admin.availabooks.org` | Where AvailaBooks admins sign in with their own useMyCloud cloud and authorize books (`availabooks.org/admin` redirects there) | The same Worker, with the page in `publisher/admin/` |

The site is one Cloudflare Worker (`availabooks-site`) with static assets and **no script**, on the
availabooks@gmail.com Cloudflare account. publish.availabooks.org and admin.availabooks.org are a second Worker there
(`availabooks-publisher`), called only when an author publishes or an admin works, so reading never runs a script. Builds run on GitHub Actions.

## The pieces

| Piece | What it does |
| --- | --- |
| `catalog.json` | Books listed by pull request: `{ slug, repository }`. Admins list more at admin.availabooks.org (kept by the publisher). Titles, authors and chapter counts come from each book's build (`build.json`) |
| `scripts/assemble.mjs` | Puts the whole site together in `dist/`: each listed book, the system files and the generated pages. It copies each book's approved commit (from publish.availabooks.org's `/approved`, else the commit the live `deploy.json` records), drops its own `audio/` folder (narration comes from R2), adds a Pagefind index, and caches that per commit and Pagefind version |
| `scripts/pages.mjs` | Renders the home page, the 404 page and the public `catalog.json` |
| `scripts/audio.mjs` | After each deploy, copies new narration clips to R2 and deletes clips a book's `audio` branch dropped, using a list kept beside them instead of listing the bucket |
| `scripts/changed.mjs` | Says whether anything changed since the live deploy (`/deploy.json`), so a checked run can stop early |
| `.github/workflows/deploy-site.yml` | Assembles and deploys when publish.availabooks.org starts it, every 30 minutes if anything changed, on a change to the catalog, the scripts or the runtime, or by hand |
| `publisher/` (publish.availabooks.org, admin.availabooks.org) | Admins authorize books on its admin page (`admin/`), signed in with their own useMyCloud cloud (one of `ADMIN_HUBS`). Author Tools calls it to publish an authorized book: it checks the commit is the book's `published` head, records the approval (KV `APPROVALS`) and starts `deploy-site.yml`. Its one secret is a GitHub token that can start workflow runs in availabooks/availabooks |

## Publishing a book

**Decided (December 2026): availabooks.org publishes the build the author staged.** The book is built once, by
[Author Tools](author.md), in the author's browser; that same build is the author's preview, the review copy on the
book's GitHub Pages, and what readers get here. This repo copies it rather than building the book again.

**Decided (16 Dec 2026): an admin authorizes a book, checked on a server.** A book AvailaBooks authorizes is published
here; any other book is published to a website in its author's own useMyCloud cloud. Either way it is staged first,
as a review copy on its GitHub Pages. An AvailaBooks admin
authorizes a book once, at admin.availabooks.org; its author then publishes it there whenever they like.

1. An admin signs in at **admin.availabooks.org** with their own useMyCloud cloud and authorizes the book: its
   repository and its address (slug) on availabooks.org. That lists it too, without a pull request to `catalog.json`.
2. In Author Tools the author clicks **Stage**. Author Tools builds `manuscript`, replaces the book repo's `site`
   branch with the build (one commit, no history) and puts it on the book's GitHub Pages: the review copy.
3. The author clicks **Publish to availabooks.org**. Author Tools points the book's `published` branch at the
   `site` commit, then posts the repository and that commit to publish.availabooks.org.
4. The publisher checks the book is listed (`catalog.json` or an admin's list) and the commit is the head of the
   book's `published` branch. Only someone with write access to the book can move that branch, so nobody else can
   publish it, and no GitHub token is sent to the publisher. It records the approval (`APPROVALS`, one per book), then, if the live
   `/deploy.json` has another commit for the book, starts `deploy-site.yml` with `check: true`, using a token that can
   start workflow runs and do nothing else. If the publisher refuses, Author Tools puts `published` back. Every 30
   minutes the workflow runs the same check, as a backup and to carry new narration to R2.
5. The deploy runs `assemble.mjs`: each listed book's approved commit, fetched by its id, into `dist/<slug>/`, minus
   its `audio/` folder, with the search index, the system files and the generated pages. `wrangler deploy` publishes
   `dist/`, then `audio.mjs` brings R2 in step with the `audio` branches. A listed book with no approval keeps the
   commit the live `deploy.json` records (books published before approvals); one with neither is left off. If the
   approvals can't be read, nothing is deployed, rather than falling back to the branches.

**Admins.** `ADMIN_HUBS` in `publisher/wrangler.jsonc` lists the admins' clouds (`https://cloud-hub.<name>.workers.dev`);
changing it is a pull request. An admin page call carries the admin's cloud and the token their cloud gave
admin.availabooks.org. The publisher asks that cloud's `/api/v1/me` with the token, as admin.availabooks.org, and
goes on only if the cloud is an admin's and accepts the token for that site, which only its owner could have allowed.
So there is no password or secret to keep, and an admin can cut the page off from their cloud's dashboard. The page
has an address of its own because availabooks.org serves pages authors built, whose scripts could otherwise reach an
admin's connection. The admin page can take off books it listed (the next deploy removes them); books in
`catalog.json` come off with a pull request.

**Why on the server.** The author's GitHub token can move any branch of their book, and the browser runs whatever
the author likes, so a check made only in Author Tools would stop nobody. availabooks.org therefore deploys only
commits the publisher approved, of books an admin authorized; moving `published` by hand changes nothing here.

**Why the publisher.** Book repos hold no AvailaBooks secrets: GitHub's `repository_dispatch` needs a token with
Contents: write on this repo, which would let anyone who can write to a listed book push to the platform. Scheduled
workflows alone were too slow and unreliable (GitHub delays them, and on 7 Dec 2026 skipped them for hours), so
Author Tools calls a Worker that holds a narrow token instead. The publisher can only approve a listed book's build
and start a deploy, and a deploy only ever copies approved builds of listed books.

## Status and history

| Date | What changed |
| --- | --- |
| 4 Dec 2026 | availabooks.org as a static site built from book repos; `authoring-chapters.md` at the site root; rebuild a book when its build tools change |
| 5 Dec | Narration copied from book repos' `audio` branches to R2 after each deploy; Fithian's Journal & Letters listed |
| 7 Dec | Moved into availabooks/availabooks as `site/`. Publishes each book's build from Author Tools with a Pagefind index; system files from `runtime/`. Book repos need no secret (a dispatch token would have let any listed book's repo push to the platform). Books are staged on their own GitHub Pages and published by moving a `published` branch, which publish.availabooks.org deploys at once; a 30-minute check is the backup |
| 16 Dec | Books' default home is now the author's own cloud (Author Tools), not GitHub Pages. availabooks.org takes a book an AvailaBooks admin authorized at admin.availabooks.org (signed in with their own useMyCloud cloud, one of `ADMIN_HUBS`): the publisher records the approved commit when its author publishes (KV `APPROVALS`; `GET /approved`, `GET /catalog`), and `assemble.mjs` copies only approved commits, of `catalog.json`'s books and the admins', keeping the live commit for books published before. availabooks.org/admin redirects to the admin page |
| 16 Dec | Staging on GitHub Pages is back, for every book: the author reads the review copy there, then publishes exactly that build, to availabooks.org (authorized books, unchanged here) or to their own cloud |
| 30 Dec | Only people with write access to a book can publish it: the publisher approves only the head of the book's `published` branch, and Author Tools moves that branch before asking. Until now it also took the staged build from anyone who named it |

Listed books: Interpretation (`availabooks/interpretation`) and Fithian's Journal & Letters (`availabooks/fithian`).

## Open questions

- **Old book workflows.** Some books still carry `publish.yml` (from `availabooks ci setup`) or `availabooks.yml`
  (from the first Author Tools), and books staged before 16 Dec carry `pages.yml`. Nothing runs or listens to any of
  them now; should Author Tools delete them, or authors?
- **Narration isn't gated.** The `audio` branch of a listed book goes to audio.availabooks.org with every deploy,
  whether or not its author has published there. Should audio follow the approved build too?
- **More admins.** Adding one is a pull request to `ADMIN_HUBS`. Should admins add each other from the admin page
  instead, and should the page keep a log of who authorized or took off what?
- **Growth.** Past roughly 190 typical books the site nears Cloudflare's 20,000-file limit per deploy. What then: fewer
  files per book, a paid plan, or serving books from R2?
