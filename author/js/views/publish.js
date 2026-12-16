// The book's Publish screen: a timeline of what it takes to get the book out
// (js/publish-plan.js). Add the draft's writing to the book, then publish it
// to the author's own cloud: build, check, and put it on a website there, at
// an address shown here. For a book availabooks.org lists, publishing there is
// an option after that, with an authorization code AvailaBooks gives the
// author; publish.availabooks.org checks the code, so readers there get exactly
// the build on the author's cloud. The check's problems stop publishing, told
// in plain words with a fix request and "Publish anyway"; a book that doesn't
// build stops it. Merging a branch on its own is under Technical details (js/app.js).

import { MANUSCRIPT_BRANCH, PUBLISHED_BRANCH, SITE_BRANCH } from "../github.js";
import { buildInfo, mergeIntoManuscript, publishToAvailabooks, publishToCloud, PublishError } from "../publish.js";
import { publishTarget } from "../preview/host.js";
import { requestApproval, watchLive } from "../live-watch.js";
import { changedNote, publishPart, publishTimeline } from "../publish-plan.js";
import { savedAgo } from "../book-home.js";
import { fixRequest, plainReport, problemsHeading } from "../check-words.js";
import { aiLink, chosenAi } from "../ai.js";
import { ghost, ghostLines } from "../skeleton.js";
import { forgetDrafts } from "./book-home.js";

/**
 * @param {object} app
 * @param {() => any} app.gh
 * @param {() => ReturnType<import("../vault.js").createVault>} app.vault
 * @param {(text: string, kind?: string) => void} app.log
 * @param {() => string | null} app.repo
 * @param {() => string | null} app.branch - The branch to publish: the one previewed.
 * @param {() => boolean} app.isBusy
 * @param {(on: boolean) => void} app.busy
 * @param {() => Promise<void>} app.allowWebsites - Connects the cloud again with the "websites" scope (from a click).
 * @param {() => string} app.hubUrl - The author's cloud's address, for its dashboard.
 * @param {(tab: string) => void} app.tab
 * @param {() => void} [app.onPublished] - Something changed on GitHub: refresh what shows it.
 */
export function createPublishView(app) {
  const $ = (id) => document.getElementById(id);
  let facts = null; // { repo, branch, aheadBy, files, manuscript, cloud, cloudReady, staged, published, listed, where }
  // What's happening now, over what's saved: step id -> { state, text?, parts?, extra?, actions? }.
  let overlay = {};
  let overlayRepo = null;
  let running = false;
  let stopLiveWatch = () => {};

  // ----- Pieces --------------------------------------------------------------

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  function link(text, href) {
    const a = el("a", null, text);
    a.href = href;
    a.target = "_blank";
    a.rel = "noopener";
    return a;
  }

  function button(text, onClick, className = "") {
    const b = el("button", className, text);
    b.type = "button";
    b.addEventListener("click", onClick);
    return b;
  }

  async function copy(text, done) {
    try {
      await navigator.clipboard.writeText(text);
      $("pub-copied").textContent = done;
    } catch (err) {
      app.log(`Couldn't copy to the clipboard: ${err.message}`, "err");
      $("pub-copied").textContent = "Your browser didn't let this page copy. The activity log below has the details.";
    }
  }

  const copyAddress = (url) => button("Copy the address", () => copy(url, "Copied the address."), "link-btn");
  const part = (label, state, note = "") => ({ label, state, note });

  // ----- Drawing the timeline -------------------------------------------------

  const MARKS = { done: "✓", warn: "!", fail: "!", locked: "", option: "" };
  const STATE_WORDS = {
    done: "Done",
    warn: "Done, with a note",
    running: "In progress",
    fail: "Stopped",
    locked: "Not yet",
    todo: "Happens next",
    current: "Next",
    option: "Optional",
  };

  /** The code field and button for publishing to availabooks.org. */
  function codeForm(busy) {
    const form = el("form", "pub-code");
    const label = el("label", "field", "Authorization code from AvailaBooks");
    label.htmlFor = "pub-code-input";
    const input = el("input", "text-field mono");
    input.id = "pub-code-input";
    input.autocomplete = "off";
    input.spellcheck = false;
    input.placeholder = "XXXX-XXXX-XXXX-XXXX";
    input.maxLength = 40;
    const go = el("button", "primary", "Publish to availabooks.org");
    go.type = "submit";
    go.id = "pub-publish-go";
    go.disabled = busy;
    form.append(label, input, go);
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      runPublish(input.value);
    });
    return form;
  }

  /** What a step shows when nothing is running: links when it's done, its button when it's next. */
  function settled(step) {
    const extra = [];
    const actions = [];
    const busy = running || app.isBusy();
    const cloud = facts.cloud;
    if (step.id === "cloud") {
      if (step.state === "done") {
        extra.push(el("p", "tl-meta", `Published ${savedAgo(cloud.builtAt)}. At ${cloud.url}`));
        actions.push(link("View your book ↗", cloud.url), copyAddress(cloud.url));
      } else if (step.state === "current") {
        if (cloud) extra.push(el("p", "tl-meta", `Online now: the version published ${savedAgo(cloud.builtAt)}, at ${cloud.url}`));
        if (facts.cloudReady === "allow") {
          const allow = button("Let Author Tools publish", () => allowWebsites(), "primary big");
          allow.id = "pub-allow-go";
          allow.disabled = busy;
          actions.push(allow);
        } else if (facts.cloudReady === "update" || facts.cloudReady === "hosting") {
          if (app.hubUrl()) actions.push(link("Open your cloud's dashboard ↗", app.hubUrl()));
          actions.push(button("Check again", () => refresh(), "secondary"));
        } else {
          const go = button("Publish", () => runCloud(), "primary big");
          go.id = "pub-cloud-go";
          go.disabled = busy;
          actions.push(go);
        }
        if (cloud) actions.push(link("View what's online ↗", cloud.url));
      }
    }
    if (step.id === "publish") {
      if (step.state === "option") extra.push(codeForm(busy));
      else if (step.state === "done") {
        extra.push(el("p", "tl-meta", `At ${facts.where.url}`));
        actions.push(link("View it on availabooks.org ↗", facts.where.url), copyAddress(facts.where.url));
      }
    }
    return { extra, actions };
  }

  function render() {
    if (!facts) return;
    const timeline = publishTimeline(facts);
    $("pub-main").removeAttribute("aria-busy");
    if (!overlay.publish || overlay.publish.state !== "done") $("pub-title").textContent = timeline.title;
    $("pub-intro").textContent =
      "Publishing puts your book online at its own address in your cloud, where anyone can read it. " +
      (facts.listed
        ? "availabooks.org lists this book too: once it's in your cloud, you can publish that same version there with the authorization code AvailaBooks gave you."
        : "Change it as often as you like; readers always see your latest published version.");
    const focused = document.activeElement?.id;
    const typed = $("pub-code-input")?.value || "";
    $("pub-timeline").replaceChildren(
      ...timeline.steps.map((base, i) => {
        const now = overlay[base.id] || {};
        const state = now.state || base.state;
        const li = el("li", `tl-step ${state}`);
        li.dataset.step = base.id;
        if (base.id === timeline.next && !now.state) li.setAttribute("aria-current", "step");
        const node = el("span", "tl-node", state in MARKS ? MARKS[state] : String(i + 1));
        node.setAttribute("aria-hidden", "true");
        const body = el("div", "tl-body");
        const title = el("h3", "tl-title", base.title);
        title.append(el("span", `tl-state ${state}`, STATE_WORDS[state]));
        body.append(title, el("p", "tl-text", now.text ?? base.text));
        if (now.parts?.length) {
          const parts = el("ul", "tl-parts");
          for (const p of now.parts) {
            const item = el("li", `tl-part ${p.state}`);
            const mark = el("span", "tl-part-mark", p.state === "done" ? "✓" : p.state === "fail" ? "!" : "");
            mark.setAttribute("aria-hidden", "true");
            const words = el("span", "tl-part-words");
            words.append(el("span", "tl-part-label", p.label));
            if (p.note) words.append(el("span", "tl-part-note", p.note));
            item.append(mark, words);
            parts.append(item);
          }
          body.append(parts);
        }
        const { extra, actions } = now.state ? { extra: now.extra || [], actions: now.actions || [] } : settled({ ...base, state });
        body.append(...extra);
        if (actions.length) {
          const row = el("div", "tl-actions");
          row.append(...actions);
          body.append(row);
        }
        li.append(node, body);
        return li;
      }),
    );
    if ($("pub-code-input")) $("pub-code-input").value = typed;
    if (focused && $(focused)) $(focused).focus({ preventScroll: true });
  }

  function showLoading() {
    $("pub-main").setAttribute("aria-busy", "true");
    $("pub-title").replaceChildren(ghost("ghost-heading"));
    $("pub-intro").replaceChildren(ghostLines(2));
    $("pub-timeline").replaceChildren(
      ...Array.from({ length: 3 }, () => {
        const li = el("li", "tl-step ghosted");
        li.setAttribute("aria-hidden", "true");
        const body = el("div", "tl-body");
        body.append(ghost("ghost-line", { width: "45%" }), ghostLines(2));
        li.append(el("span", "tl-node"), body);
        return li;
      }),
    );
    $("pub-copied").textContent = "";
  }

  // ----- Where the book stands -----------------------------------------------

  async function load(repo, branch) {
    const gh = app.gh();
    const vault = app.vault();
    const where = await publishTarget(repo, {});
    const listed = where.target === "availabooks";
    const [comparison, manuscript, cloud, support, staged, published] = await Promise.all([
      branch !== MANUSCRIPT_BRANCH ? gh.compare(repo, MANUSCRIPT_BRANCH, branch) : null,
      gh.headSha(repo, MANUSCRIPT_BRANCH),
      vault.connected
        ? vault.loadBookSite(repo).catch((err) => {
            app.log(`Couldn't read where ${repo} is published in your cloud: ${err.message}`, "err");
            return null;
          })
        : null,
      vault.websiteSupport(),
      listed ? buildInfo(gh, repo, SITE_BRANCH) : null,
      listed ? buildInfo(gh, repo, PUBLISHED_BRANCH) : null,
    ]);
    return {
      repo,
      branch,
      aheadBy: comparison?.aheadBy || 0,
      files: comparison?.files || [],
      manuscript,
      cloud,
      cloudReady: support.state,
      staged,
      published,
      listed,
      where,
    };
  }

  async function refresh() {
    const repo = app.repo();
    const branch = app.branch();
    if (!repo || !branch) return;
    if (overlayRepo !== repo) {
      overlay = {};
      overlayRepo = repo;
    }
    if (!facts || facts.repo !== repo) showLoading();
    try {
      const loaded = await load(repo, branch);
      if (app.repo() !== repo) return;
      // Another branch was chosen meanwhile: load that one.
      if (app.branch() !== branch) return refresh();
      facts = loaded;
      render();
    } catch (err) {
      if (app.repo() !== repo) return;
      app.log(`Couldn't find out where ${repo} stands: ${err.message}`, "err");
      $("pub-main").removeAttribute("aria-busy");
      $("pub-title").textContent = "Couldn't load this book";
      $("pub-intro").textContent = err.message;
      $("pub-timeline").replaceChildren(button("Try again", () => refresh(), "link-btn"));
    }
  }

  /** Connects the cloud again with the "websites" scope; the hub's window opens from this click. */
  async function allowWebsites() {
    $("pub-copied").textContent = "";
    try {
      await app.allowWebsites();
      app.log("Your cloud now lets Author Tools publish your books there.", "ok");
    } catch (err) {
      app.log(`Your cloud didn't let Author Tools publish: ${err.message}`, "err");
      $("pub-copied").textContent = err.message;
    }
    await refresh();
  }

  // ----- Publishing to the author's cloud -------------------------------------

  /** The check's problems under the publish step: fix them with the AI, or go ahead anyway. */
  function problemsView(err) {
    const items = plainReport(err.report, err.config || null, err.paths || []);
    const errors = items.filter((item) => item.severity === "error");
    const shown = errors.length ? errors : items;
    const extra = [];
    const list = el("ul", "problems");
    for (const item of shown.slice(0, 6)) {
      const li = el("li", `problem ${item.severity}`);
      li.append(el("strong", null, item.title), el("p", null, item.text));
      list.append(li);
    }
    if (shown.length) extra.push(list);
    if (shown.length > 6) extra.push(el("p", "tl-meta", `And ${shown.length - 6} more: the preview lists them all.`));
    const actions = [];
    const name = aiLink(chosenAi(), facts.repo).name;
    if (shown.length) {
      const ask = fixRequest(shown, { repo: facts.repo, branch: MANUSCRIPT_BRANCH });
      actions.push(button("Copy a fix request for your AI", () => copy(ask, `Copied. Paste it into ${name}.`), "primary"));
    }
    if (err.problems) actions.push(button("Publish anyway", () => runCloud({ ignoreProblems: true }), "secondary"));
    actions.push(button("Back to the preview", () => app.tab("preview"), "link-btn"));
    const it = errors.length === 1 ? "it" : "them";
    return {
      text: err.problems
        ? `${problemsHeading(errors).title}: readers would see ${it} broken. Ask your AI to fix ${it}, then try again; or go ahead as it is.`
        : `The book didn't build, so nothing was published. ${err.message.replace(/^The book didn't build: /, "")}`,
      extra,
      actions,
    };
  }

  async function runCloud({ ignoreProblems = false } = {}) {
    if (running || app.isBusy() || !facts) return;
    const { repo, branch, listed } = facts;
    const merge = publishTimeline(facts).steps.find((s) => s.id === "merge")?.state === "todo";
    running = true;
    stopLiveWatch();
    delete overlay.publish; // a new version: availabooks.org comes after
    app.busy(true);
    $("pub-copied").textContent = "";
    const parts = [
      ...(merge ? [part("Adding the new writing", "todo")] : []),
      part("Building and checking the book", "todo"),
      part("Putting it online in your cloud", "todo"),
      part(listed ? "Saving this version for availabooks.org" : "Saving a record of it in your book's repository", "todo"),
    ];
    const offset = merge ? 1 : 0;
    const PARTS = { build: 0, cloud: 1, save: 2 };
    let current = 0;
    // Part i is happening (or failed): those before it are done.
    const at = (i, state, note = "") => {
      for (let j = 0; j < i; j++) if (parts[j].state !== "done") parts[j] = { ...parts[j], state: "done", note: "" };
      parts[i] = { ...parts[i], state, note };
      current = i;
      overlay.cloud = { state: "running", text: "Publishing your book. Each part shows here as it happens.", parts };
      render();
    };
    let changed = false;
    try {
      if (merge) {
        at(0, "doing");
        const merged = await mergeIntoManuscript(app.gh(), repo, branch);
        changed = true;
        forgetDrafts(repo);
        overlay.merge = { state: "done", text: merged.upToDate ? "Your book already had this writing." : `Added: ${changedNote(facts.files)}.` };
        app.log(`Merged ${branch} into ${MANUSCRIPT_BRANCH} in ${repo}.`, "ok");
      }
      at(offset, "doing");
      let reached = 0;
      const result = await publishToCloud({
        gh: app.gh(),
        vault: app.vault(),
        repo,
        ignoreProblems,
        progress: (text, { detail = false } = {}) => {
          // Building, then the cloud, then saving; never back. A count stays with its part.
          const which = publishPart(text);
          if (which) reached = Math.max(reached, PARTS[which]);
          at(offset + reached, "doing", detail ? text : text.replace(/…$/, ""));
        },
      });
      changed = true;
      for (const warning of result.warnings) app.log(`Warning: ${warning}`);
      app.log(`Published ${repo} (${MANUSCRIPT_BRANCH} ${result.commit.slice(0, 7)}) to your cloud at ${result.url}.`, "ok");
      delete overlay.cloud;
      delete overlay.merge;
    } catch (err) {
      app.log(`Publishing ${repo} stopped: ${err.message}`, "err");
      parts[current] = { ...parts[current], state: "fail", note: err.conflict || err.report ? "" : err.message };
      let view;
      if (err instanceof PublishError && err.report) view = problemsView(err);
      else if (err.conflict) {
        const ask = `Please merge ${MANUSCRIPT_BRANCH} into ${branch} in my book ${repo}, resolve the conflicts so both sets of changes are kept, and save.`;
        view = {
          text: `${branch} and your book both changed the same lines, so they can't be put together automatically. Your AI can combine them.`,
          actions: [button("Copy a request for your AI", () => copy(ask, `Copied. Paste it into ${aiLink(chosenAi(), repo).name}.`), "primary")],
        };
      } else {
        view = {
          text: err.message,
          actions: [
            ...(err.cloud && app.hubUrl() ? [link("Open your cloud's dashboard ↗", app.hubUrl())] : []),
            button("Try again", () => runCloud({ ignoreProblems }), "secondary"),
          ],
        };
      }
      overlay.cloud = { state: "fail", parts, ...view };
    } finally {
      running = false;
      app.busy(false);
      if (changed) app.onPublished?.();
      if (app.repo() === repo) await refresh();
    }
  }

  // ----- Publishing to availabooks.org -------------------------------------

  async function runPublish(code) {
    if (running || app.isBusy() || !facts) return;
    const { repo } = facts;
    if (!String(code || "").trim()) {
      $("pub-copied").textContent = "Type the authorization code AvailaBooks gave you for this book.";
      $("pub-code-input")?.focus();
      return;
    }
    running = true;
    stopLiveWatch();
    app.busy(true);
    $("pub-copied").textContent = "";
    const parts = [part("Checking your code with availabooks.org", "doing"), part("availabooks.org puts it up", "todo")];
    const show = (state, text, extra = {}) => {
      overlay.publish = { state, text, parts: [...parts], ...extra };
      if (app.repo() === repo) render();
    };
    show("running", "Publishing the version in your cloud, exactly as it is.");
    try {
      const result = await publishToAvailabooks({ gh: app.gh(), repo, code, approve: requestApproval });
      const soon = result.deploy === "deploying" || result.deploy === "live";
      parts[0] = { ...parts[0], state: "done", note: result.expires ? `Your code works until ${new Date(result.expires).toLocaleDateString()}.` : "" };
      parts[1] = { ...parts[1], state: "doing", note: `${soon ? "About 2 to 3 minutes" : "Within 30 minutes"}. You can close this page; it keeps going.` };
      show("running", `Readers will find it at ${result.url}.`);
      app.log(`Published ${repo} to availabooks.org; waiting for it to be live at ${result.url}.`, "ok");
      app.onPublished?.();
      stopLiveWatch = watchLive({
        slug: result.slug,
        siteCommit: result.siteCommit,
        onLive: () => {
          app.log(`${repo} is live at ${result.url}.`, "ok");
          if (overlayRepo !== repo) return;
          parts[1] = { ...parts[1], state: "done", note: "" };
          show("done", "Your book is live on availabooks.org too. Readers there have this version.", {
            extra: [el("p", "tl-meta", `At ${result.url}`)],
            actions: [link("View it on availabooks.org ↗", result.url), copyAddress(result.url)],
          });
        },
        onGiveUp: () => {
          app.log(`${repo} isn't live on availabooks.org after 45 minutes. If it still isn't there later, ask AvailaBooks to look at the Deploy availabooks.org workflow.`, "err");
          if (overlayRepo !== repo) return;
          parts[1] = { ...parts[1], state: "fail", note: "It's taking far longer than it should." };
          show("fail", "availabooks.org hasn't put it up after 45 minutes. If it still isn't there later, ask AvailaBooks to look.");
        },
      });
    } catch (err) {
      app.log(`Publishing ${repo} to availabooks.org stopped: ${err.message}`, "err");
      parts[0] = { ...parts[0], state: "fail" };
      const codeProblem = /^code-/.test(err.status || "");
      show("fail", err.message, {
        // A code problem: type it again here.
        extra: codeProblem ? [codeForm(false)] : [],
        actions: codeProblem ? [] : [button("Try again", () => { delete overlay.publish; render(); }, "secondary")],
      });
      if (codeProblem) $("pub-code-input")?.focus();
    } finally {
      running = false;
      app.busy(false);
    }
  }

  $("pub-back").addEventListener("click", (event) => {
    event.preventDefault();
    app.tab("preview");
  });

  return {
    /** The Publish screen is showing: where the book stands, and what's next. Not reloaded while something runs. */
    show() {
      if (running) return render();
      refresh();
    },
    hide() {},
    /** Another book is opening. */
    clear() {
      if (running) return;
      facts = null;
      showLoading();
    },
  };
}
