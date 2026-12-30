# Availabooks Author Tools

A web app at **https://author.availabooks.org** for writing an Availabooks book with nothing installed. The author
writes with their own AI assistant (such as Claude Code on the web), which edits the book's GitHub repository. In this
app the author previews any branch, publishes, keeps the book's AI instructions current, and manages narration. It
replaces the VS Code extension (`book-tools/author/vscode`) and the audio manager.

The page is a few screens, chosen by the address's hash so Back and reload work (`js/views.js`): **Sign in** (with the
author's own UseMyCloud cloud, which is required; the GitHub token step shows only once the cloud is connected and has no
token yet, and the token is then kept there), **Your books** (a shelf with each
book's status, and Start a new book), and, for one book, tabs for its **Overview** (the one next step, the chapters,
the author's AI, narration), **Chapters** (edit chapter markdown directly), **Edit and Preview** (the book as readers
see it, editable in place), **Publish** (the timeline: stage a review copy, then publish it), **Tools** (the interactive pieces a chapter can use, from
`runtime/components.json`: a gallery of the public ones, and for each a plain-words "when to use it", an editor for its
block and the block working in a one-chapter demo book built here and shown on the preview site; `js/views/tools.js`,
`js/tools.js`. Every tool gets the standard editor, `js/tool-editors/default.js`, built from the `fields` its registry entry
lists; a tool that names an `editor` file in `js/tool-editors/` gets that one instead, which exports
`mount(container, { tool, text, onChange })`), **Narration** (the
manuscript's clips by chapter; choose clips to upload recordings for or to download a script of; the pronunciation
list; recordings nothing uses any more), and **Settings** (the book in brief, Your AI, Advanced, and
Book details). The menu under the author's picture names the connected cloud ("alice", with its address
`cloud-hub.alice.workers.dev`). A pill in the header, on every screen, is the one place to connect the author's AI and to see that it is (`js/views/ai-connect.js`): "Connect your AI" until this tab can hear an AI, "Ready for your AI" while it listens, and a green circle once an AI has reached it in the last 30 minutes. Clicking it opens the connect window (the steps, and when an AI last reached the page) or, when connected, the connection's details.
Screens that wait for data show glowing placeholder shapes (`js/skeleton.js`), never a bare spinner.

A repository is a book when its `config.json` has a numeric top-level `"availabooksVersion"` (now `1`). Choose the
book lists only those; New book adds it, and the build's check warns when it's missing.

Everything runs in the browser and talks only to GitHub (and availabooks.org for page templates and the catalog), plus jsDelivr for the Monaco code editor in the Tools tab (`js/code-editor.js`: light or dark to match the page, a plain text box if it can't load).
The GitHub token is kept, encrypted, in the author's own UseMyCloud hub (`js/vault.js`), never in the browser's storage. A
token an earlier version kept in the browser moves to the hub the first time the hub connects.
When the author allows it, the page also builds previews that their AI assistant asks for through the
Availabooks authoring package in the same hub (`js/assistant-channel.js`, `../author-hub/`).
When the author signs in and their cloud doesn't have that package, the page offers to add it, and at each sign-in
it offers a newer version when one is out (`js/app-offer.js`): **Add it** and **Update** open the cloud's own install
screen, where the author approves with their Cloud Key. The package gets its GitHub token from this page, over the
same channel, so the author pastes it once, here.

## How a book is published

1. Each author writes, with their AI, in their own draft of the book (`draft-<GitHub login>`; see
   [docs/author.md](../docs/author.md#drafts-and-the-manuscript)). The manuscript is the book as a whole.
2. **Preview** picks the author's draft when it has new writing (or the manuscript, or whichever branch the
   author chooses), downloads its source and builds the whole book in a Web Worker with the build
   library in the repository's `build/`, which converts markdown with remark. The built pages are shown from the preview site,
   preview.availabooks.org (`preview-host/`), an origin of its own so a book's scripts can't reach Author Tools or the
   GitHub token. While the tab is open it checks the branch every 30 seconds and builds again when the AI saves.
   The check's problems (broken links, figure references, missing images and so on) are listed in plain words, each
   with "Show me" and a fix request to copy into the author's AI; the check's own words are under Technical details.
   **Publish** (from the preview's Publish button) is a timeline of steps 3 to 5 below (`js/publish-plan.js`): add
   the new writing, stage it (merge, build, save it to the repository, put the review copy on GitHub Pages, each part
   shown as it happens), with which version the manuscript, the staged copy and readers have above it (`whereItIs`),
   then publish that staged version: to availabooks.org for a book AvailaBooks authorized,
   otherwise to the author's cloud. The check's problems stop staging, with the problems in plain words, a fix
   request, and "Stage anyway"; a book that doesn't build stops it. Merging a branch on its own is still under
   Technical details.
3. **Merge into manuscript** merges the branch into `manuscript`.
4. **Stage** (`stage` in `js/publish.js`) installs `pages.yml` (`instructions/workflows/`) in `manuscript` if it's
   missing or old, builds `manuscript` the same way, replaces the `site` branch with the build (one commit, no history;
   unchanged pages, images and narration clips reuse their blobs), turns on the repository's GitHub Pages (deployed
   by GitHub Actions; a `github-pages` environment that doesn't let `manuscript` deploy is fixed when the token can)
   and starts `pages.yml`, which puts the `site` branch on `https://<owner>.github.io/<repo>/`: the review copy.
   GitHub Pages trouble (a private repository on GitHub's Free plan, a book over 1 GB, a workflow GitHub can't start
   yet) is a note under the step, not a stop. A book availabooks.org lists is built for it (narration plays from
   audio.availabooks.org, which every availabooks.org deploy fills from the `audio` branch, so the build carries no
   clips); any other book's build serves narration from its own `audio/` folder.
5. **Publish** takes the staged build as it is:
   - **to availabooks.org**, for a book availabooks.org lists: one an AvailaBooks admin authorized at
     admin.availabooks.org, or one in `site/catalog.json` (`js/preview/host.js` reads both from
     publish.availabooks.org/catalog). It sends the `site` commit to publish.availabooks.org (`js/live-watch.js`),
     which checks the book is authorized and approves that commit; then Author Tools points the book's `published`
     branch at it. The page then watches availabooks.org's `deploy.json` and says when the book is live. A book whose
     authorization was taken back is told so in plain words.
   - **to the author's cloud**, for any other book (`publishStagedToCloud`): the `site` branch's files go on a website
     in the author's useMyCloud hub (`vault.publishWebsite`, the SDK's `cloud.websites.publish`), at
     `https://site-<name>.<subdomain>.workers.dev`. The first time, the page asks the hub for the `websites` scope
     ("Let Author Tools publish"). Whether a hub has websites comes from its `/version` (`features.websites`): a hub
     without it is asked to update, one useMyCloud runs (`false`) is told it can't, and one without app hosting is
     told to turn it on. Each file's size (from the `site` branch's tree) is checked against the hub's
     `capabilities.websites.maxFileBytes` before anything is downloaded: a hub without a File Vault keeps websites in
     its database (5 MB a file), and a book with bigger files is told which ones and to add a File Vault. Files are
     downloaded from GitHub once per browser (`js/blob-cache.js`), and only files the hub doesn't have are sent. The
     website's name comes from the book's slug (`-2` and so on if it's taken), and the name, address and `site`
     commit are kept in the hub as `book-site.<owner>~<repo>`.

The build is the only build: the preview is exactly what gets staged and published, and no CI builds books. The
review copy on GitHub Pages and the published copy are the same files.

## What's here

| Path | What it is |
| --- | --- |
| `index.html`, `js/app.js`, `css/app.css` | The app: the screens above, signing in, the book's header and branch, and Start a new book |
| `js/views.js` | The router: `#/sign-in`, `#/books`, `#/book/<owner>/<repo>/<tab>`; one screen shown at a time |
| `js/views/book-home.js`, `js/book-home.js`, `js/book-status.js` | The Overview tab and the Your books shelf: a book's status and its one next step (written, preview, publish), worked out from its branches in code with no DOM (tested in Node) and drawn with placeholders while the facts load |
| `js/skeleton.js` | The glowing placeholder shapes every screen shows while its data loads |
| `js/steps-ui.js`, `js/steps.js` | The progress list a build or publish shows as it runs |
| `js/deep-link.js` | Links that open one book on one branch (`?repo=owner/book&branch=…&step=preview&build=1`), read once at sign-in. The authoring package's `preview` tool (`../author-hub/`) makes them |
| `js/assistant-channel.js` | Builds previews the AI assistant asks for over a useMyCloud channel from the authoring package (`../author-hub/`), and replies with the check's results; answers the package's `github.key.request` with the GitHub token saved in the cloud (`sendKey`, also sent when the author saves a new one). Needs the `channel` scope, which signing in asks for (`js/channel-hubs.js`); Allow in the AI pill's connect window adds it to a connection made without it |
| `js/app-offer.js` | Offers the authoring package once per sign-in: **Add it** when the cloud doesn't have it, **Update** when the cloud knows a newer version (SDK `channel.status({ check: true })`). Both open the cloud's install screen (`cloud.installUrl`); "Not now" and "Later" are kept in the cloud. No offers on a pull request's preview, or for the owner's own build of the package |
| `js/page-html.js` | The page's HTML for the AI (`current_view` with `html: true`, optionally narrowed by a CSS `selector`), in parts of 30,000 characters: what the author sees (hidden tabs and closed dialogs left out), including what extensions added (the Narration Helper's card), with fields' current values, and without scripts, styles, SVG drawings, data: URLs or private fields' values |
| `js/page-control.js` | The AI using this page as the author would (the package's `use_page`, and `current_view` with `controls: true`): lists the controls on screen with ids, and clicks, types, chooses, ticks or scrolls to one. It highlights what it touched and shows a note, with Back after a move. There is no approval step: it presses anything the author can, Publish included, and answers the page's own "Are you sure?" boxes yes for a few seconds after each action (or until the author touches the page). It never shows or fills a private field (`data-ai-private`, the token), and never throws away unsaved changes: `confirmDiscard` refuses while it acts, and a box asking to throw them away is answered no |
| `js/channel-hubs.js` | Whether signing in asks for the `channel` scope: always, except for a cloud whose `/version` says it has no channels (older than 0.27.0, which would refuse it). `/version` is asked ahead, since the sign-in pop-up can't wait; a cloud that can't be asked is asked for the scope. Author Tools is built for writing with an AI, so there is no separate step to let the AI see the page |
| `js/vendor/usemycloud.js` | The useMyCloud client SDK (0.12.0, with `cloud.websites`, `cloud.token`, `cloud.installUrl` and `channel.status`), copied from `useMyCloud/packages/client-sdk/src/usemycloud.js` |
| `js/file-editor.js` | Edits one file on a branch and saves it as one commit, refusing if the file changed on GitHub meanwhile. Used for `config.json`, `AGENTS.md` and chapters |
| `js/chapters.js` | The Chapters step: the branch's `chapters/*.md`, the editor, and New chapter |
| `js/book-config.js` | What makes a repository a book (`availabooksVersion`), the checks on an edited `config.json` (including `narration`, from `build/narration-config.js`), and `withNarrationVoice`, which sets one narration voice in `config.json`'s text |
| `start.html` | Getting started, for authors |
| `manifest.webmanifest`, `app-sw.js`, `icons/`, `js/install-app.js` | Author Tools as an installable app (a PWA). The manifest names it and its icons; `app-sw.js` goes to the network first for every request, so deploys show at once, and keeps a copy of the app's own files only for when the network can't be reached (it is not called `sw.js`, which `forgetOldPreviews` unregisters). `install-app.js` is the "Get the Author Tools app" banner under the header, shown only once the author is signed in and has a book open (never on the sign-in screen or the shelf), and "Install the app on this device" in the account menu, which shows the banner on any screen: Install opens the browser's prompt where there is one (Chrome, Edge, Android); Safari gets its steps in words (Share, Add to Home Screen on an iPhone or iPad; File, Add to Dock on a Mac); Firefox on a computer, and the installed app itself, get nothing. "Not now" lasts 30 days, and the banner never shows beside the offer to add the Availabooks app to the author's cloud. The icon is a book that is also a graduation cap, a white line drawing on the brand copper, so it is easy to tell from the navy one books and availabooks.org use (`runtime/system/icons/`): `icons/icon.svg` is the drawing and the PNGs are rendered from it, with square corners for Apple, slightly larger for the favicon, and smaller for the maskable one so Android's crops miss it |
| `js/github.js` | GitHub's REST and Git Data APIs: commits with retry, `replaceBranch`, merges, Pages, workflows, the audio branch |
| `js/book-source.js`, `js/blob-cache.js` | Loading a branch's source; blobs cached in IndexedDB by sha |
| `js/preview/` | The build worker (`worker.js`, bundled to `gen/worker.js`) and the page side of previewing (`host.js`) |
| `js/views/history.js`, `js/history.js` | Version history, under the overview: the author's draft's saves by day, published editions (`edition-` tags) and the manuscript's history, in words. Going back to a version, or bringing an edition or earlier manuscript into the draft, is a new save on top of the draft (`restoreVersion`), so it can be undone there |
| `js/views/drafts.js` | The author's own draft: made and caught up with the manuscript before they edit (`prepare`), and "Add it to the manuscript" with a side-by-side chooser for files both changed (`add`). The rules are `js/drafts.js` |
| `js/views/preview.js` | The Edit and Preview tab: picks the author's draft when it has new writing, builds it on arrival and again when the branch is saved, phone view, and the check's problems with their fix requests |
| `js/draft-preview.js` | Draft previews: a branch, built as it's saved now, on a public website in the author's own cloud for co-authors to read before it's added to the manuscript, without narration (`shareDraftPreview`, `stopDraftPreview`); one website per branch, so the link stays the same |
| `js/views/draft-preview-card.js` | Edit and Preview's Share a draft preview button and card: the link, Copy, whether the draft has new saves since (Update the draft preview) or is in the manuscript now, and Stop sharing |
| `js/views/publish.js` | The Publish tab (also reached from the preview's Publish button): the timeline, each step's parts as they happen, its buttons, and "Your book is live" |
| `js/publish-plan.js` | Where a book stands on the way out: each timeline step done, next, in progress or locked |
| `js/views/settings.js` | Settings: the book in brief, Your AI (the house style, updated in one click, and "always remember" notes saved into `AGENTS.md`), and Advanced (branch, separate publish steps, the raw `config.json` and `AGENTS.md` editors, sign out) |
| `js/views/preview-edit.js` | Editing in the preview: Read and Edit on the Edit and Preview tab. A paragraph, heading, list or caption (including those inside learning objectives and callouts) is edited in place; a heading's number stays the build's, and the toolbar moves a heading up or down a level; a link opens a card to open, change or remove it, or make a QR code of it (in Availabooks' colours, copied or downloaded as a PNG); Tab moves to the next thing to edit. Tables edit cell by cell, with rows and columns added and deleted from the toolbar (saved as pipe tables); Enter starts a new paragraph; Picture adds an image file to `images/` and a figure after the block, in one commit when its HTML turns back into the same markdown (checked with pandoc in the build worker); anything else opens as text beside the preview. Each change saves a moment later as one commit to the draft previewed, changing only that block, so an AI's edits elsewhere are kept; if the AI changed the same block, the author picks which to keep. Previewing the manuscript or a co-author's draft, Edit switches to the author's own draft, `draft-<login>`, made and caught up first |
| `js/ai-presence.js`, `js/views/preview-ai.js`, `js/views/ai-connect.js`, `preview-host/public/book-ai.js` | Watching the AI work. The authoring package announces over the channel which paragraph the assistant is thinking about (`focus`) and what it saved (`write_file`, `delete_file`), each with the name the AI gave itself (`ai`; the hub doesn't say which AI is calling, so Author Tools says "Your AI" until it has one). The header's AI pill (`ai-connect.js`) is the only place that shows the connection or how to make it: "Connect your AI" (the tab can't hear an AI yet), "Ready for your AI" (listening), or a green circle once the AI has reached this tab in the last 30 minutes (any message from it, a preview it asked for, or a `current_view`; the hub can't say whether an AI is attached, so only a message proves that). Clicking it opens the connect window: the steps (connect your AI via UseMyCloud, allowing this page to hear it if it can't yet; then a prompt to paste, `connectPrompt`, that names the book, the draft and the chapter in view, or asks for `current_view` when no book is open) and when an AI last reached the page; or, when connected, the AI's name, when it was last heard, the cloud, and the last three things it did here, linking to the activity log, which records everything the AI does (in purple, `describeAiMessage`). There the author can choose a picture for that AI (`js/picture.js` crops and shrinks it to 96 × 96, a few KB; `vault.saveAiPicture` keeps it in the author's cloud by the AI's name), shown whenever it connects again. The pill sits at the right of the header, beside the author's avatar. In the preview, the paragraph glows with the assistant's note, and the preview opens the chapter the AI is on (`pageFor`: pages are at the top of a one-version book, under a version folder otherwise). What it saved is typed out where it went (found by diffing the chapter's blocks, `diffBlocks`) and listed with Undo in a card beside the preview, which shows only while the AI is doing something there and, when the AI is on another draft, offers "Show <draft>". When the AI saves, the new preview is built quietly: the one on screen stays, the card says "Building the preview", and the new one replaces it. An assistant that pushes straight to GitHub still shows up: the preview checks for new writing every 10 seconds. While the author types, new writing waits. When the AI last reached the page (any of these messages, or a preview it asked for) is kept in the author's cloud beside the token (`vault.js` `saveAiContact`), at most once a minute, and the pill's connect window shows it. `book-keys.js` puts each block's key on its element for both the editor and this |
| `js/edit-blocks.js` | A chapter's top-level blocks (`splitBlocks`), the hidden `<!--ab-src:path:n-->` marks a preview is built with so each block on the page names its markdown (`markBlocks`), the blocks inside boxes of writing such as learning objectives and callouts (`allBlocks`, ids like `0.1`; tutor lessons and other boxes of settings stay whole), putting an edited block back where it is now (`replaceBlock`), figures, and footnotes and the build's links kept whole through an edit |
| `js/views/book-details.js` | Book details: a form over `config.json` on `manuscript` (title, authors, subject, chapter word, description, cover picture, About the authors (each author's photo and bio), chapter order and titles, reader features, web address, reader version) that saves itself, with Undo and a card showing the book as readers see it |
| `js/book-details.js` | The form's fields from `config.json`, and a save that changes only what the author changed (`applyDetails`), so an AI's edits made meanwhile are kept; the "Always remember" section of `AGENTS.md` |
| `js/check-words.js` | The book check's problems in an author's words, and the fix request to paste into an AI |
| `js/ai.js` | The author's chosen AI and where each one starts a session on a repository |
| `js/preview/frame.js` | Sends each build to the preview site, in the preview frame or a tab of its own, and answers its requests for images and clips (fetched here, with the token) |
| `preview-host/` | **preview.availabooks.org**, where previews run, deployed on its own (`.github/workflows/deploy-preview-host.yml`): a page that takes builds from Author Tools only (`public/origins.js` pairs each Author Tools with its preview site), and a service worker that serves them from Cache Storage, with byte ranges so Safari plays narration. `public/book-editor.js` is the editor on a preview's chapter pages, idle until Author Tools turns Edit on; it talks only to its own Author Tools. Its classes start `abe-` (the reader's notes use `ab-`), and while Edit is on it sets `data-reader-tools="off"` on the page, which the reader's tools honour. The bar above the preview (`#edit-bar`) sends it commands (add, delete, move); it keeps the selected block, the grips for dragging, and puts things back when Author Tools can't save a change. `public/qrcode.js` is a copy of `runtime/system/qrcode.js` (a test keeps them the same), for QR codes of links. Locally, `npm run serve` serves it on the next port |
| `js/publish.js` | The publish flow |
| `js/instructions.js` | Installing and updating the AI instructions and workflows in a book repository |
| `js/audio/` | The Narration tab (`panel.js`, moved from the audio manager). Only the manuscript is narrated: `clip-source.js` lists its clips from the staged `clip-order.json` when that was built from the manuscript as it is now, and otherwise builds the manuscript here, so narrating never waits for Stage. Each clip has its words, its part (heading or body), Play and Upload. `selection.js` (no DOM) chooses clips (the whole book or a chapter; missing or all; headings, body or both), matches uploaded files to clips by name (`<id>.mp3`), writes the script to record from (.txt or .csv, as written or as spoken), and finds recordings nothing uses: not the manuscript, and not the published edition, whose narration availabooks.org plays from the `audio` branch. `speech.js` has the pronunciation list's rules, years as words and closing punctuation, from the retired narration extensions. With the Narration Helper extension installed (`helper.js` registers the voice services it reaches, VoiceWave and later Revoicer, in `providers.js`), the tab also shows **Voices** (the book's heading and body voices in `config.json` on manuscript, named with their provider such as `voicewave:123`, the speed, and a chooser with samples) and **Make** for the chosen clips and each line: `generate.js` (no DOM) makes them one at a time, newest request first, stops on errors every clip would hit and keeps its queue, pads the end with silence (`mp3.js`), and hands each to the commit queue like an upload. Without the helper none of that shows. Also here: the commit queue (`queue.js`, IndexedDB) |
| `../build/` | **The book build library** (package `availabooks-build`): book files in, site files out. Runs in browsers and Node. `build/index.js` describes it. The page loads it at `build/` through an import map |
| `../instructions/` | What AI assistants follow: `skill/` (installed as `.claude/skills/availabooks/`), `agents-block.md` (the managed part of each book's `AGENTS.md`), `new-book/` (a new book's starter files), `workflows/` (the workflows Author Tools installs in book repositories) |
| `../narration-helper/` | The Narration Helper Chrome extension: makes clips for the Narration tab with VoiceWave, from the author's logged-in tab (`helper.js` is the page's side). See its README |
| `scripts/` | `bundle` (makes `gen/`) and `serve`. The build's own scripts are in `../build/scripts/` |
| `tests/` | `npm test`; `tests/browser/*.html` are smoke tests to open in a browser (`npm run serve`); `narration-smoke.html` and `narration-build-smoke.html` run by themselves and end with ALL PASSED |

## The AI instructions

`instructions/skill/` is the house guide for writing a book, split into `SKILL.md` and `references/`. Any assistant
reads it: the block Author Tools keeps in each book's `AGENTS.md` tells every assistant (not only Claude) to read
`SKILL.md` first. To change the guide:

1. Edit the files in `instructions/skill/`. Regenerate `references/components.md` from the runtime's component list
   (`runtime/components.json`) with `node instructions/scripts/write-components.mjs`.
2. Bump `instructions/skill/VERSION`. Books then say a newer house style is ready, and Settings' Your AI updates them
   with one click: one commit to `manuscript`. Nothing is committed until the author clicks.

The workflows carry a version in their marker line (`# availabooks-workflow: pages 1`); bump it when you change one,
and Publish updates it in each book.

## Working on it

From the repository root:

```bash
npm install
npm test               # every workspace; build's include golden tests against the old builder's output
npm run serve          # bundles into author/gen/, then serves http://localhost:8080/
```

`node build/scripts/build-local.mjs <book folder> <out folder> [--target pages|availabooks] [--check]` builds a
book on disk with the same library, and `node build/scripts/compare-sites.mjs <a> <b>` compares two builds.

## Deploying

The repository's `.github/workflows/deploy-author.yml` runs on pushes to `main` that change the app, the build or the
instructions: tests, bundles, and deploys to GitHub Pages. Once, in the repository's Settings >
Pages: set Source to **GitHub Actions**, set the custom domain to `author.availabooks.org` (a DNS `CNAME` record points
it at `availabooks.github.io`; with Actions, the `CNAME` file isn't what sets it), and turn on **Enforce HTTPS**.
