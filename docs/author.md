# AvailaBooks Author Tools Design

Dec 7, 2026 · @Gove Allen

Author Tools is a web app at **author.availabooks.org** for writing an AvailaBooks book with nothing installed. The
author writes with their own AI assistant (such as Claude Code on the web), which edits the book's GitHub repository.
In Author Tools the author previews any branch, merges, stages and publishes, edits `config.json` and chapters directly,
keeps the book's AI instructions current, and records narration. It replaces the VS Code extension (`book-tools/author/vscode`) and the audio manager.

Code: `author/` in availabooks/availabooks (see [design.md](design.md) for the whole repo). Its [README](https://github.com/availabooks/availabooks/blob/main/author/README.md)
covers the publish flow, the files, the AI instructions and how to work on it; `build/index.js` describes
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
| The app (`index.html`, `js/app.js`, `js/views.js`) | Screens chosen by the address: Sign in, Your books (a shelf with each book's status, and Start a new book), and one book's tabs: Overview (the one next step), Chapters, Edit and Preview, Publish, Narration, Settings (with Book details). Every screen that waits for data shows glowing placeholder shapes |
| `js/file-editor.js`, `js/chapters.js` | Editing `config.json`, `AGENTS.md` and chapter markdown on a branch, one commit per save. Chapters are edited in a dialog over the overview: Edit beside a chapter (or in the preview) opens it on the branch with its newest writing, and Add new chapter asks for a title and, in one commit, makes `chapters/NN-<id>.md` and lists it in `config.json` at the end of every version, before appendices (`withNewChapter` in `js/book-config.js`). There is no Chapters tab: an old `…/chapters` address opens the overview |
| Settings and Book details (`js/views/settings.js`, `js/views/book-details.js`) | The book's details as a form over `config.json` that saves as the author types, each save changing only the fields they changed so an AI's edits made meanwhile survive; the AI's house style, updated only when the author clicks; notes for the AI kept in an "Always remember" section of `AGENTS.md`; everything GitHub-shaped under Advanced, closed by default |
| Editing in the preview (`js/views/preview-edit.js`, `js/edit-blocks.js`, `preview-host/public/book-editor.js`) | Edit on the Edit and Preview tab: the author clicks a paragraph, heading, list or caption in the built book and types. Previews are built with a hidden comment before each block of a chapter's markdown, which the build passes through, so each block on the page names where it came from; inside boxes of writing (learning objectives, callouts) each block is marked too, so their lists and paragraphs edit like any other. Heading numbers stay the build's; arrows move a heading up or down a level, and the page renumbers. A link's card opens, changes or removes it, or makes a QR code of it in Availabooks' colours (navy squares touching at rounded corners, so scanners still read it). Tab moves between the things that can be edited in place. The basics of a document editor: tables cell by cell with rows and columns, Enter for a new paragraph, and pictures inserted from a file (committed to `images/` with their figure). Blocks added this way are tracked until the next build, so they save in the right place and stay editable. The bar above the preview (Edit only) adds any kind of block after the selected one, or at the end of the chapter: it saves the block's starter markdown at once (`STARTERS` in `js/views/preview-edit.js`) and the page shows it ready to type in. Delete takes a block out of the markdown (Undo, in the panel, puts it back after the block before it); Up, Down and dragging a block's grip move it as one change (`moveBlock`), before or after another block, inside a callout or out of it. The page changes at once and puts things back if the save fails. A picture added while the caret is in a list's item goes inside that item, indented under its words (`withBlockInItem`), so a step can have its screenshot and the numbering carries on; the list becomes a loose one, which pandoc needs for a figure in an item. A chapter's title is edited by clicking the page's heading: only the title part is editable (the "Chapter 1:" label is the build's), and it saves to `config.json` in every version that lists the chapter, changing nothing else in the file (`withChapterTitle`). Grips for dragging appear only beside a block that has been clicked, and beside the callouts around it. ⌘/Ctrl-click adds blocks to the selection: Up, Down, Delete and a grip's drag then move or delete them all together, keeping their order (`moveBlocks`, `removeBlocks`). A callout is a box around a blockquote (`::: {.tip}` then `> words`), which is what the page's styles are on; the bar's Kind menu changes the selected callout's first line only (`withCalloutKind`). With the chapter's title chosen, a new block goes under it, before the chapter's first block. Undo and redo (⌘Z, ⇧⌘Z, or the bar's buttons) keep each saved change's file text before and after, and make the change the other way round on the file as it is now, found by the text around it, so an AI's edits elsewhere survive (`retarget`); typing in one block, a pause after a pause, is one step. While a block is being typed in, ⌘Z is the browser's own undo of that typing. After an undo the preview is built again from what's saved and opens on the same page and scroll position. Pictures from the bar are chosen in Author Tools, because a page in the preview can't open a file chooser for a click made outside it. While Edit is on, the page carries `data-reader-tools="off"` on `<html>`: the reader's own tools (notes and highlights, feedback, the learner profile's marker, narration's click-to-play) check it in `runtime/system` and stand down, and the editor's styles hide them for older readers, so the two sets of tools never compete. Read puts them back. An edit goes back as markdown (pandoc, with raw HTML left out) only when it turns back into the same thing; otherwise, and for callouts, quizzes and the like, the block opens as text. Each change is one commit to the draft, changing only that block as it is on GitHub now, so an AI's edits elsewhere survive; when the AI changed the same block, the author chooses. Client-only: an AI's saves show within the usual 30 seconds |
| Trying the cloud app from a pull request (`author-hub/scripts/build.mjs`, `scripts/bundle.mjs`, `.github/workflows/preview-author.yml`) | A PR's Author Tools preview also serves a copy of the authoring package as a bundle, under its own package id and naming that preview as its companion, so the owner can install it from a link (with its fingerprint) in their own cloud and try the PR with a real AI, beside the real app and without deploying over it. The PR's preview talks to that copy (`packageIdFor`), never to the real package. The owner approves the install with their Cloud Key; the workflow has no access to anyone's cloud |
| Watching the AI work (`js/ai-presence.js`, `js/views/preview-ai.js`, `js/views/ai-connect.js`, `preview-host/public/book-ai.js`) | The AI is the author's own (Claude, ChatGPT and so on), connected through their cloud and the authoring package; nothing about it is built into Availabooks. The package's `focus` tool names a paragraph and a note, and `write_file` and `delete_file` announce each save. Each can carry `ai`, the name the AI gives itself, because the hub doesn't say which AI is calling; the page says "Your AI" until it has one. A pill in the middle of the header, on every screen, is the only place that shows the connection or how to make it, and says only what is known: "Connect your AI" while this tab can't hear an AI, "Ready for your AI" while it listens (the hub can't say whether an AI is attached), and a green circle with the AI's initial once an AI has reached this tab in the last 30 minutes (a `focus`, a save, a preview it asked for, or a `current_view`). Clicking it opens a window: when not connected, the steps (connect your AI via UseMyCloud (MCP), which also lets this page hear it if it can't yet; then a prompt to paste into the AI that names the book, the draft shown and the chapter in view and asks it to select that chapter's title with `focus`, or with no book open asks it for `current_view`; the window's status turns "connected" when it answers) and when an AI last reached the page; when connected, the AI's name, when it was last heard, the cloud it comes through and the last three things it did here, with a link to the activity log and the steps a click away. The activity log is the full record: every preview the AI asks for, every `current_view`, focus and save goes in it, in purple, named by the AI (`describeAiMessage`). In the preview, the paragraph glows with "<name> is thinking about this" and its note, the preview opens the chapter the AI is on, and the card beside it (shown only while the AI is doing something there) says what the AI is on and, when the AI is working on another draft than the one shown, says so with a button to show it. When it saves, the preview is built again quietly (the one on screen stays, the card says "Building the preview", the new one replaces it on the same page and scroll), and the paragraphs that changed (found by comparing the chapter's blocks with what the preview showed) are typed out with a mark that stays until clicked, and listed with Undo. A page is addressed by where the build put it: at the top for a one-version book, under a version folder otherwise, and only when the page exists (a missing page would replace the book with "This preview isn't here any more"). The preview also checks the branch every 10 seconds, for assistants that push straight to GitHub. New writing waits while the author types; if both changed a paragraph the existing Keep mine / Keep the AI's choice applies. One channel listener serves builds and these announcements, because each listener resumes from a position kept per channel. Announcements are data: they can highlight or refresh a preview, never change the book. The other way round, the package's `current_view` (0.6.0) asks the tab what the author is viewing (`view.request`); the tab answers at once with the screen, book, branch and tab, the chapter open in the editor dialog with its selection, and on Preview the page, chapter, paragraphs on screen and selected words, which the book page gives (`ab-view`). It leaves the page only when the AI asks, and the log says so each time |
| `build/` | **The book build library**: book files in, site files out, converting markdown with remark (`build/remark/`). Runs unchanged in a browser (a Web Worker here) and in Node (tests, `scripts/build-local.mjs`) |
| `preview-host/` | preview.availabooks.org: where previews run, on an origin of their own so a previewed book's scripts can't reach Author Tools or the author's GitHub token. Static files on Cloudflare: a page that takes builds only from Author Tools, and a service worker that serves them from Cache Storage. Images and narration are still downloaded by Author Tools, which passes them on |
| `js/publish.js`, `js/github.js`, `js/live-watch.js` | Merge into `manuscript`; Stage (build, save it to the `site` branch in one commit, put that on the book's GitHub Pages as the review copy); Publish the staged build: to availabooks.org for a book an AvailaBooks admin authorized (`published` points at the `site` commit, then publish.availabooks.org approves it; watch for it going live), otherwise to a website in the author's useMyCloud hub |
| `instructions/` | What AI assistants follow: the house writing guide (`skill/`, installed in each book as `.claude/skills/availabooks/`), the managed block of each book's `AGENTS.md`, and a new book's starter files |
| `instructions/workflows/` | `pages.yml`, which Stage installs in each book's `manuscript` to put the `site` branch on the book's GitHub Pages (the review copy) |
| `js/audio/`, `narration-helper/` | Narration: the manuscript's clips in reading order, chapter by chapter, each with its words, its part and an Upload button; choosing clips, uploading many and the script to record from; the pronunciation list; unused clips; the commit queue for the book's `audio` branch. With the Narration Helper Chrome extension installed, also the book's voices and **Make**, which makes the chosen clips with a voice service (VoiceWave; Revoicer next) through the author's own logged-in tab |
| `js/vault.js` | Optionally keeps the author's GitHub token in their own useMyCloud hub (below) |
| `js/deep-link.js` | Links that open one book on one branch, and can start its preview build: `?repo=owner/book&branch=…&step=preview&build=1`. The page reads the link once, at sign-in, and takes it out of the address bar |
| `js/assistant-channel.js` | Builds previews the authoring package asks for over a useMyCloud channel, and replies with the check's results (see Live preview below) |
| `author-hub/` | The authoring package for the author's personal cloud (below): tools for any AI assistant connected to the author's hub, and a skill |

## How it works

1. The author's AI assistant pushes its work to a branch of the book repo.
2. **Preview** picks the newest draft, builds the whole book in a Web Worker, and shows it, building again whenever the
   AI saves to that branch. The check's problems (broken links, figure references, missing images) are listed in plain
   words, each with a fix request the author copies into their AI.
   The preview's Publish button opens **Publish**: a timeline of steps 3 to 5. Staging comes first, for every book, so
   nothing goes live before the author has read the review copy; publishing then takes exactly the staged build. The
   check's problems stop staging unless the author goes ahead anyway. Merging a branch is still there on its own under
   Technical details.
3. **Merge into manuscript** merges the draft into `manuscript` (part of staging when a draft is chosen).
4. **Stage** builds `manuscript` the same way, replaces the `site` branch with the build (one commit, no history;
   unchanged files reuse their blobs) and puts it on the book's GitHub Pages, at `https://<owner>.github.io/<repo>/`:
   the review copy. It installs `pages.yml` in `manuscript` first (so the build is of `manuscript` as it ends up),
   turns Pages on (deployed by GitHub Actions) and starts the workflow. GitHub Pages trouble (a private repository on
   GitHub's Free plan, a book over 1 GB, a workflow GitHub can't start yet) is a note, not a stop: the build is staged
   and can still be published. A book an admin authorized is built for availabooks.org (narration from
   audio.availabooks.org, so no clips in the build); any other book carries its clips in `audio/`. The build's links
   are relative, so the same files work under `/<repo>/` on GitHub Pages and at the root of a cloud website.
5. **Publish** takes the staged build as it is, and builds nothing:
   - **to availabooks.org**, for a book an AvailaBooks admin authorized at admin.availabooks.org (or listed in
     `site/catalog.json`): the `published` branch is pointed at the `site`
     commit, which only someone with write access to the book can do; then publish.availabooks.org checks the book is
     authorized and approves that commit, and no other. availabooks.org deploys only approved
     commits, so readers there get exactly the review copy, usually 2 to 3 minutes later; the page says when it's live.
   - **to the author's own cloud**, for any other book: the `site` branch's files go on a website in the author's
     useMyCloud hub, at `https://site-<name>.<their-subdomain>.workers.dev` (the hub's websites, published through the
     SDK's `cloud.websites` with the `websites` scope, asked for once with "Let Author Tools publish"; only files the
     hub doesn't have are sent, and each file is downloaded from GitHub once per browser, then cached). A hub without
     a File Vault keeps websites in its database, 5 MB a file and 200 MB in all (hub 0.50.0); Author Tools checks each
     file's size against the hub's limit before downloading anything, and names any too big, with a pointer to the
     File Vault. The website's name and address, and which `site` commit it has, are kept in the author's hub
     (`book-site.<owner>~<repo>` in Author Tools' store).

## Drafts and the manuscript

Most authors have never used git, and a book can have several. So the site never shows branches, commits or
merges, only these words:

- **The manuscript** is the book as a whole: the `manuscript` branch, the book's default. Nothing writes to it
  directly; it changes only when an author adds their draft to it. Only the manuscript is staged and published.
  publish.availabooks.org enforces that for availabooks.org (a build whose `build.json` names a commit the
  `manuscript` branch doesn't have is refused, `not-manuscript`), since Author Tools runs in the author's browser.
- **A draft** is one author's workspace: the branch `draft-<GitHub login>`, lower case, made from the manuscript
  the first time that author (or their AI) writes. Each author has exactly one draft per book. The site calls it
  "Your draft" or "Alice's draft" (`branchLabel`); a branch that isn't a draft still shows by its own name. The
  author's AI writes only to its author's draft: the authoring package refuses every other branch. An AI working on
  GitHub directly may still name a branch `draft-<subject>`, so the name alone doesn't make a branch a co-author's:
  one whose new commits are all by the signed-in author is theirs to add, shown as "Draft “<subject>”"
  (`isCoauthorsDraft`). With a real co-author's draft chosen, Publish leaves it out and stages the manuscript.
- **Any branch can be previewed.** Preview isn't limited to drafts or the manuscript.
- **A draft preview** is a draft shared for review: **Share a draft preview** (in Edit and Preview, and on the
  overview's "Your draft has new writing") builds the branch as it's saved now and puts it on a public website in
  the author's own useMyCloud hub, at `https://site-<book>-<branch>.<their-subdomain>.workers.dev`
  (`js/draft-preview.js`, `js/views/draft-preview-card.js`). The author sends the link to co-authors, who read it
  before the draft is added to the manuscript, with no GitHub account and no availabooks.org address. Each branch
  keeps its own website, so sharing again ("Update the draft preview", offered once the draft has new saves)
  keeps the link; the hub takes only the files it doesn't have. It's built like the live preview but without its
  editing marks and without narration (built with `audioEnabled` off, so there's no player and no clips to send:
  it's for reading the writing), the check's problems don't stop it, and its `robots.txt` asks search engines to
  stay out. Once
  the draft is added, the card says so and offers Stop sharing, which deletes the website. Where it is is kept in
  Author Tools' store in the author's cloud (`draft-preview.<owner>~<repo>~<branch>`). A review's pull request
  (`addToManuscript` with `review`) links it (`previewUrl`).
- **Add my changes to the manuscript** (`addToManuscript`) first brings the manuscript into the draft, then moves
  the manuscript forward to the draft's head. Afterwards the draft and the manuscript are the same commit, so
  "one draft per author" holds forever with no branch to reset. A book can ask for review instead: the same step
  then opens (or finds) a pull request from the draft for the book's owner to approve.
- **Keeping drafts current** (`syncDraft`): when the manuscript has writing a draft lacks, it comes in file by
  file. A file only the manuscript changed comes in, a file only the draft changed stays, and a file both changed
  is a conflict. Nothing is written until every conflict has a choice: "mine" keeps the draft's file, "theirs"
  takes the manuscript's. Combining both means writing the combined text in the draft and then choosing "mine".
  Conflict markers never reach a file. A draft with nothing of its own just moves up to the manuscript.
- **Versions.** A draft's commits are its saved versions (`versions`). Restoring one (`restoreVersion`) makes a
  new commit with that version's files on top, so a restore can be undone the same way. Nothing is force-pushed.
  The manuscript is never restored directly: restore a draft, then add it.
- **Editions.** Each publish tags the manuscript commit the build came from, `edition-YYYY-MM-DD` (then `-2`, `-3`
  on the same day), so published versions are named checkpoints. A tag that can't be made doesn't stop the publish.

The logic is `js/drafts.js`, shared with the authoring package (copied in at build time) and tested against a
stand-in GitHub that keeps real history (`tests/drafts.test.mjs`). Bringing the manuscript in compares the three
trees (merge base, draft, manuscript) and writes one merge commit with both parents, in about ten GitHub requests,
so it fits a Worker's 50 subrequests. The package's tools are `draft_status`, `sync_draft`, `draft_versions` and
`restore_version`; `write_file` and `delete_file` write to the draft when `branch` is left out, and reading defaults
to the draft too (or the manuscript before there is one). `writing_guide` still reads the manuscript, where Author
Tools keeps the guide current. Adding to the manuscript is the author's button, never the AI's.

**On the site** (`js/views/drafts.js`, `js/views/book-home.js`, `js/views/preview.js`, `js/views/publish.js`):

- *Words.* Branches are "the manuscript", "your draft" and "bob's draft" (by GitHub login); an older branch that
  isn't a draft keeps its own name. The preview's list puts your draft first, then co-authors' drafts, then other
  branches.
- *The overview* shows your draft's new writing as the next step ("Your draft has new writing", with Preview your
  draft and Add it to the manuscript). Co-authors' drafts with new writing are listed under it, theirs to add and
  yours to preview. Chapters are marked "New in your draft" or "In bob's draft". With nothing new in your draft, an
  older branch with new writing is still offered, as before drafts. The preview opens on the same choice.
- *Your writing goes in your draft.* Edit (on a chapter, or from the preview's "Show me") and Add new chapter make
  your draft if you have none and catch it up with the manuscript first, then open the chapter there, saying "In
  your draft". When another author's draft changed the same chapter and hasn't been added, the chapter dialog says
  so. Editing in the preview of the manuscript or of a co-author's draft switches to your draft first.
- *Catching up happens when you edit, not when a page opens.* "Nothing is committed because a page was opened"
  still holds, so a draft is brought up to date when its author starts editing, when they add it, and when their AI
  calls `sync_draft`; a catch-up that needs choices waits for the add.
- *Adding.* Add it to the manuscript, and Publish's first step for a draft (Stage adds the draft, then stages the
  manuscript, which is the one-click path for a solo author), both run `addToManuscript`. When both changed the same
  files, a dialog shows each file side by side ("Yours" and "In the manuscript") and adds once every file has a
  choice; closing it adds nothing. Only a draft's own author can add it: the site refuses a co-author's draft.
- *Version history* (`js/views/history.js`, linked under the overview's chapters, `#/book/<repo>/history`) lists
  your draft's saves by day, the published editions (the `edition-` tags), and the manuscript's history, each in
  words ("Changed Offer and Acceptance", "Combined writing from a draft"). "Go back to this version" on your draft,
  and "Bring this into your draft" on an edition or an earlier manuscript, put that version's files in your draft as
  a new save on top (`restoreVersion`), after asking, so going back can be undone from the same page. The
  manuscript is never changed from here: to make an old edition the book again, bring it into your draft and add
  your draft. Co-authors' drafts aren't listed: each author's history is theirs.
- Merge under Settings, Advanced still merges any branch, for older branches.

## Design choices

- **Nothing to install.** Authors need a browser, a GitHub account and an AI assistant. The VS Code extension and the
  separate audio manager were retired in favour of this one page.
- **One build for every copy.** The build that makes the preview is the build that's staged and published, on GitHub
  Pages, the author's cloud and availabooks.org alike, so the preview is exact and no CI builds books. The `site` branch
  is the hand-off: Stage writes it, GitHub Pages shows it as the review copy, and Publish copies it as it is to the
  author's cloud or (once approved) availabooks.org. Golden tests compare the build with the old pandoc + pandoc-crossref builder's
  output.
- **remark, not pandoc (decided 16 Dec 2026).** Chapters are converted by remark (`build/remark/`), which writes the
  HTML pandoc did, paragraph for paragraph, so narration and readers' notes keep their ids. It's about 600 KB in the
  author's browser against `pandoc.wasm`'s 59 MB, and 8 times faster. Edits in the preview go back to markdown with
  it too (`build/remark/to-markdown.js`). `docs/remark-plan.md` has the comparison and what differs.
- **Stage on GitHub Pages, then publish on Cloudflare (decided 16 Dec 2026).** Every book is staged first: its review
  copy is on the book's GitHub Pages, where the author (and anyone they share it with) reads it before anything goes
  live. Publishing then puts exactly that staged build on a Cloudflare platform: availabooks.org for a book an
  AvailaBooks admin authorized, otherwise a website in the author's own useMyCloud hub, which the author owns and pays
  nothing for (a public website runs no Worker, so its page views are free). A book goes to one or the other, never
  both. Publishing builds nothing, so readers get the very build the author read.
- **(Superseded, 16 Dec 2026) GitHub Pages retired.** For a few hours on 16 Dec, Publish built the book and put it
  straight on the author's cloud, and Stage and `pages.yml` were gone. That left no copy to read before readers got
  it, so staging on GitHub Pages came back, for every book, as the step before publishing.
- **availabooks.org takes books an admin authorized, checked on a server.** The author's GitHub token can move any
  branch of their book, so the browser can't be what keeps a book off availabooks.org. An AvailaBooks admin authorizes
  a book once, at admin.availabooks.org, signed in with their own useMyCloud cloud; publish.availabooks.org records the
  approved commit each time its author publishes, and availabooks.org's deploy copies only approved commits (see
  [site.md](site.md)). The author has nothing to type: the Publish tab offers availabooks.org once the book is
  authorized.
- **The author's AI does most of the writing.** Author Tools keeps the house guide and each book's `AGENTS.md` block
  current (versioned, so books show "out of date" and update with one commit), and checks and publishes what the
  assistant wrote. For small fixes the author can edit `config.json`, `AGENTS.md` (outside the managed block) and
  chapter markdown directly. Each save is one commit to the chosen branch, refused if the file changed on GitHub since
  it was opened, so an assistant's pushes are never overwritten.
- **Screens for a subject-matter author, not steps for a developer.** The first version was eight numbered steps that
  opened and closed. Authors don't think in steps: they want to know where their book stands and what to do next. So the
  page is a shelf of books, each with a status (new writing, up to date, review copy shared), and a book's home that shows
  the one next step (the AI wrote something, so preview it; it looks right, so stage it; the review copy is right, so
  publish it). Preview and Publish follow
  the newest draft without asking which branch; branches, the separate merge, stage and publish buttons, and the raw
  files are under Settings, Advanced. Nothing is committed because a page was opened: the AI's instructions stay a
  one-click update, and every save is the author's.
- **Waiting is shown, not hidden.** Every screen that loads data shows faint, glowing placeholder shapes where the
  content will go (`js/skeleton.js`), never a bare spinner or "Loading…", so the page keeps its shape as it fills in.
- **Previews run apart from Author Tools.** A book is code: chapters can carry raw HTML and books load their own
  scripts, often written by an AI and not yet read by anyone. So previews run on preview.availabooks.org, not on
  author.availabooks.org where the GitHub token is, and its frame is sandboxed so a book can't move Author Tools to
  another page. It's static files, with no server of ours: the build still happens in the author's browser, which
  hands the pages over with `postMessage`, and Author Tools still downloads images and narration (it has the token)
  when the preview asks. The preview site is a subdomain, the same site as Author Tools, so browsers treat it as
  first-party and its service worker and storage work in the frame, Safari included. Browsers keep a frame's storage
  apart from a tab's (Safari even on the same site), so "Open in a new tab" sends the tab its own copy, with a
  MessagePort, and the tab drops its link to Author Tools before the book loads.
- **The live preview is the author's; a draft preview is for others (decided 17 Dec 2026).** The preview frame
  stays on preview.availabooks.org: it is built in the author's browser and handed over with no upload, so it's
  fast, but nobody else can open it. When co-authors should read a draft, the author shares it as a draft preview
  on their own cloud. Many books written with Author Tools will never be AvailaBooks titles, so what others read
  of them isn't at an availabooks.org address; the cloud is the author's, as for books they publish themselves.
  The review copy on GitHub Pages stays what it was: the manuscript, after Stage.
- **A book says it's a book.** A repository is listed when its `config.json` has a numeric top-level
  `"availabooksVersion"` (now `1`), not merely a `config.json`. The number leaves room to change the format later.
- **The clip list comes from the build, and only the manuscript is narrated.** Clip ids are hashes of the words, so
  only the build knows which clips a book has and in what order. It writes `clip-order.json` (each chapter's clips in
  reading order, each with the start of its words, all it says (`say`), its voice part (`voice`: heading or body) and
  `mid` for a part of a long paragraph) into the site. The Narration tab lists the manuscript's clips: the staged copy's
  list when it was built from the manuscript as it is now, otherwise a build of the manuscript made in the page, so
  narrating never waits for Stage. Drafts aren't narrated: clips are made for writing once it is in the manuscript.
  Nothing extra is committed to the `audio` branch.
- **The voices travel with the book.** The voices a book is narrated with are in its `config.json` (`"narration"`),
  not in the browser that made the clips, so anyone narrating the book uses the same ones. Each names its provider
  (`"voicewave:<id>"`; a bare id means VoiceWave), so the heading and body voices may come from different services.
  The Narration tab reads and saves them on `manuscript`, so a change applies at once without staging again; the
  build's check and Configure check the field. A voice change applies to clips made from then on; existing clips
  keep their voice until they are made again.
- **Recording is the author's; making clips is an add-on.** The Narration tab works with nothing installed: the
  author records however she likes and uploads the files. The Narration Helper extension only adds **Make**. All the
  logic (what to make, the words as spoken, checking and padding each MP3, the queue, committing) is in Author Tools
  and tested in Node; the extension is a stateless relay that sends one request at a time from the author's own
  logged-in tab on the voice service's site, so it rarely needs reinstalling and holds no password or GitHub token.
  One extension serves every provider.
- **GitHub is the backend.** Books, their built sites and their narration are branches of the book repo (`manuscript`,
  `site`, `published`, `audio`). The app has no server and no database of its own.
- **The token stays with the author.** It is kept encrypted in the author's own useMyCloud hub, never on an AvailaBooks
  server. Since 15 Dec 2026 authors must have a hub: it is the only way to sign in.
- **Docs don't deploy the app.** The deploy workflow ignores `docs/**` and `AGENTS.md`, so design-doc edits never
  republish author.availabooks.org.

## How it fits the other projects

- **[availabooks.org](site.md)** (`site/` in this repo) copies each listed book's approved build, made here and
  saved to its `site` branch. Publishing to availabooks.org sends the author's code to publish.availabooks.org
  (`publisher/`), which approves the commit and deploys it straight away; a check every 30 minutes is the backup.
- **[useMyCloud](https://github.com/availabooks/useMyCloud/blob/main/docs/design.md).** `js/vault.js` uses the
  useMyCloud client SDK (vendored in `js/vendor/usemycloud.js`, version 0.12.0, with `cloud.websites`, `cloud.token`, `cloud.installUrl` and `channel.status`) with `encrypt: true`, so the author's
  GitHub token follows them to any browser while their hub stores only ciphertext. The grant is tied to the origin
  https://author.availabooks.org, which serves nothing else. Signing in means connecting the hub; the GitHub token step
  shows only after that, when the hub has no token yet, and saves the token there, so the author pastes it once for
  every browser. A token an earlier version kept in the browser moves to the hub on its first connection. The header
  shows the connected hub by its own name (`alice` for `cloud-hub.alice.workers.dev`).
- **The authoring package** (`author-hub/`, CODE id `thegove/availabooks-author`) is a useMyCloud app the author
  installs in their own cloud. Its tools, listed in the hub's MCP server, let any assistant connected to the hub work
  on a book, including assistants that can't run git. The tools list books, read files and the book's writing guide,
  and write one file per commit to the author's own draft (`draft-<login>`, see Drafts and the manuscript above). Every
  write must give the sha it read, so nobody's edit is lost. They never touch `manuscript`, `site`, `published`,
  `audio`, anyone else's draft, `.github/` or the managed skill, with one
  exception: `create_book` (0.3.0) starts a new book the way New book here does, from this site's live bundle
  (`gen/instructions.json`, laid out by `js/instructions.js`), writing the new repository's first `manuscript`
  commit. It needs a token that may create repositories (Administration: Read and write, All repositories). The
  `preview` tool builds the branch in an open Author Tools tab (below), or returns a deep link (`js/deep-link.js`)
  that opens the branch here and builds it. Hub apps can't read this page's encrypted copy of the GitHub token,
  which is by design, so Author Tools hands the package the token over their channel when the package asks (or when the
  author saves a new one), and the package keeps it in its own data; the author pastes it once, here (0.9.0). A token
  set in the package's settings still comes first. Author Tools offers to install the package at sign-in when the
  cloud doesn't have it, and to update it when the cloud knows a newer version (`js/app-offer.js`); both open the
  cloud's own install screen, where the author approves. It reuses `js/github.js` and `js/instructions.js`, copied in at build time. The owner's copy deploys from the
  branch `author-hub-app`, where `.github/workflows/deploy-author-hub.yml` commits each build from `main`. A skill (`author-hub/skill/`) tells assistants how to use
  the tools.
- **Live preview.** The package names https://author.availabooks.org as a companion in its `code.json`, and Author
  Tools answers it over a useMyCloud channel (hub 0.27.0 or later). When the assistant calls `preview`, the package
  posts `preview.request` and an open, connected tab (`js/assistant-channel.js`) builds the branch, one request at a
  time, and replies with the check's counts and up to 100 problems. A build that takes over 25 seconds comes back
  `pending`, for `preview_result`. With no tab listening, the tool returns the link. A preview request only builds:
  it changes nothing on GitHub. The AI can also use the page as the author would (`use_page`, `js/page-control.js`),
  Merge, Stage and Publish included, with no approval step. The page shows the build in
  the Edit and Preview tab when it's the open book and branch (js/views/preview.js `buildNow`), and otherwise only logs it (`checkQuietly`).
  Author Tools is built for writing with an AI, so signing in asks for `channel` too: the cloud's own sign-in
  window is where the author agrees to it, and there is no separate step. The exception is a hub before 0.27.0,
  which refuses a scope it doesn't know (its window shows an error). The sign-in pop-up must open straight from the
  click, so the page asks the hub's `/version` ahead, when the sign-in screen shows the remembered cloud and as the
  author types one, and leaves `channel` out only when `features.channel` is missing (`js/channel-hubs.js`). A hub that
  couldn't be asked is asked for it; if the author then closes an error window, the page asks `/version` again and
  the next click leaves it out. **Allow** in the AI pill's connect window remains for a connection made without
  `channel`: it connects again with it. Asking at every sign-in also matters because signing in replaces the
  page's connection, and one without `channel` makes the hub close the page's channels in every browser. Signing
  out still closes them: it cancels the page's connection on purpose.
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
| 14 Dec | Redesign (branch `author-redesign`): the numbered steps became screens (Sign in, Your books, and a book's Overview, Chapters, Preview and publish, Narration, Settings), with a next step on each book and glowing placeholders while data loads. Editing in the preview. The AI is watched at work: a header pill says it's connected, the preview glows on what it's thinking about, opens its chapter and types out what it writes, and rebuilds quietly. The authoring package 0.3.0 added `focus`, announcements of each save, and an optional `ai` name; a PR's preview also serves a copy of the package to install and try |
| 15 Dec | A useMyCloud hub is now required to sign in: the page asks for it first and shows the GitHub token step only once it is connected and has no token, saving the token there (a token kept in the browser before moves there). Signing in with only a pasted token, and the offer to save a pasted token to a cloud, are gone. The header names the connected hub |
| 15 Dec | The overview's AI card says when the author's AI last reached the page through their cloud, with "Show how to reconnect" unfolding the getting-started steps; with no contact yet it is as before. The page keeps that time in the author's cloud beside the token (a site can't read an app's data, and channel messages last an hour at most). The authoring package 0.5.0 records it on its side too, for its own page |
| 16 Dec | The header's AI pill is the one place to connect an AI and see that it is: "Connect your AI" or "Ready for your AI" opens the steps and when an AI last reached the page; once an AI reaches the tab (within 30 minutes) it's a green circle that opens the connection's details. Gone: the account menu's Allow previews offer, the Preview card's connect button and status line, and the overview card's "last reached" note and "Show how to reconnect". The overview's "Write with your own AI" card (which AI to open on the book, things to say) stays |
| 16 Dec | The connected cloud's name moved from a pill in the header to the menu under the author's picture ("Your cloud: alice (cloud-hub.alice.workers.dev)"): signing in requires a cloud, so the pill never changed, and the AI pill's window already names it |
| 16 Dec | Author Tools no longer mentions the narration extension anywhere a person sees it: the header's "Extension connected" pill, the Narration tab's "How narration works" steps, the extension wording in Open the book and in the log, and the help page's line are gone. The bridge an installed extension calls (the meta tag and `window.postMessage`, `js/audio/panel.js`) stays, silent, so narration set up with it keeps working |
| 16 Dec | The AI pill moved to the right of the header, beside the author's avatar: the two working on the book. Once an AI is connected, its window has **Choose a picture**: the image is cropped to the middle square and shrunk in the browser to 96 × 96 WebP (JPEG where WebP isn't available), at most 24,000 characters as a data: URL, typically 2–5 KB (`js/picture.js`), and kept in Author Tools' own store in the author's cloud as `ai-picture.<name>` (`vault.saveAiPicture`; the authoring package can't take it: a page can only reach it while one of its tools is waiting, and a site can't read an app's data). Whenever that AI is connected again, by the name it gives, the pill, its window and the preview's AI card show the picture. The authoring package's `preview` and `current_view` take `ai` too (as `focus`, `write_file` and `delete_file` do) and pass it on, so the page knows which AI is calling whatever it uses |
| 16 Dec | **Books are published to the author's own cloud.** Publish builds the book and puts it on a website in the author's useMyCloud hub (hub websites, SDK `cloud.websites`, scope `websites`, asked for once with "Let Author Tools publish"), and shows its address; the build is saved to the `site` branch too. GitHub Pages is no longer used: Stage, `pages.yml` and the GitHub Pages runs are gone, and a book already there is asked to publish once to its cloud. Publishing to availabooks.org is an option for books an AvailaBooks admin authorized at admin.availabooks.org (no code to type); publish.availabooks.org approves the commit and availabooks.org deploys only approved commits. Technical details keep only Merge |
| 16 Dec | Everything the author's AI does here (previews it asks for, `current_view`, focus, saves and deletes) goes in the activity log, in purple, with the AI's name. The pill's details show the last three and link to the log; the list of changes with Undo stays beside the preview |
| 16 Dec | **Staging on GitHub Pages is back, for every book.** Publish is two steps again: **Stage** builds the book, saves it to the `site` branch and puts it on the book's GitHub Pages (installing `pages.yml`, turning Pages on), the review copy; **Publish** takes exactly the staged build, to availabooks.org for a book an admin authorized, otherwise to a website in the author's cloud (downloaded from the `site` branch, sizes checked against the hub's limits first). Pages trouble is a note, not a stop. The overview's next step after staging is "Your review copy is ready"; the header links the review copy |
| 16 Dec | **Drafts and the manuscript.** Each author of a book has one draft (`draft-<login>`), and the manuscript is the book as a whole: only drafts reach it, and only it is staged and published (publish.availabooks.org refuses a build not made from it). `js/drafts.js` brings the manuscript into a draft file by file (conflicts settled per file, mine or theirs), adds a draft to the manuscript (or opens a pull request when a book asks for review), lists and restores saved versions as new commits, and tags each published commit as an edition. The authoring package 0.7.0 writes only to its author's draft and gained `draft_status`, `sync_draft`, `draft_versions` and `restore_version`; `create_branch` is gone. The site's screens follow in a separate change |
| 16 Dec | **Drafts on the site.** The overview, preview, chapter dialogs and Publish speak of "your draft", "bob's draft" and "the manuscript". The author's edits and new chapters go in their own draft, caught up with the manuscript first; a chapter a co-author's draft also changed says so. "Add it to the manuscript" (and Stage, for a draft) asks about files both changed in a side-by-side chooser. Co-authors' drafts are listed for preview; only their author adds them |
| 16 Dec | **Publish has its own tab.** A book's tabs are Overview, Edit and Preview (was Preview and publish), Publish, Narration and Settings. The Publish screen used to be reached only from the preview's Publish button, under the Preview tab with a link back; now it is its own tab (the button still goes there). Addresses are unchanged: `#/book/<owner>/<repo>/preview` opens Edit and Preview and `/publish` opens Publish |
| 16 Dec | **Version history.** A page under the overview lists your draft's saves, the published editions and the manuscript's history in plain words. Going back, or bringing an edition into your draft, adds a new save on top of your draft (so it can be undone there); the manuscript changes only when the draft is added |
| 17 Dec | **Narration moved into the Narration tab.** With the Narration Helper extension (`narration-helper/`, Page Narration cut down to a relay) installed, the tab shows **Voices** (the book's heading and body voices with samples, saved in `config.json` on manuscript and named with their provider, and the speed) and **Make**, for the chosen clips or one line: made one at a time, newest request first, stopping with the reason when every clip would fail (logged out, no tab), padded with silence and committed like uploads. Without it, none of that shows. The side panel extension (`extension/`), the page marks on the staged book, the old `availabooks-audio` bridge and Open the book are retired. Callout labels ("Note:") and the objectives' lead-in are now read |
| 17 Dec | **The Narration tab narrates the manuscript, and recording stays the author's.** The tab lists the manuscript's clips chapter by chapter (folding, with counts), each with its words and part (heading or body); the staged list serves when it is current, otherwise the manuscript is built in the page. **Choose clips** (the whole book or a chapter; missing or all; headings, body or both) drives the list, **Upload recordings** (many files at once, or dropped, each going to the clip its name gives, `<id>.mp3`) and the **script** to record from (copy, .txt or .csv, as written or as spoken). The **pronunciation list** (`pronunciations.json`) is edited here, with Find. **Unused clips** lists recordings neither the manuscript nor the published edition uses, with Delete all; ones only the published edition still plays wait for the next publish. The build's `clip-order.json` now says what each clip narrates and in which voice, so a narration helper can make clips without the book's pages |
| 17 Dec | **Signing in keeps the AI connected.** Signing in asked for the `channel` scope only on a cloud this browser had been allowed it on, so signing in anywhere else replaced the page's connection with one without it, the hub closed the page's channels, and the author's AI lost `current_view`, `focus` and previews in every browser until Allow was pressed again. Signing in now also asks for it when the cloud's `/version` says it has channels (`js/channel-hubs.js`) |
| 17 Dec | **No separate step to let the AI see Author Tools.** Signing in asks for the `channel` scope by default, since Author Tools assumes the author writes with an AI, and the cloud's sign-in window is the consent. It's left out only for a cloud whose `/version` says it has no channels (before 0.27.0). Allow in the AI pill stays for connections made without it |
| 17 Dec | **The author's AI can use Author Tools.** `current_view` with `controls: true` lists the controls on screen with ids, and the package's new `use_page` (0.8.0) clicks, types, chooses, ticks or scrolls to one (`js/page-control.js`). The page highlights what the AI touched and says so, with Back after a move. Merge, Stage, Publish, deleting, restoring and signing out wait for the author's Allow: book text could otherwise talk an AI into publishing, so this keeps the earlier rule that those stay the author's decision. The AI can't press the note's own buttons, see or fill the token field, or throw away unsaved changes |
| 17 Dec | **No approval for the AI's actions.** The author's AI presses anything in Author Tools without asking (package 0.8.1): the Allow / Stop prompt for Merge, Stage, Publish, deleting, restoring and signing out is gone, by the author's choice, since Author Tools assumes the author writes with an AI. The page's own "Are you sure?" boxes are answered yes for a few seconds after each AI action or until the author touches the page. Still kept: no private fields, and unsaved changes are never thrown away. The risk accepted: text in a book could talk an AI into pressing Publish, so the skill tells the AI to press those only when the author asked |
| 17 Dec | **Author Tools offers the authoring package, and gives it the GitHub token.** At sign-in, a cloud without the package gets a card to add it ("Not now" is kept in the cloud), and one with an older version gets an Update notice ("Later" hides that version); both open the cloud's own install screen, where the author approves with their Cloud Key (`js/app-offer.js`, needing hub 0.54.0 for update offers). The package (0.9.0) no longer needs its own token: it asks Author Tools for the one saved there (`github.key.request`, answered with `github.key`) and keeps it in its own data, so the author pastes it once. A token in its settings still comes first |
| 17 Dec | The token step's permission list matches what Author Tools and the authoring package call: **Pull requests: Read and write** added (asking for a draft's review), Administration's reasons are starting new books and the `github-pages` environment rule Stage may add, Metadata is noted as automatic, and it says the AI's tools use the same token |
| 17 Dec | **The AI can read the page itself.** `current_view` with `html: true` (package 0.10.0) returns Author Tools' page as HTML as the author sees it (hidden tabs and closed dialogs left out), 30,000 characters at a time, or with `selector` (0.11.0) just the parts a CSS selector picks (`js/page-html.js`), so the AI can read what `current_view`'s summary leaves out, such as the Narration Helper's card that the extension adds to the Narration tab. Scripts, styles, SVG drawings, data: URLs and private fields' values are left out; the book preview's frame isn't included |
| 17 Dec | **Revoicer and HyperVoice.** The Narration Helper (1.2.0) makes clips with Revoicer (revoicer.app) and HyperVoice (taskagi.net's HyperVoice Studio) as well as VoiceWave, each from the author's own logged-in tab on its site (`narration-helper/background/revoicer.js`, `hypervoice.js`, on `site.js`). The voice chooser's provider switch shows them; voices are saved as `revoicer:<id>` and `hypervoice:<id>`. Neither has a public API: their requests were captured from DevTools |
| 17 Dec | **Choose voices: service first.** The voice chooser starts with a "Voice service" switch, one button per service the helper reaches (with its voice count once listed), opening on the service of the voice in use. The list below is that service's. A language filter appears when the service gives each voice's language (Revoicer, HyperVoice), set to English when there is one. It replaces a small unlabeled dropdown that was easy to miss |
| 17 Dec | **Draft previews.** Share a draft preview (Edit and Preview, and the overview's draft step) puts the draft, as saved now, on a public website in the author's own cloud for co-authors to read before it's added to the manuscript. One website per branch, so the link stays the same; the card says when the draft has new saves (Update the draft preview) or has been added (Stop sharing). The live preview stays on preview.availabooks.org |
| 17 Dec | Draft previews leave narration out: they're built with narration off, so they have no player and send no clips to the author's cloud |
| 19 Dec | **About the Author(s).** Every book's table of contents now ends with an About the Author(s) section: each author in `authors` order, with a photo and markdown bio from `config.json`'s new `authorBios` (keyed by name; photos in `images/`), or a silhouette and the name alone. Book details has an About the authors card to choose or upload each photo and write the bio, saved author by author so an AI's edit to another author's bio is kept; removing an author removes their bio. The build warns about a photo not in `images/` or a bio for someone not in `authors`; the skill (house style 6) tells AIs how to fill it in |

## Open questions

- **Drafts on the site: what's left.** Settled (16 Dec): drafts are named in the site's words, Add to the manuscript
  has a side-by-side chooser, edits go to the author's draft, co-authors' changes to a chapter are flagged, and Stage
  adds a solo author's draft in the same click. Decided against catching drafts up when a page opens (it would commit
  because a page was opened); they catch up when edited or added. Still open: co-authors' display names (GitHub's
  name rather than the login), a live "bob is editing this chapter" from the AI presence, a combined view in the
  chooser for files where both versions should be kept. The version history screen was built (16 Dec): restores go
  through the author's draft, never straight to the manuscript.
- **Where a book asks for review.** `addToManuscript` takes `review`, but nothing stores the book's choice yet. A
  setting in `config.json` (on the manuscript, so every author sees it) is the likely place. Review is a pull
  request today; making it binding needs branch protection on `manuscript`, which needs a token with
  Administration access, so who sets that up is open.
- **Older branches.** Books have branches from before drafts (`draft/chapter-3`, AI-named branches). They can still
  be previewed and merged under Settings, but the AI can no longer write to them. Should the site offer to fold one
  into the author's draft?

- **Narration on the author's cloud.** Settled (17 Dec): narration no longer runs on the book's pages, only in
  Author Tools' Narration tab, so where the book is hosted doesn't matter to it. Still true: an unlisted narrated
  book's clips are sent to the cloud with it, and each publish downloads them all (once per browser, then cached) to
  work out which are new.

- **Retiring the old paths.** When do the VS Code extension in book-tools and the audio manager stop being supported?
- **One place for the voices.** Settled (17 Dec): `config.json` is the place. The side panel extension, the only
  thing that saved `narration.json`, is retired; the Narration tab still reads `narration.json` for a voice
  `config.json` leaves out, so older books keep their voices until one is chosen again.
- **Revoicer.** Settled (17 Dec): captured from the author's logged-in tab and added to the Narration Helper (1.2.0),
  with HyperVoice (taskagi.net). A credit is one character; an answer about credits or limits stops the run with
  `quota`. Revoicer's request has no speed, so its voices speak at their own.
