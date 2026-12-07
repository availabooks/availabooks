# AvailaBooks

Everything that turns an author's book repository into a book people read: the reader runtime, the build, the author
app at **https://author.availabooks.org** and the deployer for **https://availabooks.org**. These used to be three repos
(availabooks/book-tools, author-tools and site) that changed together. Each book still has its own repository.

| Folder | What it is |
| --- | --- |
| `runtime/` | What every book page loads. `system/` is served to readers as it is: `template.html`, `css.css`, `system.js`, the reader store, notes, narration, and the practice components (Monaco, SQL, quizzes, Atlas, Andy, RECAP, …). `modules/` holds the sources Vite bundles into `system/` (the Muse simulator, Simmy). `components.json` lists every file and how authors use it |
| `build/` | The book build library (package `availabooks-build`): book files in, site files out, in browsers and Node |
| `author/` | The author app, author.availabooks.org. See `author/README.md` |
| `site/` | Deploys availabooks.org. See `site/README.md` |
| `instructions/` | What AI assistants follow when writing a book: the skill, the managed block of each book's `AGENTS.md`, a new book's starter files, and the workflows installed in book repos |
| `extension/` | The VoiceWave Narration Chrome extension |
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

## Moving in

Not finished yet:

- availabooks.org still serves `/dev/` and `/stable/` from book-tools, and `site/` still builds books with book-tools'
  old builder. The next step is for availabooks.org to publish each book's `site` branch, which Author Tools builds.
- `author/.github/` and `site/.github/` are the old repos' workflows. GitHub doesn't run them from there; they are kept
  for reference until this repo's own workflows replace them.
