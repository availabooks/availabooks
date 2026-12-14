// Editing in the preview: Author Tools' side (the book page's side is preview-host/public/book-editor.js).
//
// With Edit on, clicking a block in the preview asks here how it can be edited. A paragraph, heading or
// list is edited in place when its HTML turns back into the same markdown (checked with pandoc, in the
// build worker); a figure's caption is too. Anything else opens as text in the panel beside the preview.
// Each change saves a moment later as one commit to the draft being previewed, changing only that block
// (js/edit-blocks.js): an AI's changes elsewhere in the chapter meanwhile are kept, and if the AI changed
// the same block, the author chooses which to keep.

import {
  comparableHtml,
  insertAfter,
  insertBefore,
  moveBlock,
  parseFigure,
  replaceBlock,
  restoreAtoms,
  allBlocks,
  markBlocks,
  withFigure,
  withBlockInItem,
  atomSources,
} from "../edit-blocks.js";
import { convertText } from "../preview/host.js";
import { savedAgo } from "./settings.js";
import { withChapterTitle } from "../book-config.js";

const $ = (id) => document.getElementById(id);

/**
 * @param {{
 *   gh: () => ReturnType<import("../github.js").createGitHub>,
 *   log: (text: string, kind?: string) => void,
 *   frame: () => HTMLIFrameElement,
 *   previewOrigin: string,
 *   built: () => ({ repo: string, branch: string, sha: string, texts: Record<string, string> } | null),
 *   onCommit: (sha: string) => void,
 *   showNewWriting: () => void,
 * }} app
 */
export function createPreviewEdit(app) {
  const s = {
    on: false,
    blocks: new Map(), // path -> the chapter's blocks, as built (updated as edits save)
    allowed: new Map(), // key -> { path, block, mode, atoms }
    added: new Map(), // key -> { path, block } of blocks added in the preview (a paragraph, a picture) since it was built
    queue: Promise.resolve(), // saves, one at a time
    saving: 0,
    savedAt: null,
    error: "",
    edits: 0, // saves made since Edit was turned on, so Read builds again to show them as readers will
    text: null, // { key } being edited as text
    conflict: null, // { key, path, block, mine }
    newWriting: false,
    target: null, // { key, label, up, down }: the block the bar works on, as the page says
    undo: null, // { key, path, block, prev, next }: the last block deleted
  };

  // ----- The book page -------------------------------------------------------------------------------

  /** The book's page in the preview: the preview site's page holds it in a frame of its own. */
  function bookWindow() {
    try {
      return app.frame().contentWindow?.frames[0] || null;
    } catch {
      return null;
    }
  }

  function tell(message) {
    bookWindow()?.postMessage(message, app.previewOrigin);
  }

  window.addEventListener("message", (event) => {
    if (event.origin !== app.previewOrigin) return;
    const book = bookWindow();
    if (!book || event.source !== book) return;
    const data = event.data || {};
    if (data.type === "ab-hello") tell({ type: "ab-mode", on: s.on });
    if (data.type === "ab-copy-image" && data.blob instanceof Blob && data.blob.type === "image/png") {
      // Safari lets only the top page copy: the book's page asks this one to put its QR code on the clipboard.
      navigator.clipboard
        .write([new ClipboardItem({ "image/png": data.blob })])
        .then(() => tell({ type: "ab-copied", id: data.id, ok: true }))
        .catch((err) => {
          app.log(`Couldn't copy the QR code: ${err.message}`, "err");
          tell({ type: "ab-copied", id: data.id, ok: false });
        });
      return;
    }
    if (!s.on) return;
    if (data.type === "ab-pick") pick(data).catch((err) => fail(`Couldn't open that for editing: ${err.message}`));
    else if (data.type === "ab-change") change(data).catch((err) => fail(err.message));
    else if (data.type === "ab-new") addParagraph(data);
    else if (data.type === "ab-insert-picture") insertPicture(data).catch((err) => fail(`Couldn't add the picture: ${err.message}`));
    else if (data.type === "ab-title") saveTitle(data);
    else if (data.type === "ab-insert") insertBlock(data);
    else if (data.type === "ab-delete") deleteBlock(data);
    else if (data.type === "ab-move") moveTo(data);
    else if (data.type === "ab-target") {
      s.target = typeof data.key === "string" ? data : null;
      renderBar();
    } else if (data.type === "ab-note") fail(String(data.text || ""));
  });

  function blocksOf(path) {
    if (!s.blocks.has(path)) {
      const text = app.built()?.texts[path];
      s.blocks.set(path, typeof text === "string" ? allBlocks(text) : []);
    }
    return s.blocks.get(path);
  }

  function blockFor(key) {
    if (s.added.has(key)) return s.added.get(key);
    const m = /^(.+):(\d+(?:\.\d+)*)$/.exec(String(key));
    if (!m) return null;
    const block = blocksOf(m[1]).find((b) => b.id === m[2]);
    return block ? { path: m[1], block } : null;
  }

  /** How a block the author clicked can be edited: in place, its caption in place, or as text here. */
  async function pick({ key, html, caption, point, skipText }) {
    const found = blockFor(key);
    if (!found) return;
    const { path, block } = found;
    const figure = parseFigure(block.text);
    let mode = "text";
    const atoms = atomSources(figure ? figure.caption : block.text);
    if (figure && typeof caption === "string") {
      if (await sameAs(`<p>${caption}</p>`, figure.caption, atoms)) mode = "caption";
    } else if (!figure && typeof html === "string" && /^<(p|h[1-6]|ul|ol|blockquote|table)\b/i.test(html)) {
      if (await sameAs(html, block.text, atoms)) mode = "inline";
    }
    // A paragraph added here and not yet saved has nothing to compare with: it's edited in place.
    if (block.pending) mode = "inline";
    s.allowed.set(key, { path, block, mode, atoms: block.pending ? [] : atoms });
    tell({ type: "ab-allow", key, mode, point });
    // Reached with Tab, a block that only opens as text is passed over: the page moves on.
    if (mode === "text" && !skipText) openText(key);
    else closeText();
  }

  /** Whether HTML from the page turns back into the same thing the markdown makes. */
  async function sameAs(html, markdown, atoms) {
    const back = restoreAtoms((await convertText("markdown", html)).trim(), atoms);
    if (back === null) return false;
    const [a, b] = await Promise.all([convertText("html", back), convertText("html", markdown)]);
    return comparableHtml(a) === comparableHtml(b);
  }

  /** A change typed in place: its markdown, saved a moment later. */
  async function change({ key, mode, html }) {
    const allowed = s.allowed.get(key);
    if (!allowed || allowed.mode !== mode || typeof html !== "string") return;
    const markdown = restoreAtoms((await convertText("markdown", html)).trim(), allowed.atoms);
    if (markdown === null) return fail("Something in that paragraph couldn't be kept as it was, so the change wasn't saved. Edit it as text.");
    const next = mode === "caption" ? withFigure(allowed.block.text, { caption: markdown }) : markdown;
    save(key, allowed.path, allowed.block, next);
  }

  // ----- Saving ----------------------------------------------------------------------------------------

  /** Saves one block's new text, after any save before it. */
  function save(key, path, block, next) {
    if (next === block.text) return s.queue;
    const built = app.built();
    if (!built) return s.queue;
    s.saving++;
    s.error = "";
    render();
    s.queue = s.queue
      .then(() => commit(built, key, path, block, next))
      .catch((err) => {
        if (err.conflict) {
          s.conflict = { key, path, block, mine: next };
          renderConflict();
        } else {
          fail(`Couldn't save your change: ${err.message}`);
        }
      })
      .finally(() => {
        s.saving--;
        render();
      });
    return s.queue;
  }

  async function commit(built, key, path, block, next, { at = null } = {}) {
    let parent = null;
    const chapter = path.replace(/^chapters\//, "").replace(/\.md$/, "");
    const result = await app.gh().commitToBranch(built.repo, built.branch, async ({ readText, commitSha }) => {
      parent = commitSha;
      const latest = await readText(path);
      if (latest === null) throw new Error(`${path} isn't on ${built.branch} any more.`);
      // A paragraph added in the preview goes in after the block it follows, the first time it's saved.
      const adding = block.pending;
      const out = adding ? insertAfter(latest, anchorOf(block), next) : replaceBlock(latest, at ?? block, next);
      if (out.conflict) throw Object.assign(new Error("changed meanwhile"), { conflict: true });
      const message = adding ? `Add a paragraph to ${chapter} in the preview (Author Tools)` : `Edit ${chapter} in the preview (Author Tools)`;
      return out.text === latest ? null : { message, putText: { [path]: out.text } };
    });
    if (block.pending) {
      const anchor = anchorOf(block);
      reflect(path, anchor, anchor.text, `${anchor.text}\n\n${next}`);
    } else reflect(path, at ? block : block, block.text, next);
    block.text = next;
    block.pending = false;
    s.savedAt = Date.now();
    s.edits++;
    if (result) {
      app.log(`Saved an edit to ${path} on ${built.branch} (${result.commitSha.slice(0, 7)}).`, "ok");
      // A save on top of the preview's own commit is only this edit; on top of another, the AI saved too.
      if (parent && parent !== built.sha) noteNewWriting();
      app.onCommit(result.commitSha);
    }
    return key;
  }

  // ----- Boxes: a change to a block inside one is a change to the box ------------------------------------------

  /** The boxes a block is in, innermost first: from its id (3.1 is in 3), or where it was added or moved to. */
  function ancestorsOf(path, block) {
    if (!block) return [];
    if (block.detached) return block.inside || [];
    const out = [];
    const numeric = /^\d+(\.\d+)*$/.test(block.id);
    let id = String(block.id);
    let outer = block;
    while (/\.\d+$/.test(id)) {
      id = id.replace(/\.\d+$/, "");
      const found = numeric ? blocksOf(path).find((b) => b.id === id) : s.added.get(id)?.block;
      if (!found) break;
      out.push(found);
      outer = found;
      if (found.detached) break;
    }
    return [...out, ...(outer.inside || [])];
  }

  /** A block's text changed from old to next in the chapter: the boxes it's in changed the same way. */
  function reflect(path, block, old, next) {
    let child = block;
    for (const box of ancestorsOf(path, block)) {
      const before = box.text;
      const out = replaceBlock(box.text, { start: Math.max(0, child.start - box.start), text: old }, next);
      if (out.conflict) {
        app.log(`Couldn't follow an edit into the box around it (${path}); editing that box may ask which to keep.`, "err");
        return;
      }
      box.text = out.text;
      old = before;
      next = box.text;
      child = box;
    }
  }

  /** The block a new one goes after: past any added before it that were never written in. */
  function anchorOf(block) {
    let after = block.after;
    while (after?.pending) after = after.after;
    return after;
  }

  /** The page has a new paragraph after a block: it's saved once it has words in it. */
  function addParagraph({ afterKey, key }) {
    const after = blockFor(afterKey);
    if (!after || typeof key !== "string" || s.added.has(key)) return;
    const block = { id: key, text: "", start: after.block.start + 1, pending: true, after: after.block, inside: ancestorsOf(after.path, after.block) };
    s.added.set(key, { path: after.path, block });
    s.allowed.set(key, { path: after.path, block, mode: "inline", atoms: [] });
  }

  const PICTURE_TYPES = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp" };
  const PICTURE_LIMIT = 5 * 1024 * 1024;

  /** A file's name made safe for images/: lowercase words joined by hyphens. */
  function pictureName(name, ext) {
    const base = String(name || "picture").replace(/\.[^.]*$/, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60);
    return `${base || "picture"}.${ext}`;
  }

  /** A picture chosen in the preview: into images/, and a figure after the block, in one commit. */
  async function insertPicture({ afterKey, key, blob, name, caption, item = null }) {
    const after = blockFor(afterKey);
    const ext = blob instanceof Blob ? PICTURE_TYPES[blob.type] : null;
    if (!after || typeof key !== "string" || !ext) return fail("That picture couldn't be added: choose a PNG, JPEG, GIF or WebP file.");
    if (blob.size > PICTURE_LIMIT) return fail("That picture is over 5 MB: make it smaller and try again.");
    const built = app.built();
    if (!built) return;
    const { path } = after;
    const chapter = path.replace(/^chapters\//, "").replace(/\.md$/, "");
    s.saving++;
    s.error = "";
    render();
    const done = s.queue.then(async () => {
      const escaped = String(caption || "").replace(/[&<>]/g, (ch) => `&#${ch.charCodeAt(0)};`);
      const words = escaped.trim() ? (await convertText("markdown", `<p>${escaped}</p>`)).trim().replace(/\s*\n\s*/g, " ") : "";
      const sha = await app.gh().createBlob(built.repo, new Uint8Array(await blob.arrayBuffer()));
      let figure = null;
      let file = null;
      let listText = null;
      const anchor = after.block.pending ? anchorOf(after.block) : after.block;
      const result = await app.gh().commitToBranch(built.repo, built.branch, async ({ files, readText }) => {
        const latest = await readText(path);
        if (latest === null) throw new Error(`${path} isn't on ${built.branch} any more.`);
        // A name no other picture has.
        file = `images/${pictureName(name, ext)}`;
        for (let n = 2; files[file]; n++) file = `images/${pictureName(name, ext).replace(/\.(\w+)$/, `-${n}.$1`)}`;
        figure = `![${words}](${file})`;
        let out;
        if (Number.isInteger(item)) {
          // In a list's item (a step's screenshot): the list changes, and the picture is part of it.
          const list = withBlockInItem(after.block.text, item, figure);
          if (list === null) throw new Error("that list item couldn't be found in the list");
          out = replaceBlock(latest, after.block, list);
          if (!out.conflict) listText = list;
        } else out = insertAfter(latest, anchor, figure);
        if (out.conflict) throw new Error("the part it goes in changed meanwhile, so it isn't clear where the picture goes. Try again");
        return { message: `Add a picture to ${chapter} in the preview (Author Tools)`, put: { [file]: sha }, putText: { [path]: out.text } };
      });
      if (listText !== null) {
        reflect(path, after.block, after.block.text, listText);
        after.block.text = listText;
      } else {
        reflect(path, anchor, anchor.text, `${anchor.text}\n\n${figure}`);
        s.added.set(key, { path, block: { id: key, text: figure, start: anchor.start + 1, inside: ancestorsOf(path, anchor) } });
      }
      s.savedAt = Date.now();
      s.edits++;
      app.log(`Added ${file} to ${path} on ${built.branch} (${result.commitSha.slice(0, 7)}).`, "ok");
      app.onCommit(result.commitSha);
      tell({ type: "ab-picture-saved", key });
    });
    s.queue = done
      .catch((err) => {
        fail(`Couldn't add the picture: ${err.message}`);
        tell({ type: "ab-put-back", key, what: "picture" });
      })
      .finally(() => {
        s.saving--;
        render();
      });
    return s.queue;
  }

  // ----- Adding, deleting and moving blocks ------------------------------------------------------------------

  /** What each kind of block from the bar starts as. */
  const STARTERS = {
    h2: "## New section",
    ul: "- First point\n- Second point",
    ol: "1. First step\n2. Second step",
    table: "| Heading | Heading |\n|---------|---------|\n| Text    | Text    |",
    quote: "> A quotation.",
    note: "::: {.note}\nA note for readers.\n:::",
    tip: "::: {.tip}\nA tip for readers.\n:::",
    caution: "::: {.caution}\nSomething to be careful about.\n:::",
    term: "::: {.term}\n**A term**: what it means.\n:::",
    review: "::: {.review}\nA question to look back on this section.\n:::",
    objectives: "::: {.learning}\nLearning Objectives\n\n::: {.objectives}\n1. First objective.\n2. Second objective.\n3. Third objective.\n:::\n:::",
  };
  const KIND_WORDS = { h2: "a heading", ul: "a list", ol: "steps", table: "a table", quote: "a quotation", objectives: "learning objectives" };

  /** One change to a chapter's markdown, saved as one commit after any save before it. */
  function saveChange({ path, message, edit, done, failed, what }) {
    const built = app.built();
    if (!built) return s.queue;
    s.saving++;
    s.error = "";
    render();
    s.queue = s.queue
      .then(async () => {
        let parent = null;
        const result = await app.gh().commitToBranch(built.repo, built.branch, async ({ readText, commitSha }) => {
          parent = commitSha;
          const latest = await readText(path);
          if (latest === null) throw new Error(`${path} isn't on ${built.branch} any more.`);
          const out = edit(latest);
          if (out.conflict) throw Object.assign(new Error("changed meanwhile"), { conflict: true });
          return out.text === latest ? null : { message, putText: { [path]: out.text } };
        });
        s.savedAt = Date.now();
        s.edits++;
        if (result) {
          app.log(`${message.replace(/ \(Author Tools\)$/, "")}: saved on ${built.branch} (${result.commitSha.slice(0, 7)}).`, "ok");
          if (parent && parent !== built.sha) noteNewWriting();
          app.onCommit(result.commitSha);
        }
        done?.();
      })
      .catch((err) => {
        fail(
          err.conflict
            ? `Couldn't ${what}: that part of the chapter changed meanwhile (your AI may be writing). Show the new writing, then try again.`
            : `Couldn't ${what}: ${err.message}`,
        );
        failed?.();
      })
      .finally(() => {
        s.saving--;
        render();
      });
    return s.queue;
  }

  /** The chapter's title, edited in the page: config.json's, in every version that lists the chapter. */
  function saveTitle({ title, page }) {
    // The page is /p/<id>/<version>/<file>.
    const m = /\/([^/]+)\/([^/]+\.html)$/.exec(String(page));
    if (!m || typeof title !== "string") return;
    const [, version, filename] = m;
    saveChange({
      path: "config.json",
      what: "change the chapter's title",
      message: "Change a chapter's title in the preview (Author Tools)",
      edit: (latest) => {
        const text = withChapterTitle(latest, version, filename, title);
        if (text === null) throw new Error(`config.json doesn't list ${version}/${filename}`);
        return { text };
      },
    });
  }

  function chapterOf(path) {
    return path.replace(/^chapters\//, "").replace(/\.md$/, "");
  }

  /** Where a block goes after another: a paragraph added and not yet written in counts as the block before it. */
  function placeAfter(found) {
    return found.block.pending ? anchorOf(found.block) : found.block;
  }

  /** A block from the bar, after another: saved at once, then shown in the page ready to type in. */
  async function insertBlock({ afterKey, key, kind }) {
    const after = blockFor(afterKey);
    const starter = STARTERS[kind];
    const putBack = () => tell({ type: "ab-put-back", key, what: "insert" });
    if (!after || !starter || typeof key !== "string") return putBack();
    const anchor = placeAfter(after);
    if (!anchor) return putBack();
    const { path } = after;
    const words = KIND_WORDS[kind] || `a ${kind} box`;
    let html;
    try {
      // The page's marks for it: the new block is 0, a box's blocks 0.0, 0.1...
      html = await convertText("html", markBlocks("new", starter));
    } catch (err) {
      fail(`Couldn't add ${words}: ${err.message}`);
      return putBack();
    }
    saveChange({
      path,
      what: `add ${words}`,
      message: `Add ${words} to ${chapterOf(path)} in the preview (Author Tools)`,
      edit: (latest) => insertAfter(latest, anchor, starter),
      done: () => {
        const start = anchor.start + anchor.text.split("\n").length + 1;
        const inside = ancestorsOf(path, anchor);
        reflect(path, anchor, anchor.text, `${anchor.text}\n\n${starter}`);
        for (const b of allBlocks(starter)) {
          const id = key + b.id.slice(1);
          s.added.set(id, { path, block: { id, text: b.text, start: start + b.start, ...(b.id === "0" ? { inside } : {}) } });
        }
        tell({ type: "ab-inserted", key, html });
      },
      failed: putBack,
    });
  }

  /** Delete: the block goes from the chapter; Undo puts it back where it was. */
  function deleteBlock({ key, prevKey, nextKey }) {
    const found = blockFor(key);
    if (!found) return tell({ type: "ab-put-back", key, what: "delete" });
    const { path, block } = found;
    if (block.pending) {
      // Never saved: there's nothing to take out of the chapter.
      s.added.delete(key);
      return;
    }
    const prev = prevKey ? atLevelOf(block, blockFor(prevKey)) : null;
    const next = nextKey ? atLevelOf(block, blockFor(nextKey)) : null;
    saveChange({
      path,
      what: "delete that",
      message: `Delete from ${chapterOf(path)} in the preview (Author Tools)`,
      edit: (latest) => replaceBlock(latest, block, ""),
      done: () => {
        reflect(path, block, block.text, "");
        s.undo = { key, path, block, prev: prev ? placeAfter(prev) : null, next: next && !next.block.pending ? next.block : null };
        renderUndo();
      },
      failed: () => tell({ type: "ab-put-back", key, what: "delete" }),
    });
  }

  /**
   * The block a neighbour on the page stands for, at the level of the block deleted: a component's script can
   * rearrange its box on the page so that a block inside it seems to stand beside the box's neighbours.
   */
  function atLevelOf(block, found) {
    if (!found || found.block.pending || !/^\d+(\.\d+)*$/.test(block.id) || !/^\d+(\.\d+)*$/.test(found.block.id)) return found;
    const depth = block.id.split(".").length;
    const id = found.block.id.split(".").slice(0, depth).join(".");
    if (id === found.block.id) return found;
    const outer = blocksOf(found.path).find((b) => b.id === id);
    return outer ? { path: found.path, block: outer } : found;
  }

  function renderUndo() {
    const u = s.undo;
    $("edit-undo").hidden = !u || (!u.prev && !u.next);
    if (!u) return;
    const first = u.block.text.split("\n").find((line) => line.trim() && !/^:::/.test(line)) || "";
    const words = first.replace(/^[#>\s]+|^\s*([-*+]|\d+[.)])\s+|[*_`|]/g, "").trim();
    $("edit-undo-text").textContent = `Deleted “${words.length > 48 ? `${words.slice(0, 46)}…` : words}”.`;
  }

  $("edit-undo-go").addEventListener("click", () => {
    const u = s.undo;
    if (!u) return;
    s.undo = null;
    renderUndo();
    saveChange({
      path: u.path,
      what: "undo that",
      message: `Undo a delete in ${chapterOf(u.path)} in the preview (Author Tools)`,
      edit: (latest) => (u.prev ? insertAfter(latest, u.prev, u.block.text) : insertBefore(latest, u.next, u.block.text)),
      done: () => {
        if (u.prev) reflect(u.path, u.prev, u.prev.text, `${u.prev.text}\n\n${u.block.text}`);
        else reflect(u.path, u.next, u.next.text, `${u.block.text}\n\n${u.next.text}`);
        tell({ type: "ab-restore", key: u.key });
      },
      failed: () => {
        s.undo = u;
        renderUndo();
      },
    });
  });

  /** A block moved in the page (Up, Down, or dragged): before or after another. */
  function moveTo({ key, anchorKey, where }) {
    const found = blockFor(key);
    const other = blockFor(anchorKey);
    const putBack = () => tell({ type: "ab-put-back", key, what: "move" });
    if (!found || !other || found.path !== other.path) return putBack();
    if (found.block.pending) {
      fail("Type something in the new paragraph first, then move it.");
      return putBack();
    }
    let anchor = other.block;
    let side = where === "before" ? "before" : "after";
    if (anchor.pending) {
      anchor = anchorOf(anchor);
      side = "after";
    }
    if (!anchor) return putBack();
    saveChange({
      path: found.path,
      what: "move that",
      message: `Move a block in ${chapterOf(found.path)} in the preview (Author Tools)`,
      edit: (latest) => moveBlock(latest, found.block, anchor, side),
      done: () => {
        const b = found.block;
        reflect(found.path, b, b.text, "");
        reflect(found.path, anchor, anchor.text, side === "after" ? `${anchor.text}\n\n${b.text}` : `${b.text}\n\n${anchor.text}`);
        // It's in the boxes its new neighbour is in now.
        b.inside = ancestorsOf(found.path, anchor);
        b.detached = true;
        tell({ type: "ab-moved", key });
      },
      failed: putBack,
    });
  }

  // The bar above the preview.
  const bar = $("edit-bar");
  let barPicker = null;
  bar.addEventListener("click", (event) => {
    const button = event.target.closest("button");
    if (!button || !s.on) return;
    if (button.dataset.insert === "picture") {
      // Chosen here: a page in the preview can't open a file chooser for a click made out here.
      if (!barPicker) {
        barPicker = document.createElement("input");
        barPicker.type = "file";
        barPicker.accept = "image/png,image/jpeg,image/gif,image/webp";
        barPicker.hidden = true;
        barPicker.addEventListener("change", () => {
          const file = barPicker.files?.[0];
          if (file) tell({ type: "ab-command", command: "picture", file });
        });
        document.body.append(barPicker);
      }
      barPicker.value = "";
      barPicker.click();
    } else if (button.dataset.insert) tell({ type: "ab-command", command: "insert", kind: button.dataset.insert });
    else if (button.dataset.command) tell({ type: "ab-command", command: button.dataset.command });
  });
  $("edit-callout").addEventListener("change", (event) => {
    const kind = event.target.value;
    event.target.value = "";
    if (kind && s.on) tell({ type: "ab-command", command: "insert", kind });
  });

  function renderBar() {
    bar.hidden = !s.on;
    const t = s.target;
    bar.querySelector('[data-command="up"]').disabled = !t?.up;
    bar.querySelector('[data-command="down"]').disabled = !t?.down;
    bar.querySelector('[data-command="delete"]').disabled = !t;
    bar.title = t ? `New things go after “${t.label}”` : "New things go at the end of the chapter: select something to add after it";
  }

  function fail(message) {
    s.error = message;
    app.log(message, "err");
    render();
  }

  // ----- Editing as text, beside the preview --------------------------------------------------------------

  function openText(key) {
    const allowed = s.allowed.get(key);
    if (!allowed) return;
    s.text = { key };
    $("edit-text-box").hidden = false;
    $("edit-text").value = allowed.block.text;
    const first = allowed.block.text.split("\n")[0];
    $("edit-text-label").textContent = /^:::/.test(first)
      ? "This part is a callout or an activity. Change its words here; keep the lines with ::: as they are."
      : "This part has a footnote, a link the book makes, or more, so it opens as text. Keep marks such as [^1] as they are.";
    $("edit-text").focus();
  }

  function closeText() {
    s.text = null;
    $("edit-text-box").hidden = true;
    tell({ type: "ab-unaside" });
  }

  $("edit-text-save").addEventListener("click", async () => {
    const allowed = s.text && s.allowed.get(s.text.key);
    if (!allowed) return;
    const { key } = s.text;
    const next = $("edit-text").value.replace(/\s+$/, "");
    closeText();
    await save(key, allowed.path, allowed.block, next);
    if (!s.conflict && !s.error && allowed.block.text === next) {
      // Show it on the page roughly as it'll be; Read builds it exactly.
      try {
        tell({ type: "ab-replace", key, html: next ? await convertText("html", next) : "" });
      } catch (err) {
        app.log(`Couldn't show the edit on the page: ${err.message}`, "err");
      }
    }
  });
  $("edit-text-cancel").addEventListener("click", closeText);

  // ----- When the AI changed the same block -------------------------------------------------------------

  function renderConflict() {
    $("edit-conflict").hidden = !s.conflict;
  }

  $("edit-keep-mine").addEventListener("click", async () => {
    const c = s.conflict;
    if (!c) return;
    s.conflict = null;
    renderConflict();
    const built = app.built();
    s.saving++;
    s.error = "";
    render();
    try {
      // Where the block is now: the same place in the chapter, if the chapter still has as many blocks.
      const latest = await app.gh().fileAt(built.repo, c.path, built.branch);
      const now = latest ? allBlocks(latest.text) : [];
      const same = now.length === blocksOf(c.path).length ? now.find((b) => b.id === c.block.id) : null;
      if (!same) throw new Error("Your AI changed the chapter around it too, so it isn't clear where yours goes");
      await commit(built, c.key, c.path, c.block, c.mine, { at: same });
    } catch (err) {
      fail(`${err.message}. Yours is copied: paste it in where it belongs.`);
      navigator.clipboard?.writeText(c.mine).catch((e) => app.log(`Couldn't copy your version: ${e.message}`, "err"));
    } finally {
      s.saving = Math.max(0, s.saving - 1);
      render();
    }
  });

  $("edit-keep-theirs").addEventListener("click", () => {
    s.conflict = null;
    renderConflict();
    app.showNewWriting();
  });

  // ----- The AI's new writing -------------------------------------------------------------------------------

  function noteNewWriting() {
    s.newWriting = true;
    $("edit-new-writing").hidden = false;
  }

  $("edit-show-new").addEventListener("click", () => app.showNewWriting());

  // ----- The panel -----------------------------------------------------------------------------------------

  function render() {
    renderBar();
    const status = $("edit-status");
    status.className = "save-state";
    status.replaceChildren();
    if (s.saving) status.textContent = "Saving…";
    else if (s.error) {
      status.classList.add("err");
      status.textContent = s.error;
    } else if (s.savedAt) {
      status.classList.add("ok");
      status.textContent = `✓ All changes saved · ${savedAgo(s.savedAt)}`;
    } else status.textContent = "Click a title, paragraph, heading, list or caption to change it. Click a block, then drag the grip beside it to move it.";
  }
  setInterval(() => s.on && s.savedAt && !s.saving && render(), 30_000);

  return {
    /** Turns Edit on or off in the page (and in book pages that load later). */
    set(on) {
      s.on = on;
      if (!on) {
        closeText();
        s.conflict = null;
        renderConflict();
      }
      tell({ type: "ab-mode", on });
      render();
    },
    get on() {
      return s.on;
    },
    /** A new preview: what was known of the old one's blocks goes. */
    reset() {
      s.blocks.clear();
      s.allowed.clear();
      s.added.clear();
      s.edits = 0;
      s.newWriting = false;
      s.error = "";
      s.savedAt = null;
      s.conflict = null;
      s.target = null;
      s.undo = null;
      renderUndo();
      renderConflict();
      render();
      $("edit-new-writing").hidden = true;
      closeText();
    },
    /** The branch has a commit this didn't make: the AI saved. */
    noteNewWriting,
    /** Saves made since the preview was built. */
    get edits() {
      return s.edits;
    },
    /** Waits for every save. */
    settle: () => s.queue,
    busy: () => s.saving > 0,
  };
}
