// js/book-config.js: what marks a repository as a book, and Configure's
// checks on an edited config.json. Also js/chapters.js's chapter order.

import test from "node:test";
import assert from "node:assert/strict";
import { checkConfigText, isBookConfig, withNarrationSpeed, withNarrationVoice } from "../js/book-config.js";
import { chapterPaths } from "../js/chapters.js";

const good = { availabooksVersion: 1, title: "A Book", authors: ["Ada"], appSlug: "a-book", versions: {} };

test("a config.json with a numeric availabooksVersion marks a book", () => {
  assert.equal(isBookConfig(JSON.stringify(good)), true);
  assert.equal(isBookConfig(JSON.stringify({ availabooksVersion: 2 })), true);
});

test("without a numeric availabooksVersion it isn't a book", () => {
  assert.equal(isBookConfig(JSON.stringify({ title: "A Book", authors: ["Ada"], appSlug: "a-book" })), false);
  assert.equal(isBookConfig(JSON.stringify({ availabooksVersion: "1" })), false);
  assert.equal(isBookConfig("{ not json"), false);
  assert.equal(isBookConfig("null"), false);
  assert.equal(isBookConfig(""), false);
});

test("Configure accepts a complete config.json", () => {
  const { config, problems } = checkConfigText(JSON.stringify(good, null, 2));
  assert.deepEqual(problems, []);
  assert.equal(config.appSlug, "a-book");
});

test("Configure names each missing or wrong field", () => {
  const { problems } = checkConfigText(JSON.stringify({ title: "", authors: "Ada" }));
  assert.equal(problems.length, 4);
  assert.match(problems.join(" "), /availabooksVersion/);
  assert.match(problems.join(" "), /title/);
  assert.match(problems.join(" "), /authors/);
  assert.match(problems.join(" "), /appSlug/);
});

test("Configure checks the narration voices", () => {
  const withVoices = { ...good, narration: { voices: { heading: "bold_host", body: "calm_reader" }, speed: 1.1 } };
  assert.deepEqual(checkConfigText(JSON.stringify(withVoices)).problems, []);
  const wrong = { ...good, narration: { voices: { heading: 7, narrator: "calm_reader" }, speed: "fast" } };
  const { problems } = checkConfigText(JSON.stringify(wrong));
  assert.equal(problems.length, 3);
  assert.match(problems.join(" "), /narration\.voices\.heading/);
  assert.match(problems.join(" "), /"narrator"/);
  assert.match(problems.join(" "), /narration\.speed/);
});

test("Configure refuses text that isn't a JSON object", () => {
  assert.match(checkConfigText("{ oops").problems[0], /valid JSON/);
  assert.match(checkConfigText("[1, 2]").problems[0], /object/);
});

test("chapters are listed in natural file-name order, only .md files directly in chapters/", () => {
  const files = Object.fromEntries(
    ["chapters/10-end.md", "chapters/2-middle.md", "chapters/01-start.md", "chapters/notes.txt", "chapters/old/x.md", "README.md"].map((p) => [p, {}]),
  );
  assert.deepEqual(chapterPaths(files), ["chapters/01-start.md", "chapters/2-middle.md", "chapters/10-end.md"]);
});

test("Set as heading / body voice changes only that voice, keeping the file's layout", () => {
  const text = ["{", '    "title": "A Book",', '    "narration": { "speed": 1.1 }', "}", ""].join("\n");
  const once = withNarrationVoice(text, "heading", "bold_host");
  assert.equal(
    once,
    ["{", '    "title": "A Book",', '    "narration": {', '        "speed": 1.1,', '        "voices": {', '            "heading": "bold_host"', "        }", "    }", "}", ""].join("\n"),
  );
  const twice = JSON.parse(withNarrationVoice(once, "body", "calm_reader"));
  assert.deepEqual(twice.narration, { speed: 1.1, voices: { heading: "bold_host", body: "calm_reader" } });
  assert.equal(JSON.parse(withNarrationVoice('{"a":1}', "body", "x")).narration.voices.body, "x");
  const crlf = ["{", '  "a": 1', "}", ""].join("\r\n");
  assert.match(withNarrationVoice(crlf, "body", "x"), /\r\n {2}"narration"/);
  assert.throws(() => withNarrationVoice(text, "narrator", "x"), /heading or body/);
  assert.throws(() => withNarrationVoice(text, "body", "bad voice!"), /voice id/);
  assert.throws(() => withNarrationVoice("{ oops", "body", "x"), /valid JSON/);
  // A voice named with its provider.
  assert.equal(JSON.parse(withNarrationVoice(once, "body", "revoicer:ab-12")).narration.voices.body, "revoicer:ab-12");
  assert.throws(() => withNarrationVoice(text, "body", "Bad:x"), /voice id/);
});

test("the narration speed is set or taken out, keeping the voices", () => {
  const text = JSON.stringify({ narration: { voices: { body: "voicewave:1" } } }, null, 2);
  assert.deepEqual(JSON.parse(withNarrationSpeed(text, 1.2)).narration, { voices: { body: "voicewave:1" }, speed: 1.2 });
  assert.deepEqual(JSON.parse(withNarrationSpeed(withNarrationSpeed(text, 1.2), null)).narration, { voices: { body: "voicewave:1" } });
  assert.throws(() => withNarrationSpeed(text, 3), /0.5 to 2/);
});

test("a chapter's title changes in every version, and nothing else does", async () => {
  const { withChapterTitle } = await import("../js/book-config.js");
  const text = `{
  "title": "Book",
  "authors": ["A", "B"],
  "versions": {
    "full": { "chapters": [
      { "id": "welcome", "title": "Welcome", "filename": "1.html" },
      { "id": "figures", "title": "Figures", "filename": "2.html" }
    ] },
    "short": { "chapters": [ { "id": "welcome", "title": "Welcome", "filename": "1.html" } ] }
  }
}
`;
  const out = withChapterTitle(text, "full", "1.html", 'A "new" title');
  assert.equal(out, text.replaceAll('"Welcome"', '"A \\"new\\" title"'));
  assert.equal(JSON.parse(out).versions.short.chapters[0].title, 'A "new" title');
  assert.equal(JSON.parse(out).versions.full.chapters[1].title, "Figures");
  assert.equal(withChapterTitle(text, "full", "9.html", "X"), null);
  assert.throws(() => withChapterTitle(text, "full", "1.html", "  "), /needs a title/);
});

test("withNewChapter lists a new chapter in every version, before appendices, and names its file", async () => {
  const { withNewChapter } = await import("../js/book-config.js");
  const text = `{
    "availabooksVersion": 1,
    "versions": {
        "full": { "chapters": [
            { "id": "intro", "title": "Intro", "filename": "1.html" },
            { "id": "joins", "title": "Joins", "filename": "2.html" },
            { "id": "extra", "title": "Extra", "filename": "A.html", "appendix": true }
        ] },
        "short": { "chapters": [ { "id": "intro", "title": "Intro", "filename": "1.html" } ] }
    }
}
`;
  const paths = ["config.json", "chapters/01-intro.md", "chapters/02-joins.md", "chapters/09-extra.md", "images/a.png"];
  const out = withNewChapter(text, "  Joins, Again! ", paths);
  assert.equal(out.id, "joins-again");
  assert.equal(out.path, "chapters/10-joins-again.md");
  assert.equal(out.markdown, "Coming soon.\n");
  const config = JSON.parse(out.text);
  assert.deepEqual(config.versions.full.chapters.map((c) => c.id), ["intro", "joins", "joins-again", "extra"]);
  assert.deepEqual(config.versions.full.chapters[2], { id: "joins-again", title: "Joins, Again!", filename: "3.html" });
  assert.deepEqual(config.versions.short.chapters[1], { id: "joins-again", title: "Joins, Again!", filename: "2.html" });
  assert.ok(out.text.startsWith('{\n    "availabooksVersion"'), "keeps the file's indent");
  assert.ok(out.text.endsWith("}\n"));
});

test("withNewChapter picks an id no chapter or file already has, and refuses an empty title", async () => {
  const { withNewChapter } = await import("../js/book-config.js");
  const text = JSON.stringify({ availabooksVersion: 1, versions: { default: { chapters: [{ id: "joins", title: "Joins", filename: "1.html" }] } } });
  const out = withNewChapter(text, "Joins", ["chapters/1-joins.md", "chapters/2-x-joins-2.md"]);
  assert.equal(out.id, "joins-3");
  assert.equal(out.path, "chapters/03-joins-3.md");
  const empty = withNewChapter(JSON.stringify({ availabooksVersion: 1 }), "First", []);
  assert.equal(empty.path, "chapters/01-first.md");
  assert.deepEqual(JSON.parse(empty.text).versions, { default: { chapters: [{ id: "first", title: "First", filename: "1.html" }] } });
  assert.throws(() => withNewChapter(text, "   ", []), /needs a title/);
  assert.throws(() => withNewChapter("not json", "X", []), /isn't valid JSON/);
});
