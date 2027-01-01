# Availabooks author

Lets your AI assistant work on your Availabooks books with you. It reads your book repositories on GitHub, writes in your own draft of each book, can start new books, and checks its work with a preview in Author Tools (https://author.availabooks.org). It can also see what you're looking at in Author Tools and, when you ask, use it as you would.

## First steps

1. Sign in to Author Tools (https://author.availabooks.org) with your cloud. The app uses the GitHub token you gave Author Tools, so you don't need to make another one.
2. Connect your AI assistant to your cloud if you haven't yet. If it was already connected, reconnect it so it sees the new tools.
3. Ask your assistant: "List my Availabooks books."
4. Optional: open Author Tools, click the AI pill at the top (**Connect your AI**) and follow its steps. While that tab is open, you can watch your assistant work and it can build previews there.
5. Optional: download the skill from the app's page. It tells your assistant how to use these tools well. In Claude, add it under Settings, Capabilities, Skills.

## How your book is kept safe

- Your assistant writes only to **your draft** of a book: the branch `draft-` followed by your GitHub login. The draft is made from the manuscript the first time it's needed.
- It can read the manuscript and co-authors' drafts, but it can't write to them, or to the `site`, `published`, `audio` or `gh-pages` branches.
- It can't change the files Author Tools keeps up to date (`.github/` and `.claude/skills/availabooks/`).
- Each change is a separate save, so you can go back to any earlier version.
- Its own tools never change what readers see: only Add to manuscript, Stage and Publish in Author Tools do that.
- With `use_page`, though, it can press anything in your open Author Tools tab that you could, **including Publish**. Ask it to use the page only when you mean it to, and watch the tab while it does.

## What your assistant can do with it

| Tool | What it does |
| --- | --- |
| `list_books` | Lists your books: the repositories the token can read that are Availabooks books and that you can write to, most recently changed first. |
| `create_book` | Starts a new book, as New book in Author Tools does: a GitHub repository with the starter book, the writing guide and the publishing workflow, with GitHub Pages turned on. |
| `list_branches` | Lists a book's manuscript, each author's draft, and the branches only Author Tools writes. |
| `list_files` | Lists the files in a book, or in one folder of it. |
| `read_file` | Reads one file. |
| `writing_guide` | Reads the book's writing guide and its `AGENTS.md`: the house rules for this book. |
| `list_components` | Lists the tools a chapter can use, such as quizzes, circuit labs, code editors and spoken practice, with what each is for. |
| `get_component` | Shows how to write one of those tools into a chapter, with an example. |
| `draft_status` | Shows how your draft stands against the manuscript, and makes the draft if you don't have one yet. |
| `sync_draft` | Brings writing that co-authors added to the manuscript into your draft. Files you both changed are shown to you to settle; nothing is merged into the manuscript. |
| `draft_versions` | Lists your draft's saved versions, newest first. |
| `restore_version` | Puts back an earlier version of your draft, as a new save, so nothing is lost. |
| `write_file` | Creates or replaces one file in your draft. It is refused if the file changed since your assistant read it. |
| `delete_file` | Deletes one file from your draft. |
| `focus` | Highlights the paragraph your assistant is working on in your open Author Tools preview, with a short note. It changes nothing in the book. |
| `current_view` | Asks your open Author Tools tab what you're looking at: the book, tab, paragraphs on screen and any words you've selected. It can also list the buttons and fields on screen, or read the page itself. |
| `use_page` | Uses a button or field in your open Author Tools tab as you would: click, type, choose, tick or scroll. It says yes to Author Tools' own "Are you sure?" questions, except throwing away unsaved changes. |
| `preview` | Builds and checks a branch in your open Author Tools tab and reports what the check found, such as broken links or missing figures. If Author Tools isn't open, it gives you a link that opens and builds the preview. |
| `preview_result` | Gets the result of a preview that was still building. |

## Things to ask your assistant

- "Start a new book called *Kitchen Chemistry*, by Sam Lee, private."
- "Read the writing guide for my SQL book, then draft a new section for chapter 3 and preview it."
- "Tidy up the paragraph I've selected."
- "Add a short quiz at the end of chapter 2."
- "Bring my co-author's new writing into my draft."
- "Show me my draft's saved versions, then go back to the one from before your last change."

## Settings

- **GitHub token** (optional): you usually don't need to set this. When the app first needs a token, Author Tools gives it the one you use there, and again whenever you paste a new one there. The app keeps it in its own part of your cloud and sends it only to GitHub (api.github.com).
- To use a different token for this app, set one in its settings in your cloud's dashboard, under Apps; that one comes first. Make a fine-grained token at https://github.com/settings/personal-access-tokens. Under *Repository access*, choose your book repositories. Under *Permissions*, set *Contents* to *Read and write*. To let your assistant start new books, choose *All repositories* and also set *Administration* to *Read and write*.

If GitHub refuses a write with "Resource not accessible by personal access token", the token doesn't include that book. Add the book to the token on GitHub.

## Author Tools

This app works with Author Tools at https://author.availabooks.org, in a tab you have open and connected to your cloud. Through your cloud, the app can:

- ask that tab to build a preview of a branch and send back what the book check found;
- tell it which paragraph your assistant is working on and which files it saved, so you can watch;
- ask it what you're viewing, only when your assistant calls `current_view`. Nothing from your view is kept;
- use a button or field on the page when your assistant calls `use_page`. It can press anything you can, including Publish, but it can't see or type in the GitHub token field, or throw away unsaved changes;
- get the GitHub token you saved in Author Tools, when the app has none or GitHub turns down the one it has.

If the tab isn't open, these tools simply say so, and `preview` gives you a link instead.

## The app's page

Open the app to see:

- whether a GitHub token is set;
- when your assistant last reached your open Author Tools tab;
- what your assistant has done: its latest 100 actions (new books, new drafts, saves, deletions, syncs and restores), with the book, branch and file, linked to GitHub.

This list is kept in your own cloud, in this app's own space. The page and the tools are only for you, the cloud's owner.

## Network access

- **api.github.com**: to read and write your books with your token.
- **author.availabooks.org**: to fetch the current starter book when your assistant starts a new book, so it matches one made in Author Tools. Your token isn't sent there.
- **github.com**: only for the links on the app's page.

## Help

For help with Availabooks and Author Tools, go to https://author.availabooks.org.
