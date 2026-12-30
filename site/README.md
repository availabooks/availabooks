# availabooks.org

Deploys **availabooks.org**: every published book, the system files, and the home page. The site is
static files on one Cloudflare Worker with **no script** (`wrangler.jsonc`), so reading costs no Worker requests and
fits Cloudflare's Free plan however many people read.

```
availabooks.org/                 home page (shelves by subject), generated from catalog.json; styles and images from site/assets/
availabooks.org/catalog.json     the published books, for other tools
availabooks.org/<slug>/          each book: its repo's `site` branch, built by Author Tools
availabooks.org/dev/, /stable/   system files: runtime/system/ and runtime/stable/ in this repo
audio.availabooks.org/audio/<slug>/<id>.mp3
                                 narration clips: R2 bucket availabooks-audio, a copy of each
                                 book repo's `audio` branch
```

## Publishing

- **Books:** in [Author Tools](https://author.availabooks.org) an author first **stages** a book: it builds the
  book's `manuscript` branch in their browser, replaces the book repo's `site` branch with the build (with a
  `build.json` saying what it was built from) and puts that on the book's GitHub Pages as the review copy.
  For a book an AvailaBooks admin authorized, **Publish to availabooks.org** then points the book's `published` branch
  at the `site` commit, which only someone with write access to the book can do, and sends that commit to
  publish.availabooks.org (`../publisher/`), which checks the book is authorized and `published` is at the commit,
  records the approved commit and starts this repo's deploy workflow with `check: true`.
  The deploy copies every listed book's approved commit, drops its `audio/` folder (narration comes from R2), adds a
  Pagefind search index, and is usually live 2 to 3 minutes after Publish. Nothing here builds a book, so what
  readers get is exactly the review copy the author read. Book repos hold no AvailaBooks secrets. (A book that isn't
  authorized publishes to a website in its author's own useMyCloud cloud instead.)
- **Authorizing a book:** an admin signs in at [admin.availabooks.org](https://admin.availabooks.org) with their own
  useMyCloud cloud and enters the book's repository and its address (slug). That lists the book and lets its author
  publish it here whenever they like; **Take off** there removes it at the next deploy. The admins' clouds are
  `ADMIN_HUBS` in `../publisher/wrangler.jsonc`: add one with a pull request.
- **Only approved builds:** `assemble.mjs` reads the approvals from `https://publish.availabooks.org/approved`. It
  also lists the books admins authorized, which join `catalog.json`'s. A listed book with no approval keeps the commit
  the live `deploy.json` records (books published before approvals); if the
  approvals (or, for such a book, the live `deploy.json`) can't be read, the deploy stops rather than copy branches.
  Moving a book's `published` branch by hand changes nothing here until the publisher is asked to approve it.
- **The backup check:** every 30 minutes (at minutes 7 and 37) the same workflow compares each listed book's approved
  commit and `audio` branch with the live site's `deploy.json` (`scripts/changed.mjs`) and deploys if anything
  changed, in case the publisher couldn't start the run or GitHub dropped it.
- **Listing a new book:** authorize it at admin.availabooks.org (or open a pull request adding
  `{ "slug": "<slug>", "repository": "owner/<repo>" }` to `catalog.json`). Then the author publishes it from Author Tools, which builds it under
  that slug. The title, authors and chapter count come from the build's `build.json`. A listed book with no approved
  build is left off the site until it's published; one built under another slug stops the deploy with a message
  saying to publish it again.
- **Taking a book down:** **Take off** at admin.availabooks.org, or, for a book in `catalog.json`, remove it there.
- **System files:** `/dev/` is `runtime/system/` in this repository and `/stable/` is `runtime/stable/`, a frozen copy
  of book-tools' last stable files. Pushing a change to either deploys.
- **Icon:** the site and every book use the one in `runtime/system/icons/`: `icon.svg` is the drawing, and the other
  files are rendered from it. (Author Tools has its own, in copper: `author/icons/`.) The page template and the site's
  pages link it, and the deploy also serves `/favicon.ico`, for books built before the template named an icon and books
  on `/stable/`.

Every deploy assembles the whole site, but a book whose approved commit hasn't changed reuses its cached copy.

- **Narration:** after each deploy, `scripts/audio.mjs` copies new clips from every listed book's `audio` branch into
  the R2 bucket `availabooks-audio` (served at `audio.availabooks.org`) and deletes clips the branch dropped. The
  backup check also deploys when a book's `audio` branch changes, so new clips reach R2 within 30 minutes.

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
| `CLOUDFLARE_API_TOKEN` | Cloudflare API token on availabooks@gmail.com's account with **Workers Scripts: Edit**, **Workers R2 Storage: Edit** (for narration), **Workers KV Storage: Edit** (the publisher's approvals) and **Workers Routes / Custom Domains** for availabooks.org (the "Edit Cloudflare Workers" template has them all) |
| `BOOKS_TOKEN` | GitHub token that can **read** every book repo (a fine-grained token for the `availabooks` org with Contents: Read). Public book repos don't need it |
| `PUBLISHER_GITHUB_TOKEN` | For publish.availabooks.org: a fine-grained token, resource owner `availabooks`, only `availabooks/availabooks`, **Actions: Read and write**. See below |

### Book repos

Nothing to set up: a book only needs to be listed (authorized at admin.availabooks.org, or in `catalog.json`) and an
approved build, which publishing to availabooks.org in Author Tools makes. Author Tools' Stage installs
`.github/workflows/pages.yml` in the book's `manuscript`, which puts the staged copy on the book's GitHub Pages.

### publish.availabooks.org and admin.availabooks.org

`../publisher/` is a Cloudflare Worker on the same account, at both addresses.

- **publish.availabooks.org:** Author Tools posts `{ "repository": "owner/name", "commit": "<site commit>" }` to it.
  It checks the book is listed and the commit is the head of the book's `published` branch (proof that someone
  with write access chose it; anyone else can only ask again for what's already published), records the approval in
  its KV namespace `APPROVALS`, and, if that commit isn't live yet, starts `deploy-site.yml` with `check: true`. `GET /approved` lists every approval and the admins' books, for the deploy; `GET /catalog` lists
  every listed book, for Author Tools.
- **admin.availabooks.org:** the admin page (`../publisher/admin/`). Each of its calls carries the admin's cloud and
  the token their cloud gave this page; the Worker asks that cloud's `/api/v1/me` whether it accepts the token for
  https://admin.availabooks.org, and goes on only for a cloud in `ADMIN_HUBS`. No password or secret is involved.
  availabooks.org/admin redirects there.

It holds one secret, `GITHUB_TOKEN`: a fine-grained token (resource owner `availabooks`, only
`availabooks/availabooks`, **Actions: Read and write**) that can start workflow runs and nothing else.
`.github/workflows/deploy-publisher.yml` deploys the Worker when `publisher/` changes (the first deploy makes the KV
namespace and the admin.availabooks.org domain) and sets `GITHUB_TOKEN` from the repository secret
`PUBLISHER_GITHUB_TOKEN`; after replacing that secret (fine-grained tokens expire), run the workflow by hand.

### The schedule

GitHub pauses scheduled workflows in a public repository after 60 days without a commit. The deploy workflow's
`keepalive` job commits the date to `.github/keepalive` when the repository has been quiet for 50 days, so this
shouldn't happen. If it ever does (the Actions tab shows **Deploy availabooks.org** as disabled), anyone with write
access can open it there and click **Enable workflow**.

## Limits to watch

- Cloudflare Free allows **20,000 files** per deploy and 25 MiB per file. `assemble.mjs` stops above 19,000.
  A typical book is under 100 files.
- Deploys run on GitHub Actions minutes, not Cloudflare. They copy books rather than build them, so they're quick.
