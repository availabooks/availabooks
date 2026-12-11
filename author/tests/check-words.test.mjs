import { test } from "node:test";
import assert from "node:assert/strict";
import { fixRequest, plainReport, problemsHeading } from "../js/check-words.js";

const config = { versions: { default: { chapters: [{ id: "joins", title: "Joins" }, { id: "grouping", title: "Grouping" }] } } };
const paths = ["config.json", "chapters/03-joins.md", "chapters/04-grouping.md", "images/a.png"];

const report = {
  problems: [
    { severity: "warning", rule: "image-path", file: "chapters/04-grouping.md", line: 9, message: "Write image paths as images/<file> (no leading / or ./): ./images/a.png" },
    {
      severity: "error",
      rule: "book-link",
      file: "chapters/03-joins.md",
      line: 12,
      message: ".book-link to 'indexes' doesn't match any chapter id in config.json, so it stays a broken link.",
    },
    { severity: "error", rule: "image-missing", file: "chapters/04-grouping.md", line: 20, message: "Image not found: images/sales-by-month.png" },
    { severity: "warning", rule: "config", file: "config.json", message: 'config.json has no "title".' },
  ],
};

test("plainReport names the chapter, says what's wrong, and lists errors first", () => {
  const items = plainReport(report, config, paths);
  assert.deepEqual(
    items.map((i) => i.severity),
    ["error", "error", "warning", "warning"],
  );
  assert.equal(items[0].title, "A link goes nowhere");
  assert.equal(items[0].text, 'In Joins, a link points to the chapter "indexes", which isn\'t in the book.');
  assert.equal(items[0].chapter, "Joins");
  assert.equal(items[1].text, 'In Grouping, the picture "images/sales-by-month.png" hasn\'t been added to the book.');
  assert.equal(items[2].text, "In Grouping, a picture's path should start with images/ (it says ./images/a.png).");
  assert.equal(items[3].text, 'In the book\'s settings (config.json): config.json has no "title".');
  assert.equal(items[3].chapter, null);
});

test("an unknown rule still gets a title and the check's own words", () => {
  const [item] = plainReport({ problems: [{ severity: "error", rule: "new-rule", file: "x.md", message: "Odd." }] }, null, []);
  assert.equal(item.title, "Something needs a fix");
  assert.equal(item.text, "In x.md: Odd.");
});

test("problemsHeading says whether the problems stop publishing", () => {
  const items = plainReport(report, config, paths);
  assert.deepEqual(problemsHeading([]), { title: "Nothing to fix", text: "The check read every chapter and found no problems." });
  assert.equal(problemsHeading(items.slice(2)).text, "These won't stop you publishing, but readers would notice them.");
  assert.equal(problemsHeading(items.slice(0, 2)).text, "Fix these before you publish: readers would see them broken.");
  assert.equal(problemsHeading(items).title, "4 things to look at");
  assert.match(problemsHeading(items).text, /^Fix the first 2 before you publish/);
  assert.equal(problemsHeading(items.slice(1, 3)).title, "2 things to look at");
  assert.match(problemsHeading(items.slice(1, 3)).text, /^Fix the first one before you publish: readers would see it broken/);
});

test("fixRequest names the book, branch, place and the check's words", () => {
  const items = plainReport(report, config, paths);
  const one = fixRequest([items[0]], { repo: "me/sql", branch: "draft-3" });
  assert.match(one, /^The AvailaBooks check found this problem in my book me\/sql, on the branch draft-3:/);
  assert.match(one, /chapters\/03-joins\.md, line 12; the check says: \.book-link to 'indexes'/);
  assert.match(one, /Please fix it on draft-3, following AGENTS\.md, and save\.$/);
  assert.match(fixRequest(items, { repo: "me/sql", branch: "b" }), /these problems[\s\S]*Please fix them on b/);
});
