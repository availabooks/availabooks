# Availabooks Author Tools

A web app at **https://author.availabooks.org** for writing an Availabooks book with nothing installed. The author
writes with their own AI assistant (such as Claude Code on the web), which edits the book's GitHub repository. In this
app the author previews any branch, publishes, keeps the book's AI instructions current, and manages narration. It
replaces the VS Code extension (`book-tools/author/vscode`) and the audio manager.

Everything runs in the browser and talks only to GitHub (and availabooks.org for page templates and the catalog).
The GitHub token stays in the browser, or in the author's own UseMyCloud hub (`js/vault.js`).

## How a book is published

1. The AI assistant pushes its work to a branch of the book repository.
2. **Preview** downloads that branch's source and builds the whole book in a Web Worker with pandoc.wasm and the build
   library in the repository's `build/`. The built pages are served to an iframe by a service worker (`sw.js`). The check panel lists
   broken links, figure references, images and so on, with links to the lines.
3. **Merge into manuscript** merges the branch into `manuscript`, a separate step on the Publish tab.
4. **Publish** builds `manuscript` the same way, and replaces the `site` branch
   with the build (one commit, no history; unchanged pages, images and narration clips reuse their blobs). Then it
   starts the book repository's workflow:
   - `pages.yml` (any book): adds the Pagefind search index and deploys to the repository's GitHub Pages.
   - `availabooks.yml` (books listed in availabooks/site's `catalog.json`): asks availabooks/site to deploy, which
     takes the `site` branch and indexes it. Needs the `SITE_DISPATCH_TOKEN` secret in the book repository.

   Publish installs the workflow on `manuscript` if it's missing. Both run on `workflow_dispatch` from `manuscript`,
   because the `site` branch has no workflow files.

The build is the only build: the preview is exactly what gets published, and no CI runs pandoc.

## What's here

| Path | What it is |
| --- | --- |
| `index.html`, `js/app.js`, `css/app.css` | The app: sign-in, book list, and a book's Preview, Publish, AI instructions and Audio tabs; New book |
| `start.html` | Getting started, for authors |
| `js/github.js` | GitHub's REST and Git Data APIs: commits with retry, `replaceBranch`, merges, Pages, workflows, the audio branch |
| `js/book-source.js`, `js/blob-cache.js` | Loading a branch's source; blobs cached in IndexedDB by sha |
| `js/preview/` | The build worker (`worker.js`, bundled to `gen/worker.js`) and the page side of previewing (`host.js`) |
| `sw.js` | Serves previews from Cache Storage; asks the page for images and clips on demand |
| `js/publish.js` | The publish flow |
| `js/instructions.js` | Installing and updating the AI instructions and workflows in a book repository |
| `js/audio/` | Narration (moved from the audio manager): clip list, commit queue, VoiceWave extension bridge |
| `../build/` | **The book build library** (package `availabooks-build`): book files in, site files out. Runs in browsers and Node. `build/index.js` describes it. The page loads it at `build/` through an import map |
| `../instructions/` | What AI assistants follow: `skill/` (installed as `.claude/skills/availabooks/`), `agents-block.md` (the managed part of each book's `AGENTS.md`), `new-book/` (a new book's starter files), `workflows/` (the workflows Author Tools installs in book repositories) |
| `extension/` | The VoiceWave Narration Chrome extension, which sends clips to the Audio tab |
| `scripts/` | `bundle` (makes `gen/`) and `serve`. The build's own scripts are in `../build/scripts/` |
| `tests/` | `npm test`; `tests/browser/*.html` are smoke tests to open in a browser |

## The AI instructions

`instructions/skill/` is the house guide for writing a book, split into `SKILL.md` and `references/`. Any assistant
reads it: the block Author Tools keeps in each book's `AGENTS.md` tells every assistant (not only Claude) to read
`SKILL.md` first. To change the guide:

1. Edit the files in `instructions/skill/`. Regenerate `references/components.md` from the runtime's component list
   (`runtime/components.json`) with `node instructions/scripts/write-components.mjs`.
2. Bump `instructions/skill/VERSION`. Books then show "out of date", and the AI instructions tab updates them with one
   commit to `manuscript`.

The workflows carry a version in their marker line (`# availabooks-workflow: pages 1`); bump it when you change one,
and Publish updates it in each book.

## Working on it

From the repository root:

```bash
npm install
npm run fetch-pandoc   # build/vendor/pandoc/pandoc.wasm (pandoc 3.14, ~60 MB; not committed)
npm test               # every workspace; build's include golden tests against the old builder's output
npm run serve          # bundles into author/gen/, then serves http://localhost:8080/
```

`node build/scripts/build-local.mjs <book folder> <out folder> [--target pages|availabooks] [--check]` builds a
book on disk with the same library, and `node build/scripts/compare-sites.mjs <a> <b>` compares two builds.

## Deploying

The repository's `.github/workflows/deploy-author.yml` runs on pushes to `main` that change the app, the build or the
instructions: tests, fetches pandoc.wasm, bundles, and deploys to GitHub Pages. Once, in the repository's Settings >
Pages: set Source to **GitHub Actions**, set the custom domain to `author.availabooks.org` (a DNS `CNAME` record points
it at `availabooks.github.io`; with Actions, the `CNAME` file isn't what sets it), and turn on **Enforce HTTPS**.
