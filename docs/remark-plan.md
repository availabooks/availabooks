# Plan: replacing pandoc with remark

Status: **done (17 Dec 2026).** remark is the only converter: pandoc is gone from the build, Author Tools and the
workflows (build 2.0.0). "Results so far", below the phases, says what each phase found, and "The switch" what
changed at the end. `main` before the remark trial is the tag `pre-remark`; going back to pandoc is reverting
this switch's merge on `main`.

## Decided (16 Dec 2026)

1. **lowth's grid tables are converted, once,** in the lowth repository. The converter doesn't support grid tables,
   and the check says so if one appears. (Done on a branch: pandoc rewrote them as pipe tables or, where cells span
   rows or columns, HTML tables. See "Results so far".)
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

## Results so far (Phases 0 to 3, 16 Dec 2026)

### Phase 0: pandoc's baseline

- All 19 books: 281 chapters. Converting them with `pandoc.wasm` takes **90 s** of a **112 s** build in Node, so pandoc
  is about 80% of build time. Loading `pandoc.wasm` (59 MB) takes about 1 s more.
- The baseline is whatever `build/scripts/compare-converters.mjs` builds with pandoc; it is rebuilt each run, so it
  never goes stale.

### Phase 1: the converter

`build/remark/` (about 1,300 lines). It differs from the plan above in three ways, each simpler:

- **No micromark extensions.** Fenced divs are found line by line, and remark parses the text between their fences.
  Pandoc's other syntax (attributes, spans, sub- and superscripts, figure references, lettered lists, `$` math,
  captions) is read from remark's syntax tree. Every node keeps its line in the chapter, for Phase 4's editing.
- **No rehype-raw.** Raw HTML is passed through as it is, the way pandoc does, and nothing re-parses the page.
- **No build option.** `createRemarkPandoc()` returns an object shaped like the build's pandoc instance
  (`convert(options, markdown)`), so it goes wherever the pandoc instance goes.

Code is highlighted with lowlight (highlight.js), its token classes renamed to pandoc's (`kw`, `st`, `co`, …) so the
book CSS colours them. Math becomes MathML with temml, as pandoc writes MathML.

Copying pandoc meant copying some of its rules exactly, each found by the comparison:

- A paragraph has `<p>` only when a blank line, a code fence, its div's end or its container's end comes next.
  Lists are then "compactified" as pandoc does.
- A list, quote, table, heading or rule can't interrupt a paragraph (its lines join the paragraph). A `---` under a
  paragraph of several lines is paragraph text, not a heading underline.
- `$…$` is math only with no space inside the dollars and no digit after the closing one, so "$5 and $10" is money.
- `\[…\]` and `\(…\)` are math only when they hold TeX (a `\command`, `^`, `_` or `=`). fithian and martin write
  `\[also\]` for an editor's bracket.
- Inline code is trimmed. An unclosed code fence is paragraph text.
- Heading ids keep a footnote's label (`Hunter,[^1]` gives `hunter1`). Headings in quotes and lists aren't numbered.
- Table column widths come from the separator's dashes and colons. When they add up to more than 1 in floating
  point, pandoc scales them down, which is why some tables get `style="width:99%"`.

### Phase 2: the comparison

`node build/scripts/compare-converters.mjs <books> <out>` builds every book both ways. It compares each page's
narration and note ids, its HTML (attributes sorted, whitespace between tags ignored) and the check's report.

- **The gate passes.** Of the 18 books besides andylabs:
  - **13 pass as they are.**
  - **lowth passes once its tables are converted.** That's branch `remark-tables` in availabooks/lowth (commit
    80d7dd8). pandoc rewrote its 21 grid and simple tables, 5 as pipe tables and 16 as HTML tables. Built either way,
    every id is the same as the original's. Merge it only if the switch goes ahead.
  - **4 paragraphs change, accepted.** In each, pandoc misreads the author's bold or italics and remark reads them
    as written:

    | Book | Chapter | Source | pandoc shows |
    | --- | --- | --- | --- |
    | excelcert | 3 | `Typing **@** and a name` | the asterisks, and a citation |
    | excelcert | 11 | `**Ctrl+[** … **Ctrl+]**` | one bold run from `[` to `]`, with asterisks |
    | martin | 6 | `can *I* labour with—nothing at all?*` | a stray `*` pairing |
    | sql | 11 | `wildcard '*' character … *will be included*` | italics from `'*'` on |

    A recorded clip of one of these paragraphs is recorded again.
- **The check's report is the same** for every book.
- **The fixture book's golden tests pass with remark.** `BUILD_CONVERTER=remark npm test -w build` runs all 9,
  including the one that builds the fixture book byte for byte as the old builder did.
- **HTML that still differs** (no text or id changes):
  - code highlighting colours in about 80 pages: highlight.js splits tokens differently from pandoc's highlighter;
  - bare web addresses and emails are links (as decided);
  - MathML details (`lspace` attributes) where a book has math;
  - in muse, spaces at the edges of a raw HTML `<title>` or `<summary>`.
- **Speed.** Converting is **7.8 times faster** (90 s to 11.5 s for 281 chapters); a whole build goes from 112 s to
  32 s. In the browser, the converter is about 580 KB minified, against `pandoc.wasm`'s 59 MB.
- **AI-style markdown** (alerts, the four math forms, task lists, strikeout, definition lists, Mermaid, `<details>`)
  has its own tests in `build/tests/remark.test.mjs`.

Against "When to stop": block ids are kept without patching text afterwards; the fenced-div code is about 100 lines
and the attribute code about 80; and pandoc is most of the build's time. Nothing here says stop. Phase 3 is next,
on the owner's go-ahead.

### Phase 3: in Author Tools

- **Turning it on.** Open Author Tools with `?converter=remark` in the address; it stays on in that tab until
  `?converter=pandoc`. The worker then loads `gen/remark.js` (580 KB, bundled on its own by `scripts/bundle.mjs`)
  instead of `pandoc.wasm`. Without it, nothing changes: the worker loads pandoc as before, and authors never see
  the switch.
- **Editing still works.** A preview's chapters carry `<!--ab-src-->` marks before each block, which say which
  source lines a clicked block came from. Across the 19 books, about 30,000 marks land on the same element with
  remark as with pandoc (all of them, once lowth's tables are converted). Edits are turned back into markdown by
  pandoc still, loaded on the first edit, until Phase 4. Markdown turned into HTML for an edit uses remark.
- **In the browser** (the fixture book, through Author Tools' own `runBuild`): built in 0.26 s with remark against
  3.3 s with pandoc, which also has to load first. Every file and id is the same.
  `tests/browser/worker-smoke.html?converter=remark` repeats the check and lists the ids.
- The bundle uses packages' `worker` builds: micromark's `browser` build decodes entities with `document`, which a
  worker hasn't got.

The owner tried real books on author.availabooks.org with `?converter=remark` (a badge in the header showed it
was on) and found them right.

### The switch (Phases 4 and 5, 17 Dec 2026)

- **Editing.** Edited HTML goes back to markdown with `build/remark/to-markdown.js` (hast-util-to-mdast and
  mdast-util-to-markdown, with GFM tables, math and pandoc's `~sub~` and `^sup^`). The editor still checks every
  in-place edit by building the markdown back and comparing, as it did with pandoc.
- **Editing kept up.** Across the 19 books' 22,701 paragraphs, headings, lists, quotes and tables, the editor's
  check lets remark edit 99.0% in place, against pandoc's 98.9% (lowth, with its converted tables: 80.7% against
  80.6%). 23 blocks that pandoc allowed now open as text, and 61 that it didn't now edit in place. To get there,
  the HTML-to-markdown side writes pipe tables with separator dashes that keep their column widths, lettered
  lists, task lists, bracketed spans (`[…]{lang=la}`, lowth's page anchors), tight lists with sub-lists, and line
  breaks at a paragraph's edges as pandoc did.
- **Not done, not needed now:** mapping clicks to source positions from the parse tree, in place of
  `edit-blocks.js`'s `ab-src` marks. The marks land on the same element with remark as with pandoc in every book, so
  they keep working; replacing them is a change of its own.
- **Removed:** `pandoc.wasm` and `fetch-pandoc`, `build/pandoc.js` and its Lua figure filter, the WASI shim,
  `layout.mjs --split-wasm` and the PR previews' Worker that joined its parts (`author/cloudflare/worker.js`), the
  trial's `?converter` switch and badge, and `compare-converters.mjs` (the comparison is recorded above).
- **Build 2.0.0.** `build.json` says `"converter": "remark"` where it said `"pandoc": "3.14"`. `checkBook` builds
  each chapter unless asked not to (`render: false`), and a chapter that can't be converted is reported as rule
  `convert`.
- **lowth** needs its `remark-tables` branch merged into `manuscript`, or its tables show as text.
- **Recordings** of the 4 accepted paragraphs (excelcert 3 and 11, martin 6, sql 11) are made again when those
  books are next narrated.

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
