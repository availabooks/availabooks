# availabooks.org

Builds and deploys **availabooks.org**: every published book, the system files, and the home page. The site is
static files on one Cloudflare Worker with **no script** (`wrangler.jsonc`), so reading costs no Worker requests and
fits Cloudflare's Free plan however many people read.

```
availabooks.org/                 home page, generated from catalog.json
availabooks.org/catalog.json     the published books, for other tools
availabooks.org/<slug>/          each book, built from its repo's manuscript branch
availabooks.org/dev/, /stable/   system files, copied from availabooks/book-tools
```

## Publishing

- **Books:** a book goes live when it's listed in `catalog.json` and its repo's `manuscript` branch changes. Each book
  repo has a small workflow that asks this repo to deploy (see "Book repos" below). Anyone who can push to a book's
  `manuscript` branch can publish it.
- **Listing a new book:** open a pull request adding `{ "slug": "<appSlug>", "repository": "availabooks/<repo>" }` to
  `catalog.json`. The title, authors and chapter count come from the book's own `config.json`. Merging it deploys.
- **Taking a book down:** remove it from `catalog.json`.
- **System files:** book-tools sends `system-files-updated`, or run **Deploy availabooks.org** by hand in the Actions tab.

Every deploy rebuilds the whole site, but a book whose `manuscript` commit hasn't changed reuses its cached build.

## Running it yourself

You need Node 20+, [pandoc](https://pandoc.org/installing.html) 3.14 and the matching
[pandoc-crossref](https://github.com/lierdakil/pandoc-crossref/releases) (v0.3.26b) on your PATH, and
`availabooks/book-tools` checked out next to this repo as `../tools` with `npm install` run in `tools/author/core` and
`tools/author/cli`.

```bash
npm install
npm test
node scripts/assemble.mjs              # all books into dist/
node scripts/assemble.mjs --only js    # just one book (the home page then lists only it)
npx wrangler deploy                    # needs `wrangler login` as availabooks@gmail.com
```

## GitHub setup

Repository secrets:

| Secret | What it is |
|---|---|
| `CLOUDFLARE_API_TOKEN` | Cloudflare API token on availabooks@gmail.com's account with **Workers Scripts: Edit** (and **Workers Routes / Custom Domains** for availabooks.org) |
| `BOOKS_TOKEN` | GitHub token that can **read** every book repo and `availabooks/book-tools` (a fine-grained token for the `availabooks` org with Contents: Read) |

### Book repos

Each book repo needs `.github/workflows/publish.yml` (`availabooks ci setup` writes it) and an Actions secret
`SITE_DISPATCH_TOKEN`: a fine-grained token that can run workflows here (this repo only, **Contents: Read and write**,
which GitHub requires for `repository_dispatch`). Add it to each book repo and to `availabooks/book-tools`: on GitHub's free plan, organization secrets don't reach
private repositories.

## Limits to watch

- Cloudflare Free allows **20,000 files** per deploy and 25 MiB per file. `assemble.mjs` stops above 19,000.
  A typical book is under 100 files.
- Builds run on GitHub Actions minutes, not Cloudflare.
