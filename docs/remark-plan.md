# Plan: replacing pandoc with remark

Status: **proposal, on the branch `try-remark` only.** Nothing here is on `main`. If the work doesn't pay off, the
branch is deleted and nothing else changes. `main` keeps building with pandoc throughout.

## Decided (16 Dec 2026)

1. **lowth's grid tables are converted to pipe tables, once,** in the lowth repository. The converter doesn't support
   grid tables, and the check says so if one appears.
2. **andylabs is left alone.** Its `\[ … \]` formulas get no special handling, and andylabs is left out of the
   "no changed ids" gate. If it renders differently afterwards, that's accepted.
3. **Markdown that AI assistants commonly write is supported,** beyond what the books use today (see "AI-style
   markdown" below), so an assistant's habits don't break a chapter.

## Why

Every preview and every stage converts each chapter's markdown with `pandoc.wasm`, in the author's browser.

- **Size.** `pandoc.wasm` is about 60 MB. Every author downloads it, and `author/scripts/layout.mjs --split-wasm`
  splits it because Cloudflare serves no file over 25 MiB.
- **Speed.** blaw's 14 chapters took 23 s. Part of that is pandoc starting and running once per chapter; Phase 0
  measures how much.
- **Editing in the preview.** Today it needs its own block splitter (`author/js/edit-blocks.js`), hidden
  `<!--ab-src-->` markers, and three pandoc runs per click to check that an edit can go back as markdown.
  remark records where every piece of the page came from, down to a single word, and converts in both directions.
- **One language.** Figure numbering is Lua inside pandoc (`build/pandoc/figures-lua.js`), and output is patched
  afterwards with text replacements (`build/html.js`).

## What the books use

A survey of the `manuscript` branch of all 19 books (16 Dec 2026, about 1.1 million words):

| Feature | Books | Uses | In remark |
| --- | --- | --- | --- |
| `:::` boxes (`::: {.term}`, tip, caution, note, learning, objectives, ai-conversation…) | 15 | ~5,700 | **Ours**: pandoc's syntax isn't remark-directive's |
| Links between chapters `[x](chapter-id)` | 10 | ~1,000 | Standard links; `rewriteBookLinks` stays |
| Pipe tables | 13 | ~400 | remark-gfm |
| Footnotes `[^1]` | 4 | ~1,550 | remark-gfm (markup must match pandoc's) |
| YAML at the top of a chapter | 8 | ~110 | Already stripped before conversion |
| Raw HTML (SVG in muse, `<img>` in fithian) | 4 | ~160 | rehype-raw |
| Code blocks, with `{.class}` in js and stats | 4 | ~340 | Standard; `{.class}` is ours |
| Grid tables (`+---+`) | lowth | 251 rows | Converted to pipe tables once (decided); not supported |
| Backslash line breaks | fithian | ~1,000 | CommonMark |
| Lettered lists (`a.`) | blaw | 156 | **Ours** |
| Figures `{#fig:id}` and `[@fig:id]` | interpretation | 12 | **Ours**: port the Lua filter |
| Image size `{width=50%}` | interpretation, muse | 17 | **Ours** (attributes) |
| Spans `[text]{lang=la}` | fithian, lowth, js | 76 | **Ours** (attributes) |
| Subscript `z~x~` | stats | 28 | **Ours**, small |
| Headings `{#id}`, `{-}` | cna, lowth | 14 | **Ours** (attributes) |
| Task lists | muse | 40 | remark-gfm |
| Table captions (`: caption` under a table) | marketing | 15 | **Ours**, small |
| `\[ … \]` math | andylabs | ~115 | Left alone (decided); andylabs is outside the gate |
| Bare web addresses | 6 books | 75 | remark-gfm makes them links (pandoc leaves them as text); text and ids unchanged |

Not used anywhere: citations, inline footnotes, line blocks, example lists, raw LaTeX blocks, small caps, definition
lists, GitHub alerts, Mermaid. Smart quotes are off today (`markdown-smart`); remark doesn't add them either.

## AI-style markdown

What assistants such as Claude, ChatGPT and Copilot commonly write, supported even where no book uses it yet:

| Syntax | How it's shown |
| --- | --- |
| GitHub-flavoured markdown: tables, task lists, `~~strikeout~~`, bare links | remark-gfm |
| GitHub alerts `> [!NOTE]`, `[!TIP]`, `[!IMPORTANT]`, `[!WARNING]`, `[!CAUTION]` | As the matching box (`note`, `tip`, `caution`), the same HTML as `::: {.note}` |
| Math: `$…$`, `$$…$$`, `\(…\)`, `\[…\]` | remark-math, shown with KaTeX, loaded only on a page with math |
| Definition lists (`Term` then `: definition`) | A definition-list plugin, as `<dl>` |
| Code fences with a language, including `mermaid` | As code (Mermaid isn't drawn) |
| `<details>`/`<summary>`, `<kbd>`, `<sup>`/`<sub>` and other inline HTML | rehype-raw, as now |
| Headings with emphasis, `***` rules, nested lists | CommonMark |
| Emoji shortcodes `:smile:` | Left as typed |

Math matters for andylabs: it would start showing its formulas. That's fine, since andylabs is outside the gate.
Anything else unusual (citations `[@key]`, raw LaTeX blocks, grid tables) is reported by the check as not supported,
in plain words, rather than rendered differently in silence.

## The contract: what must not change

1. **The text of every block, character for character** (every book but andylabs). Narration clip ids (`data-audio-id`) and readers' note
   anchors (`data-block-id`) are hashes of each block's rendered text (`paragraphHashId` in `build/html.js`). One
   changed space or entity re-ids a paragraph: its recorded narration stops playing and readers' notes on it come
   loose. **This is the gate: zero changed ids across the 18 books other than andylabs.**
2. **The HTML shape the build and the reader read.** `build/html.js`, `build/check.js` and `runtime/system/*.js`
   read pandoc's markup: heading ids and `span.header-section-number`, footnotes (`a.footnote-ref`,
   `section.footnotes`), figures (`<figure id>`, the "Figure N:" caption and alt text), boxes as `<div class>`,
   `pre.tutor`/`pre.act`/`pre.circuit-lab`, code blocks, tables.
3. **The check's results.** The same problems on the same lines.

Differences in whitespace between tags or attribute order don't count (`build/scripts/compare-sites.mjs`
normalizes them).

## Phases

All of it on `try-remark`, with pandoc still the default.

### Phase 0: baseline (half a day)

- Build all 19 books with pandoc and keep the output, every block's ids, and each check report.
- Time it: loading pandoc, and each chapter.

### Phase 1: the converter (2 to 3 days)

`build/remark/`, a unified pipeline: remark-parse → our plugins → remark-rehype → rehype-raw → our rehype plugins
→ HTML.

- **Standard:** remark-gfm (pipe tables, footnotes, task lists), rehype-raw.
- **Ours, in micromark/remark:**
  - pandoc fenced divs `::: {.cls}`;
  - pandoc attributes `{#id .cls key=val}` on headings, images, spans and code;
  - lettered lists;
  - subscripts;
  - table captions;
  - GitHub alerts as boxes;
  - definition lists, math (remark-math), and the rest of "AI-style markdown" above.
- **Ours, in rehype:**
  - section numbering (`-N --number-offset`);
  - figures and references (the Lua filter ported to JavaScript);
  - footnote markup shaped like pandoc's.
- `build/pandoc.js`'s `convertMarkdownToHtml` gets a sibling with the same signature, chosen by a build option
  (`converter: "pandoc" | "remark"`).

### Phase 2: proving it (1 to 2 days)

- `build/scripts/compare-converters.mjs` builds every book both ways and reports:
  - changed block ids and clip ids (must be none);
  - HTML differences per chapter;
  - figure numbers;
  - footnotes;
  - check results.
- Each difference is fixed, or written down here as accepted.
- Before this runs, lowth's grid tables are converted to pipe tables on a branch of the lowth repository, built with
  pandoc and checked unchanged; it's merged only if the switch goes ahead.
- The fixture book's golden tests run with both converters.

### Phase 3: trying it in Author Tools (1 day)

- The preview worker loads remark instead of `pandoc.wasm` when the converter is `remark`.
- The branch's PR preview turns it on with `?converter=remark`, so the owner can build real books and compare.
- Nothing changes for authors on author.availabooks.org.

### Phase 4: editing in the preview (2 to 3 days; can be its own branch)

- Edited HTML goes back to markdown with remark (hast → mdast → markdown), instead of three pandoc runs.
- Clicks map to source positions from the parse tree, replacing `edit-blocks.js`'s splitter and the `ab-src`
  markers. An edit replaces only its own piece of the source, so the author's own markdown style is kept.

### Phase 5: switching (1 day, only on the owner's go-ahead)

- remark becomes the default.
- Removed: `pandoc.wasm`, `fetch-pandoc`, `--split-wasm` and the worker's joining of its parts, and the Lua filter.
- Docs updated:
  - `runtime/authoring-chapters.md` and the house writing guide (`instructions/skill/`), which tell AI assistants
    to write "Pandoc markdown", say which syntax is supported;
  - `docs/author.md`, `README.md`.
- The check flags syntax the converter doesn't support, so nothing renders differently in silence.

About 7 to 10 days in all, 4 to 6 of them before Phase 3 shows whether it's worth going on.

## When to stop

Abandon the branch if:

- block ids can't be kept the same without patching text afterwards, the way `build/html.js` patches pandoc today;
- our plugins for boxes and attributes grow past a few hundred lines each;
- Phase 0 shows pandoc isn't what makes previews slow, and editing alone doesn't justify it.

## Questions for the owner

All three settled on 16 Dec 2026: see "Decided" at the top.

1. **lowth's grid tables:** settled: convert them to pipe tables once.
2. **andylabs' formulas** (`\[ … \]`): settled: leave andylabs alone; it may render differently.
3. **Syntax an AI might write later:** settled: support the markdown AI assistants commonly write (above); report the
   rest.
