// Editing in the preview: Author Tools' side (the book page's side is preview-host/public/book-editor.js).
//
// With Edit on, clicking a block in the preview asks here how it can be edited. A paragraph, heading or
// list is edited in place when its HTML turns back into the same markdown (checked with remark, in the
// build worker); a figure's caption is too. Anything else opens as text in the panel beside the preview.
// Each change saves a moment later as one commit to the draft being previewed, changing only that block
// (js/edit-blocks.js): an AI's changes elsewhere in the chapter meanwhile are kept, and if the AI changed
// the same block, the author chooses which to keep.

import {
  comparableHtml,
  insertAfter,
  insertBefore,
  withImports,
  moveBlocks,
  removeBlocks,
  retarget,
  withCalloutKind,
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
import { importModules, toolForBlock } from "../tools.js";

const $ = (id) => document.getElementById(id);

/**
 * @param {{
 *   gh: () => ReturnType<import("../github.js").createGitHub>,
 *   log: (text: string, kind?: string) => void,
 *   frame: () => HTMLIFrameElement,
 *   previewOrigin: string,
 *   built: () => ({ repo: string, branch: string, sha: string, texts: Record<string, string> } | null),
 *   onCommit: (sha: string, change?: { path: string, before: string, after: string }) => void,
 *   showNewWriting: () => void,
 *   tools?: () => Promise<object[]>,
 *   rebuildInBackground?: (opts?: { local?: { path: string, text: string } }) => Promise<void>,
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
    undo: null, // { label }: the last delete, for the panel's Undo
    page: "", // the book page the author is on (/p/<id>/full/1.html), to open on it again after an undo
    restore: false, // the next page that loads goes back to where it was scrolled
    changing: Promise.resolve(), // the typed change being worked out
    history: { where: "", done: [], undone: [] }, // changes saved, for undo and redo: { path, before, after, group, at }
    undoing: false,
    updating: 0, // undos and redos saved whose page is still being built
    stepping: "", // "undo" or "redo": one under way, until the page shows it (another waits)
    addingTool: false, // a tool added and not yet saved and built: another waits until it is
    flushes: new Map(), // id -> resolve, for pages asked to finish what's being typed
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
    if (data.type === "ab-hello") {
      s.page = String(data.page || "");
      tell({ type: "ab-mode", on: s.on, restore: s.restore });
      s.restore = false;
      if (s.stepping) tell({ type: "ab-updating", on: true, text: s.stepping === "redo" ? "Redoing your change…" : "Undoing your change…" });
      // Which blocks are tools, so the page treats each as one block (a click anywhere in it picks the whole tool).
      toolList().then((list) => tell({ type: "ab-tools", selector: toolSelector(list) }));
    }
    if (data.type === "ab-flushed") s.flushes.get(data.id)?.();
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
    else if (data.type === "ab-change") s.changing = change(data).catch((err) => fail(err.message));
    else if (data.type === "ab-new") addParagraph(data);
    else if (data.type === "ab-insert-picture") insertPicture(data).catch((err) => fail(`Couldn't add the picture: ${err.message}`));
    else if (data.type === "ab-title") saveTitle(data);
    else if (data.type === "ab-insert") insertBlock(data);
    else if (data.type === "ab-delete") deleteBlocks(data);
    else if (data.type === "ab-move") moveTo(data);
    else if (data.type === "ab-callout") setCallout(data);
    else if (data.type === "ab-undo" || data.type === "ab-redo") stepHistory(data.type === "ab-redo", { flush: false });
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
    // The chapter's title: what a block added under it goes after.
    const top = /^(.+):top$/.exec(String(key));
    if (top) return { path: top[1], block: { id: "top", text: "", start: -1, top: true } };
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
    let change = null;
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
      change = out.text === latest ? null : { before: latest, after: out.text };
      return out.text === latest ? null : { message, putText: { [path]: out.text } };
    });
    // Typing in one block, a pause after a pause, is one step to undo.
    if (change) record(built, path, change.before, change.after, `type:${key}`);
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
      app.onCommit(result.commitSha, change && { path, before: change.before, after: change.after });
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
      let change = null;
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
        change = { before: latest, after: out.text };
        return { message: `Add a picture to ${chapter} in the preview (Author Tools)`, put: { [file]: sha }, putText: { [path]: out.text } };
      });
      // (Undoing it takes the picture out of the chapter; the file stays in images/.)
      if (change) record(built, path, change.before, change.after, null);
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
      app.onCommit(result.commitSha, change && { path, before: change.before, after: change.after });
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
    // A callout is a box around a blockquote: the page's styles are on `.note blockquote` and the like.
    note: "::: {.note}\n> A note for readers.\n:::",
    tip: "::: {.tip}\n> A tip for readers.\n:::",
    caution: "::: {.caution}\n> Something to be careful about.\n:::",
    term: "::: {.term}\n> **A term**: what it means.\n:::",
    review: "::: {.review}\n> A question to look back on this section.\n:::",
    objectives: "::: {.learning}\nLearning Objectives\n\n::: {.objectives}\n1. First objective.\n2. Second objective.\n3. Third objective.\n:::\n:::",
  };
  const KIND_WORDS = { h2: "a heading", ul: "a list", ol: "steps", table: "a table", quote: "a quotation", objectives: "learning objectives" };

  /** One change to a chapter's markdown, saved as one commit after any save before it. */
  function saveChange({ path, message, edit, done, failed, what, group = null, history = true }) {
    const built = app.built();
    if (!built) return s.queue;
    s.saving++;
    s.error = "";
    render();
    s.queue = s.queue
      .then(async () => {
        let parent = null;
        let change = null;
        const result = await app.gh().commitToBranch(built.repo, built.branch, async ({ readText, commitSha }) => {
          parent = commitSha;
          const latest = await readText(path);
          if (latest === null) throw new Error(`${path} isn't on ${built.branch} any more.`);
          const out = edit(latest);
          if (out.conflict) throw Object.assign(new Error("changed meanwhile"), { conflict: true });
          change = out.text === latest ? null : { before: latest, after: out.text };
          return out.text === latest ? null : { message, putText: { [path]: out.text } };
        });
        if (change && history) record(built, path, change.before, change.after, group);
        s.savedAt = Date.now();
        s.edits++;
        if (result) {
          app.log(`${message.replace(/ \(Author Tools\)$/, "")}: saved on ${built.branch} (${result.commitSha.slice(0, 7)}).`, "ok");
          if (parent && parent !== built.sha) noteNewWriting();
          app.onCommit(result.commitSha, change && { path, before: change.before, after: change.after });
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
    // A tool from the Tools tab ("tool:a-quiz"): its example block, and the chapter's _$_import line to turn it on.
    const tool = typeof kind === "string" && kind.startsWith("tool:") ? (await toolList()).find((t) => t.id === kind.slice(5)) : null;
    const starter = tool ? tool.example.trim() : STARTERS[kind];
    const putBack = () => {
      tell({ type: "ab-put-back", key, what: "insert" });
      if (tool) toolDone();
    };
    // One tool at a time: the next waits until this one is saved and built (the Tool menu is off meanwhile).
    if (tool && s.addingTool) {
      tell({ type: "ab-put-back", key, what: "insert" });
      return fail("Wait a moment: the tool you just added is still getting ready.");
    }
    if (tool) {
      s.addingTool = true;
      renderBar();
    }
    if (!after || !starter || typeof key !== "string") return putBack();
    const anchor = placeAfter(after);
    if (!anchor) return putBack();
    const { path } = after;
    const words = tool ? `the ${tool.title}` : KIND_WORDS[kind] || `a ${kind} box`;
    const imports = tool ? importModules(tool) : [];
    let html;
    try {
      // The page's marks for it: the new block is 0, a box's blocks 0.0, 0.1...
      html = await convertText("html", markBlocks("new", starter));
    } catch (err) {
      fail(`Couldn't add ${words}: ${err.message}`);
      return putBack();
    }
    const edit = (latest) => {
      const out = insertAfter(latest, anchor, starter);
      return out.conflict ? out : withImports(out.text, imports);
    };
    saveChange({
      path,
      what: `add ${words}`,
      message: `Add ${words} to ${chapterOf(path)} in the preview (Author Tools)`,
      edit,
      done: () => {
        const start = anchor.start + anchor.text.split("\n").length + 1;
        const inside = ancestorsOf(path, anchor);
        reflect(path, anchor, anchor.text, `${anchor.text}\n\n${starter}`);
        for (const b of allBlocks(starter)) {
          const id = key + b.id.slice(1);
          s.added.set(id, { path, block: { id, text: b.text, start: start + b.start, ...(b.id === "0" ? { inside } : {}) } });
        }
        if (!tool) tell({ type: "ab-inserted", key, html });
      },
      failed: putBack,
    });
    if (!tool) return;
    // A tool shows in the page at once, while it saves; it works once the page is built again, so the page stays as it
    // is, editable, with a loading sign on the new block, and is replaced when the build is done. The build starts now,
    // from the chapter as the preview has it with this change in.
    const building = buildInBackground(tool.title, { path, edit });
    tell({ type: "ab-inserted", key, html });
    if (!building) return toolDone();
    building.show(key);
    building.done.finally(toolDone);
  }

  function toolDone() {
    s.addingTool = false;
    renderBar();
  }

  /**
   * The page built again without wiping it, starting now: from the chapter as the preview has it with `change` in (while
   * the change saves), and the new page is swapped in once it's saved. `show(key)` puts a loading sign on the block
   * meanwhile.
   */
  function buildInBackground(title, change = null, { updating = false } = {}) {
    if (!app.rebuildInBackground) return null;
    const built = app.built();
    const was = change && built?.texts[change.path];
    const out = typeof was === "string" ? change.edit(was) : null;
    const local = out && !out.conflict ? { path: change.path, text: out.text } : null;
    // With `updating`, the bar says the page is being updated meanwhile (an undo, which shows nothing until then).
    if (updating) {
      s.updating++;
      render();
    }
    const done = app
      .rebuildInBackground({ local })
      .catch((err) => fail(updating ? `Couldn't show the ${title}: ${err.message}` : `Couldn't get the ${title} ready to try: ${err.message}`))
      .finally(() => {
        if (!updating) return;
        s.updating--;
        render();
      });
    return {
      done,
      show(key) {
        tell({ type: "ab-tool-waiting", key, on: true });
        done.finally(() => tell({ type: "ab-tool-waiting", key, on: false }));
      },
    };
  }

  let tools = null;

  /** The tools an author can insert (the public ones in the Tools tab), once read; none if they can't be. */
  async function toolList() {
    tools ??= Promise.resolve(app.tools?.() ?? []).catch(() => []);
    return tools;
  }

  /** A CSS selector for the page's tool blocks: a fence's <pre> (or the div around it), or a div, by its class. */
  function toolSelector(list) {
    const names = list.map((t) => t.block?.name).filter((n) => typeof n === "string" && /^[\w-]+$/.test(n));
    return names.flatMap((n) => [`.${n}`, `:has(> pre.${n})`]).join(", ");
  }

  let toolMenu = false;

  /** Fills the bar's Tool menu, the first time Edit is turned on. */
  async function fillToolMenu() {
    if (toolMenu) return;
    toolMenu = true;
    const list = await toolList();
    for (const tool of list) $("edit-tool").append(Object.assign(document.createElement("option"), { value: `tool:${tool.id}`, textContent: tool.title }));
    $("edit-tool-label").hidden = list.length === 0;
  }

  /** Delete: the blocks go from the chapter (Undo puts them back, with the bar's Undo or ⌘Z). */
  function deleteBlocks({ keys, prevKey, nextKey }) {
    const putBack = () => (keys || []).forEach((key) => tell({ type: "ab-put-back", key, what: "delete" }));
    const found = (keys || []).map((key) => ({ key, ...blockFor(key) }));
    if (!found.length || found.some((f) => !f.block)) return putBack();
    // Never saved (a paragraph added and left empty): there's nothing to take out of the chapter.
    for (const f of found.filter((x) => x.block.pending)) s.added.delete(f.key);
    const real = found.filter((x) => !x.block.pending);
    if (!real.length) return;
    const path = real[0].path;
    if (real.some((f) => f.path !== path)) {
      fail("Those are in different chapters: delete them one chapter at a time.");
      return putBack();
    }
    const first = real[0].block.text.split("\n").find((line) => line.trim() && !/^:::/.test(line)) || "";
    const words = first.replace(/^[#>\s]+|^\s*([-*+]|\d+[.)])\s+|[*_`|]/g, "").trim();
    saveChange({
      path,
      what: "delete that",
      message: `Delete from ${chapterOf(path)} in the preview (Author Tools)`,
      edit: (latest) => removeBlocks(latest, real.map((f) => f.block)),
      done: () => {
        for (const f of real) reflect(path, f.block, f.block.text, "");
        s.undo = { label: real.length > 1 ? `${real.length} blocks` : `“${words.length > 48 ? `${words.slice(0, 46)}…` : words}”` };
        renderUndo();
      },
      failed: putBack,
    });
    // A tool can leave things on the page that aren't in its block (what it drew beside it, or moved elsewhere): the
    // page is built again in the background, from the chapter with the tool taken out, so what's shown is what's saved.
    deletedTools(real).then((tool) => {
      if (tool) buildInBackground(tool.title, { path, edit: (latest) => removeBlocks(latest, real.map((f) => f.block)) });
    });
  }

  /** The first tool among blocks being deleted (or in them), if any. */
  async function deletedTools(found) {
    if (!app.rebuildInBackground) return null;
    const list = await toolList();
    for (const f of found) {
      const tool = toolForBlock(list, f.block.text) || allBlocks(f.block.text).map((b) => toolForBlock(list, b.text)).find(Boolean);
      if (tool) return tool;
    }
    return null;
  }

  function renderUndo() {
    $("edit-undo").hidden = !s.undo || !historyReady() || !s.history.done.length;
    if (s.undo) $("edit-undo-text").textContent = `Deleted ${s.undo.label}.`;
  }

  $("edit-undo-go").addEventListener("click", () => stepHistory(false));

  /** Blocks moved in the page (Up, Down, or dragged): before or after another, keeping their order. */
  function moveTo({ keys, anchorKey, where }) {
    const putBack = () => (keys || []).forEach((key) => tell({ type: "ab-put-back", key, what: "move" }));
    const found = (keys || []).map((key) => blockFor(key));
    const other = blockFor(anchorKey);
    if (!found.length || !other || found.some((f) => !f || f.path !== other.path)) return putBack();
    if (found.some((f) => f.block.pending)) {
      fail("Type something in the new paragraph first, then move it.");
      return putBack();
    }
    let anchor = other.block;
    let side = where === "before" ? "before" : "after";
    if (anchor.pending) {
      anchor = anchorOf(anchor);
      side = "after";
    }
    if (!anchor || anchor.top) return putBack();
    const blocks = found.map((f) => f.block);
    const path = other.path;
    saveChange({
      path,
      what: "move that",
      message: `Move ${blocks.length > 1 ? `${blocks.length} blocks` : "a block"} in ${chapterOf(path)} in the preview (Author Tools)`,
      edit: (latest) => moveBlocks(latest, blocks, anchor, side),
      done: () => {
        const joined = blocks.map((b) => b.text).join("\n\n");
        for (const b of blocks) reflect(path, b, b.text, "");
        reflect(path, anchor, anchor.text, side === "after" ? `${anchor.text}\n\n${joined}` : `${joined}\n\n${anchor.text}`);
        // They're in the boxes their new neighbour is in now.
        const inside = ancestorsOf(path, anchor);
        for (const b of blocks) Object.assign(b, { inside, detached: true });
        tell({ type: "ab-moved", keys });
      },
      failed: putBack,
    });
  }

  /** A callout changed to another kind (note, tip, caution, term, review): its first line. */
  function setCallout({ key, kind, was }) {
    const reset = () => tell({ type: "ab-callout-reset", key, kind: was });
    const found = blockFor(key);
    if (!found || found.block.pending) return reset();
    const text = withCalloutKind(found.block.text, kind);
    if (text === null) {
      fail("That box isn't a callout the page has a kind for, so its kind can't change here.");
      return reset();
    }
    saveChange({
      path: found.path,
      what: "change the callout",
      message: `Change a callout to ${kind} in ${chapterOf(found.path)} in the preview (Author Tools)`,
      edit: (latest) => replaceBlock(latest, found.block, text),
      done: () => {
        reflect(found.path, found.block, found.block.text, text);
        found.block.text = text;
      },
      failed: reset,
    });
  }

  // ----- Undo and redo -------------------------------------------------------------------------------------

  /** Whether the changes remembered are this book's, on the draft shown. */
  function historyReady() {
    const built = app.built();
    return Boolean(built) && s.history.where === `${built.repo}@${built.branch}`;
  }

  /** A change saved: it can be undone. Typing in one block, a pause after a pause, is one step. */
  function record(built, path, before, after, group) {
    if (before === after) return;
    const h = s.history;
    const where = `${built.repo}@${built.branch}`;
    if (h.where !== where) Object.assign(h, { where, done: [], undone: [] });
    const last = h.done.at(-1);
    const now = Date.now();
    if (group && last && last.group === group && last.path === path && now - last.at < 20_000) Object.assign(last, { after, at: now });
    else {
      h.done.push({ path, before, after, group, at: now });
      if (h.done.length > 100) h.done.shift();
    }
    h.undone = [];
    // The note about a delete is about the last change: another change replaces it (a delete sets it again after).
    s.undo = null;
    renderUndo();
    renderBar();
  }

  /** Asks the page to finish what's being typed, so it's saved (and remembered) before an undo. */
  function flush() {
    return new Promise((resolve) => {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const timer = setTimeout(() => {
        s.flushes.delete(id);
        app.log("The preview didn't say what was being typed; going on without it.", "err");
        resolve();
      }, 1500);
      s.flushes.set(id, () => {
        clearTimeout(timer);
        s.flushes.delete(id);
        resolve();
      });
      tell({ type: "ab-flush", id });
    });
  }

  /** Undo (or redo): the last change is made the other way round, saved, and the preview built again where it was. */
  async function stepHistory(redo, { flush: ask = true } = {}) {
    if (s.undoing || s.stepping || !s.on) return;
    if (!historyReady()) {
      s.history.done = [];
      s.history.undone = [];
      return renderBar();
    }
    s.undoing = true;
    // Shown at once, until the page shows the change: an undo is saved, then the page built again, which takes a moment.
    let shownUntil = null;
    stepping(redo ? "redo" : "undo");
    renderBar();
    try {
      if (ask) await flush();
      await s.changing;
      await s.queue;
      const h = s.history;
      const list = redo ? h.undone : h.done;
      const entry = list.pop();
      if (!entry) return;
      const [from, to] = redo ? [entry.before, entry.after] : [entry.after, entry.before];
      let ok = false;
      const edit = (latest) => retarget(latest, from, to);
      // The page is built again in the background, starting now from the chapter as the preview has it with the
      // undo in, and swapped in (where the author was) once the undo is saved.
      const building = app.rebuildInBackground ? buildInBackground(redo ? "redo" : "undo", { path: entry.path, edit }, { updating: true }) : null;
      shownUntil = building?.done || null;
      await saveChange({
        path: entry.path,
        what: redo ? "redo that" : "undo that",
        message: `${redo ? "Redo" : "Undo"} a change to ${chapterOf(entry.path)} in the preview (Author Tools)`,
        edit,
        history: false,
        done: () => {
          ok = true;
        },
      });
      if (!ok) {
        list.push(entry);
        return;
      }
      (redo ? h.done : h.undone).push(entry);
      s.undo = null;
      renderUndo();
      if (!building) {
        // The page is built again from what's saved, and opens where the author was.
        s.restore = true;
        await app.rebuild(s.page.replace(/^\/p\/[^/]+\//, "") || null);
      }
    } catch (err) {
      fail(`Couldn't ${redo ? "redo" : "undo"} that: ${err.message}`);
    } finally {
      s.undoing = false;
      if (shownUntil) shownUntil.finally(() => stepping(""));
      else stepping("");
      renderBar();
    }
  }

  /** An undo or redo under way ("undo", "redo"), or done (""): the bar's buttons and the page say so. */
  function stepping(what) {
    s.stepping = what;
    tell({ type: "ab-updating", on: Boolean(what), text: what === "redo" ? "Redoing your change…" : "Undoing your change…" });
    renderBar();
  }

  // ⌘Z and ⇧⌘Z (Ctrl+Z, Ctrl+Y) here, when nothing in this page is being typed in; in the preview, the page asks.
  window.addEventListener("keydown", (event) => {
    if (!s.on || event.altKey || !(event.metaKey || event.ctrlKey)) return;
    const key = event.key.toLowerCase();
    if (key !== "z" && key !== "y") return;
    if (event.target.closest?.("input, textarea, select, [contenteditable=true]")) return;
    event.preventDefault();
    stepHistory(key === "y" || event.shiftKey);
  });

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
    else if (button.dataset.command === "undo" || button.dataset.command === "redo") stepHistory(button.dataset.command === "redo");
    else if (button.dataset.command) tell({ type: "ab-command", command: button.dataset.command });
  });
  $("edit-callout-type").addEventListener("change", (event) => {
    const kind = event.target.value;
    if (kind && s.on) tell({ type: "ab-command", command: "callout-type", kind });
  });
  $("edit-tool").addEventListener("change", (event) => {
    const kind = event.target.value;
    event.target.value = "";
    if (kind && s.on) tell({ type: "ab-command", command: "insert", kind });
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
    bar.querySelector('[data-command="delete"]').disabled = !t || t.title;
    const ready = historyReady() && !s.undoing && !s.stepping;
    const undo = bar.querySelector('[data-command="undo"]');
    const redo = bar.querySelector('[data-command="redo"]');
    undo.disabled = !ready || !s.history.done.length;
    redo.disabled = !ready || !s.history.undone.length;
    undo.textContent = s.stepping === "undo" ? "↶ Undoing…" : "↶ Undo";
    redo.textContent = s.stepping === "redo" ? "↷ Redoing…" : "↷ Redo";
    undo.classList.toggle("is-working", s.stepping === "undo");
    redo.classList.toggle("is-working", s.stepping === "redo");
    const type = $("edit-callout-type");
    type.disabled = !t?.callout;
    $("edit-tool").disabled = s.addingTool;
    $("edit-tool-label").title = s.addingTool
      ? "Getting the tool you just added ready: you can add another when it's done"
      : "An interactive tool, such as a quiz or a code editor (see the Tools tab)";
    type.value = t?.callout || "";
    bar.title = t?.title
      ? "New things go under the chapter's title"
      : t
        ? `New things go after ${t.count > 1 ? `the last of the ${t.count} selected` : `“${t.label}”`}`
        : "New things go at the end of the chapter: select something to add after it";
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
    const before = allowed.block.text;
    closeText();
    // The page shows the change at once, roughly as it'll be (Read builds it exactly), while the save goes out; if the
    // save fails the page goes back to what it was. A part emptied out is removed only once it's saved.
    const tool = next && next !== before && app.rebuildInBackground ? toolForBlock(await toolList(), next) : null;
    const block = allowed.block;
    const saving = save(key, allowed.path, block, next);
    const building = tool
      ? buildInBackground(tool.title, block.pending ? null : { path: allowed.path, edit: (latest) => replaceBlock(latest, block, next) })
      : null;
    let shown = false;
    if (next) {
      try {
        tell({ type: "ab-replace", key, html: await convertText("html", next) });
        shown = true;
        // A tool works only once the page is built again: the page says so on it until the new page is swapped in.
        if (building) building.show(key);
      } catch (err) {
        app.log(`Couldn't show the edit on the page: ${err.message}`, "err");
      }
    }
    await saving;
    const saved = !s.conflict && !s.error && allowed.block.text === next;
    if (saved && !next) {
      try {
        tell({ type: "ab-replace", key, html: "" });
      } catch (err) {
        app.log(`Couldn't show the edit on the page: ${err.message}`, "err");
      }
    } else if (!saved && shown) {
      // Not saved: the page shows what's in the chapter again.
      try {
        tell({ type: "ab-replace", key, html: await convertText("html", before) });
      } catch (err) {
        app.log(`Couldn't put the page back: ${err.message}`, "err");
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
    else if (s.updating) status.textContent = "Saved · updating the page…";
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
      if (on) fillToolMenu();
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
      // A delete can still be undone once the page is built again (after a tool is deleted, it always is): the
      // "Deleted … Undo" note stays while the change is still the last one to undo, here.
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
    /** The book page the author is on, as a preview opens on it (and the next page that loads goes back to where it was scrolled). */
    keepPlace() {
      s.restore = true;
      return s.page.replace(/^\/p\/[^/]+\//, "") || null;
    },
    /** Waits for every save. */
    settle: () => s.queue,
    busy: () => s.saving > 0,
    /** A change of the author's own is waiting on a choice (the AI changed the same part). */
    get conflicted() {
      return Boolean(s.conflict);
    },
    /**
     * Puts back what the AI changed: a block's words as they were, saved as an edit of the author's, and the preview built
     * again where it was. Says whether it was done.
     */
    async revert({ path, before, after }) {
      let ok = false;
      await saveChange({
        path,
        what: "undo your AI's change",
        message: `Undo your AI's change to ${chapterOf(path)} in the preview (Author Tools)`,
        edit: (latest) => retarget(latest, after, before),
        history: false,
        done: () => {
          ok = true;
        },
      });
      if (ok) {
        s.restore = true;
        await app.rebuild(s.page.replace(/^\/p\/[^/]+\//, "") || null);
      }
      return ok;
    },
  };
}
