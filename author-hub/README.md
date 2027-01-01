# Availabooks authoring package

An app for an author's personal cloud ([useMyCloud](https://github.com/technology-learning-company/useMyCloud)),
published to CODE so any author can install it with `code:@thegove/availabooks-author`. It gives the author's AI
assistant tools for their books over MCP, plus a skill that says how to use them. Any assistant connected to
the author's hub gets the tools, including ones that can't run git, such as Claude in the browser or the
desktop app.

The assistant reads the author's book repositories and writes only to the author's own draft of each book: the branch
`draft-<their GitHub login>`, made from `manuscript` the first time it writes (see `author/js/drafts.js` and
[docs/author.md](../docs/author.md#drafts-and-the-manuscript)). To check
its work, it asks the author's open Author Tools tab (author.availabooks.org) to build the branch and reads
what the book check found; when no tab is open, it hands the author a link that opens the branch and builds
the preview. Merging and publishing stay in Author Tools, with the author.

## Tools

The hub lists them as `availabooks-author__<tool>` (the prefix is the app's name in the author's cloud).

| Tool | Does |
| --- | --- |
| `list_books` | Repositories the token can read and the owner can push to, whose `config.json` has a numeric `availabooksVersion` (the rule in `author/js/book-config.js`). One GraphQL request reads 100 repositories with their `config.json`, so a call stays well under a Worker's 50 subrequests (up to 2,000 repositories). GraphQL's `viewer.repositories` leaves out private repositories for a fine-grained token, so the REST list of private repositories (100 most recent) fills them in, reading `config.json` for up to 25 that GraphQL missed. GitHub lets any token read public repositories and reports the owner's role, not the token's, so a fine-grained token may still be refused writes to some listed books; the result says so |
| `create_book` | A new book, as Author Tools' **New book** does: a repository (under the token's account or an organization, public or private) whose `manuscript` branch holds the starter book, the AI instructions and the Pages workflow, from Author Tools' live bundle (`https://author.availabooks.org/gen/instructions.json`, laid out by `author/js/instructions.js`'s `newBookFiles`). `manuscript` becomes the default branch, GitHub's first branch is deleted, and Pages is turned on (or left for staging). The files go in one tree request (`startBranch` in `author/js/github.js`), so it stays well under a Worker's 50 subrequests. Needs a token that can create repositories |
| `list_branches`, `list_files`, `read_file` | Browse a branch (by default the author's draft, or `manuscript` before there is one); `read_file` returns the blob sha. `list_branches` marks the manuscript, each draft's owner and the author's own draft |
| `writing_guide` | The book's `.claude/skills/availabooks/SKILL.md` (or one of its `references/`) and `AGENTS.md` |
| `list_components`, `get_component` | The tools a chapter can use (quizzes, circuit labs, code editors, spoken practice, …) from `runtime/components.json` in `availabooks/availabooks` (`main`): the public ones only, each with what it's for and when to use it; `get_component` adds how to write one, its attributes, an example and the full format from `runtime/authoring-chapters.md`. The same registry feeds Author Tools' Tools tab |
| `draft_status` | The author's draft (made from `manuscript` if missing) and how it stands: `ahead`, `behind`, `changed`, `incoming` and `conflicts` |
| `sync_draft` | Brings `manuscript`'s new writing into the draft, file by file; files both changed come back as `conflicts` until `choices` settles each (`mine` or `theirs`). Never merges into `manuscript` |
| `draft_versions`, `restore_version` | The draft's saved versions (commits), and putting one back as a new commit on top |
| `write_file`, `delete_file` | One file, one commit, in the author's draft (any other branch is refused). The sha the assistant read must still be current, so nobody's edit is lost. Each announces the save to the author's open Author Tools |
| `preview` | Builds the branch in an open Author Tools tab over a useMyCloud channel and returns the check's results (`built`, `build_failed`, `failed`, or `pending` with a `jobId`). With no tab listening, or a hub before 0.27.0, returns `link`: `https://author.availabooks.org/?repo=…&branch=…&step=preview&build=1` (see `author/js/deep-link.js`) |
| `focus` | Highlights a paragraph in the author's open Author Tools preview, with a short note, so they can see what the assistant is reading or about to change; `done: true` clears it. Announces over the channel and changes nothing in the book. With no tab open it says `no_tab` |
| `current_view` | What the author is viewing in an open Author Tools tab: the book, branch and tab; on Preview the page, chapter, paragraphs on screen (with chapter file and block) and selected words; in the chapter editor (opened from the overview) the file open, whether it has unsaved changes, and its selection. With `controls: true`, also the controls on screen (id, kind, label, where, state). With `html: true`, also Author Tools' page as HTML as the author sees it (what extensions added included; hidden tabs, closed dialogs and the book preview's frame not), 30,000 characters at a time (`html`, `htmlFrom`, `htmlTotal`, `htmlNext`; pass `htmlNext` back as `htmlFrom`), or with `selector` just the parts a CSS selector picks (`htmlError` when none match). `no_tab` when none is listening, `no_answer` when the tab doesn't reply within 8 seconds |
| `use_page` | Uses a control in the author's open Author Tools tab as the author would: `click`, `type`, `choose`, `check`, `uncheck` or `scroll`, by the control's id from `current_view` with `controls: true`. Returns `done` with the view afterwards (Author Tools' own "Are you sure?" questions are answered yes, except to throw away unsaved changes), `refused` with the reason, `not_found`, `no_tab` or `no_answer` |
| `preview_result` | The result of a `pending` preview, by `jobId` (the hub keeps results for an hour) |

**Never written** (except when `create_book` starts a new book's `manuscript`): `manuscript`, `site`, `published`, `audio`, `gh-pages`, any branch but the author's own draft, `.github/` and
`.claude/skills/availabooks/`. Writes are logged to the app's data (`activity`), and the app's page shows the log
to the owner. The app also keeps the last time a tool got through to an open Author Tools tab (an announcement a
listening tab took, or a preview it answered) in `status/author-tools-contact` (`at`, `tool`, and the `repo`,
`branch` and `ai` name the tool was given, never anything from the page's reply), and the page shows it.

## What's here

| Path | What it is |
| --- | --- |
| `code.json` | The package manifest: scopes `data`, network `api.github.com`, `author.availabooks.org` (the starter bundle) and `github.com` (only links on the app's page, which the installer's check counts too), the MCP path, the optional `GITHUB_TOKEN` setting, and Author Tools as a companion site (for the preview channel and the token) |
| `GUIDE.md` | The guide for people using the app, named by `docs` in `code.json`: CODE shows it on the app's page, and clouds on the install screen and the app's About tab. Keep it in step with the tools and settings. A pull request's copy points it at the preview's Author Tools |
| `server/index.js` | `/mcp` through `env.CLOUD.mcp.serve`, and `/api/activity` for the page |
| `server/tools.js` | The tools. They take `createGitHub` and `drafts` as arguments, so tests pass stand-ins |
| `index.html`, `app.js`, `style.css` | The app's page: setup, the skill download, the activity log |
| `skill/availabooks-author/SKILL.md` | The skill, zipped by the build |
| `scripts/build.mjs` | Writes `dist/`, the exact files deployed and published. It copies `author/js/github.js` to `server/github.js` (one GitHub client for both apps) and `author/js/instructions.js` to `server/instructions.js` (one new-book layout) and zips the skill. `dist/files.json` is the file list in `deploy_app`'s shape |
| `tests/` | `npm test -w author-hub` |

## Working on it

```bash
npm test -w author-hub
npm run build -w author-hub     # dist/
```

To try it, deploy `dist/files.json` to your own cloud with the hub's `deploy_app` (name `availabooks-author`).
Then call the tools with `list_app_tools` and `call_app_tool`, or reconnect your assistant.

## The owner's app: the `author-hub-app` branch

The owner's own copy (thegove's cloud, the app `availabooks-author`) deploys from this repository. On every push to
`main` that changes the package or the Author Tools files it copies in, `.github/workflows/deploy-author-hub.yml`
runs the tests, builds `dist/`, and commits exactly the built files to the branch **`author-hub-app`** (one commit
per build that changed something, naming the source commit). The app's home in the hub is
`availabooks/availabooks`, branch `author-hub-app`, folder empty; pulling it (the hub's `pull_app`, or the
dashboard) deploys the newest build.

- Edit `author-hub/` on `main` through pull requests, never `author-hub-app`: each build replaces its files.
- Don't use the hub's `deploy_app` or `update_app` on that app: they commit to `author-hub-app` too, and the next
  build overwrites them.
- Run the workflow by hand (Actions, "Build the authoring package", Run workflow) to rebuild without a change.

**The token.** The app gets the author's GitHub token from Author Tools (0.9.0), so the author pastes it once, there.
When a GitHub tool runs and the app has none, or GitHub turns down the one it has (401), it takes the newest token
Author Tools left on the channel (`github.key`, sent when the author saves a new one), or asks an open tab with
`github.key.request` and waits 8 seconds. A request waits 10 minutes, so a tab opened meanwhile answers it and the next
call takes the token. It keeps the token in its own data (`secrets/github`), where only this app reads it; on a 401 it
asks once more, never in a loop. `GITHUB_TOKEN` in the app's settings is now optional: set there (in the dashboard,
under Apps), it comes first, as before. Without either, the GitHub tools say to open Author Tools.
`create_book` needs more than the other tools: a fine-grained token with access to **All repositories** and
**Administration: Read and write** (and it can only make repositories for its own resource owner), or a classic
token with `repo`.

**Installing and updating from Author Tools.** Author Tools offers to add this app when the author's cloud doesn't
have it, and offers each new version (it asks the cloud with `channel.status`), opening the cloud's install screen
for the CODE install code `code@thegove/availabooks-author`. Publish each version to CODE for the offer to reach
authors.

## Trying a pull request's changes

Every pull request that changes `author-hub/` or `author/` gets a preview of Author Tools
(`.github/workflows/preview-author.yml`), and the preview also serves that PR's **copy of this package** as a
bundle, so the changes can be tried with a real AI without deploying over the real app:

```bash
node author-hub/scripts/build.mjs --id thegove/availabooks-author-pr-29 --version 0.3.41 \
  --author-tools https://pr-29-availabooks-author.<account>.workers.dev --dist /tmp/hub
```

The copy is a different package (its own id, so it installs beside the real one), and its companion is the PR's
preview instead of author.availabooks.org, which is also the address its previews and links use. The PR's Author
Tools talks to it, not to the real package (`packageIdFor` in `author/js/assistant-channel.js`). The build writes
`<name>.bundle.json` and prints its fingerprint (`scripts/bundle.mjs`, the hub's algorithm); the PR comment gives
the link, `https://pr-<number>-availabooks-author.<account>.workers.dev/hub/<name>.bundle.json#sha256=<fingerprint>`,
to install from the dashboard's Apps & AI. Installing needs the owner's Cloud Key, as for any app, so nothing
installs by itself. The link stops working when the PR closes (the preview is deleted); delete the app then.

## Publishing a version

1. Raise `version` in `code.json` and `VERSION` in `server/index.js`. Published versions never change.
2. Merge to `main`; the workflow commits the build to `author-hub-app`. Pull it in the hub, then run `check_publish`.
3. The owner chooses **Publish** next to the app in the dashboard, with their Cloud Key, and optionally
   **List in CODE**.

## Previews over a channel

`code.json` names `https://author.availabooks.org` in `usemycloud.companions`, so the app can reach an Author
Tools tab connected to the same cloud with the `channel` scope (useMyCloud hub 0.27.0, SDK 0.7.0).

1. `preview` checks `presence()`. With no tab listening it returns the link.
2. Otherwise it posts `preview.request` `{ jobId, repo, branch }` and waits up to 25 seconds for a reply.
3. Author Tools (`author/js/assistant-channel.js`) builds the branch one request at a time and replies with
   `preview.result` (the check's counts and up to 100 problems, errors first) or `preview.error`, kept an hour.
4. A build that takes longer returns `pending`; `preview_result` finds the reply by `jobId`.

`focus` posts `ai.focus` `{ repo, branch, path, text?, note?, done?, ai? }`, and `write_file` and `delete_file` post `ai.edited` `{ repo, branch, path, commit, action, ai? }`
after they commit. Neither waits for a reply, they live two minutes, and a failure to send is logged but never fails the write.
Author Tools shows them in the preview and in its header (`author/js/ai-presence.js`).

`ai` is the name the AI gives itself ("Claude", "ChatGPT"): `focus`, `write_file`, `delete_file`, `preview` and
`current_view` take it as an optional argument because the hub doesn't tell an app which AI is calling. Author Tools
uses it to name the AI and to show the picture the author chose for it. It is cleaned to letters, digits, spaces and a few marks, up to 40, here
and again by the page; without it, Author Tools says "Your AI".

`current_view` posts `view.request` `{ jobId }` (it lives 30 seconds) and waits up to 8 seconds for `view.result`
(kept a minute). Author Tools answers at once, not behind a build: `{ screen, repo, branch, tab, file?, preview? }`, where
`preview` is `{ page, branch, editing, chapter?, visible: [{ text, path, block }], selection? }` from the book page
(`ab-view` in `author/preview-host/public/book-ai.js`). The view leaves the page only when the AI asks, and Author Tools
logs each time it does. `readView` keeps only those fields, capped (20 passages of 600 characters, selections of 4,000).

`current_view` with `html: true` adds `html: true, htmlFrom, selector?` to the request, and the page adds `html` (a part of
`document.body` with fields' current values written in, and scripts, styles, SVG drawings, data: URLs and private
fields' values left out, and hidden parts too; `author/js/page-html.js`; with `selector`, the matching elements, up
to 20, one per line), `htmlFrom`, `htmlTotal` and `htmlNext` when there's more. A part
too big for a message is cut shorter, and `htmlNext` says so.

`current_view` with `controls: true` adds `controls: true` to the request, and the page adds `controls`: up to 200
`{ id, kind, label, where?, current?, open?, checked?, value?, options?, disabled?, private? }`, dropped from
the end (with `controlsCut`) to fit a message. `use_page` posts `page.action` `{ jobId, control, action, text?, ai? }`
(it lives 30 seconds) and waits up to 10 seconds for `page.result` `{ status, note?, control?, view? }`. Author Tools
does it at once (`author/js/page-control.js`), with no approval step, and answers the page's own "Are you sure?"
questions yes for a few seconds after each action. The page never shows or fills a private field, and never throws
away unsaved changes for the AI.

What the page sends is data from a web page: `readView` and `readActionResult` keep only the expected fields, capped,
and the tools return it as data. A preview request changes nothing on GitHub. A page action can do only what the
author could do in the page, the author's choice: Author Tools is built for writing with an AI.
