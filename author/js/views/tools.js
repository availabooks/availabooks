// Tools (#/book/<owner>/<repo>/tools): the interactive pieces a chapter can use, from runtime/components.json (bundled as
// gen/components.json). A gallery of the public ones; opening one shows what it's for, an editor for its block (the
// tool's own when its registry entry names one in js/tool-editors/, else the standard one) and the block working, as
// readers will see it, in a one-chapter book built here and shown on the preview site. Nothing is saved: the author
// copies the block, or a request for their AI that carries it.

import { demoBook, demoModules, loadEditor, publicTools, blockProblems } from "../tools.js";
import { fetchTemplate, runBuild, showPreview } from "../preview/host.js";
import { ghostLines } from "../skeleton.js";

const TYPING_PAUSE = 500;
const $ = (id) => document.getElementById(id);

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

/** What the author gives their AI to add a tool: the tool, where to read how it works, and the block as a start. */
export function requestForAi(tool, blockText) {
  return [
    `Please add a "${tool.title}" to my book. Put it in the chapter I name, or ask me which chapter and where if I haven't said.`,
    `First read how it works: get_component with id "${tool.id}" (or the Components part of the writing guide). Turn the tool on in that chapter the way it says.`,
    "Here is the block as I set it up in Author Tools. Use it as the starting point and make its content about my book's subject:",
    "",
    blockText.trim(),
  ].join("\n");
}

/**
 * @param {object} app
 * @param {() => Promise<{ components: object[] }>} app.registry
 * @param {(text: string, kind?: string) => void} app.log
 * @param {(name: string) => Promise<any>} [app.importEditor] - Loads js/tool-editors/<name>.
 */
export function createToolsView(app) {
  const importer = app.importEditor || ((name) => import(`../tool-editors/${name}`));
  let loaded = null; // the public tools, once read
  let open = null; // { tool, text, editor }
  let timer = null;
  let builds = 0;

  async function show() {
    $("tools-detail").hidden = true;
    $("tools-list").hidden = false;
    if (loaded) return renderList();
    $("tools-list").setAttribute("aria-busy", "true");
    $("tools-list").replaceChildren(ghostLines(3));
    try {
      loaded = publicTools(await app.registry());
      renderList();
    } catch (err) {
      $("tools-list").replaceChildren(el("p", "muted", `Couldn't load the tools: ${err.message}`));
      app.log(`Couldn't load the tools: ${err.message}`, "err");
    } finally {
      $("tools-list").removeAttribute("aria-busy");
    }
  }

  function hide() {
    clearTimeout(timer);
    if ($("tools-large").open) $("tools-large").close();
    closeEditor();
  }

  function renderList() {
    const cards = loaded.map((tool) => {
      const card = el("button", "card tool-card");
      card.type = "button";
      card.append(el("h3", null, tool.title), el("p", null, tool.summary), el("p", "muted small", tool.whenToUse || ""));
      card.addEventListener("click", () => openTool(tool));
      return card;
    });
    $("tools-list").replaceChildren(...cards);
    $("tools-status").textContent = `${loaded.length} tools`;
  }

  function closeEditor() {
    open?.editor?.destroy?.();
    open = null;
  }

  async function openTool(tool) {
    closeEditor();
    const mine = { tool, text: tool.example || "", editor: null };
    open = mine;
    $("tools-list").hidden = true;
    $("tools-detail").hidden = false;
    $("tools-detail-title").textContent = tool.title;
    $("tools-when").textContent = tool.whenToUse || tool.summary;
    const needs = [...(tool.requires || []), ...(tool.notes || [])];
    $("tools-needs").textContent = needs.length ? needs.join(" ") : "";
    $("tools-guide").textContent = tool.guide
      ? `Your AI can read the full details in the writing guide: "${tool.guide}".`
      : "Your AI can read how it works in the writing guide's Components section.";
    $("tools-detail").scrollIntoView?.({ block: "start" });
    const editorModule = await loadEditor(tool, importer);
    if (open !== mine) return;
    mine.module = editorModule;
    renderEmbed(mine);
    mine.editor = editorModule.mount($("tools-editor"), { tool, text: mine.text, onChange: (text) => edited(mine, text) });
    runDemo(mine);
  }

  /** The two things to put in the chapter file, shown with Copy buttons. */
  function renderEmbed(mine) {
    const modules = demoModules(mine.tool);
    const box = $("tools-import-box");
    box.hidden = modules.length === 0;
    $("tools-import").textContent = `---\n_$_import: ${modules.join(", ")}\n---`;
    $("tools-import-help").textContent = modules.length
      ? "At the very top of the chapter file, add this. If the file already starts with --- lines, put just the _$_import line between them, and if it already has an _$_import line, add the name to it."
      : "Nothing to do: the book adds this tool by itself.";
    $("tools-block").textContent = mine.text.trim();
    $("tools-prompt").textContent = requestForAi(mine.tool, mine.text);
  }

  function edited(mine, text) {
    mine.text = text;
    renderEmbed(mine);
    clearTimeout(timer);
    timer = setTimeout(() => runDemo(mine), TYPING_PAUSE);
  }

  async function runDemo(mine) {
    const status = $("tools-demo-status");
    const problems = blockProblems(mine.tool, mine.text);
    if (problems.length) {
      status.textContent = problems.join(" ");
      return;
    }
    const run = ++builds;
    $("tools-expand").disabled = true;
    status.textContent = "Building the demo…";
    try {
      const source = demoBook(mine.tool, mine.text);
      const config = JSON.parse(source.texts["config.json"]);
      const template = await fetchTemplate(config);
      const result = await runBuild({ source, template, slug: "tool-demo", target: "pages", clips: {} }, () => {});
      if (run !== builds || open !== mine) return;
      if (result.buildError) throw new Error(result.buildError);
      await showPreview({ iframe: $("tools-frame"), gh: null, source, site: result.site, open: "1.html", scratch: true });
      mine.built = { source, site: result.site };
      if (run === builds && open === mine) {
        status.textContent = "This is how readers will see it. Try it.";
        $("tools-expand").disabled = false;
      }
    } catch (err) {
      if (run === builds) status.textContent = `The demo didn't build: ${err.message}`;
      app.log(`Tool demo failed: ${err.message}`, "err");
    }
  }

  async function copy(text, what) {
    try {
      await navigator.clipboard.writeText(text);
      $("tools-status").textContent = `${what} copied.`;
      app.log(`${what} copied.`, "ok");
    } catch (err) {
      app.log(`Couldn't copy to the clipboard: ${err.message}`, "err");
    }
  }

  $("tools-back").addEventListener("click", (event) => {
    event.preventDefault();
    hide();
    show();
  });
  const large = $("tools-large");
  $("tools-expand").addEventListener("click", async () => {
    if (!open?.built) return;
    $("tools-large-title").textContent = open.tool.title;
    large.showModal();
    try {
      // The same build, in a frame of its own; the reader's place in the small one isn't carried over.
      await showPreview({ iframe: $("tools-large-frame"), gh: null, source: open.built.source, site: open.built.site, open: "1.html", scratch: true });
    } catch (err) {
      large.close();
      $("tools-demo-status").textContent = err.message;
      app.log(`Couldn't show the demo large: ${err.message}`, "err");
    }
  });
  $("tools-large-close").addEventListener("click", () => large.close());
  $("tools-copy-block").addEventListener("click", () => open && copy(open.text.trim() + "\n", "The block"));
  $("tools-copy-import").addEventListener("click", () => open && copy(`${$("tools-import").textContent}\n`, "The line to turn the tool on"));
  $("tools-copy-prompt").addEventListener("click", () => open && copy(requestForAi(open.tool, open.text), "The request for your AI"));
  $("tools-reset").addEventListener("click", () => {
    if (!open) return;
    open.text = open.tool.example || "";
    open.editor?.setText(open.text);
    renderEmbed(open);
    runDemo(open);
  });

  return { show, hide };
}
