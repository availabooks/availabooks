// Tests js/audio/speech.js and js/audio/selection.js: how clips are said, and which clips a selection takes.
//   node --test tests/

import test from "node:test";
import assert from "node:assert/strict";
import { applyPronunciations, pronunciationEntries, pronunciationProblem, speakable, spokenText, yearsAsWords } from "../js/audio/speech.js";
import {
  chaptersOf,
  clipIds,
  describeSelection,
  matchUploads,
  scriptCsv,
  scriptText,
  selectClips,
  unusedClips,
  wordsById,
} from "../js/audio/selection.js";

const order = {
  commit: "abc",
  chapters: [
    {
      page: "1.html",
      title: "Chapter 1: Welcome",
      clips: [
        { id: "aaaa11", text: "Welcome", say: "Welcome", voice: "heading" },
        { id: "bbbb22", text: "First words.", say: "First words.", voice: "body" },
        { id: "not an id", text: "skipped" },
      ],
    },
    {
      page: "2.html",
      title: "Chapter 2: Contracts",
      clips: [
        { id: "cccc33", text: "Contracts", say: "1.1\n\nContracts", voice: "heading" },
        { id: "dddd44", text: "Offer and acceptance, \"etc.\"", say: "Offer and acceptance, \"etc.\"", voice: "body", mid: true },
        // Listed before the build said each clip's part and words: body, by its start of words.
        { id: "eeee55", text: "An older listing" },
      ],
    },
  ],
};

test("pronunciations: exact, longest first, not inside a longer word", () => {
  const entries = [
    { written: "&c", spoken: "et cetera" },
    { written: "Wm", spoken: "William" },
    { written: "Wm.", spoken: "William" },
  ];
  assert.equal(applyPronunciations("bread, &c. and &co", entries), "bread, et cetera. and &co");
  assert.equal(applyPronunciations("Wm. Pitt and Wmson", entries), "William Pitt and Wmson");
  assert.equal(applyPronunciations("wm. pitt", entries), "wm. pitt");
  assert.equal(applyPronunciations("unchanged", []), "unchanged");
});

test("pronunciation lists are checked before saving", () => {
  assert.equal(pronunciationProblem([{ written: "&c", spoken: "et cetera" }]), null);
  assert.match(pronunciationProblem([{ written: "&c", spoken: "" }]), /both/);
  assert.match(pronunciationProblem([{ written: "a", spoken: "b" }, { written: "a", spoken: "c" }]), /twice/);
  assert.deepEqual(pronunciationEntries({ entries: [{ written: "a", spoken: "b", extra: 1 }, { written: 2 }] }), [{ written: "a", spoken: "b" }]);
  assert.deepEqual(pronunciationEntries(null), []);
});

test("years are said as words; amounts are left alone", () => {
  assert.equal(yearsAsWords("In 1776 and 1805"), "In seventeen seventy-six and eighteen oh five");
  assert.equal(yearsAsWords("by 1800, in 2004, the 1770s"), "by eighteen hundred, in two thousand four, the seventeen seventies");
  assert.equal(yearsAsWords("1776–1783"), "seventeen seventy-six to seventeen eighty-three");
  assert.equal(yearsAsWords("$1776, 1,776 and 1776.5 and 1776%"), "$1776, 1,776 and 1776.5 and 1776%");
});

test("a clip without closing punctuation gets a period, so its last word isn't swallowed", () => {
  assert.equal(speakable("A heading"), "A heading.");
  assert.equal(speakable("Done!"), "Done!");
  assert.equal(speakable("He said “yes.”"), "He said “yes.”");
  assert.equal(spokenText("Founded 1776, &c", [{ written: "&c", spoken: "et cetera" }]), "Founded seventeen seventy-six, et cetera.");
});

test("chapters and their clips, skipping anything that isn't a clip id", () => {
  const chapters = chaptersOf(order);
  assert.deepEqual(chapters.map((chapter) => chapter.title), ["Chapter 1: Welcome", "Chapter 2: Contracts"]);
  assert.deepEqual(clipIds(order), ["aaaa11", "bbbb22", "cccc33", "dddd44", "eeee55"]);
  assert.deepEqual(chaptersOf(null), []);
});

test("a selection takes a scope, missing or all, and headings, body or both", () => {
  const has = new Set(["bbbb22", "cccc33"]);
  const hasAudio = (id) => has.has(id);
  const ids = (selection) => selectClips(order, selection, hasAudio).map((clip) => clip.id);
  assert.deepEqual(ids({ which: "missing" }), ["aaaa11", "dddd44", "eeee55"]);
  assert.deepEqual(ids({ which: "all" }), ["aaaa11", "bbbb22", "cccc33", "dddd44", "eeee55"]);
  assert.deepEqual(ids({ which: "all", chapter: 1 }), ["cccc33", "dddd44", "eeee55"]);
  assert.deepEqual(ids({ which: "all", body: false }), ["aaaa11", "cccc33"]);
  assert.deepEqual(ids({ which: "missing", heading: false, chapter: 1 }), ["dddd44", "eeee55"]);
  assert.deepEqual(ids({ heading: false, body: false }), []);
  assert.equal(selectClips(order, { chapter: 1 }, hasAudio)[0].chapter, 1);
});

test("a selection in words", () => {
  assert.equal(describeSelection({ which: "missing" }, 3), "3 missing clips in the book");
  assert.equal(describeSelection({ which: "all", chapter: 1, heading: false }, 1, "Chapter 2: Contracts"), "1 body clip in Chapter 2: Contracts");
  assert.equal(describeSelection({ which: "missing", body: false, chapter: 0 }, 2), "2 missing heading clips in chapter 1");
});

test("uploaded files go to the clip their name gives", () => {
  const result = matchUploads(["AAAA11.mp3", "folder/bbbb22.MP3", "zzzz99.mp3", "notes.txt", "aaaa11.mp3"], clipIds(order));
  assert.deepEqual(result.matched, [{ name: "AAAA11.mp3", id: "aaaa11" }, { name: "folder/bbbb22.MP3", id: "bbbb22" }]);
  assert.deepEqual(result.unmatched, ["zzzz99.mp3", "notes.txt", "aaaa11.mp3"]);
});

test("the script lists each clip's file, part and words, by chapter", () => {
  const clips = selectClips(order, { which: "all", chapter: 1 });
  const chapters = chaptersOf(order);
  assert.equal(
    scriptText(clips, { chapters }),
    [
      "== Chapter 2: Contracts ==", "",
      "cccc33.mp3 (heading)", "1.1\n\nContracts", "",
      "dddd44.mp3 (body)", "Offer and acceptance, \"etc.\"", "",
      "eeee55.mp3 (body)", "An older listing", "",
    ].join("\n"),
  );
  // As spoken: pronunciations, years and closing punctuation.
  const spoken = scriptText(clips.slice(2), { chapters, spoken: true, pronunciations: [{ written: "older", spoken: "earlier" }] });
  assert.match(spoken, /An earlier listing\.\n/);
  assert.equal(
    scriptCsv(clips.slice(0, 2), { chapters }),
    'file,part,chapter,words\r\ncccc33.mp3,heading,Chapter 2: Contracts,"1.1\n\nContracts"\r\n' +
      'dddd44.mp3,body,Chapter 2: Contracts,"Offer and acceptance, ""etc."""\r\n',
  );
});

test("unused clips: neither the manuscript nor the published edition uses them", () => {
  const audio = ["aaaa11", "old111", "old222", "pub333"];
  assert.deepEqual(unusedClips(audio, ["aaaa11"], ["aaaa11", "pub333"]), { unused: ["old111", "old222"], publishedOnly: ["pub333"] });
  // Nothing published yet: everything the manuscript doesn't use.
  assert.deepEqual(unusedClips(audio, ["aaaa11"]), { unused: ["old111", "old222", "pub333"], publishedOnly: [] });
  // Without a trustworthy manuscript list, nothing is unused.
  assert.deepEqual(unusedClips(audio, null, ["x"]), { unused: [], publishedOnly: [] });
  assert.deepEqual(unusedClips(audio, []), { unused: [], publishedOnly: [] });
});

test("a clip the manuscript dropped still has its words from an older list", () => {
  const published = { chapters: [{ page: "1.html", clips: [{ id: "old111", text: "Old words", say: "Old words, whole" }] }] };
  const words = wordsById([order, published]);
  assert.equal(words.get("old111"), "Old words, whole");
  assert.equal(words.get("aaaa11"), "Welcome");
});

test("the staged clip list serves only when it is the manuscript's as it is now, with each clip's words", async () => {
  const { stagedIsCurrent, orderFromFiles, parseOrder } = await import("../js/audio/clip-source.js");
  const staged = { commit: "m2", chapters: [{ page: "1.html", clips: [{ id: "aaaa11", text: "A", say: "A", voice: "body" }] }] };
  assert.equal(stagedIsCurrent(staged, "m2"), true);
  assert.equal(stagedIsCurrent(staged, "m3"), false);
  assert.equal(stagedIsCurrent(null, "m2"), false);
  // Staged before the build wrote each clip's words.
  assert.equal(stagedIsCurrent({ commit: "m2", chapters: [{ page: "1.html", clips: [{ id: "aaaa11", text: "A" }] }] }, "m2"), false);
  assert.deepEqual(orderFromFiles([["index.html", "x"], ["clip-order.json", JSON.stringify(staged)]], "m2"), staged);
  assert.deepEqual(orderFromFiles([["clip-order.json", new TextEncoder().encode(JSON.stringify(staged))]], "m2"), staged);
  // Narration off: no clip-order.json, no clips.
  assert.deepEqual(orderFromFiles([["index.html", "x"]], "m2"), { commit: "m2", chapters: [] });
  assert.equal(parseOrder("not json"), null);
});
