// Tests js/book-details.js: the Book details form over config.json, and AGENTS.md's "Always remember".
//   node --test tests/

import test from "node:test";
import assert from "node:assert/strict";
import {
  applyDetails,
  chapterLabels,
  configTextLike,
  describeChange,
  detailsProblems,
  readDetails,
  rememberText,
  withRemember,
} from "../js/book-details.js";

const config = () => ({
  availabooksVersion: 1,
  title: "SQL",
  authors: ["Ada"],
  appSlug: "sql",
  cloudflareAccountId: "abc",
  versions: {
    default: {
      chapters: [
        { id: "start", title: "Getting started", filename: "1.html" },
        { id: "rows", title: "Choosing rows", filename: "2.html" },
        { id: "glossary", title: "Glossary", filename: "appendix-a.html", appendix: true },
      ],
    },
  },
});

test("the form reads config.json, with the build's defaults", () => {
  const form = readDetails(config());
  assert.equal(form.title, "SQL");
  assert.deepEqual(form.authors, ["Ada"]);
  assert.equal(form.chapterLabel, "Chapter");
  assert.equal(form.system, "dev");
  assert.equal(form.edition, "default");
  assert.deepEqual(form.features, { notes: true, feedback: true, profile: true, check: false, listen: false });
  assert.deepEqual(form.chapters[2], { id: "glossary", title: "Glossary", appendix: true });
});

test("a save changes only what the author changed, keeping an AI's edits made meanwhile", () => {
  const base = readDetails(config());
  const form = structuredClone(base);
  form.title = "SQL for Everyone";
  form.chapters[1].title = "Picking rows";
  // Meanwhile the AI added a chapter and changed the description.
  const latest = config();
  latest.description = "From the AI.";
  latest.versions.default.chapters.splice(2, 0, { id: "joins", title: "Joins", filename: "3.html" });
  const out = applyDetails(latest, base, form);
  assert.equal(out.title, "SQL for Everyone");
  assert.equal(out.description, "From the AI.");
  assert.deepEqual(
    out.versions.default.chapters.map((c) => `${c.id}:${c.title}`),
    ["start:Getting started", "rows:Picking rows", "joins:Joins", "glossary:Glossary"],
  );
  assert.equal(out.cloudflareAccountId, "abc");
  assert.equal(latest.title, "SQL", "latest isn't changed");
});

test("reordering moves the form's chapters and leaves a new one where it was", () => {
  const base = readDetails(config());
  const form = structuredClone(base);
  form.chapters = [form.chapters[1], form.chapters[0], form.chapters[2]];
  const latest = config();
  latest.versions.default.chapters.splice(1, 0, { id: "new", title: "New", filename: "9.html" });
  const out = applyDetails(latest, base, form);
  assert.deepEqual(out.versions.default.chapters.map((c) => c.id), ["rows", "new", "start", "glossary"]);
  assert.equal(out.versions.default.chapters[0].filename, "2.html", "filenames stay with their chapters");
});

test("features and optional fields: a default isn't written, an empty field is removed", () => {
  const base = readDetails({ ...config(), subject: "Data" });
  const form = structuredClone(base);
  form.features.notes = false;
  form.features.listen = true;
  form.subject = " ";
  form.chapterLabel = "Lesson";
  let out = applyDetails({ ...config(), subject: "Data" }, base, form);
  assert.equal(out.annotationsEnabled, false);
  assert.equal(out.audioEnabled, true);
  assert.equal("subject" in out, false);
  assert.equal(out.chapterLabel, "Lesson");
  // Turning one back on to its default, when the key is absent, writes nothing.
  const again = structuredClone(form);
  again.features.profile = false;
  const back = structuredClone(again);
  back.features.profile = true;
  out = applyDetails(config(), again, back);
  assert.equal("learnerProfileEnabled" in out, false);
});

test("the form's problems, chapter labels and what changed", () => {
  const form = readDetails(config());
  assert.deepEqual(detailsProblems(form), {});
  const bad = { ...structuredClone(form), title: " ", authors: [], appSlug: "My Book" };
  assert.deepEqual(Object.keys(detailsProblems(bad)).sort(), ["appSlug", "authors", "title"]);
  assert.deepEqual(chapterLabels(form.chapters, "Lesson"), ["Lesson 1", "Lesson 2", "Appendix A"]);
  const after = structuredClone(form);
  after.title = "New";
  after.features.check = true;
  assert.equal(describeChange(form, after), 'the title and "Check their understanding"');
  assert.equal(describeChange(form, form), "");
});

test("config.json keeps its indentation and line endings", () => {
  assert.equal(configTextLike('{\n    "a": 1\n}\n', { a: 2 }), '{\n    "a": 2\n}\n');
  assert.equal(configTextLike('{\r\n  "a": 1\r\n}', { a: 2 }), '{\r\n  "a": 2\r\n}');
});

test("Always remember: read, added, replaced and removed, leaving the rest of AGENTS.md alone", () => {
  const agents = "# AI instructions\n\n<!-- availabooks:start -->\nkept\n<!-- availabooks:end -->\n\n## Conventions\n\nUse British spelling.\n";
  assert.equal(rememberText(agents), "");
  const added = withRemember(agents, "Write for adult learners.");
  assert.match(added, /## Conventions\n\nUse British spelling\.\n\n## Always remember\n\n<!--.*-->\n\nWrite for adult learners\.\n$/s);
  assert.equal(rememberText(added), "Write for adult learners.");

  const moved = added.replace("## Conventions\n\nUse British spelling.\n\n", "") + "\n## Conventions\n\nUse British spelling.\n";
  const replaced = withRemember(moved, "Call them learners.\n\n- Never grade.");
  assert.equal(rememberText(replaced), "Call them learners.\n\n- Never grade.");
  assert.match(replaced, /Never grade\.\n\n## Conventions\n\nUse British spelling\.\n$/);

  const removed = withRemember(replaced, "");
  assert.doesNotMatch(removed, /Always remember/);
  assert.match(removed, /<!-- availabooks:end -->\n\n## Conventions/);

  assert.equal(withRemember(agents, ""), agents, "nothing to add, nothing changed");
  assert.match(withRemember(null, "Be kind.", "SQL"), /^# AI instructions for SQL\n\n## Always remember\n/);
  assert.match(withRemember("# A\r\n\r\nx\r\n", "y"), /\r\n## Always remember\r\n/);
});

test("author bios: read, saved author by author, and dropped when emptied", () => {
  const withBios = () => ({
    ...config(),
    authors: ["Ada", "Ben"],
    authorBios: { Ada: { photo: "ada.jpg", bio: "Teaches SQL." }, Ben: { bio: "Writes." }, junk: "x" },
  });
  const base = readDetails(withBios());
  assert.deepEqual(base.authorBios, { Ada: { photo: "ada.jpg", bio: "Teaches SQL." }, Ben: { photo: "", bio: "Writes." } });

  // The author edits Ada's bio; meanwhile the AI changed Ben's.
  const form = structuredClone(base);
  form.authorBios.Ada.bio = "  Teaches SQL and Excel.  ";
  const latest = withBios();
  latest.authorBios.Ben.bio = "From the AI.";
  let out = applyDetails(latest, base, form);
  assert.deepEqual(out.authorBios.Ada, { photo: "ada.jpg", bio: "Teaches SQL and Excel." });
  assert.deepEqual(out.authorBios.Ben, { bio: "From the AI." });
  assert.match(describeChange(base, form), /About the authors/);

  // Emptying an entry removes it; removing the last removes the key.
  const cleared = structuredClone(base);
  cleared.authorBios.Ada = { photo: "", bio: " " };
  delete cleared.authorBios.Ben;
  out = applyDetails({ ...withBios(), authorBios: { Ada: { bio: "a" }, Ben: { bio: "b" } } }, base, cleared);
  assert.equal(out.authorBios, undefined);

  // A book without bios gets them only when one is written.
  const plain = readDetails(config());
  assert.deepEqual(plain.authorBios, {});
  assert.equal(applyDetails(config(), plain, structuredClone(plain)).authorBios, undefined);
  const added = structuredClone(plain);
  added.authorBios.Ada = { photo: "", bio: "Hello." };
  assert.deepEqual(applyDetails(config(), plain, added).authorBios, { Ada: { bio: "Hello." } });
});
