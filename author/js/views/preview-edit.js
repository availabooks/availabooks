// Editing in the preview: Author Tools' side (the book page's side is preview-host/public/book-editor.js).
//
// With Edit on, clicking a block in the preview asks here how it can be edited. A paragraph, heading or
// list is edited in place when its HTML turns back into the same markdown (checked with pandoc, in the
// build worker); a figure's caption is too. Anything else opens as text in the panel beside the preview.
// Each change saves a moment later as one commit to the draft being previewed, changing only that block
// (js/edit-blocks.js): an AI's changes elsewhere in the chapter meanwhile are kept, and if the AI changed
// the same block, the author chooses which to keep.

import { comparableHtml, insertAfter, parseFigure, replaceBlock, restoreAtoms, allBlocks, withFigure, atomSources } from "../edit-blocks.js";
import { convertText } from "../preview/host.js";
import { savedAgo } from "./settings.js";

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
    const block = { id: key, text: "", start: after.block.start + 1, pending: true, after: after.block };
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
  async function insertPicture({ afterKey, key, blob, name, caption }) {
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
      const anchor = after.block.pending ? anchorOf(after.block) : after.block;
      const result = await app.gh().commitToBranch(built.repo, built.branch, async ({ files, readText }) => {
        const latest = await readText(path);
        if (latest === null) throw new Error(`${path} isn't on ${built.branch} any more.`);
        // A name no other picture has.
        file = `images/${pictureName(name, ext)}`;
        for (let n = 2; files[file]; n++) file = `images/${pictureName(name, ext).replace(/\.(\w+)$/, `-${n}.$1`)}`;
        figure = `![${words}](${file})`;
        const out = insertAfter(latest, anchor, figure);
        if (out.conflict) throw new Error("the paragraph before it changed meanwhile, so it isn't clear where the picture goes. Try again");
        return { message: `Add a picture to ${chapter} in the preview (Author Tools)`, put: { [file]: sha }, putText: { [path]: out.text } };
      });
      const block = { id: key, text: figure, start: anchor.start + 1 };
      s.added.set(key, { path, block });
      s.savedAt = Date.now();
      s.edits++;
      app.log(`Added ${file} to ${path} on ${built.branch} (${result.commitSha.slice(0, 7)}).`, "ok");
      app.onCommit(result.commitSha);
      tell({ type: "ab-picture-saved", key });
    });
    s.queue = done
      .catch((err) => fail(`Couldn't add the picture: ${err.message}`))
      .finally(() => {
        s.saving--;
        render();
      });
    return s.queue;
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
    } else status.textContent = "Click a paragraph, heading, list or caption to change it.";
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
