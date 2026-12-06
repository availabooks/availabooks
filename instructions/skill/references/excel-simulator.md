## Excel simulator (Simmy)

A `.simmy` div embeds the Availabooks Excel simulator (`<simmy-app>` from
`cdn.availabooks.org/simmy/simmy.js`). The chapter supplies a YAML module URL;
after the reader submits, missed tasks get a copyable AI prompt under the
simulator.

Add `_$_import: simmy` to the chapter's front matter:

```markdown
::: {.simmy #ch02-practice src="https://simmy-modules.cotc.workers.dev/ch02-managing-workbooks/config.yaml"}
*The interactive Excel simulator appears here.*
:::
```

- `src` is required: the published module URL on the simmy modules host
  (e.g. `https://simmy-modules.cotc.workers.dev/<name>/config.yaml`).
- The host always loads the Windows Excel UI (MO exams are Windows-only).
- Optional attributes: `mode` (`movie`, `kiosk`), `ribbon` (`open`,
  `collapsed`), `fit-screen="true"`, `cdn` (override the simmy.js URL).
- The italic "appears here" line is the fallback if the script does not load.
  The simulator replaces it.
- The simulator script is part of the platform, served from availabooks.org, not
  part of the book: a book repository can use it but not change it.
