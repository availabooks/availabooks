# AvailaBooks

Read `README.md` first: what each folder is and how to work on it. `author/README.md` and `site/README.md` cover those
two parts; `instructions/` holds what AI assistants follow when writing *books* (it is installed into book
repositories), not instructions for working here.

- AvailaBooks never grades. Practice components in `runtime/` are ungraded and keep a reader's work in the reader's own
  storage, through `runtime/system/reader-store.js`.
- availabooks.org is static files on Cloudflare's Free plan: don't add anything that needs a server for reading.

<!-- ed-tech-family:start -->
## Project family

This project is one of several that work together. Its design docs are in `docs/` (start with `docs/design.md`); edit
them here, and a GitHub Action copies them to the `technology-learning-company/ed-tech-design` repo. That repo holds the map of every
project, copies of all their docs (`projects/<name>/`) and the specs they share.

- The developer's clone of ed-tech-design is at the path in the `ED_TECH_DESIGN` environment variable. If it isn't
  set, ask the developer; they can clone it with `gh repo clone technology-learning-company/ed-tech-design` and set the variable.
- Run `git pull` there before reading. Read its `README.md` before work that touches another project, and its
  `CONVENTIONS.md` before changing docs.
- Never edit its `projects/` folder; edit docs in their own repo.
- Link to other repos with GitHub URLs, never local paths. Don't assume any other repo is cloned.
<!-- ed-tech-family:end -->
