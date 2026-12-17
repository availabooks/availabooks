// Editing one chapter's markdown, in a dialog over the book's overview (Edit beside each chapter, and Edit in the
// preview's chapter list), with the file editor (js/file-editor.js): save, reload, see it on GitHub. And Add new
// chapter: a title, and one commit that makes the chapter's file and lists it in config.json, so the next build
// includes it; then the new chapter opens in the editor.

import { createFileEditor } from "./file-editor.js";
import { withNewChapter } from "./book-config.js";

const CHAPTER = /^chapters\/([^/]+\.md)$/i;

/** Chapter files in the order the build reads them (build/book.js listChapters). */
export function chapterPaths(files) {
  return Object.keys(files)
    .filter((path) => CHAPTER.test(path))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" }));
}

/**
 * @param {{
 *   gh: () => any,
 *   log: (text: string, kind?: string) => void,
 *   onSaved?: (info: { repo: string, branch: string, path: string }) => void,
 * }} app onSaved: a chapter was saved or added, so what the overview shows may have changed.
 */
export function createChapterDialog({ gh, log, onSaved = () => {} }) {
  const $ = (id) => document.getElementById(id);
  const dialog = $("chapter-dialog");
  const adder = $("chapter-add");
  const editor = createFileEditor($("chapter-editor"), { gh, log, spellcheck: true, rows: 24, onSaved: (info) => onSaved(info) });
  let adding = null; // { repo, branch } while the add dialog is open

  /** True when there's nothing unsaved, or the author agrees to lose it. */
  function confirmDiscard() {
    return !editor.isDirty() || confirm(`Throw away your unsaved changes to ${editor.path}?`);
  }

  function close() {
    if (!dialog.open || !confirmDiscard()) return false;
    dialog.close();
    editor.clear();
    return true;
  }

  /**
   * Opens a chapter of a book on a branch in the editor.
   * @param {{ where?: string, note?: string }} [options] - where: the branch in words ("In your draft"); note: a
   *   warning to show above the text, such as a co-author's draft changing the same chapter.
   */
  function open(repo, branch, path, title = "", { where = "", note = "" } = {}) {
    if (dialog.open && path === editor.path) return;
    if (dialog.open && !confirmDiscard()) return;
    $("cd-heading").textContent = title || CHAPTER.exec(path)?.[1] || path;
    $("cd-where").textContent = where;
    $("cd-where").hidden = !where;
    $("cd-note").textContent = note;
    $("cd-note").hidden = !note;
    // The editor's own bar names the file and branch.
    const loading = editor.load(repo, branch, path);
    if (!dialog.open) dialog.showModal();
    // The text, once it's there to type in (it's disabled while it loads).
    loading.then(() => {
      if (dialog.open && editor.path === path) dialog.querySelector(".editor-text")?.focus();
    });
  }

  $("cd-close").addEventListener("click", close);
  // Escape: the same as Close, so unsaved writing isn't lost without asking.
  dialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    close();
  });

  // ----- Add new chapter -------------------------------------------------------------------------------

  function setAddStatus(text) {
    $("ca-status").textContent = text;
  }

  function startAdd(repo, branch, { where = "" } = {}) {
    adding = { repo, branch, where };
    $("ca-where").textContent = where ? `${where}.` : `In ${repo}, on ${branch}.`;
    $("ca-title").value = "";
    $("ca-submit").disabled = false;
    setAddStatus("");
    adder.showModal();
    $("ca-title").focus();
  }

  const stopAdd = () => {
    adder.close();
    adding = null;
  };
  $("ca-close").addEventListener("click", stopAdd);
  $("ca-cancel").addEventListener("click", stopAdd);

  $("chapter-add-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!adding) return;
    const { repo, branch, where } = adding;
    const title = $("ca-title").value;
    $("ca-submit").disabled = true;
    setAddStatus("Adding the chapter…");
    let added = null;
    try {
      await gh().commitToBranch(repo, branch, async ({ files, readText }) => {
        const config = await readText("config.json");
        if (config === null) throw new Error(`${branch} has no config.json, so there's no chapter list to add to.`);
        added = withNewChapter(config, title, Object.keys(files));
        return {
          message: `Add the chapter "${title.trim()}" (Author Tools)`,
          putText: { "config.json": added.text, [added.path]: added.markdown },
        };
      });
    } catch (err) {
      $("ca-submit").disabled = false;
      setAddStatus(`Couldn't add it: ${err.message}`);
      log(`Couldn't add a chapter to ${repo} ${branch}: ${err.message}`, "err");
      return;
    }
    log(`Added the chapter "${title.trim()}" (${added.path}) to ${repo} ${branch}.`, "ok");
    stopAdd();
    onSaved({ repo, branch, path: added.path });
    open(repo, branch, added.path, title.trim(), { where });
  });

  return {
    open,
    /** Asks for a new chapter's title, adds it to the book on that branch, and opens it. */
    add: startAdd,
    isDirty: () => editor.isDirty(),
    confirmDiscard,
    /** The chapter open in the editor, with its selection, for the AI's current_view; null when none is. */
    describe: () =>
      dialog.open && editor.path
        ? { path: editor.path, unsaved: editor.isDirty(), ...(editor.selection() ? { selection: editor.selection() } : {}) }
        : null,
    /** Another book is opening, or the author signed out: close without asking (callers asked confirmDiscard first). */
    clear() {
      if (dialog.open) dialog.close();
      if (adder.open) stopAdd();
      editor.clear();
    },
  };
}
