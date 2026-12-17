// Tests js/page-html.js: the page's HTML for the author's AI (current_view with html: true).
//   node --test tests/

import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { MAX_HTML, pageHtml } from "../js/page-html.js";
import { viewBody } from "../js/assistant-channel.js";

function page(body) {
  return new JSDOM(`<!doctype html><html><head><title>t</title></head><body>${body}</body></html>`).window.document;
}

test("the page's HTML has what the author sees, with fields' current values, and no scripts, styles or private values", () => {
  const doc = page(`
    <div class="step-body"><div id="narration-helper-card"><p>VoiceWave: Logged in · 42 voices.</p><button>Check again</button></div></div>
    <script>secret()</script><style>.a{}</style>
    <svg viewBox="0 0 1 1"><path d="M0 0L1 1"/></svg>
    <img src="data:image/png;base64,AAAA">
    <input id="hub" value="old"><input id="token-input" type="password" value="ghp_secret">
    <input id="github-token" value="ghp_other"><textarea id="note">old words</textarea>
    <label><input type="checkbox" id="tick"> Tick</label>
    <select id="voice"><option>Ava</option><option>Ben</option></select>
    <div data-ai-private>hidden secret</div>`);
  doc.getElementById("hub").value = "alice";
  doc.getElementById("note").value = "new words";
  doc.getElementById("tick").checked = true;
  doc.getElementById("voice").selectedIndex = 1;
  const { html, htmlFrom, htmlTotal, htmlNext } = pageHtml(doc);
  assert.match(html, /Logged in · 42 voices/);
  assert.match(html, /<button>Check again<\/button>/);
  assert.match(html, /id="hub" value="alice"/);
  assert.match(html, />new words<\/textarea>/);
  assert.match(html, /id="tick" checked=""/);
  assert.match(html, /<option selected="">Ben<\/option>/);
  assert.match(html, /src="data:…"/);
  for (const gone of ["secret()", ".a{}", "M0 0L1 1", "ghp_secret", "ghp_other", "hidden secret", "AAAA"]) assert.ok(!html.includes(gone), gone);
  assert.equal(htmlFrom, 0);
  assert.equal(htmlTotal, html.length);
  assert.equal(htmlNext, undefined);
  assert.equal(doc.querySelectorAll("script").length, 1); // the page itself is left as it was
});

test("a long page comes in parts that join up", () => {
  const doc = page(`<ul>${"<li>A clip's words, said aloud.</li>".repeat(3000)}</ul>`);
  const first = pageHtml(doc);
  assert.equal(first.html.length, MAX_HTML);
  assert.equal(first.htmlNext, MAX_HTML);
  let joined = first.html;
  for (let next = first.htmlNext; next !== undefined; ) {
    const part = pageHtml(doc, { from: next });
    assert.equal(part.htmlFrom, next);
    joined += part.html;
    next = part.htmlNext;
  }
  assert.equal(joined.length, first.htmlTotal);
  assert.ok(joined.startsWith("<body>") && joined.endsWith("</body>"));
});

test("a part too big for a channel message, with its controls, is cut short and says where to go on", () => {
  const html = "<p>“quoted”</p>".repeat(3000).slice(0, MAX_HTML);
  const controls = [...Array(200)].map((_, i) => ({ id: `c${i}`, kind: "button", label: "Make clip".repeat(10) }));
  const body = viewBody("v-1", { screen: "book", controls, html, htmlFrom: 1000, htmlTotal: 90_000, htmlNext: 1000 + MAX_HTML });
  assert.ok(JSON.stringify(body).length <= 48_000);
  assert.ok(body.html.length > 0);
  assert.equal(body.htmlNext, 1000 + body.html.length);
});

test("hidden parts are left out, and a selector picks just the parts asked for", () => {
  const doc = page(`
    <div data-panel="preview" hidden><p>Another tab</p></div>
    <dialog id="closed"><p>A closed dialog</p></dialog><dialog open><p>An open dialog</p></dialog>
    <div data-panel="narration"><details data-step="audio" open><div class="step-body">
      <div id="narration-helper-card"><p data-part="providers">VoiceWave: Logged in · 42 voices.</p></div>
      <ul>${"<li>A clip</li>".repeat(5000)}</ul>
    </div></details></div>`);
  const whole = pageHtml(doc);
  assert.ok(!whole.html.includes("Another tab") && !whole.html.includes("A closed dialog"));
  assert.match(whole.html, /An open dialog/);
  const card = pageHtml(doc, { selector: "#narration-helper-card" });
  assert.equal(card.html, '<div id="narration-helper-card"><p data-part="providers">VoiceWave: Logged in · 42 voices.</p></div>');
  assert.equal(card.htmlNext, undefined);
  // Each part picked comes on its own line, hidden or not: asking for it by name is asking to see it.
  assert.equal(pageHtml(doc, { selector: "p" }).html.split("\n").length, 4);
  assert.match(pageHtml(doc, { selector: "#nothing" }).htmlError, /Nothing on the page matches/);
  assert.match(pageHtml(doc, { selector: "[[bad" }).htmlError, /isn't a CSS selector/);
});
