// Pandoc attribute blocks: `{#id .class key=value key="value" -}`.

import { decodeHTML } from "entities";

const TOKEN = /\s*(?:#([^\s}]+)|\.([^\s}.#=]+)|([A-Za-z_][\w:.-]*)=(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|([^\s}"']+))|(-)(?=[\s}]))/y;

/**
 * Reads `{...}` at the start of text. Returns null unless every token is an
 * attribute, so `{not attributes}` stays text. Quoted values may hold `}` and `\"`.
 * @returns {{ id?: string, classes: string[], attrs: [string, string][], length: number } | null}
 */
export function readAttributes(text) {
  if (text[0] !== "{") return null;
  const out = { id: undefined, classes: [], attrs: [], length: 0 };
  let at = 1;
  while (at < text.length) {
    const rest = /^\s*\}/.exec(text.slice(at));
    if (rest) {
      out.length = at + rest[0].length;
      return out;
    }
    TOKEN.lastIndex = at;
    const m = TOKEN.exec(text);
    if (!m || TOKEN.lastIndex === at) return null;
    at = TOKEN.lastIndex;
    // Pandoc removes a backslash only before punctuation: C:\\Users keeps its backslashes.
    const unescape = (v) => decodeHTML(v.replace(/\\([!-/:-@[-`{-~])/g, "$1"));
    if (m[1] !== undefined) out.id = m[1];
    else if (m[2] !== undefined) out.classes.push(m[2]);
    else if (m[3] !== undefined) out.attrs.push([m[3], m[4] !== undefined ? unescape(m[4]) : m[5] !== undefined ? unescape(m[5]) : decodeHTML(m[6])]);
    else if (m[7]) out.classes.push("unnumbered");
  }
  return null;
}

/** The info string of a fenced div's opening line (`{.note}` or a bare class word). */
export function divAttributes(info) {
  const text = info.trim().replace(/:+\s*$/, "").trim();
  if (!text) return null;
  if (text[0] === "{") {
    const attrs = readAttributes(text);
    return attrs && attrs.length === text.length ? attrs : null;
  }
  if (/^[^\s{}]+$/.test(text)) return { id: undefined, classes: [text], attrs: [], length: text.length };
  return null;
}

// Attributes HTML knows. Pandoc writes any other `key=value` as data-key.
const HTML_ATTRIBUTES = new Set([
  "lang", "dir", "title", "style", "hidden", "tabindex", "role", "width", "height", "src", "href", "alt", "name",
  "type", "value", "target", "rel", "accesskey", "contenteditable", "draggable", "spellcheck", "translate", "start",
  "reversed", "colspan", "rowspan", "headers", "scope", "for", "form", "loading", "srcset", "sizes", "download",
]);

/** hast properties for attributes, the way pandoc's HTML writer names them. */
export function hastProperties(attributes, { image = false } = {}) {
  const props = {};
  if (!attributes) return props;
  if (attributes.id) props.id = attributes.id;
  if (attributes.classes.length) props.className = [...attributes.classes];
  const styles = [];
  for (const [key, value] of attributes.attrs) {
    if (image && (key === "width" || key === "height")) {
      const percent = /^(\d+(?:\.\d+)?)%$/.exec(value);
      if (percent) {
        const n = Number(percent[1]);
        styles.push(`${key}:${Number.isInteger(n) ? `${n}.0` : n}%`);
        continue;
      }
      const px = /^(\d+)(?:px)?$/.exec(value);
      props[key] = px ? px[1] : value;
      if (!px) {
        delete props[key];
        styles.push(`${key}:${value}`);
      }
      continue;
    }
    if (HTML_ATTRIBUTES.has(key) || key.startsWith("data-") || key.startsWith("aria-")) props[key] = value;
    else props[`data-${key}`] = value;
  }
  if (styles.length) props.style = styles.join(";");
  return props;
}
