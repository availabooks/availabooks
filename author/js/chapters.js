// The Chapters tab: the chosen branch's chapters/*.md, each opened in a file
// editor (js/file-editor.js) to change it directly, and New chapter.

import { createFileEditor } from "./file-editor.js";

const CHAPTER = /^chapters\/([^/]+\.md)$/i;
const NEW_NAME = /^[\w.-]+\.md$/;

/** Chapter files in the order the build reads them (build/book.js listChapters). */
export function chapterPaths(files) {
  return Object.keys(files)
    .filter((path) => CHAPTER.test(path))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" }));
}

/**
 * @param {{ gh: () => any, log: (text: string, kind?: string) => void, onSaved?: () => void }} app
 */
export function createChaptersPanel({ gh, log, onSaved = () => {} }) {
  const $ = (id) => document.getElementById(id);
  const editor = createFileEditor($("chapter-editor"), { gh, log, spellcheck: true, rows: 28, onSaved });
  const shown = { repo: null, branch: null, paths: [] };
  const lastOpened = new Map(); // repo -> path

  function setStatus(text) {
    $("chapters-status").textContent = text;
  }

  function renderList() {
    const list = $("chapter-list");
    list.innerHTML = "";
    for (const path of shown.paths) {
      const li = document.createElement("li");
      const button = document.createElement("button");
      button.type = "button";
      button.className = "chapter-item";
      button.textContent = CHAPTER.exec(path)[1];
      if (path === editor.path) button.classList.add("active");
      button.addEventListener("click", () => openChapter(path));
      li.appendChild(button);
      list.appendChild(li);
    }
  }

  function openChapter(path) {
    if (path === editor.path) return;
    if (!confirmDiscard()) return;
    lastOpened.set(shown.repo, path);
    editor.load(shown.repo, shown.branch, path);
    renderList();
  }

  /** True when there's nothing unsaved, or the author agrees to lose it. */
  function confirmDiscard() {
    return !editor.isDirty() || confirm(`Throw away your unsaved changes to ${editor.path}?`);
  }

  /**
   * Lists the branch's chapters and reopens the last chapter if it's still
   * there. Unsaved edits are lost: callers ask confirmDiscard() first.
   */
  async function show(repo, branch) {
    setStatus("Loading…");
    let files;
    try {
      ({ files } = await gh().branchFiles(repo, branch));
    } catch (err) {
      setStatus(err.message);
      return;
    }
    Object.assign(shown, { repo, branch, paths: chapterPaths(files) });
    setStatus(shown.paths.length ? `${shown.paths.length} chapter file(s) on ${branch}.` : `No chapter files on ${branch} yet.`);
    const keep = lastOpened.get(repo);
    if (keep && shown.paths.includes(keep)) {
      editor.load(repo, branch, keep);
    } else {
      editor.clear();
    }
    renderList();
  }

  $("chapter-new").addEventListener("click", async () => {
    const { repo, branch } = shown;
    if (!repo || !confirmDiscard()) return;
    const name = (prompt("File name for the new chapter, such as 03-results.md. Chapters are read in file-name order.") || "").trim();
    if (!name) return;
    if (!NEW_NAME.test(name)) {
      setStatus(`"${name}" won't do: use letters, numbers, dots, dashes and underscores, ending in .md.`);
      return;
    }
    const path = `chapters/${name}`;
    setStatus(`Adding ${path}…`);
    try {
      await gh().commitToBranch(repo, branch, async ({ files }) => {
        if (files[path]) throw new Error(`${path} already exists on ${branch}.`);
        return { message: `Add ${path} (Author Tools)`, putText: { [path]: "Coming soon.\n" } };
      });
      log(`Added ${path} to ${repo} ${branch}.`, "ok");
      lastOpened.set(repo, path);
      await show(repo, branch);
      setStatus(
        `Added ${path}. To put it in the book, add it to the chapters list in config.json (step 3), ` +
          `with an "id" its file name ends with.`,
      );
      onSaved();
    } catch (err) {
      setStatus(err.message);
      log(`Couldn't add ${path}: ${err.message}`, "err");
    }
  });

  return {
    show,
    /**
     * The chapter to open in this book's chapters (Edit on the overview): now, when they're already shown on
     * that branch, else when show() next loads them.
     */
    prefer(repo, path, branch) {
      lastOpened.set(repo, path);
      if (shown.repo === repo && shown.branch === branch && shown.paths.includes(path) && path !== editor.path && confirmDiscard()) {
        editor.load(repo, shown.branch, path);
        renderList();
      }
    },
    isDirty: () => editor.isDirty(),
    /** The file open in the editor, with its selection, for the AI's current_view; null when none is. */
    describe: () => (editor.path ? { path: editor.path, unsaved: editor.isDirty(), ...(editor.selection() ? { selection: editor.selection() } : {}) } : null),
    confirmDiscard,
    clear() {
      Object.assign(shown, { repo: null, branch: null, paths: [] });
      editor.clear();
      renderList();
      setStatus("");
    },
  };
}
