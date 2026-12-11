# Availabooks authoring package

An app for an author's personal cloud ([useMyCloud](https://github.com/technology-learning-company/useMyCloud)),
published to CODE so any author can install it with `code:@thegove/availabooks-author`. It gives the author's AI
assistant tools for their books over MCP, plus a skill that says how to use them. Any assistant connected to
the author's hub gets the tools, including ones that can't run git, such as Claude in the browser or the
desktop app.

The assistant reads the author's book repositories and writes only to its own working branches. It hands
the author a link that opens the branch in Author Tools (author.availabooks.org) and builds the preview.
Merging, staging and publishing stay in Author Tools, with the author.

## Tools

The hub lists them as `availabooks-author__<tool>` (the prefix is the app's name in the author's cloud).

| Tool | Does |
| --- | --- |
| `list_books` | Repositories the token can read and the owner can push to, whose `config.json` has a numeric `availabooksVersion` (the rule in `author/js/book-config.js`). One GraphQL request reads 100 repositories with their `config.json`, so a call stays well under a Worker's 50 subrequests (up to 2,000 repositories). GitHub lets any token read public repositories and reports the owner's role, not the token's, so a fine-grained token may still be refused writes to some listed books; the result says so |
| `list_branches`, `list_files`, `read_file` | Browse a branch; `read_file` returns the blob sha |
| `writing_guide` | The book's `.claude/skills/availabooks/SKILL.md` (or one of its `references/`) and `AGENTS.md` |
| `create_branch` | A working branch from `manuscript` or another branch |
| `write_file`, `delete_file` | One file, one commit, on a working branch. The sha the assistant read must still be current, so nobody's edit is lost |
| `preview` | `https://author.availabooks.org/?repo=…&branch=…&step=preview&build=1` (see `author/js/deep-link.js`) |

**Never written:** `manuscript`, `site`, `published`, `audio`, `gh-pages`, `.github/` and
`.claude/skills/availabooks/`. Writes are logged to the app's data (`activity`), and the app's page shows the log
to the owner.

## What's here

| Path | What it is |
| --- | --- |
| `code.json` | The package manifest: scopes `data`, network `api.github.com`, the MCP path, and the `GITHUB_TOKEN` setting |
| `server/index.js` | `/mcp` through `env.CLOUD.mcp.serve`, and `/api/activity` for the page |
| `server/tools.js` | The tools. They take `createGitHub` as an argument, so tests pass a stand-in |
| `index.html`, `app.js`, `style.css` | The app's page: setup, the skill download, the activity log |
| `skill/availabooks-author/SKILL.md` | The skill, zipped by the build |
| `scripts/build.mjs` | Writes `dist/`, the exact files deployed and published. It copies `author/js/github.js` to `server/github.js` (one GitHub client for both apps) and zips the skill. `dist/files.json` is the file list in `deploy_app`'s shape |
| `tests/` | `npm test -w author-hub` |

## Working on it

```bash
npm test -w author-hub
npm run build -w author-hub     # dist/
```

To try it, deploy `dist/files.json` to your own cloud with the hub's `deploy_app` (name `availabooks-author`).
Then call the tools with `list_app_tools` and `call_app_tool`, or reconnect your assistant.

**The token.** The hub asks for `GITHUB_TOKEN` when the owner installs the package from CODE. For any app, including
one deployed with `deploy_app`, the owner can set or replace it in the dashboard, in the app's settings under Apps.
Until it's set, the GitHub tools answer that the token is missing. Older hubs (0.26.0) only asked at install.

## Publishing a version

1. Raise `version` in `code.json` and `VERSION` in `server/index.js`. Published versions never change.
2. Build and deploy, then run `check_publish` in the hub.
3. The owner chooses **Publish** next to the app in the dashboard, with their Cloud Key, and optionally
   **List in CODE**.

## Planned: live preview

Today the assistant hands the author a link. Once useMyCloud has channels between an app and a site
(proposed in "useMyCloud proposal: channels between apps and sites"), an open Author Tools tab will build the
preview when the assistant asks, and send the check results back so the assistant can fix them. The
`preview` tool will fall back to the link when no tab is open.
