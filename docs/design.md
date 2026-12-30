# AvailaBooks Design

Dec 7, 2026 · @Gove Allen

AvailaBooks is a nonprofit publisher of free textbooks. Authors write books for their own classes, with their own AI
assistant, in one GitHub repository per book; readers read them free at availabooks.org or on a book's own GitHub
Pages. AvailaBooks licenses book content to for-profit course providers for a fee that keeps it running and pays
authors a share when their course is licensed. AvailaBooks never grades: practice in a book is ungraded, and grading
belongs to a separate project.

Code: this repo (GitHub: `availabooks/availabooks`). Its [README](https://github.com/availabooks/availabooks/blob/main/README.md)
lists the folders, how to work on them and the workflows. This doc covers the whole repo: what it is for, the choices
behind it, how it fits the other projects, and what is still open. [author.md](author.md) covers the author app and
[site.md](site.md) availabooks.org; [reader-state.md](reader-state.md) is how the reader keeps a reader's data. Status
as of Dec 7, 2026.

## Where it runs

| Address | What | Hosting |
| --- | --- | --- |
| author.availabooks.org | The author app (`author/`) | This repo's GitHub Pages |
| availabooks.org | Every listed book, the reader's system files (`/dev/`, `/stable/`), the catalog | One assets-only Cloudflare Worker on the availabooks@gmail.com account, Workers Free plan |
| publish.availabooks.org | Approves an authorized book's build when its author publishes it to availabooks.org, and starts the availabooks.org deploy (`publisher/`) | A small Worker script with a KV namespace on the same account |
| admin.availabooks.org | Where AvailaBooks admins sign in with their own useMyCloud cloud and authorize books for availabooks.org | The same Worker, with the page in `publisher/admin/` |
| audio.availabooks.org | Narration clips | R2 bucket `availabooks-audio`, a copy of each book repo's `audio` branch |
| `<owner>.github.io/<book>/` | Every book's review copy: the staged build, read before anything goes live | The book repo's GitHub Pages |
| `site-<name>.<author's subdomain>.workers.dev` | A book AvailaBooks hasn't authorized, published by its author: exactly the staged build | A website in the author's own useMyCloud hub, in their own Cloudflare account |

Readers' notes and settings live in their own Google Drive (through Teather) or their own useMyCloud hub; AvailaBooks
keeps none of it. A reader without a cloud can set one up from the book's account menu (**Set up a free cloud**)
without leaving the page: useMyCloud's setup runs in a frame in a dialog, in AvailaBooks' colour and without app
hosting, and the book is connected at the end.

## The pieces

| Folder | What it does |
| --- | --- |
| `runtime/` | What every book page loads: the template, styles, `system.js`, the reader store, notes, narration and the practice components. `system/` is served as `/dev/`; `stable/` is a frozen copy of the last stable files from availabooks/book-tools; `modules/` holds the sources Vite bundles into `system/` |
| `build/` | The book build library: book files in, site files out, converting markdown with remark. Runs in the author's browser and in Node |
| `author/` | The author app: preview any branch and edit it in place, watch the author's own AI work in the preview, merge into `manuscript`, publish to the author's cloud and (once authorized) availabooks.org, keep the book's AI instructions current, narrate ([author.md](author.md)) |
| `site/` | Assembles and deploys availabooks.org from the listed books' approved builds ([site.md](site.md)) |
| `publisher/` | publish.availabooks.org and admin.availabooks.org: admins authorize books, the publisher records approved builds and starts that deploy |
| `instructions/` | What AI assistants follow when writing a book, installed into book repos |
| `narration-helper/` | The Narration Helper Chrome extension: lets Author Tools' Narration tab make clips with a voice service ([author.md](author.md)) |

## How it works

1. Each author of a book has one draft (`draft-<GitHub login>`), where they and their assistant write. In the author
   app the author previews it (the same build as publishing, in the browser) and adds it to `manuscript`, the book
   as a whole; only the manuscript is staged and published ([author.md](author.md#drafts-and-the-manuscript)).
2. **Publish** builds `manuscript` and puts it on a website in the author's own useMyCloud hub (the hub's websites,
   through the SDK's `cloud.websites`), at an address the page shows: that is where readers find the book. The same
   build replaces the book's `site` branch (with a `build.json` saying what it was built from).
3. **Publish to availabooks.org** is an option for a book an AvailaBooks admin authorized at admin.availabooks.org
   (or one in `site/catalog.json`). `published` points at the `site` commit, which takes write access to the book; then
   publish.availabooks.org checks the book is authorized, approves the commit and starts the deploy. availabooks.org's deploy workflow copies each listed book's approved commit, adds a Pagefind
   index, deploys, and copies new narration to R2, usually 2 to 3 minutes later; the author app says when the book is
   live. A check every 30 minutes is the backup.

## Design choices

- **One repo for runtime, build, author app and deployer.** They change together; in three repos (book-tools,
  author-tools, site) that meant dev and stable copies, scripts reaching into each other's checkouts, and two
  builders. Books stay in their own repos because authors own them.
- **One build.** The browser build is the preview and what readers get; nothing rebuilds a book later.
- **Static, free at any size.** availabooks.org is static files with no Worker script, so reading costs no Worker
  requests on Cloudflare's Free plan (the publisher runs only when an author publishes). Nothing a reader does needs an AvailaBooks server.
- **Stage on GitHub Pages, publish on Cloudflare (16 Dec 2026).** Every book is staged first, as a review copy on its
  GitHub Pages. Publishing puts exactly that staged build live, and builds nothing: on availabooks.org for a book an
  AvailaBooks admin authorized, otherwise as a website in the author's own useMyCloud hub.
- **An admin's authorization is the gate, checked on a server, and book repos hold no AvailaBooks secrets.** An admin
  lists and authorizes a book at admin.availabooks.org, signed in with their own useMyCloud cloud (the publisher checks
  the cloud is an admin's and accepts the token, so there's no password); `site/catalog.json` lists books by pull
  request too. publish.availabooks.org approves an authorized book's build when its author publishes, and the deploy
  copies only the commits it approved, so an author's own GitHub access can't put a build on availabooks.org. GitHub's `repository_dispatch` would need a token with Contents: write here,
  which would let anyone with write access to any listed book push to the runtime and the author app. Instead Author
  Tools calls publish.availabooks.org, whose token can only start the deploy.
- **No grading.** Practice is checked in the browser and kept in the reader's own storage.

## How it fits the other projects

- **[Teather](https://github.com/availabooks/teather/blob/main/docs/design.md)** and
  **[useMyCloud](https://github.com/availabooks/useMyCloud/blob/main/docs/design.md)** are where readers keep their
  data (`runtime/system/reader-store.js`); the author app can keep an author's GitHub token, encrypted, in their
  useMyCloud hub. Authors can also install the authoring package (`author-hub/`, from CODE) in their hub. It gives
  their AI assistant tools for their books over MCP ([author.md](author.md)).
- **[AvailaBooks and PrivaCourse](https://github.com/technology-learning-company/ed-tech-design/blob/master/availabooks-privacourse-integration.md)**
  covers licensing books to courseware providers, who run assessments on their own copies.
- **availabooks/app** (accounts and courses) is being retired once the grading project has what it needs;
  **availabooks/book-tools** is replaced by this repo and archived.

## Status and history

| Date | What changed |
| --- | --- |
| 7 Dec 2026 | Repo created from availabooks/author-tools and availabooks/site (with history) and book-tools' runtime. author.availabooks.org and availabooks.org deploy from here. Book betas (a `beta` branch built by book-tools for GitHub Pages) dropped. Publishing split into Stage (the book's GitHub Pages, a shareable staged copy) and Publish (availabooks.org, from a `published` branch, deployed at once through publish.availabooks.org); this also covers the planned shareable drafts |
| 8 Dec | Narration on the book: the Page Narration extension (`page-narration/`) marks which paragraphs of a staged book have audio and makes missing clips from the page. Books name their narration voices in `config.json` (`"narration"`), chosen and saved from that extension ([author.md](author.md)) |
| 17 Dec | Narration moved into Author Tools' Narration tab, on the manuscript only. The side panel extension (`extension/`) is retired, and Page Narration became the Narration Helper (`narration-helper/`), a relay the tab uses to make clips with VoiceWave (Revoicer next) ([author.md](author.md)) |
| 18 Dec | Readers can set up a useMyCloud cloud inside the book (account menu, **Set up a free cloud**): useMyCloud's setup in a frame, fitted to AvailaBooks, then the Cloud Key and connecting the book, all in a dialog over the page |
| 11 Dec | The authoring package (`author-hub/`): a useMyCloud app, published to CODE, that gives an author's AI assistant tools for their books; Author Tools deep links. An open Author Tools tab builds previews the assistant asks for, over a useMyCloud channel, and sends back the check's problems ([author.md](author.md)) |

## Open questions

- **Self-contained books.** Copy a fixed version of `runtime/` into each `site` branch, so one build works on
  availabooks.org, GitHub Pages and at a course provider, and `/dev/` and `/stable/` go away?
- **Practice events.** What should the runtime announce (attempts, "check my work" results) so the grading project can
  wrap a licensed copy without AvailaBooks storing grades?
- **Licensing metadata.** Authors, revenue split and license terms in each book's `config.json`, and a `licensing.md`
  saying what a course provider receives.
