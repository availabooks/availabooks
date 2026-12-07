# availabooks.org

Deploys **availabooks.org**: every published book, the system files, and the home page. The site is
static files on one Cloudflare Worker with **no script** (`wrangler.jsonc`), so reading costs no Worker requests and
fits Cloudflare's Free plan however many people read.

```
availabooks.org/                 home page, generated from catalog.json
availabooks.org/catalog.json     the published books, for other tools
availabooks.org/<slug>/          each book: its repo's `site` branch, built by Author Tools
availabooks.org/dev/, /stable/   system files: runtime/system/ and runtime/stable/ in this repo
audio.availabooks.org/audio/<slug>/<id>.mp3
                                 narration clips: R2 bucket availabooks-audio, a copy of each
                                 book repo's `audio` branch
```

## Publishing

- **Books:** an author publishes from [Author Tools](https://author.availabooks.org). Publish builds the book's
  `manuscript` branch in their browser, replaces the book repo's `site` branch with the build (with a `build.json`
  saying what it was built from and for). Every 10 minutes (at minute 3, 13, 23, ...) this repo's deploy workflow checks each listed book's `site`
  and `audio` branches against the live site's `deploy.json` (`scripts/changed.mjs`) and deploys if anything changed,
  so a book is usually live within 15 minutes. The deploy copies every listed book's `site` branch and adds a Pagefind
  search index; nothing here builds a book, so what readers get is exactly the author's preview. Book repos hold no
  AvailaBooks secrets.
- **Listing a new book:** open a pull request adding `{ "slug": "<slug>", "repository": "availabooks/<repo>" }` to
  `catalog.json`. Then the author publishes it from Author Tools, which builds it for availabooks.org under that slug.
  The title, authors and chapter count come from the `site` branch's `build.json`. A listed book with no `site`
  branch, or one built for GitHub Pages or another slug, stops the deploy with a message saying to publish it again.
- **Taking a book down:** remove it from `catalog.json`.
- **System files:** `/dev/` is `runtime/system/` in this repository and `/stable/` is `runtime/stable/`, a frozen copy
  of book-tools' last stable files. Pushing a change to either deploys.

Every deploy assembles the whole site, but a book whose `site` commit hasn't changed reuses its cached copy.

- **Narration:** after each deploy, `scripts/audio.mjs` copies new clips from every listed book's `audio` branch into
  the R2 bucket `availabooks-audio` (served at `audio.availabooks.org`) and deletes clips the branch dropped. Pushing
  to a book's `audio` branch doesn't deploy by itself; the next publish, or running the workflow by hand, copies it.

## Running it yourself

Node 20+. From the repository root:

```bash
npm install
npm test -w site
node site/scripts/assemble.mjs                # all books into site/dist/
node site/scripts/assemble.mjs --only fithian # just one book (the home page then lists only it)
node site/scripts/audio.mjs --only fithian    # copy one book's clips to R2 (CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID)
cd site && npx wrangler deploy                # needs `wrangler login` as availabooks@gmail.com
```

## GitHub setup

Repository secrets:

| Secret | What it is |
|---|---|
| `CLOUDFLARE_API_TOKEN` | Cloudflare API token on availabooks@gmail.com's account with **Workers Scripts: Edit**, **Workers R2 Storage: Edit** (for narration) and **Workers Routes / Custom Domains** for availabooks.org (the "Edit Cloudflare Workers" template has all three) |
| `BOOKS_TOKEN` | GitHub token that can **read** every book repo (a fine-grained token for the `availabooks` org with Contents: Read). Public book repos don't need it |

### Book repos

Nothing to set up: a book only needs its line in `catalog.json` and a `site` branch published from Author Tools.
Publish installs `.github/workflows/availabooks.yml` in the book, which only notes the publish in its Actions tab.

### The schedule

GitHub pauses scheduled workflows in a public repository after 60 days without a commit. The deploy workflow's
`keepalive` job commits the date to `.github/keepalive` when the repository has been quiet for 50 days, so this
shouldn't happen. If it ever does (the Actions tab shows **Deploy availabooks.org** as disabled), anyone with write
access can open it there and click **Enable workflow**.

## Limits to watch

- Cloudflare Free allows **20,000 files** per deploy and 25 MiB per file. `assemble.mjs` stops above 19,000.
  A typical book is under 100 files.
- Deploys run on GitHub Actions minutes, not Cloudflare. They copy books rather than build them, so they're quick.
