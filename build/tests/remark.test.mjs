// The remark converter (build/remark/) on syntax no book uses yet: what AI
// assistants commonly write (docs/remark-plan.md, "AI-style markdown"). The
// books' own syntax is held to pandoc's output by build.test.mjs
// (BUILD_CONVERTER=remark) and scripts/compare-converters.mjs.

import test from "node:test";
import assert from "node:assert/strict";
import { markdownToHtml } from "../remark/index.js";

const html = (markdown, chapterNumber = 2) => markdownToHtml(markdown, { chapterNumber });

test("GitHub alerts become the matching box, a quote inside a div", () => {
  const out = html("> [!WARNING]\n> Back up first.\n");
  assert.match(out, /<div class="caution">\s*<blockquote>\s*<p>Back up first\.<\/p>\s*<\/blockquote>\s*<\/div>/);
  assert.match(html("> [!TIP]\n> Try it.\n"), /<div class="tip">/);
  assert.match(html("> [!NOTE]\n> Read this.\n"), /<div class="note">/);
});

test("math in all four forms becomes MathML; dollars that are money stay text", () => {
  assert.match(html("Area is $\\pi r^2$ here.\n"), /<math display="inline"[^>]*>.*<annotation encoding="application\/x-tex">\\pi r\^2<\/annotation>/s);
  assert.match(html("Area is \\(\\pi r^2\\) here.\n"), /<math display="inline"/);
  assert.match(html("$$\nE = mc^2\n$$\n"), /<p><math display="block"/);
  assert.match(html("\\[ E = mc^2 \\]\n"), /<math display="block"|<math display="inline"/);
  assert.doesNotMatch(html("It costs $5 and $10.\n"), /<math/);
  assert.doesNotMatch(html("Prices: $ 5 or $20.\n"), /<math/);
});

test("\\[ … \\] that isn't TeX stays a bracketed aside", () => {
  assert.match(html("Bob \\[also\\] came.\n"), /<p>Bob \[also\] came\.<\/p>/);
});

test("strikethrough, task lists, bare links", () => {
  assert.match(html("~~gone~~\n"), /<del>gone<\/del>/);
  const tasks = html("- [ ] todo\n- [x] done\n");
  assert.match(tasks, /<ul class="task-list">/);
  assert.match(tasks, /<label><input type="checkbox"\s*\/?>todo<\/label>/);
  assert.match(tasks, /<input type="checkbox" checked/);
  assert.match(html("See https://example.org/x for more.\n"), /<a href="https:\/\/example\.org\/x">https:\/\/example\.org\/x<\/a>/);
});

test("definition lists", () => {
  assert.match(html("Term\n: The meaning.\n"), /<dl>\s*<dt>Term<\/dt>\s*<dd>\s*The meaning\.\s*<\/dd>\s*<\/dl>/);
});

test("mermaid is shown as code; details keep their markdown", () => {
  assert.match(html("```mermaid\ngraph TD; A-->B\n```\n"), /<pre class="mermaid"><code>graph TD; A--(&gt;|>)B<\/code><\/pre>/);
  const details = html("<details>\n<summary>More</summary>\n\nSome **bold** text.\n\n</details>\n");
  assert.match(details, /<details>/);
  assert.match(details, /<strong>bold<\/strong>/);
});

test("sections are numbered from the chapter number; headings in quotes aren't", () => {
  const out = html("## One\n\n### One a\n\n> ### Quoted\n\n## Two\n", 7);
  assert.match(out, /<h2 data-number="7\.1" id="one"><span class="header-section-number">7\.1<\/span> One<\/h2>/);
  assert.match(out, /<h3 data-number="7\.1\.1" id="one-a">/);
  assert.match(out, /<h3 id="quoted">Quoted<\/h3>/);
  assert.match(out, /<h2 data-number="7\.2" id="two">/);
});

test("lettered lists, and a list straight after a paragraph stays paragraph text", () => {
  assert.match(html("a. one\nb. two\n"), /<ol type="a">/);
  assert.match(html("A.  One\nB.  Two\n"), /<ol type="A">/);
  assert.match(html("Steps:\n1. first\n2. second\n"), /<p>Steps: 1\. first 2\. second<\/p>/);
});
