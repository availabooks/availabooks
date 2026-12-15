# AvailaBooks Author Tools Design

Dec 7, 2026 · @Gove Allen

Author Tools is a web app at **author.availabooks.org** for writing an AvailaBooks book with nothing installed. The
author writes with their own AI assistant (such as Claude Code on the web), which edits the book's GitHub repository.
In Author Tools the author previews any branch, merges, stages and publishes, edits `config.json` and chapters directly,
keeps the book's AI instructions current, and records narration. It replaces the VS Code extension (`book-tools/author/vscode`) and the audio manager.

Code: `author/` in availabooks/availabooks (see [design.md](design.md) for the whole repo). Its [README](https://github.com/availabooks/availabooks/blob/main/author/README.md)
covers the publish flow step by step, the files, the AI instructions and how to work on it; `build/index.js` describes
the build library. This doc covers what the app is for, the choices behind it, how it fits the other projects, and
what is still open. Status as of December 2026.

## Where it runs

- **author.availabooks.org**: static files on GitHub Pages, deployed by `.github/workflows/deploy.yml` on pushes to
  `main` that change anything outside `docs/` and `AGENTS.md`.
- Everything runs in the author's browser. It talks only to GitHub (REST and Git Data APIs, with the author's own
  token), to availabooks.org for page templates and the catalog, and optionally to the author's useMyCloud hub.

## The pieces

| Piece | What it does |
| --- | --- |
| The app (`index.html`, `js/app.js`) | Eight numbered steps that open and close: Connect, Choose the book, Configure, Chapters, Preview, Publish, Audio and the activity log; New book |
| `js/file-editor.js`, `js/chapters.js` | Editing `config.json`, `AGENTS.md` and chapter markdown on a branch, one commit per save |
| `build/` | **The book build library**: book files in, site files out, with pandoc.wasm. Runs unchanged in a browser (a Web Worker here) and in Node (tests, `scripts/build-local.mjs`) |
| `sw.js` | A service worker that serves built previews from Cache Storage to an iframe |
| `js/publish.js`, `js/github.js`, `js/live-watch.js` | Merge into `manuscript`; Stage (build, replace the `site` branch in one commit, start the book's `pages.yml`); Publish (point `published` at the staged commit, ask publish.availabooks.org to deploy, watch for it going live) |
| `instructions/` | What AI assistants follow: the house writing guide (`skill/`, installed in each book as `.claude/skills/availabooks/`), the managed block of each book's `AGENTS.md`, and a new book's starter files |
| `instructions/workflows/` | `pages.yml`, the workflow Stage installs in book repos: puts the `site` branch on the book's GitHub Pages with a search index |
| `js/audio/`, `extension/`, `page-narration/` | Narration: the book's clips in reading order (from the staged build's `clip-order.json`), each with its words and an Upload button; the commit queue for the book's `audio` branch; and two Chrome extensions that make clips with VoiceWave and send them to the Audio step: VoiceWave Narration (a side panel that narrates the whole book) and Page Narration (on the staged book's own pages, marking which paragraphs have audio, in the voices `config.json` names) |
| `js/vault.js` | Optionally keeps the author's GitHub token in their own useMyCloud hub (below) |
| `js/deep-link.js` | Links that open one book on one branch, and can start its preview build: `?repo=owner/book&branch=…&step=preview&build=1`. The page reads the link once, at sign-in, and takes it out of the address bar |
| `js/assistant-channel.js` | Builds previews the authoring package asks for over a useMyCloud channel, and replies with the check's results (see Live preview below) |
| `author-hub/` | The authoring package for the author's personal cloud (below): tools for any AI assistant connected to the author's hub, and a skill |

## How it works

1. The author's AI assistant pushes its work to a branch of the book repo.
2. **Preview** downloads that branch, builds the whole book in a Web Worker, and shows it; a check panel lists broken
   links, figure references and missing images, linked to their lines.
3. **Merge into manuscript** is a separate action in the Publish step.
4. **Stage** builds `manuscript` the same way, replaces the `site` branch with the result (one commit, no history;
   unchanged files reuse their blobs), then starts the book's `pages.yml`, which deploys it to the book's GitHub Pages
   with a search index. For a book availabooks.org doesn't list, that is the book. For a listed one it's a staged copy
   to review and share, and the Publish step shows its address.
5. **Publish** (listed books only) points the book's `published` branch at the staged commit and asks
   publish.availabooks.org to deploy it. availabooks.org copies `published`, so readers get exactly the staged copy,
   usually 2 to 3 minutes later; the page says when it's live.

## Design choices

- **Nothing to install.** Authors need a browser, a GitHub account and an AI assistant. The VS Code extension and the
  separate audio manager were retired in favour of this one page.
- **One build for every copy.** The build that makes the preview is the build that's staged and published, to the
  book's own GitHub Pages and to availabooks.org alike, so the preview is exact and no CI runs pandoc. The `site`
  branch is the hand-off: Author Tools writes it, GitHub Pages serves it, and availabooks.org copies it once the author
  publishes it (the `published` branch).
- **Staging is separate from publishing.** A listed book's staged copy on GitHub Pages lets an author review it,
  and share an address for review, before it reaches availabooks.org. Publish builds nothing: it moves a branch, so
  what goes live is exactly what was reviewed. Golden tests compare the build with the old pandoc +
  pandoc-crossref builder's output.
- **The author's AI does most of the writing.** Author Tools keeps the house guide and each book's `AGENTS.md` block
  current (versioned, so books show "out of date" and update with one commit), and checks and publishes what the
  assistant wrote. For small fixes the author can edit `config.json`, `AGENTS.md` (outside the managed block) and
  chapter markdown directly. Each save is one commit to the chosen branch, refused if the file changed on GitHub since
  it was opened, so an assistant's pushes are never overwritten.
- **One book at a time.** An author picks a book and works on it for a long time, so the page is a column of numbered
  steps rather than a book list beside tabs. Connect and Choose fold away once a book is open, and the branch picker
  stays at the top.
- **A book says it's a book.** A repository is listed when its `config.json` has a numeric top-level
  `"availabooksVersion"` (now `1`), not merely a `config.json`. The number leaves room to change the format later.
- **The clip list comes from the build.** Clip ids are hashes of the words, so only the build knows which clips a
  book has and in what order. It writes `clip-order.json` (each chapter's clips in reading order, with the start of
  their words) into the site, and the Audio step reads the staged copy's. Nothing extra is committed to the `audio`
  branch, and the list always matches the book as staged; stage again after changing the book.
- **The voices travel with the book.** The VoiceWave voices a book is narrated with are in its `config.json`
  (`"narration"`), not in the browser that made the clips, so anyone narrating the book uses the same ones. Page
  Narration reads and saves them on `manuscript` (what Stage builds) through Author Tools, so a change applies at once
  without staging again; the build's check and Configure check the field. A voice change applies to clips made from
  then on; existing clips keep their voice until they are made again.
- **Narration happens on the book.** Page Narration works on the staged copy itself, so the author sees which
  paragraphs have audio where they read them, and makes missing clips from there. Like the side panel extension, it
  makes clips through the author's own logged-in VoiceWave tab and hands them to Author Tools to commit, so neither
  extension holds a VoiceWave password or a GitHub token. The two are separate extensions: Page Narration copies the
  shared VoiceWave and Author Tools modules from `extension/`, and a test fails when a copy drifts.
- **GitHub is the backend.** Books, their built sites and their narration are branches of the book repo (`manuscript`,
  `site`, `published`, `audio`). The app has no server and no database of its own.
- **The token stays with the author.** It is kept in the browser, or encrypted in the author's own useMyCloud hub, never
  on an AvailaBooks server.
- **Docs don't deploy the app.** The deploy workflow ignores `docs/**` and `AGENTS.md`, so design-doc edits never
  republish author.availabooks.org.

## How it fits the other projects

- **[availabooks.org](site.md)** (`site/` in this repo) copies each listed book's `published` branch, the build
  made and staged here. Publish asks publish.availabooks.org (`publisher/`) to deploy it straight away; a check
  every 30 minutes is the backup.
- **[useMyCloud](https://github.com/availabooks/useMyCloud/blob/main/docs/design.md).** `js/vault.js` uses the
  useMyCloud client SDK (vendored in `js/vendor/usemycloud.js`, version 0.8.0) with `encrypt: true`, so the author's
  GitHub token follows them to any browser while their hub stores only ciphertext. The grant is tied to the origin
  https://author.availabooks.org, which serves nothing else. Pasting a token stays the main way in.
- **The authoring package** (`author-hub/`, CODE id `thegove/availabooks-author`) is a useMyCloud app the author
  installs in their own cloud. Its tools, listed in the hub's MCP server, let any assistant connected to the hub work
  on a book, including assistants that can't run git. The tools list books, read files and the book's writing guide,
  and write one file per commit to the assistant's own branches. Every write must give the sha it read, so nobody's
  edit is lost. They never touch `manuscript`, `site`, `published`, `audio`, `.github/` or the managed skill, with one
  exception: `create_book` (0.3.0) starts a new book the way New book here does, from this site's live bundle
  (`gen/instructions.json`, laid out by `js/instructions.js`), writing the new repository's first `manuscript`
  commit. It needs a token that may create repositories (Administration: Read and write, All repositories). The
  `preview` tool builds the branch in an open Author Tools tab (below), or returns a deep link (`js/deep-link.js`)
  that opens the branch here and builds it. The package has its
  own GitHub token, as a setting in the author's cloud: hub apps can't read this page's encrypted copy, which is by
  design. It reuses `js/github.js`, copied in at build time. A skill (`author-hub/skill/`) tells assistants how to use
  the tools.
- **Live preview.** The package names https://author.availabooks.org as a companion in its `code.json`, and Author
  Tools answers it over a useMyCloud channel (hub 0.27.0 or later). When the assistant calls `preview`, the package
  posts `preview.request` and an open, connected tab (`js/assistant-channel.js`) builds the branch, one request at a
  time, and replies with the check's counts and up to 100 problems. A build that takes over 25 seconds comes back
  `pending`, for `preview_result`. With no tab listening, the tool returns the link. A request can only build: it
  changes nothing on GitHub, and Merge, Stage and Publish stay the author's buttons. The page shows the build in
  Preview when it's the open book and branch, and otherwise only logs it.
  Hubs before 0.27.0 refuse a connection that asks for a scope they don't know, so the page first connects with
  `data` only. Once connected, it checks `features.channel` in `/api/v1/me` and offers **Allow previews**, which
  connects again with `channel`. It remembers that hub and keeps asking for `channel` there, because connecting
  without it closes the page's channels.
- **The runtime** (`runtime/` in this repo, formerly availabooks/book-tools, now archived) provides the reader's
  system files and the component registry that `instructions/scripts/write-components.mjs` turns into the guide's
  `references/components.md`.
- **audio-manager** (availabooks/audio-manager, archived) was replaced by the Audio step, which writes the same `audio`
  branch layout (`<id>.mp3` clips plus `clips.json`).

## Status and history

| Date | What changed |
| --- | --- |
| 5 Dec 2026 | Author Tools: preview, publish and narrate books in the browser; New book chooses the owner; merging separated from publishing; voice recorded per narration clip; useMyCloud SDK 0.5.0 (connect with a phone) |
| 7 Dec | Joined the project family; deploys skip doc-only changes. Decided: the `site` branch is what every host publishes. Moved into availabooks/availabooks as `author/`. Publish split into Stage (the book's GitHub Pages, a staged copy for a listed book) and Publish (a listed book's `published` branch, deployed to availabooks.org at once through publish.availabooks.org). The page became numbered, collapsible steps, with direct editing of `config.json`, `AGENTS.md` and chapters; books are marked by `"availabooksVersion": 1` in `config.json`, added to all 18 existing books (and those repos made public) |
| 8 Dec | The Audio step lists clips in book order (from the staged build's `clip-order.json`), each with its own Upload button. A second extension, Page Narration (`page-narration/`), works on the staged book's own pages: each paragraph is marked with whether its clip exists, hovering one plays or makes it, and each chapter and the table of contents show counts with buttons to make the missing clips. Books name their narration voices in `config.json` (`"narration": { "voices": { "heading", "body" }, "speed" }`), which the build and Configure check; Page Narration's voice chooser plays VoiceWave's samples and saves the choice there (on `manuscript`, through Author Tools). Its toolbar button shows or hides its tools, and it opens Author Tools and VoiceWave in background tabs when they're needed |
| 11 Dec | The authoring package (`author-hub/`): MCP tools in the author's own cloud for any AI assistant (read books, write on its own branches, never merge), a skill, and an owner-only activity log. Deep links open a book and branch here and build the preview. Proposed to useMyCloud: channels between hub apps and sites, for a live preview hand-off. Then built on them (hub 0.27.0, SDK 0.8.0): the package's `preview` asks an open Author Tools tab to build the branch and returns the check's problems, with the link as the fallback (package 0.2.0) |

## Open questions

- **Retiring the old paths.** When do the VS Code extension in book-tools and the audio manager stop being supported?
- **One place for the voices.** Page Narration uses `config.json`'s voices (falling back to `narration.json` on the
  `audio` branch for a voice it leaves out), but the side panel extension still reads and saves only `narration.json`.
  Should the side panel move to `config.json` too, and `narration.json` be retired?
