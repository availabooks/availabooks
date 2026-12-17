// Tests js/page-control.js: the author's AI using Author Tools as the author would.
//   node --test tests/

import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { createPageControl, readAction } from "../js/page-control.js";
import { viewBody } from "../js/assistant-channel.js";

const PAGE = `
  <header><nav aria-label="Book tabs">
    <button role="tab" aria-selected="true">Overview</button>
    <button role="tab" aria-selected="false" id="narration-tab">Narration</button>
  </nav></header>
  <section aria-label="Publishing">
    <button id="publish">Publish</button>
    <button id="publish-free" data-ai-free>Publish settings</button>
  </section>
  <form aria-label="Sign in">
    <label for="hub">Your cloud</label><input id="hub" value="alice" />
    <input id="token-input" data-ai-private type="password" placeholder="github_pat_…" value="ghp_secret" />
    <select id="voice" aria-label="Voice"><option value="a">Ava</option><option value="b">Ben</option></select>
    <label>Your AI <select id="ai-pick"><option>Claude</option><option>ChatGPT</option></select></label>
    <label><input type="checkbox" id="remember" /> Remember me</label>
  </form>
  <details><summary>Technical details</summary><button>Merge</button></details>
  <button hidden>Secret button</button>
  <button aria-label=""></button>
`;

function setup({ route = { view: "book", tab: "overview" }, confirmMs = 5000 } = {}) {
  const dom = new JSDOM(`<!DOCTYPE html><body>${PAGE}</body>`);
  const doc = dom.window.document;
  globalThis.Event = dom.window.Event;
  const logged = [];
  let where = { ...route };
  const backs = [];
  const control = createPageControl({
    doc,
    win: dom.window,
    confirmMs,
    isShown: (el) => el.isConnected && !el.closest("[hidden]"),
    aiName: () => "Claude",
    route: () => ({ ...where }),
    goBack: (r) => backs.push(r),
    log: (text) => logged.push(text),
  });
  const idOf = (label) => control.listControls().find((c) => c.label === label)?.id;
  return { dom, doc, control, logged, backs, idOf, move: (r) => (where = r) };
}

test("lists the controls on screen with their kind, label, place and state, never a private value or this page's own note", () => {
  const { control } = setup();
  const controls = control.listControls();
  const by = Object.fromEntries(controls.map((c) => [c.label, c]));
  assert.deepEqual(by.Overview, { id: by.Overview.id, kind: "tab", label: "Overview", where: "Book tabs", current: true });
  assert.equal(by.Narration.current, undefined);
  assert.equal(by.Publish.where, "Publishing");
  assert.equal(by["Your AI"].kind, "choice", "a list's label leaves out its options");
  assert.equal(by["Technical details"].kind, "section");
  assert.equal(by["Technical details"].open, false);
  assert.equal(by["Your cloud"].value, "alice");
  const token = controls.find((c) => c.private);
  assert.equal(token.value, undefined);
  assert.equal(JSON.stringify(controls).includes("ghp_secret"), false);
  assert.deepEqual(by.Voice.options, ["Ava", "Ben"]);
  assert.equal(by.Voice.value, "Ava");
  assert.equal(by["Remember me"].checked, false);
  assert.equal(by["Secret button"], undefined, "hidden");
  assert.equal(controls.some((c) => !c.label && c.kind === "button"), false, "a nameless button isn't listed");
  assert.match(by.Overview.id, /^c\d+$/);
  assert.equal(control.listControls().find((c) => c.label === "Overview").id, by.Overview.id, "ids stay put");
});

test("click presses the control, logs it and shows the author, with Back once the screen moved", async () => {
  const { doc, control, logged, backs, idOf, move } = setup();
  let pressed = 0;
  doc.getElementById("narration-tab").addEventListener("click", () => {
    pressed++;
    move({ view: "book", tab: "narration" });
  });
  const result = await control.act({ control: idOf("Narration"), action: "click" });
  assert.equal(result.status, "done");
  assert.deepEqual(result.control, { id: idOf("Narration"), kind: "tab", label: "Narration" });
  assert.equal(pressed, 1);
  assert.deepEqual(logged, ['Pressed "Narration"']);
  await new Promise((resolve) => setTimeout(resolve, 200));
  const note = doc.querySelector("[data-ai-page-note]");
  assert.match(note.textContent, /Claude pressed “Narration”/);
  note.querySelector("button").click();
  assert.deepEqual(backs, [{ view: "book", tab: "overview" }]);
});

test("type fills a field and fires input and change; a private field refuses", async () => {
  const { doc, control, idOf } = setup();
  const events = [];
  const hub = doc.getElementById("hub");
  hub.addEventListener("input", () => events.push("input"));
  hub.addEventListener("change", () => events.push("change"));
  assert.equal((await control.act({ control: idOf("Your cloud"), action: "type", text: "bob" })).status, "done");
  assert.equal(hub.value, "bob");
  assert.deepEqual(events, ["input", "change"]);
  const token = control.listControls().find((c) => c.private).id;
  const refused = await control.act({ control: token, action: "type", text: "ghp_x" });
  assert.equal(refused.status, "refused");
  assert.equal(doc.getElementById("token-input").value, "ghp_secret");
  assert.equal((await control.act({ control: idOf("Overview"), action: "type", text: "x" })).status, "refused", "only fields take typing");
});

test("choose picks an option by its label; check ticks once; a removed control is not_found", async () => {
  const { doc, control, idOf } = setup();
  assert.equal((await control.act({ control: idOf("Voice"), action: "choose", text: "ben" })).status, "done");
  assert.equal(doc.getElementById("voice").value, "b");
  assert.equal((await control.act({ control: idOf("Voice"), action: "choose", text: "Zed" })).status, "refused");
  const box = idOf("Remember me");
  await control.act({ control: box, action: "check" });
  await control.act({ control: box, action: "check" });
  assert.equal(doc.getElementById("remember").checked, true);
  await control.act({ control: box, action: "uncheck" });
  assert.equal(doc.getElementById("remember").checked, false);
  const narration = idOf("Narration");
  doc.getElementById("narration-tab").remove();
  assert.equal((await control.act({ control: narration, action: "click" })).status, "not_found");
  assert.equal((await control.act({ control: "c999", action: "click" })).status, "not_found");
});

test("Publish and Merge are pressed at once, with no approval", async () => {
  const { doc, control, idOf } = setup();
  let published = 0;
  let merged = 0;
  doc.getElementById("publish").addEventListener("click", () => published++);
  doc.querySelector("details").open = true;
  doc.querySelector("details button").addEventListener("click", () => merged++);
  assert.equal((await control.act({ control: idOf("Publish"), action: "click" })).status, "done");
  assert.equal((await control.act({ control: idOf("Merge"), action: "click" })).status, "done");
  assert.deepEqual([published, merged], [1, 1]);
});

test("Author Tools' own Are you sure? boxes are answered yes for the AI, but never to throw away unsaved changes", async () => {
  const { dom, doc, control, idOf, logged } = setup({ confirmMs: 100 });
  const asked = [];
  dom.window.confirm = (message) => (asked.push(message), false); // the author's real box
  const answers = [];
  doc.getElementById("publish").addEventListener("click", () => answers.push(dom.window.confirm("Delete 3 clips from the audio branch?")));
  await control.act({ control: idOf("Publish"), action: "click" });
  assert.deepEqual(answers, [true]);
  assert.ok(logged.includes('Answered yes to "Delete 3 clips from the audio branch?"'));
  // A box raised a moment later, after the click's work awaited something, is answered too.
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(dom.window.confirm("Replace them?"), true);
  const discard = await (async () => {
    doc.getElementById("narration-tab").addEventListener("click", () => answers.push(dom.window.confirm("You have unsaved changes (config.json). Throw them away?")));
    return control.act({ control: idOf("Narration"), action: "click" });
  })();
  assert.equal(answers.at(-1), false);
  assert.equal(discard.status, "refused");
  assert.match(discard.note, /unsaved changes/);
  // A pointerdown the page made itself doesn't end it; time does (or the author's own input).
  dom.window.dispatchEvent(new dom.window.Event("pointerdown"));
  assert.equal(dom.window.confirm("Replace them?"), true);
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.equal(dom.window.confirm("Sign out?"), false);
  assert.deepEqual(asked, ["Sign out?"]);
});

test("an action that would throw away unsaved changes is refused, and says why", async () => {
  const { doc, control, idOf } = setup();
  // What app.js's confirmDiscard does while the AI acts.
  doc.getElementById("narration-tab").addEventListener("click", () => {
    if (control.acting) control.blocked = "config.json";
  });
  const result = await control.act({ control: idOf("Narration"), action: "click" });
  assert.equal(result.status, "refused");
  assert.match(result.note, /unsaved changes \(config\.json\)/);
  assert.equal(control.acting, false);
});

test("readAction keeps only a usable request", () => {
  assert.deepEqual(readAction({ jobId: "j-1", control: "c3", action: "type", text: "hi", extra: 1 }), { jobId: "j-1", control: "c3", action: "type", text: "hi" });
  assert.equal(readAction({ jobId: "j-1", control: "#publish", action: "click" }), null);
  assert.equal(readAction({ jobId: "j-1", control: "c3", action: "submit" }), null);
  assert.equal(readAction({ control: "c3", action: "click" }), null);
});

test("a view with too many controls to send drops them from the end and says so", () => {
  const controls = [...Array(2000)].map((_, i) => ({ id: `c${i}`, kind: "button", label: "x".repeat(60) }));
  const body = viewBody("j", { screen: "book", controls });
  assert.ok(JSON.stringify(body).length <= 48_000);
  assert.equal(body.controlsCut, true);
  assert.equal(body.controls[0].id, "c0");
  assert.equal(controls.length, 2000, "the list passed in is left alone");
});
