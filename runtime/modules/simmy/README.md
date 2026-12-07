# simmy

Chapter host for the Availabooks Excel simulator. Loads
`https://cdn.availabooks.org/simmy/simmy.js` and mounts `<simmy-app>` into each
`div.simmy` block. After Submit, missed tasks get a copyable AI prompt under the
simulator.

Built into [`system-files/dev/simmy.js`](../../system-files/dev/simmy.js):

```sh
npm run build simmy
```

## Chapter markup

```markdown
---
_$_import: simmy
---

::: {.simmy #ch02-practice src="https://simmy-modules.cotc.workers.dev/ch02-managing-workbooks/config.yaml"}
*The interactive Excel simulator appears here.*
:::
```

Book embeds always use the Windows Excel UI (`platform="win"`).

| Attribute | |
|---|---|
| `src` | Required. Published module URL on the simmy modules host. |
| `mode` | `movie` (default) or `kiosk`. |
| `ribbon` | `open` or `collapsed`. |
| `fit-screen` | `true` to fit the viewport. |
| `cdn` | Override the simmy.js URL (first block wins for the page). |

Author modules in `~/myeducator/simmy/hosted-modules/`, then `simmy validate`,
`simmy narrate`, and `npm run publish-modules`.
