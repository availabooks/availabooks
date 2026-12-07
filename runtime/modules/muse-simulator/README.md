# muse-simulator

A practice Muse phone for **Hire Your First Agent**. The phone is free to use.
A tutor lesson sets the script Muse follows, then performs the moves. Two
lessons can hand the same phone two different scripts.

**This project is the source.** It builds to
[`system-files/dev/muse-simulator.js`](../../system-files/dev/muse-simulator.js),
which is generated and committed. Edit here, never there.

```sh
cd tools/modules
npm install
npm run build muse-simulator
npm test
```

The phone itself is `src/engine.js` (the setups and the screens). `src/control.js`
is how the tutor points, taps, and rewinds it. `src/tutor.js` registers that with
`availaTutor`. `src/setups.js` maps chapter names like `daily-watch` to catalog
ids like `ch2-daily-watch`. `src/mount.js` finds `div.simulator` on the page.

Authoring: see "Muse simulator" in `system-files/authoring-chapters.md`.

## Tutor actions

| Action | What it does |
| --- | --- |
| `script:` | Sets the script Muse follows. A catalog name, or a list of beats (`user`, `tab`, `button`, `allow`, `deny`, `idea`, `drawer`, `nav`, `row`, `toggle`, `space`, and `muse`). |
| `do: {}` | Performs the next line of that script, then waits for Muse's reply. |
| `point: { at }` | Moves the cursor to a control. `at` is `next`, a `data-target`, a button label, or `tab-feed`. |
| `tap: { at }` | Taps that control. Same `at` values as `point`. |
| `type: { text }` | Types into the composer and presses Send. A line that matches the current chip counts as that chip. |
| `tab: { id }` | Opens Chat, Feed, Ideas, Goals, or Library. |
| `goals: {}` | Opens the checklist above the phone. |
| `setup: { id }` | Loads another setup. Chapter names and catalog ids both work. |
| `setup: { id, define: {} }` | Builds a new setup from the lesson itself, then loads it. |
| `reset: {}` | Starts the current setup over. |

`script` then `do` is how a lesson walks the phone. The say line is the teaching.
`do` types the next line or taps the real control. The phone does not show chips
or a highlighted next tap.

## Build any setup from the host

A setup is data: `title`, `checklist`, `intro`, `steps`, `outro`, optional `world` and `instructions`. Steps use the same beats as a tutor `script:` list, and may also carry `check`, `log`, `prompt`, `guide`, `nudge` and `target`. A step that names no checklist row ticks the next one. Every step needs a move to wait for, or `defineSetup` throws. Built-in ids and chapter names are reserved, so pick your own id. `loadSetup(id)` with no spec loads an existing setup.

```js
MuseSimulator.defineSetup("my-trip", { title: "My trip", checklist: ["Ask", "Allow"], intro: "Hi!",
  steps: [{ user: "Book it", muse: [{ card: { type: "approval", id: "c1", title: "Book?", rows: [] } }] }, { allow: "c1" }] })
document.querySelector("muse-simulator").loadSetup("my-trip", spec)   // define and load in one call
```

In a chapter, put the spec inline: `<script type="application/json" class="muse-setup">{...}</script>` inside the `.simulator` block (it gets its own id; the block keeps its `#simulator-<setup>` anchor), or use `setup: { id, define }` in a lesson.

## Muse in a browser

A `browser` card with `frames` plays like a screen recording: each frame has `url`, `caption`, optional `ms` (0 is allowed), and a `page` (`site`, `heading`, `search`, `tiles`, `rows`, `button`, `note`). A rewind shows the card's last page. See `ch2-browser-shopping`, a made-up store, for a full example. Frames work in any setup.

## Spaces

A Library item is a listing (`icon`, `title`, `meta`) until it carries a page. Give it an `id` and either `html` (inline markup) or `src` (a hosted http(s) page) and it is a **Space**: its card opens full screen in a sandboxed iframe.

```js
world: { library: [{ id: "trip", icon: "🧩", title: "Family trip", src: "https://spaces.example/trip/" }] }
```

Fields: `kind` (`"page"` default, or `"stores"`), `sidebar` (default `true`; `false` is Library-only), `pinned`, `version` (starts at 1), `meta` (defaults to "Version N").

**Beats** (a script waits for the learner to do these): `{ space: id }` opens a space, `{ share: id }` opens its Share sheet, `{ publish: id }` approves a publish, `{ delete: id }` confirms a delete.

**Apply** (on any beat, changes the world): `addLibrary: {...}` adds a Space, `updateSpace: { id, html?, src?, title?, kind?, sidebar? }` edits the same Space and bumps its version, `deleteSpace: id` removes it.

**Chat card:** `{ card: { type: "space", id, title?, body? } }` is what Muse posts when a build finishes; its Open button opens the Space.

**Where they show:** Library (all), the Menu's Spaces list and the sidebar drawer (those with `sidebar` not `false`, pinned first). The Library `+` button and the Menu's "Create a space" row open Chat with "I want to create a space about " typed in.

**Page versus stores information.** A page shows things and keeps nothing. A `stores` Space saves through `window.muse`, which inline `html` gets automatically: `muse.get(key)`, `muse.set(key, value)`, `muse.remove(key)`, `muse.all()` (all return promises; values are JSON, up to 100 KB). The phone keeps the data, so it survives the phone redrawing and closing and reopening the Space. A hosted `src` page can use the same protocol with `parent.postMessage({muse:"space", id, op, key, value}, "*")` and listening for `{muse:"reply", id, value | error}`. A page-kind Space gets an error back.

**Sharing.** Share opens a sheet. A page can be published to a pretend public link, and every publish asks for approval again; the link is a snapshot, and after an edit the sheet says it is out of date. A `stores` Space cannot be published and the sheet says why. Either kind can be shared with a connection, which publishes nothing. **Delete** asks first and is permanent.

**Sandbox.** Inline `html` runs with `allow-scripts allow-forms`: no storage of its own and no access to the page around it. A hosted `src` also gets `allow-popups`, and `allow-same-origin` only when it is on a different origin from the host page. Links that are not http(s) are ignored and the card stays a listing. The page reloads whenever the phone redraws, so save anything that matters through `window.muse`.

**Not modeled:** starting a build in a side chat (the prefill goes into the current chat, because lesson steps wait there), and sharing a Space with a specific named connection.

Try it all in the dev page: `npm run dev muse-simulator`, then pick `spaces-demo`.
