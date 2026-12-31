# Plan: locking readers' notes in their own clouds

Status: **agreed (31 Dec 2026).** Release 1 went live on 31 Dec 2026, so release 2 can go live from
**30 Jan 2027**, once useMyCloud's hub and SDK are released. Release 2 is written on the branch `notes-lock-offer`.
Nothing locks notes yet, and no reader's notes have been touched.

## In short

- Notes that readers keep in their useMyCloud cloud are saved unlocked today. We lock (encrypt) them in the browser,
  so that whoever hosts the cloud can't read them.
- Locking is also needed before the reader can offer notes to course mode (the `pac-notes` collection in the
  [PAC spec](https://github.com/availabooks/pac/blob/main/spec/spec.md)).
- **Locked notes go in a new folder.** Each old file is cleared only after its locked copy has been read back and
  compared. Locking files where they are would let a page left open from before the change erase them.
- It takes **two reader releases, at least 30 days apart**. The first understands locked notes but makes none. The
  second starts locking.
- Readers unlock their cloud once in each browser. Nobody is forced to: someone who says "Not now" keeps what they
  have today.
- Google Drive (Teather) readers, and people reading without an account, see no change.

## Decided (31 Dec 2026)

| # | Question | Answer |
| --- | --- | --- |
| 1 | Lock notes only, or also the other saved state (known skills, recap and practice results, learner profile)? | Notes only for now, and say exactly that to readers. The other state needs its own conversion; do it next. |
| 2 | How long between the two releases? | At least 30 days. A shorter wait means more old pages still open. |
| 3 | May a reader decline? | Yes, with no limit. Their notes stay unlocked, and aren't offered to course mode. |
| 4 | Accept that a reader who loses every Cloud Key and their recovery words loses their locked notes for good? | Yes, but say so before locking, and offer to save a notes file first. |

## What is there now

All storage goes through `runtime/system/reader-store.js`. The cloud adapter connects without `encrypt`.

| What | Where in the cloud | In this plan |
| --- | --- | --- |
| Notes and highlights | files `notes/<book>/<set>/chapter-<id>.json` | locked |
| Each note set's title and description | files `notes/<book>/<set>/set.json` | locked |
| The list of sets | file `notes/sets.json` | locked |
| Skills, recap results, learner profile, settings | database collection `state` | unchanged (decision 1) |

Locking hides contents, not everything. The cloud's host can still see file names (so the book and chapter), sizes
and dates.

## What can go wrong

Problems 1 and 3 are fixed, and the fix for 2 is merged and waits for useMyCloud's next release.

The first two were reproduced on 31 Dec 2026 with made-up notes in memory, using this repo's `notes-store.js` and
useMyCloud's SDK. The others come from reading the code.

1. **An old page erases locked notes.** `readChapter` treated a file it couldn't parse as an empty chapter, and the next
   save went ahead without a version check. In the test, three notes were locked in place, an old page added a
   fourth, and only the fourth was left. The same happened to any damaged notes file.
2. **Unlocking in one tab can disconnect the others.** Connecting again replaces that browser's token. In the test, a
   tab still using the old token was refused, and the SDK then deleted the new saved connection. No notes are lost,
   but the reader is signed out everywhere in that browser.
3. **An edit can vanish without an error.** `editAnnotation` reported success even when the note is no longer in the
   file.
4. **Turning on `encrypt` looks like being signed out.** The SDK ignores a saved connection that has no key. Done
   carelessly, every connected reader would open a book and find their notes gone.
5. **Two devices can convert at once,** or one can stop halfway.

## How it will work

### Where locked notes go

Locked files go in `notes-locked/`, with the same layout as `notes/`. Old pages never look there, so they can't
overwrite them.

### Unlocking once

The reader store holds two connections to the same cloud: one with `encrypt`, and today's plain one.

- **Not unlocked yet:** notes work as they do today. The notes panel shows "Lock your notes", with "Not now".
- **The reader chooses to lock:** a short explanation, a button to save a notes file first, then the cloud's own
  pop-up, where they use their Cloud Key. A cloud that has never locked anything asks for the 12 recovery words once.
- **Another device, after locking:** it sees `notes-locked/` and asks the reader to unlock. Until they do, it says the
  notes are locked, never that there are none, and doesn't accept new ones.
- **A shared computer:** the key lasts only as long as that tab's connection. Locking isn't offered there.
- **An SDK from before the fix for problem 2:** locking isn't offered. The reader checks for `cloud.offers`, which came
  in the same release.
- **A cloud too old to lock:** the reader is told to update it, and notes stay as they are.

### Converting

Each chapter is converted separately. Until it is, its notes show from the old file. Saving to a chapter converts it
first, so nothing new goes to the old file:

1. Read the old file and its version. If it can't be read, leave it alone, tell the reader, and go on to the next.
2. Save the locked copy, only if none exists. If one does, merge the two by note ID, keep the newer edit of each note,
   and save only over the version just read.
3. Download the locked copy, unlock it, and compare every field of every note.
4. Replace the old file with a small marker saying its notes have moved, only if its version hasn't changed. If it has, start again from step 1.

The list of sets goes first, and the set files with the chapters, in the same way. The old files get a marker instead
of being deleted, because the cloud can check a file's version when saving but not when deleting. Where a set is in both
lists, the locked list's title is kept: an old page that finds its list gone makes a new one with the title "My notes".

| If this happens | Then |
| --- | --- |
| The page closes, or the network drops | Every note is still in the old file, the locked copy, or both. The next visit carries on. |
| Two devices or tabs convert at once | Version checks make one of them merge and retry. |
| An old page adds a note later | It lands in the old folder. The next visit with a current page moves it across. |
| An old page edits an existing note later | The locked note is safe. A page opened since 31 Dec 2026 refuses the edit and says so. On one opened before that, **the edit can be lost** (problem 3). The 30-day wait makes this rare. |
| The reader switches to another cloud during conversion | It stops. Notes are never saved to the other cloud. |
| A note is deleted on one device during conversion | It may come back. We prefer that to losing one. |
| The cloud is full | Conversion stops, the old file stays, and the reader is told. |
| A locked file won't open | It is never treated as empty and never overwritten. |

The reader checks the old folder for as long as unlocked notes are supported. We can't see how many readers have
converted, and won't add tracking to find out.

### Offering notes to course mode

After a reader's notes are locked, the reader also keeps the `pac-notes` collection. The rules are PAC's: copies only,
in the notes file's fields, one value for each chapter, the same for every reader, and nothing about courses.

- Copies use the collection's own key, so a course never gets the key to the notes themselves.
- A book's copies are refreshed when the reader opens that book, because chapter numbers come from its contents page.
  They can be rebuilt from the real notes at any time.
- The cloud allows 512 KB for each value. If a chapter has more, the newest notes that fit are offered and the notes
  panel says so.
- Offering gives nobody access. The reader must still allow each site in their cloud.

## Order of work

| Step | Where | What | Can be undone? |
| --- | --- | --- | --- |
| 1 | useMyCloud | Release the hub and SDK, with the fixes for problem 2 and for the last-changed time sent with offered notes (both merged). This has to be out before step 4. | Yes |
| 2 | Reader, release 1 | Fix problem 3. Read, write and merge locked notes, and unlock them. Say which chapters' files are damaged. It never starts locking: it only acts where `notes-locked/` exists already. | Yes |
| 3 | | Wait at least 30 days. | |
| 4 | Reader, release 2 | Add "Lock your notes", which creates `notes-locked/`. Release 1's code then does the conversion. It goes live as a trial: only a page opened with `?try=lock-notes` offers it. | Go back to release 1, which still reads locked notes. Never go back further. |
| 4b | Reader | After the trial, change `LOCK_OFFER` in `annotations.js` from "trial" to "everyone". | Stops the offer. Notes already locked stay locked. |
| 5 | Reader, release 3 | Keep and offer `pac-notes`. | Yes: withdraw the offer |

The reader loads the SDK from usemycloud.org, so it needs no new copy in this repo. Browsers may keep the old SDK for
a day. Release 3 must check that the SDK can offer collections before using it.

## Testing

Only made-up notes, on a throwaway cloud and a preview address. A preview is a different site to the cloud, so it can't
reach notes saved by availabooks.org.

- **Stopped at every point:** end the conversion before and after each request, resume, and compare all notes.
- **Old code against new data:** run today's `notes-store.js`, kept as a test file, while and after converting.
- **Two devices** converting, adding, editing and deleting at the same moment.
- **Failures:** offline, cloud full, damaged file, wrong key, access removed, cloud too old.
- **Size:** many books and sets, very long notes, a chapter over the 512 KB limit, notes in other scripts.
- **In real browsers:** Chrome, Firefox and Safari, with a real Cloud Key, on a phone, on a shared computer, and with a
  screen reader.
- **Unchanged:** Google Drive readers, signed-out readers, and the notes file in both directions.

Release 2 ships only if no note is lost in any of these, except the old-page edit described above. Then one person
who agrees to it, with a saved notes file, converts their real notes before everyone else is offered it.

## What readers must be told

> Lock your notes so that only you can open them. You'll need your Cloud Key, or your 12 recovery words, on each device.
> If you lose them all, nobody can recover your notes, including AvailaBooks. Save a copy first if you like.

Also say, close by:

- Only notes are locked. Learning progress isn't yet.
- Text sent to the AI tutor isn't locked while the AI is answering.
- Cloudflare may keep older, unlocked versions in its own database history for a while after conversion.
- A saved notes file isn't locked, and holds one book's notes.
- Locking can't be turned off later. (Nothing turns it off yet; the notes file is the way out.)
- Whoever hosts the cloud can still see which books and chapters have notes, and when they changed.

The reader ticks a box saying they have their Cloud Key or words before the button works.
