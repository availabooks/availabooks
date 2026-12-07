## Muse simulator

A `.simulator` div embeds a practice Muse phone. The phone is free to use: a
reader can open any tab, send any message, and open the sidebar. A tutor lesson
hands that phone a script, then performs the moves. Nothing in it is a real account.

Add `_$_import: muse-simulator` to the chapter's front matter:

```markdown
**Simulator: First Five Minutes.** Send a first message and visit each tab.

::: {.simulator #simulator-first-five-minutes setup="first-five-minutes"}
*The interactive simulator appears here.*
:::

::: {.tutor target="#simulator-first-five-minutes"}
- script: first-five-minutes
  say: "This is a practice Muse. Nothing here is your account."
- do: {}
  say: "I will say hello. The agent answers in the chat."
- do: {}
  say: "Open the Feed tab. Short posts from the agent land here."
:::
```

A lesson can hand Muse its own lines instead of a catalog scenario. Each beat
is what someone does, then what Muse says:

```markdown
- script:
    - user: "Hello!"
      muse: "Hello. This chat is where the work happens."
    - tab: feed
      muse: "The Feed is where I post short updates."
  say: "This lesson's Muse follows a script I just handed it."
- do: {}
  say: "I said hello, and it answered with this lesson's line."
```

`user` is a message the tutor types. `tab` is `chat`, `feed`, `ideas`, `goals`,
or `library`. `button` is a control id such as `create-goal`. `allow` and `deny`
name an approval card. `idea` is `{ id, want }` with `want` of `accept` or
`dismiss`. `drawer` opens the menu. `nav` is a sidebar destination such as
`settings`. `row` is a settings row id such as `data`. `toggle` is a switch id,
or `{ id, want }` with `want` of `off` or `on` (it defaults to off). `space`, `share`, `publish` and `delete` take the `id` of a Library Space (an item with `html` or `src`): the learner opens it, opens its Share sheet, approves a publish, or confirms a delete. `muse` is
one line or a list of lines. A beat that does not match falls through to free
use: the tap still happens, and a typed line gets the small explore reply.

- The `#id` is how the lesson finds the phone. One lesson per phone.
- `setup` is the scenario already on the phone before Play. Chapter names
  (`first-five-minutes`, `daily-watch`, `connect-email`, `shopping-with-approval`,
  `job-on-a-website`, `draft-approve-send`, `set-your-goal`, `ideas-and-the-feed`,
  `scope-and-build`, `share-and-ship-again`, `run-the-business-day`,
  `data-controls`) and catalog
  ids (`ch1-first-five-minutes`, and the rest) both work. `script:` in the lesson
  is what Muse follows once the lesson is playing, and it can name a different
  scenario than the one the phone started with.
- `guide="external"` hides the note above the phone.
- The caption is a normal paragraph before the block. The block itself has no caption.
- The italic "appears here" line is the fallback if the script does not load.
  The phone replaces it. Any other paragraph left inside the block is moved out
  in front of it.

**Actions** the tutor can use on this phone:

| Action | What it does |
| --- | --- |
| `script:` | Sets the script Muse follows. A catalog name, or a list of beats. |
| `do: {}` | Performs the next line of that script (types it, or taps the real control), then waits for the reply. |
| `point: { at }` | Moves the cursor. `at` is `next`, a target such as `tab-feed`, or a button label. |
| `tap: { at }` | Taps that control. Same `at` values. |
| `type: { text }` | Types into the composer and presses Send. |
| `tab: { id }` | Opens `chat`, `feed`, `ideas`, `goals`, or `library`. |
| `goals: {}` | Toggles the goal list when that panel is on screen. |
| `setup: { id }` | Loads another setup. |
| `reset: {}` | Starts the current setup over. |

`script` then `do` is the pair a lesson uses. The `say` line is the teaching, and
`do` performs the next line of the script. A chapter walk uses the same actions,
with `on` naming the phone: `do: { on: "#simulator-first-five-minutes" }`.

The simulator script is part of the platform, served from availabooks.org, not part
of the book: a book repository can use it but not change it.
