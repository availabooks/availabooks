# AvailaBooks Narration Helper (Chrome extension)

Makes narration clips for **Author Tools'** Narration tab (`https://author.availabooks.org/`, or a local copy on
`localhost`). Without it, the tab still lists every clip, uploads MP3s you made however you like, and gives you the
words to record. With it, the tab also shows **Voices** and **Make**: a chapter's or the whole book's missing clips,
only the headings or only the body, or one clip again.

The extension is a thin relay. It keeps no state and makes no decisions. The tab works out what to make, prepares
the words, checks and pads each MP3, and commits it to the book's `audio` branch. The extension makes one request
at a time to a voice provider, from your own logged-in tab on that provider's site. It offers
[VoiceWave](https://voicewave.ai), [Revoicer](https://revoicer.app) and HyperVoice
([taskagi.net's HyperVoice Studio](https://taskagi.net/service/hypervoice/studio)); the tab's voice chooser switches
between them, and the heading and body voices can come from different ones.

## Install (unpacked)

1. `chrome://extensions` → **Developer mode** → **Load unpacked** → select this folder.
2. Reload Author Tools. The Narration tab now shows **Voices**, and **Make** on the selection bar and on each clip.
3. Log in to VoiceWave. When a clip or the voice list is asked for and no VoiceWave tab is open, one is opened in the
   background; log in there the first time.
4. Pin it. Its toolbar button (a red microphone) opens the helper's card on the Narration tab.
5. Check its **Site access** (`chrome://extensions` → **Details**): `*.voicewave.ai` and `author.availabooks.org`
   must be switched on, or choose **On all sites**. With a site switched off, Chrome doesn't refuse the helper there,
   it holds its scripts and requests, so everything would wait. The card checks this first and says so (`no_access`).

## The toolbar button

On a book's Narration tab (`#/book/<owner>/<repo>/narration` on author.availabooks.org or `localhost`), clicking the
button adds the **Narration Helper** card at the top of the tab's Audio section. The card says whether VoiceWave can
be used (no VoiceWave tab open, not logged in, or logged in with how many voices; it checks again when you come back
to the page), and has **Open VoiceWave**, **Check again**, **Reconnect to this page** (if Voices or Make went
missing) and **Settings** (the Options page). **Hide** removes it; the button brings it back. Looking never opens a
VoiceWave tab: only **Open VoiceWave** and making clips do.

Anywhere else, the button says the helper works on the Narration tab and links there: to the open book's Narration
tab when Author Tools is showing another part of a book, otherwise to Author Tools' book list in a new tab.

## How the tab talks to it

`content/bridge.js` runs on Author Tools' pages and relays `window.postMessage` messages on the
`availabooks-narration-helper` channel to the service worker (`background/worker.js`).
`author/js/audio/helper.js` is the page's side.

| Message | Answer |
| --- | --- |
| `hello` (sent on load, and when the page pings) | `{ version, providers: [{ id, name, signedIn }] }` |
| `listVoices { provider }` | `[{ id, name, gender, avatar, sample }]` |
| `synthesize { provider, voice, text, speed }` | `{ mp3Base64 }` |

An error carries a `code` the tab acts on. `logged_out`, `no_tab`, `provider_changed`, `not_set_up` and `quota` stop
a run and keep the clip queued; anything else marks that clip failed.

The book's voices are in its `config.json` on `manuscript`, saved by the tab's Voices section. Each voice id names
its provider (`"voicewave:relaxed_fisherman_storyteller"`); a bare id means VoiceWave.

## How clips are made

VoiceWave's generate request was captured on 2026-11-14 and is the default (`background/settings.js`):
`POST https://space.voicewave.ai/tts` with a JSON body, and the `X-XSRF-TOKEN` header read from the `XSRF-TOKEN`
cookie (VoiceWave is a Laravel app). The response is the clip itself, except for long text. Then it is
`{"async":true,"job_uuid":"…"}`, and the extension polls `/tts/history` (as VoiceWave's page does) until the entry
with that uuid has a `public_url`, and downloads the clip from there (`*.linodeobjects.com`). VoiceWave names its
files `.wav`, but they are MP3, so they are sent on unchanged. `background/voicewave.js` stops with
`provider_changed` if that ever changes, and with `logged_out` when VoiceWave answers with a web page (its login
page) instead.

What the tab does to every clip (`author/js/audio/generate.js` and `speech.js`):

- Text without closing punctuation, such as a heading, gets a period, because voices tend to swallow the last word
  otherwise. The clip id still comes from the page's text.
- The book's pronunciation list (`pronunciations.json` on `audio`, edited in the tab) is applied first.
- Years are sent as words ("1776" → "seventeen seventy-six"), because VoiceWave stumbles on them.
- Half a second of silence is added to the end of every clip; a part of a long paragraph with another part after it
  gets a quarter of a second.
- A clip with more than 5 words a second is missing words. It is made once more, then marked failed.

The voice list is `GET https://space.voicewave.ai/voices`. `background/voiceLibrary.js` finds the list and the id
field by itself. If that fails, the error shows the start of the response, and the path and fields can be set on the
Options page.

## Revoicer and HyperVoice

Neither has a public API either. Their requests were captured on 2026-12-17 and are written into
`background/revoicer.js` and `background/hypervoice.js`, on top of `background/site.js` (find or open the tab, check
Site access, run a script in the tab with a time limit, download the MP3). Both make a clip with one request that
answers with the MP3's address:

| | Revoicer | HyperVoice |
| --- | --- | --- |
| Tab | `https://revoicer.app/speak` | `https://taskagi.net/service/hypervoice/studio` |
| Voices | the page's own `tts.languages` (groups such as `en-US`, `multi`, `cloned`) | `GET /service/hypervoice/studio/voices` (`voices.library`) |
| Generate | `POST /speak/generate_voice`, form field `data` (JSON: voice, its language group, the text as `<p>…</p>`, `campaignId`), header `x-csrf-token` | `POST /service/hypervoice/generate`, multipart: `text`, `voice` (a library voice's name in lower case), `speed`, `format=mp3`, `_token` |
| Token | `<meta name="csrf-token">` | `<meta name="csrf-token">` |
| Clip | `data.voice.download_link` on `revoicer.s3.amazonaws.com` | `audio_url` on `taskagi.net` |
| Speed | not in the request: each voice speaks at its own | Author Tools' speed (1 = normal) |
| Credits | one per character; the plan's monthly allowance | |

An answer that mentions credits, a limit or a balance stops the run with `quota`. A 401, 403 or 419 (an expired
page), or a web page where data was expected, is `logged_out`. Remember to switch the new sites on under Site access.

## Capturing VoiceWave's requests

If VoiceWave changes its requests:

1. Log in to VoiceWave and open DevTools → **Network**. Tick **Preserve log** and filter to **Fetch/XHR**.
2. Generate one short clip.
3. Find the request that starts the generation, which is usually a POST containing your text. Right-click it →
   **Copy → Copy as fetch**. Also copy any request that then repeats while the clip is being made (polling), the
   request that downloads the audio, and the request that lists voices.
4. Fill those in on the extension's **Options** page, or give them to Claude to update the defaults in
   `background/settings.js`.

**The copies contain your session cookies or token.** Keep them out of the repo, and delete them once the settings
are filled in. The extension itself never stores them: it sends requests from your open VoiceWave tab, so your
existing login goes along. If the page sends a token from `localStorage`, or a CSRF token from a `<meta>` tag, in a
header, use a `{{localStorage.KEY}}` or `{{meta.NAME}}` placeholder instead of pasting the value.

## Files

| Path | What it does |
| --- | --- |
| `manifest.json` | Manifest V3; host access to Author Tools, localhost, VoiceWave, Revoicer, HyperVoice (taskagi.net) and their file hosts. |
| `background/worker.js` | Answers `hello`, `listVoices` and `synthesize`, and the card's status and buttons; keeps itself alive during long calls. |
| `background/voicewave.js` | The VoiceWave provider: sends its requests from the VoiceWave tab, polls, downloads. |
| `background/site.js` | What a provider working through its own tab needs: the tab, Site access, a script run with a time limit, the MP3 download. |
| `background/revoicer.js` | The Revoicer provider: voices from its Speak page, one request a clip. |
| `background/hypervoice.js` | The HyperVoice provider: voices from its Studio, one request a clip. |
| `background/voiceLibrary.js` | VoiceWave's voice list, read into names, avatars, samples and genders. |
| `background/settings.js` | The captured request templates, editable on the Options page. |
| `content/bridge.js` | On Author Tools' pages: relays the tab's messages to the worker, and draws the helper's card. |
| `popup/` | The toolbar button: shows the card on the Narration tab (`popup.js`), or says where to go (`where.js`). |
| `options/` | The Options page (request templates, speed, timeout, access to another host). |
| `tests/` | `npm test`: the voice list parsing, the worker's answers, Revoicer's and HyperVoice's requests, and where the toolbar button sends you. |
