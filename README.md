# AvailaBooks

Everything that turns an author's book repository into a book people read: the reader runtime, the build, the author
app at **https://author.availabooks.org** and the deployer for **https://availabooks.org**. These used to be three repos
(availabooks/book-tools, author-tools and site) that changed together. Each book still has its own repository.

| Folder | What it is |
| --- | --- |
| `runtime/` | What every book page loads. `system/` is served to readers as it is: `template.html`, `css.css`, `system.js`, the reader store, notes, narration, and the practice components (Monaco, SQL, quizzes, Atlas, Andy, RECAP, …). `modules/` holds the sources Vite bundles into `system/` (the Muse simulator, Simmy). `components.json` lists every file and how authors use it. `stable/` is a frozen copy of book-tools' last stable files, served at `/stable/` for pages built for it; don't edit it. A reader tool that floats over the text checks `data-reader-tools="off"` on `<html>` (set while Author Tools edits a preview) before it appears |
| `build/` | The book build library (package `availabooks-build`): book files in, site files out, in browsers and Node |
| `author/` | The author app, author.availabooks.org. See `author/README.md` |
| `site/` | Deploys availabooks.org. See `site/README.md` |
| `author-hub/` | The authoring package for authors' personal clouds (useMyCloud, published to CODE): tools for an author's AI assistant over MCP, and a skill. Deployed from the hub, not by a workflow. See `author-hub/README.md` |
| `publisher/` | publish.availabooks.org and admin.availabooks.org, a small Cloudflare Worker. Admins sign in at admin.availabooks.org with their own useMyCloud cloud and authorize books; Author Tools calls publish.availabooks.org to publish an authorized book, which records the approved build and starts the availabooks.org deploy. See `site/README.md` |
| `instructions/` | What AI assistants follow when writing a book: the skill, the managed block of each book's `AGENTS.md`, a new book's starter files, and the workflows installed in book repos |
| `extension/` | The VoiceWave Narration Chrome extension (side panel: narrate a whole book) |
| `page-narration/` | The Page Narration Chrome extension (narration marks and one-click clips on a staged book's pages) |
| `docs/` | Design docs: `author.md`, `site.md`, `reader-state.md` |

## Working on it

Node 20 or later. From this folder:

```bash
npm install
npm run fetch-pandoc   # build/vendor/pandoc/pandoc.wasm, ~60 MB, not committed; the build tests need it
npm test               # every workspace
npm run serve          # the author app at http://localhost:8080/
```

- After changing a module's source in `runtime/modules/`, run `npm run build -w availabooks-runtime` and commit the
  regenerated file in `runtime/system/`. A test fails if you forget.
- After changing `runtime/components.json`, run `node instructions/scripts/write-components.mjs`.
- `node build/scripts/build-local.mjs <book folder> <out folder> [--target pages|availabooks] [--check]` builds a book
  with this checkout's build and, for a book on `dev` system files, this checkout's `runtime/system/template.html`.

## Workflows

| Workflow | Runs | Does |
| --- | --- | --- |
| `test.yml` | pushes to other branches, pull requests | every workspace's tests |
| `deploy-author.yml` | pushes to `main` touching `author/`, `build/`, `instructions/` or the page template | tests, then publishes author.availabooks.org to this repo's GitHub Pages |
| `deploy-site.yml` | when publish.availabooks.org starts it (an author published a book) and every 30 minutes as a backup, deploying only if a listed book's approved build or `audio` branch changed; pushes touching `site/` or `runtime/` | tests, assembles and deploys availabooks.org, then copies narration to R2. Its `keepalive` job commits once after 50 quiet days so GitHub doesn't pause the schedule |
| `deploy-publisher.yml` | pushes touching `publisher/`, or by hand | tests and deploys publish.availabooks.org and admin.availabooks.org (making its `APPROVALS` KV namespace the first time), and sets its GitHub token from `PUBLISHER_GITHUB_TOKEN` |
| `preview-author.yml` | pull requests touching what `deploy-author.yml` deploys | a preview of Author Tools at `pr-<number>-availabooks-author.<subdomain>.workers.dev`, linked in a PR comment; deleted when the PR closes |
| `preview-site.yml` | pull requests touching `site/` or `runtime/` | a preview of availabooks.org at `pr-<number>-availabooks-site.<subdomain>.workers.dev`, with the published books running the PR's `runtime/`; linked in a PR comment, deleted when the PR closes |
| `sync-docs.yml` | pushes changing `docs/*.md` | copies the design docs to technology-learning-company/ed-tech-design (`projects/availabooks/`) |

Secrets: `CLOUDFLARE_API_TOKEN` (deploy-site and both previews; see `site/README.md`), `ED_TECH_DESIGN_DEPLOY_KEY` (sync-docs), and
`PUBLISHER_GITHUB_TOKEN` (deploy-publisher; see `site/README.md`), and optionally `BOOKS_TOKEN` if a listed book
repo is private.

### PR previews

Reviewers can try a pull request without running anything: the two preview workflows comment links on it, and
update them on every push. They use Cloudflare's [Worker Previews](https://developers.cloudflare.com/workers/previews/)
on the same account as availabooks.org: the site's previews hang off its Worker (`site/wrangler.jsonc`), and Author
Tools' off a Worker of their own, `availabooks-author` (`author/wrangler.jsonc`), since author.availabooks.org itself
is on GitHub Pages. Cloudflare serves no file over 25 MiB, so `author/scripts/layout.mjs --split-wasm` stores
pandoc.wasm in parts and `author/cloudflare/worker.js` joins them. An Author Tools preview is the real app at another
address: it works on real book repositories with the reviewer's own token. PRs from forks get no secrets, so no
previews.

## Leftovers from the move

- Books published before staging existed still have `.github/workflows/availabooks.yml`, which did nothing but
  record a publish. Nothing runs it now; delete it from a book's `manuscript` whenever convenient.
- availabooks/book-ci is still to be retired.
