// A small code editor: Monaco (the editor in VS Code), in the light or dark colors the page is using, loaded from
// jsDelivr the first time one is made. The same pinned version as the book's own code blocks (runtime/system/monaco.js).
// A plain <textarea> shows at once and stays if Monaco can't load (offline, blocked), so editing never waits on it.
//
//   const editor = createCodeEditor(container, { value, language, label, onChange(text) });
//   editor.getValue(); editor.setValue(text); editor.destroy();

const MONACO_BASE = "https://cdn.jsdelivr.net/npm/monaco-editor@0.52.2/min/";
export const LIGHT_THEME = "vs";
export const DARK_THEME = "ab-dark"; // the book pages' dark theme: VS Code's dark with greener comments

/**
 * Whether the page is in dark mode: the page's own choice if it makes one (a data-theme="dark"/"light" or a `dark`
 * class on <html>), else the device's.
 */
export function pageIsDark(doc = document, win = window) {
  const root = doc.documentElement;
  const chosen = root.dataset?.theme;
  if (chosen === "dark") return true;
  if (chosen === "light") return false;
  if (root.classList?.contains("dark")) return true;
  if (root.classList?.contains("light")) return false;
  return Boolean(win.matchMedia?.("(prefers-color-scheme: dark)").matches);
}

let loading = null;

/** Monaco, loaded once; rejects when it can't be. */
export function loadMonaco() {
  loading ??= new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = `${MONACO_BASE}vs/loader.js`;
    script.onerror = () => reject(new Error("Couldn't load the code editor."));
    script.onload = () => {
      window.require.config({ paths: { vs: `${MONACO_BASE}vs` } });
      // Workers must come from this page's origin, so the CDN's worker script is started through a blob.
      window.MonacoEnvironment = {
        getWorkerUrl: () =>
          URL.createObjectURL(
            new Blob([`self.MonacoEnvironment = { baseUrl: '${MONACO_BASE}' }; importScripts('${MONACO_BASE}vs/base/worker/workerMain.js');`], {
              type: "text/javascript",
            }),
          ),
      };
      window.require(["vs/editor/editor.main"], () => {
        window.monaco.editor.defineTheme(DARK_THEME, { base: "vs-dark", inherit: true, rules: [{ token: "comment", foreground: "6a9955" }], colors: {} });
        resolve(window.monaco);
      }, reject);
    };
    document.head.append(script);
  });
  loading.catch(() => {
    loading = null; // try again next time
  });
  return loading;
}

let following = false;

/** Keeps every editor in the page's colors, now and when the page or the device changes. */
function followTheme(monaco) {
  const apply = () => monaco.editor.setTheme(pageIsDark() ? DARK_THEME : LIGHT_THEME);
  apply();
  if (following) return;
  following = true;
  window.matchMedia?.("(prefers-color-scheme: dark)").addEventListener?.("change", apply);
  new MutationObserver(apply).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "class"] });
}

/**
 * @param {HTMLElement} container - Filled with the editor.
 * @param {{ value?: string, language?: string, label?: string, onChange?: (text: string) => void }} options
 */
export function createCodeEditor(container, { value = "", language = "plaintext", label = "", onChange = () => {} } = {}) {
  const box = document.createElement("div");
  box.className = "code-editor";
  const area = document.createElement("textarea");
  area.className = "text-field mono";
  area.spellcheck = false;
  area.rows = Math.min(16, Math.max(5, value.split("\n").length + 1));
  area.value = value;
  if (label) area.setAttribute("aria-label", label);
  area.addEventListener("input", () => onChange(area.value));
  box.append(area);
  container.append(box);

  let editor = null;
  let gone = false;
  let text = value;

  loadMonaco()
    .then((monaco) => {
      if (gone) return;
      text = area.value;
      const host = document.createElement("div");
      host.className = "code-editor-host";
      box.replaceChildren(host);
      editor = monaco.editor.create(host, {
        value: text,
        language,
        ariaLabel: label || undefined,
        automaticLayout: true,
        minimap: { enabled: false },
        scrollBeyondLastLine: false,
        wordWrap: "on",
        fontSize: 13,
        tabSize: 2,
        padding: { top: 8, bottom: 8 },
        overviewRulerLanes: 0,
        renderLineHighlight: "line",
      });
      followTheme(monaco);
      editor.onDidChangeModelContent(() => {
        text = editor.getValue();
        onChange(text);
      });
    })
    .catch(() => {}); // the textarea stays

  return {
    getValue: () => (editor ? editor.getValue() : area.value),
    setValue(next) {
      text = next;
      if (editor) {
        if (editor.getValue() !== next) editor.setValue(next);
      } else area.value = next;
    },
    destroy() {
      gone = true;
      editor?.dispose();
      box.remove();
    },
  };
}
