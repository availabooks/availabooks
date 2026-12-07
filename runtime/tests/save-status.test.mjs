// save-status.js: the "Saving…" indicator and waiting for the reader's
// changes before following a link, over a fake synced storage and reader store.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { loadSystemFiles } from "./harness.mjs";

const SAVE_STATUS = readFileSync(new URL("../../system-files/dev/save-status.js", import.meta.url), "utf8");
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Just enough element for save-status.js: children, listeners, a <dialog>. */
class Node {
  constructor(tag) {
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.parentNode = null;
    this.listeners = {};
    this.attributes = {};
    this.hidden = false;
    this.disabled = false;
    this.className = "";
    this.text = "";
    this.open = false;
    this.focused = false;
  }
  get textContent() {
    return this.text + this.children.map((c) => c.textContent).join("");
  }
  set textContent(value) {
    this.text = String(value);
    this.children = [];
  }
  append(...nodes) {
    for (const node of nodes) this.appendChild(node);
  }
  appendChild(node) {
    node.parentNode = this;
    this.children.push(node);
    return node;
  }
  insertBefore(node, before) {
    node.parentNode = this;
    this.children.splice(this.children.indexOf(before), 0, node);
    return node;
  }
  replaceChildren(...nodes) {
    this.children = [];
    this.text = "";
    this.append(...nodes);
  }
  remove() {
    if (this.parentNode) this.parentNode.children = this.parentNode.children.filter((c) => c !== this);
    this.parentNode = null;
  }
  setAttribute(name, value) {
    this.attributes[name] = String(value);
  }
  removeAttribute(name) {
    delete this.attributes[name];
  }
  hasAttribute(name) {
    return name in this.attributes;
  }
  getAttribute(name) {
    return name in this.attributes ? this.attributes[name] : null;
  }
  addEventListener(type, fn) {
    (this.listeners[type] ??= []).push(fn);
  }
  click() {
    for (const fn of this.listeners.click ?? []) fn({});
  }
  focus() {
    this.focused = true;
  }
  showModal() {
    this.open = true;
  }
  close() {
    this.open = false;
  }
  closest(selector) {
    for (let node = this; node; node = node.parentNode) {
      if (selector === "a[href]" && node.tagName === "A" && node.hasAttribute("href")) return node;
    }
    return null;
  }
  find(className) {
    for (const child of this.children) {
      if (child.className.split(" ").includes(className)) return child;
      const nested = child.find(className);
      if (nested) return nested;
    }
    return null;
  }
}

/** A controllable synced storage: `pending` changes, whenSaved() waits for `finish(ok)`. */
function fakeSynced() {
  const listeners = [];
  const fake = {
    count: 0,
    saves: 0,
    finishers: [],
    pending: () => fake.count,
    whenSaved() {
      fake.saves += 1;
      return new Promise((resolve) => fake.finishers.push(resolve));
    },
    onPending: (fn) => listeners.push(fn),
    change(count, failed = false) {
      fake.count = count;
      listeners.forEach((fn) => fn({ pending: count, failed }));
    },
    finish(ok = true) {
      if (ok) fake.change(0);
      fake.finishers.splice(0).forEach((resolve) => resolve(ok));
    },
  };
  return fake;
}

function fakeReaderStore(user) {
  const auth = [];
  return {
    user,
    provider: user ? "teather" : null,
    writes: 0,
    whenWritten: async () => {},
    onWrites() {},
    onAuthChange: (fn) => auth.push(fn),
  };
}

/** save-status.js on a page with a header, signed in as Ada unless `user` is null. */
function load({ user = { id: "teather:ada" }, globals = {} } = {}) {
  const header = new Node("header");
  const login = header.appendChild(new Node("button"));
  login.className = "login-button";
  const body = new Node("body");
  const docListeners = {};
  const location = { href: "https://availabooks.org/sql/3.html", went: [] };
  const synced = fakeSynced();
  const page = loadSystemFiles([], {
    globals: {
      URL,
      queueMicrotask,
      location,
      document: {
        body,
        createElement: (tag) => new Node(tag),
        querySelector: (selector) => (selector === ".login-button" ? login : null),
        addEventListener: (type, fn) => ((docListeners[type] ??= []).push(fn)),
      },
      ...globals,
    },
  });
  // record navigations instead of leaving
  Object.defineProperty(location, "href", {
    get: () => "https://availabooks.org/sql/3.html",
    set: (url) => location.went.push(url),
  });
  page.window.syncedStorage = synced;
  page.window.readerStore = fakeReaderStore(user);
  page.run(SAVE_STATUS);

  /** Clicks a link with this href; returns the click event. */
  function clickLink(href, attributes = {}) {
    const link = new Node("a");
    link.setAttribute("href", href);
    Object.assign(link, attributes);
    for (const name of attributes.attrs ?? []) link.setAttribute(name, "");
    const target = link.appendChild(new Node("span"));
    const event = {
      target,
      button: 0,
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
    };
    for (const fn of docListeners.click ?? []) fn(event);
    return event;
  }

  return {
    ...page,
    synced,
    location,
    clickLink,
    indicator: () => header.find("save-status"),
    dialog: () => body.find("save-dialog"),
  };
}

describe("save-status: following a link", () => {
  it("lets the link go when nothing is waiting", () => {
    const page = load();
    const event = page.clickLink("4.html");
    assert.equal(event.defaultPrevented, false);
  });

  it("does nothing for a signed-out reader", () => {
    const page = load({ user: null });
    page.synced.change(2);
    assert.equal(page.clickLink("4.html").defaultPrevented, false);
    assert.equal(page.leavePage(), false);
    assert.equal(page.indicator().hidden, true);
  });

  it("waits for a quick save, then follows the link with no dialog", async () => {
    const page = load();
    page.synced.change(1);
    const event = page.clickLink("4.html");
    assert.equal(event.defaultPrevented, true);
    assert.equal(page.synced.saves, 1, "sends it at once");
    page.synced.finish();
    await pause(10);
    assert.deepEqual(page.location.went, ["https://availabooks.org/sql/4.html"]);
    assert.equal(page.dialog(), null);
  });

  it("shows a spinner for a slow save and moves on by itself when it lands", async () => {
    const page = load();
    page.synced.change(1);
    page.clickLink("4.html");
    await pause(350);
    const dialog = page.dialog();
    assert.ok(dialog, "dialog shown");
    assert.equal(dialog.open, true);
    assert.match(dialog.textContent, /on their way to your Google Drive/);
    assert.equal(dialog.find("save-spinner").hidden, false);
    assert.equal(page.location.went.length, 0);

    page.synced.finish();
    await pause(10);
    assert.deepEqual(page.location.went, ["https://availabooks.org/sql/4.html"]);
    assert.equal(page.dialog(), null, "dialog gone");
  });

  it("leaves at once on Leave anyway", async () => {
    const page = load();
    page.synced.change(1);
    page.clickLink("4.html");
    await pause(350);
    page.dialog().find("save-dialog-leave").click();
    assert.deepEqual(page.location.went, ["https://availabooks.org/sql/4.html"]);
    assert.equal(page.leavePage(), false, "no second prompt from the browser");

    page.synced.finish();
    await pause(10);
    assert.equal(page.location.went.length, 1, "doesn't go twice");
  });

  it("says so when the account can't be reached, and Stay keeps the page", async () => {
    const page = load();
    page.synced.change(1);
    page.clickLink("4.html");
    await pause(350);
    page.synced.finish(false);
    await pause(10);
    const dialog = page.dialog();
    assert.match(dialog.textContent, /Couldn't reach your Google Drive/);
    assert.match(dialog.textContent, /kept in this browser/);
    assert.equal(dialog.find("save-spinner").hidden, true);
    const stay = dialog.find("save-dialog-stay");
    assert.equal(stay.hidden, false);
    stay.click();
    assert.equal(page.dialog(), null);
    assert.equal(page.location.went.length, 0);
  });

  it("leaves new tabs, downloads, other schemes and jumps within the page alone", () => {
    const page = load();
    page.synced.change(1);
    assert.equal(page.clickLink("4.html", { target: "_blank" }).defaultPrevented, false);
    assert.equal(page.clickLink("notes.json", { attrs: ["download"] }).defaultPrevented, false);
    assert.equal(page.clickLink("mailto:ada@example.com").defaultPrevented, false);
    assert.equal(page.clickLink("#section-2").defaultPrevented, false);
    assert.equal(page.synced.saves, 0);
  });

  it("saves an exercise's unsaved edits first, so they're waited for too", async () => {
    let unsaved = true;
    const page = load({
      globals: {
        assessmentHasUnsavedWork: () => unsaved,
        saveDraftBeforeLeaving() {
          unsaved = false;
          page.synced.change(1);
        },
      },
    });
    const event = page.clickLink("4.html");
    assert.equal(event.defaultPrevented, true);
    page.synced.finish();
    await pause(10);
    assert.equal(page.location.went.length, 1);
  });

  it("Next/Previous wait the same way through navigate()", async () => {
    const page = load();
    page.synced.change(1);
    const going = page.window.saveStatus.navigate("https://availabooks.org/sql/2.html");
    page.synced.finish();
    await going;
    assert.deepEqual(page.location.went, ["https://availabooks.org/sql/2.html"]);
  });
});

describe("save-status: closing the tab", () => {
  it("asks the browser to prompt only while something is waiting", () => {
    const page = load();
    assert.equal(page.leavePage(), false);
    page.synced.change(2);
    assert.equal(page.leavePage(), true);
    page.synced.change(0);
    assert.equal(page.leavePage(), false);
  });
});

describe("save-status: the indicator", () => {
  it("shows Saving…, then Saved", async () => {
    const page = load();
    const indicator = page.indicator();
    assert.equal(indicator.hidden, true);

    page.synced.change(1);
    assert.equal(indicator.hidden, false);
    assert.match(indicator.textContent, /Saving/);
    assert.ok(indicator.find("save-spinner"));
    assert.match(indicator.title, /your Google Drive/);

    page.synced.change(0);
    assert.match(indicator.textContent, /Saved/);
    assert.equal(indicator.hidden, false);
  });

  it("shows Not saved yet when the account can't be reached, and tries again on a click", () => {
    const page = load();
    page.synced.change(1, true);
    const indicator = page.indicator();
    assert.match(indicator.textContent, /Not saved yet/);
    assert.equal(indicator.disabled, false);
    indicator.click();
    assert.equal(page.synced.saves, 1);
  });
});
