# AvailaBooks Page Narration (Chrome extension)

Narration on the book itself. On a **staged** book (`<owner>.github.io/<repo>/`, made by Author Tools' Stage), it
marks which paragraphs have a narration clip and makes the missing ones with [VoiceWave](https://voicewave.ai),
in the voices the book's `config.json` names. Each clip goes to **Author Tools** (`https://author.availabooks.org/`),
which commits it to the book repository's `audio` branch. Nothing appears on availabooks.org.

It is separate from the **VoiceWave Narration** extension (`../extension/`), whose side panel narrates a whole book
from a list. Both can be installed at once.

## Install (unpacked)

1. `chrome://extensions` → **Developer mode** → **Load unpacked** → select this folder.
2. Pin it: its icon (a red microphone) shows or hides the narration tools on the book's pages. On any other page it
   says to begin by opening a book preview (a staged book).

## Before you start

- **Author Tools** (`https://author.availabooks.org/`), signed in to GitHub. It says which clips exist, commits new
  ones, and saves the voices. When a book page opens and Author Tools isn't open, it is opened in a background tab
  and signs in with its saved token. (If you close it, it isn't opened again by itself for five minutes; a button
  that needs it opens it.)
- **VoiceWave**, logged in. Clips are made through its tab, which is opened in the background when clips are asked
  for (or the voices listed) and none is open. Log in there the first time.

The book's voices are in its `config.json` (on `manuscript`, which is what Stage builds):

```json
"narration": {
  "voices": { "heading": "<VoiceWave voice id>", "body": "<VoiceWave voice id>" },
  "speed": 1
}
```

`heading` reads headings, callouts and learning objectives; `body` reads everything else. `speed` (0.5 to 2) is
optional; without it, the Options page's speed is used. Choose them on the page (**Voices**, below) rather than by
hand. A role `config.json` leaves out falls back to `narration.json` on the `audio` branch (where the side panel
extension saves its choices), and the page says so. The build's check and Author Tools' Configure step warn about a
malformed `narration`.

The pronunciation list is the book's `pronunciations.json` on the `audio` branch, edited in the side panel
extension; this extension applies it the same way.

## On the page

Opening any page of the staged book loads the book: every chapter's clips, and which already exist. The book is
loaded again when it has been staged again since, and which clips exist is asked again every 30 seconds (or with
**Refresh**). Only one book is loaded at a time; if clips are being made for another, the page says so and offers to
pause that.

**On a chapter**, each narrated block has a mark on its left (a line under it, for a part of a long paragraph):

| Mark | Means |
| --- | --- |
| Green | The clip exists (committed, or waiting in Author Tools to be) |
| Amber, faintly tinted | No clip yet |
| Blue, pulsing | Being made now |
| Light blue | Queued |
| Red | Making it failed; hover to see why |

Hovering a block shows **▶ Play** and **Generate**, or **Regenerate** for a clip that exists. A clip made in this
browser plays at once from the extension's own copy (kept for 7 days, the newest 300), so it can be heard before
Author Tools commits it, and in the new voice after a Regenerate; any other clip plays from
`raw.githubusercontent.com`, once Author Tools has committed it. A bar above the chapter's heading counts the chapter's clips
and the book's, shows the voices, and has **Generate missing in this chapter**, **Pause** / **Resume**, **Clear
queue**, **Hide marks** (remembered per book), **Voices** and **Refresh**. At the bar's top right, a **volume** slider
and mute button set how loud clips and voice samples play; the setting is shared by every page and book (and the
contents page's bar has it too).

At the bottom of the bar, **Regenerate All Chapter Audio** makes every clip in the chapter again, in the voices set
now (after a voice change, say): **Headings** and **Text** boxes choose which (each with its count; headings,
callouts and learning objectives are the heading voice's, the rest is text), and **Regenerate** asks to confirm
first, since existing clips are replaced. Clips that don't exist yet are made too.

**On the table of contents**, the bar counts the whole book and has **Generate missing in the whole book**, and each
chapter shows its counts with a **Generate missing** button. Its **Regenerate All Book Audio** block does the same as
the chapter's, for every chapter. The contents page's bar also has **Settings** (the Options page: VoiceWave's
requests and pacing).

**Voices** opens the voice chooser:

- on the left, a narrow column: the **Selected** voice (avatar, name, **▶ Play** / **❚❚ Pause** for its sample), a
  box to find a voice, **Male** and **Female** boxes (uncheck one to hide those voices; a voice whose gender the list
  doesn't give is always shown; remembered between pages), and VoiceWave's voices by name. Clicking a name selects it
  and plays its sample. The gender comes from a `gender` or `sex` field in VoiceWave's voice list, or a "male" /
  "female" tag; if it is somewhere else, name the field in Options (**Voice gender field**). With none found, the
  boxes are greyed out and say so;
- to its right (below it, on a narrow page), a tile each for the **Heading voice** and the **Body voice**: a large
  avatar, the name, **▶ Play** for the sample, and **Use selected**, which saves the selected voice in `config.json`
  on `manuscript` (one commit, through Author Tools). The tile shows the new voice at once (the full name, wrapped),
  and goes back to the old one if saving fails. Clips made from then on use it; existing clips keep their
  voice until made again (Regenerate, or select them in the side panel extension).

The chooser reads VoiceWave's voice list (the Options page's Voice list request) through the VoiceWave tab; avatars
come from that list (an avatar it leaves out is VoiceWave's `library/avatars/<voice id>-80px.png`), and every
voice's sample is VoiceWave's `library/audio/<voice id>_en.mp3`
(`https://eu-central-1.linodeobjects.com/voicewave-ai/…`). A voice with no sample there says so when played.

What is asked for joins a queue, ahead of what was there: the latest request is made first, then the rest in book
order. **Pause** keeps the queue; **Resume**, or any Generate, carries on. **Clear queue** forgets what wasn't made.
A run stops by itself on errors the next clip would hit too (logged out of VoiceWave, Author Tools closed or signed
out, no push access); other failures are marked red and skipped. Text repeated in the book (a "Key Terms" heading)
is one clip, made once.

New clips are in Author Tools at once; the staged book's own player has them once the book is staged again, and the
bar says so. Readers get them the next time the book is published.

## Files

- `background/worker.js`: loads the book for the pages, keeps the queue, and runs it: each clip made with VoiceWave
  and handed to Author Tools.
- `background/queue.js`: which clip is made next, and how a request joins the queue.
- `background/clipCache.js`: a copy of each clip made lately, in `chrome.storage.local`, for the page's Play.
- `background/voices.js`: the voices, from `config.json` (on `manuscript` through Author Tools, else as staged) and
  then `narration.json`. The rules `config.json` must follow are in `../build/narration-config.js`; Author Tools
  saves a voice with `withNarrationVoice` (`../author/js/book-config.js`).
- `background/voiceLibrary.js`: VoiceWave's voices for the chooser (names, avatars, samples).
- `popup/`: the toolbar button: show or hide the tools, or say to open a book.
- `background/state.js`: the job (one book), in `chrome.storage.local`, where the pages read it.
- `content/onPage.js`: the marks, the hover toolbar, the chapter bar and the table of contents' counts.
- `content/summary.js`: what each clip shows as, and the counts.
- `content/managerBridge.js`: relays calls to the Author Tools page. A smaller copy of the side panel extension's,
  made to share the page with it.
- `options/`: VoiceWave's requests and pacing (a copy of the side panel extension's Options page; settings are kept
  separately for each extension).
- `icons/`: `node page-narration/icons/make-icons.mjs` draws them.
- **Shared with `../extension/`, copied unchanged:** `background/audio.js`, `manager.js`, `pronunciations.js`,
  `settings.js`, `voicewave.js` and `content/extractBook.js`. Change them there, then run
  `npm run sync-shared -w page-narration`; `tests/shared.test.mjs` fails while a copy differs. How clips are made
  (VoiceWave's requests, padding, years as words, long paragraphs) is described in `../extension/README.md`.
- `tests/`: `npm test -w page-narration` (the queue, the counting, the voices and the shared copies; the rest
  needs Chrome).

**Not yet tested in Chrome.**
