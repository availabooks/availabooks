// A plain-text editor for one file of a book repository, on one branch:
// config.json and AGENTS.md in Configure, and the chapter being edited in
// Chapters. It builds its own toolbar and <textarea> inside a container.
//
// Saving is one commit to the branch. It refuses when the file changed on
// GitHub since it was loaded (say, an AI assistant pushed to the same branch),
// so nobody's work is overwritten. Line endings are kept as the file had them.

/**
 * @param {HTMLElement} container
 * @param {{
 *   gh: () => ReturnType<import("./github.js").createGitHub>,
 *   log: (text: string, kind?: string) => void,
 *   validate?: (text: string, before: string) => Promise<boolean | void> | boolean | void,
 *   spellcheck?: boolean,
 *   rows?: number,
 *   onSaved?: (info: { repo: string, branch: string, path: string, commitSha: string }) => void,
 * }} options validate throws an Error to refuse with its message, or returns false to cancel quietly.
 */
export function createFileEditor(container, { gh, log, validate = () => {}, spellcheck = false, rows = 18, onSaved = () => {} }) {
  container.classList.add("file-editor");
  container.innerHTML = `
    <div class="editor-bar">
      <code class="editor-path"></code>
      <span class="editor-status hint"></span>
      <span class="editor-actions">
        <a class="editor-github" target="_blank" rel="noopener">on GitHub</a>
        <button type="button" class="editor-reload">Reload</button>
        <button type="button" class="editor-save primary">Save</button>
      </span>
    </div>
    <textarea class="editor-text" rows="${rows}" spellcheck="${spellcheck}" autocomplete="off" autocapitalize="off"></textarea>
    <p class="editor-error error"></p>`;
  const el = (cls) => container.querySelector(`.${cls}`);
  const textarea = el("editor-text");
  const saveButton = el("editor-save");
  const reloadButton = el("editor-reload");
  const status = el("editor-status");
  const error = el("editor-error");

  const file = {
    repo: null,
    branch: null,
    path: null,
    sha: null, // the blob loaded; null for a file that doesn't exist yet
    text: "", // as loaded, with \n line endings (a textarea has no others)
    crlf: false,
  };
  let loads = 0; // the latest load wins
  let saving = false;

  function setStatus(text) {
    status.textContent = text;
  }

  function renderState() {
    const dirty = isDirty();
    container.classList.toggle("dirty", dirty);
    container.hidden = !file.path;
    saveButton.disabled = saving || !file.path || !dirty;
    reloadButton.disabled = saving || !file.path;
    textarea.readOnly = saving;
  }

  function isDirty() {
    return Boolean(file.path) && textarea.value !== file.text;
  }

  async function load(repo, branch, path) {
    const mine = ++loads;
    Object.assign(file, { repo, branch, path });
    el("editor-path").textContent = path;
    el("editor-github").href = `https://github.com/${repo}/blob/${encodeURIComponent(branch)}/${path}`;
    error.textContent = "";
    setStatus("Loading…");
    textarea.value = "";
    file.text = "";
    file.sha = null;
    renderState();
    textarea.disabled = true;
    try {
      const found = await gh().fileAt(repo, path, branch);
      if (mine !== loads) return;
      file.sha = found?.sha ?? null;
      file.crlf = Boolean(found && found.text.includes("\r\n"));
      file.text = found ? found.text.replace(/\r\n/g, "\n") : "";
      textarea.value = file.text;
      setStatus(found ? `on ${branch}` : `There's no ${path} on ${branch} yet; saving makes it.`);
    } catch (err) {
      if (mine !== loads) return;
      error.textContent = err.message;
      setStatus("");
    } finally {
      if (mine === loads) {
        textarea.disabled = false;
        renderState();
      }
    }
  }

  async function save() {
    if (saving || !isDirty()) return;
    const { repo, branch, path, sha } = file;
    const text = textarea.value;
    error.textContent = "";
    try {
      if ((await validate(text, file.text)) === false) return;
    } catch (err) {
      error.textContent = err.message;
      return;
    }
    saving = true;
    renderState();
    setStatus("Saving…");
    try {
      const out = file.crlf ? text.replace(/\n/g, "\r\n") : text;
      const result = await gh().commitToBranch(repo, branch, async ({ files }) => {
        if ((files[path]?.sha ?? null) !== sha) {
          throw new Error(
            `${path} changed on ${branch} since you opened it (someone, or an AI assistant, pushed to it). ` +
              "Copy your edits somewhere, press Reload, and make them again.",
          );
        }
        return { message: `${sha ? "Edit" : "Add"} ${path} (Author Tools)`, putText: { [path]: out } };
      });
      if (file.repo !== repo || file.path !== path || file.branch !== branch) return;
      file.text = text;
      if (result) {
        file.sha = result.files[path] ?? file.sha;
        setStatus(`Saved to ${branch} (${result.commitSha.slice(0, 7)}).`);
        log(`Saved ${path} to ${repo} ${branch} (${result.commitSha.slice(0, 7)}).`, "ok");
        onSaved({ repo, branch, path, commitSha: result.commitSha });
      } else {
        setStatus("Nothing changed.");
      }
    } catch (err) {
      error.textContent = err.message;
      setStatus("");
      log(`Couldn't save ${path}: ${err.message}`, "err");
    } finally {
      saving = false;
      renderState();
    }
  }

  textarea.addEventListener("input", () => {
    renderState();
    if (isDirty()) setStatus("Unsaved changes");
  });
  textarea.addEventListener("keydown", (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
      event.preventDefault();
      save();
    }
  });
  saveButton.addEventListener("click", save);
  reloadButton.addEventListener("click", () => {
    if (isDirty() && !confirm(`Throw away your unsaved changes to ${file.path}?`)) return;
    load(file.repo, file.branch, file.path);
  });
  renderState();

  return {
    load,
    save,
    isDirty,
    get path() {
      return file.path;
    },
    /** The words selected in the editor and the line they start on, or null when nothing is. */
    selection() {
      const { selectionStart: from, selectionEnd: to, value } = textarea;
      if (!file.path || from === to) return null;
      return { text: value.slice(from, to), line: value.slice(0, from).split("\n").length };
    },
    /** Empties the editor (no file). */
    clear() {
      loads++;
      Object.assign(file, { repo: null, branch: null, path: null, sha: null, text: "", crlf: false });
      textarea.value = "";
      error.textContent = "";
      setStatus("");
      renderState();
    },
  };
}
