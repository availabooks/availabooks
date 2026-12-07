// Loads system-files/dev classic scripts into a Node vm context with a tiny
// fake DOM, so their browser-facing logic can be tested without a browser
// or any npm dependency. Only the DOM surface those scripts touch is faked.

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const DEV_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "system-files",
  "dev",
);

/** Minimal element: children, text, classes, attributes, hidden/disabled. */
export class FakeElement {
  constructor(tagName) {
    this.tagName = tagName.toUpperCase();
    this.childNodes = [];
    this.attributes = new Map();
    this.hidden = false;
    this.disabled = false;
    this.onclick = null;
    const classes = new Set();
    this.classList = {
      add: (...names) => names.forEach((name) => classes.add(name)),
      remove: (...names) => names.forEach((name) => classes.delete(name)),
      contains: (name) => classes.has(name),
    };
  }

  get textContent() {
    return this.childNodes
      .map((node) => (typeof node === "string" ? node : node.textContent))
      .join("");
  }

  set textContent(value) {
    this.childNodes = value === "" ? [] : [String(value)];
  }

  appendChild(node) {
    this.childNodes.push(node);
    return node;
  }

  insertAdjacentElement(_position, element) {
    return element;
  }

  remove() {}

  replaceChildren(...nodes) {
    this.childNodes = nodes;
  }

  setAttribute(name, value) {
    this.attributes.set(name, String(value));
  }

  getAttribute(name) {
    return this.attributes.has(name) ? this.attributes.get(name) : null;
  }

  removeAttribute(name) {
    this.attributes.delete(name);
  }

  /** Supports `.class` selectors and `tag.class` selectors only. */
  querySelector(selector) {
    const [, tag, className] = /^([a-z]*)\.?([\w-]*)$/i.exec(selector) ?? [];
    for (const child of this.childNodes) {
      if (typeof child === "string") {
        continue;
      }
      const tagMatches = !tag || child.tagName === tag.toUpperCase();
      if (tagMatches && (!className || child.classList.contains(className))) {
        return child;
      }
      const nested = child.querySelector(selector);
      if (nested) {
        return nested;
      }
    }
    return null;
  }
}

/** van.tags stand-in: `div({class, onclick, ...}, ...children)`. */
function fakeVan() {
  const build = (tagName) => (...args) => {
    const element = new FakeElement(tagName);
    const first = args[0];
    const hasProps =
      first && typeof first === "object" && !(first instanceof FakeElement);
    const props = hasProps ? args.shift() : {};
    for (const [key, value] of Object.entries(props)) {
      if (key === "class") {
        element.classList.add(...String(value).split(/\s+/).filter(Boolean));
      } else if (key === "hidden" || key === "disabled" || key === "onclick") {
        element[key] = value;
      } else {
        element.setAttribute(key, value);
      }
    }
    element.childNodes.push(...args.filter((child) => child != null));
    return element;
  };
  return { tags: new Proxy({}, { get: (_, tagName) => build(tagName) }) };
}

/**
 * Builds a browser-like context and runs the named dev scripts in it, in
 * order. `stripCalls` maps a script to its own top-level init calls (e.g.
 * `{"sql.js": ["sqlassessmentTypeInit()"]}`), which need the real page.
 */
export function loadSystemFiles(scripts, { globals = {}, stripCalls = {} } = {}) {
  const body = new FakeElement("div");
  body.classList.add("post-body");
  const listeners = new Map();
  const storage = new Map();

  const context = {
    addEventListener(type, listener) {
      if (!listeners.has(type)) {
        listeners.set(type, []);
      }
      listeners.get(type).push(listener);
    },
    van: fakeVan(),
    console: { log() {}, warn() {}, error: console.error },
    // Looked up at call time so node:test's mock.timers applies.
    setTimeout: (...args) => setTimeout(...args),
    clearTimeout: (id) => clearTimeout(id),
    alert: () => {
      throw new Error("alert() called");
    },
    crypto: globalThis.crypto,
    TextEncoder,
    document: {
      querySelector: (selector) => (selector === "div.post-body" ? body : null),
      querySelectorAll: () => [],
      getElementById: () => null,
      createElement: (tagName) => new FakeElement(tagName),
      head: new FakeElement("head"),
    },
    localStorage: {
      getItem: (key) => (storage.has(key) ? storage.get(key) : null),
      setItem: (key, value) => storage.set(key, String(value)),
      removeItem: (key) => storage.delete(key),
    },
    ...globals,
  };
  vm.createContext(context);
  // In a browser `window` is the global object itself.
  context.window = vm.runInContext("globalThis", context);
  const window = context.window;

  for (const name of scripts) {
    let code = readFileSync(path.join(DEV_DIR, name), "utf8");
    for (const call of stripCalls[name] ?? []) {
      const pattern = new RegExp(`^${call.replace(/[()]/g, "\\$&")}\\s*$`, "m");
      if (!pattern.test(code)) {
        throw new Error(`${name} no longer has a top-level ${call}`);
      }
      code = code.replace(pattern, "");
    }
    vm.runInContext(code, context, { filename: name });
  }

  /** Fires `beforeunload` like a browser does; reports whether it prompted. */
  function leavePage() {
    const event = {
      defaultPrevented: false,
      returnValue: undefined,
      preventDefault() {
        this.defaultPrevented = true;
      },
    };
    for (const listener of listeners.get("beforeunload") ?? []) {
      listener(event);
    }
    return event.defaultPrevented;
  }

  return {
    context,
    body,
    window,
    leavePage,
    listenerCount: (type) => (listeners.get(type) ?? []).length,
    run: (code) => vm.runInContext(code, context),
  };
}

/** Finds the toolbar's Submit button and hint. */
export function toolbarParts(body) {
  return {
    submit: body.querySelector("button.assessment-submit"),
    hint: body.querySelector("span.assessment-submit-hint"),
  };
}
