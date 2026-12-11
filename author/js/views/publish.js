// The book's Publish screen: a timeline of what it takes to get the book out
// (js/publish-plan.js), each step unlocking the next. Add the draft's writing
// to the book and make the review copy (build, check, save to the site branch,
// and wait for GitHub Pages to put it up); then, for a book availabooks.org
// lists, publish that copy there and wait until it's live. The author sees
// each part as it happens and what to press next. The check's problems stop
// the review copy, told in plain words with a fix request and "Make it
// anyway"; a book that doesn't build stops it. The separate merge, stage and
// publish steps are still below, under Technical details (js/app.js).

import { MANUSCRIPT_BRANCH, PUBLISHED_BRANCH, SITE_BRANCH } from "../github.js";
import { buildInfo, mergeIntoManuscript, publishStaged, PublishError, stage } from "../publish.js";
import { pagesUrl, publishTarget } from "../preview/host.js";
import { requestDeploy, watchLive } from "../live-watch.js";
import { PAGES_WORKFLOW } from "../instructions.js";
import { changedNote, publishTimeline, stageStep } from "../publish-plan.js";
import { savedAgo } from "../book-home.js";
import { fixRequest, plainReport, problemsHeading } from "../check-words.js";
import { aiLink, chosenAi } from "../ai.js";
import { ghost, ghostLines } from "../skeleton.js";
import { forgetDrafts } from "./book-home.js";

// GitHub Pages usually takes a minute or two; past this, say it's still going and stop waiting.
const PAGES_WAIT_MS = 15 * 60_000;
const PAGES_POLL_MS = 10_000;

/**
 * @param {object} app
 * @param {() => any} app.gh
 * @param {(text: string, kind?: string) => void} app.log
 * @param {() => string | null} app.repo
 * @param {() => string | null} app.branch - The branch to publish: the one previewed.
 * @param {() => boolean} app.isBusy
 * @param {(on: boolean) => void} app.busy
 * @param {() => Promise<object>} app.bundle - gen/instructions.json, for staging.
 * @param {(tab: string) => void} app.tab
 * @param {() => void} [app.onPublished] - Something changed on GitHub: refresh what shows it.
 */
export function createPublishView(app) {
  const $ = (id) => document.getElementById(id);
  let facts = null; // { repo, branch, aheadBy, files, manuscript, staged, published, listed, where, pagesRun }
  // What's happening now, over what GitHub says: step id -> { state, text?, parts?, extra?, actions? }.
  let overlay = {};
  let overlayRepo = null;
  let running = false;
  let visible = false;
  let pollTimer = null;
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
  const reviewUrl = () => pagesUrl(facts.repo);
  const part = (label, state, note = "") => ({ label, state, note });

  // ----- Drawing the timeline -------------------------------------------------

  const MARKS = { done: "✓", warn: "!", fail: "!", locked: "" };
  const STATE_WORDS = {
    done: "Done",
    warn: "Done, with a note",
    waiting: "In progress",
    running: "In progress",
    fail: "Stopped",
    locked: "Not yet",
    todo: "Happens next",
    current: "Next",
  };

  /** What a step shows when nothing is running: links when it's done, its button when it's next. */
  function settled(step) {
    const extra = [];
    const actions = [];
    const busy = running || app.isBusy();
    if (step.id === "stage") {
      if (step.state === "done" || step.state === "warn") {
        const when = facts.staged?.builtAt ? `Made ${savedAgo(facts.staged.builtAt)}. ` : "";
        extra.push(el("p", "tl-meta", `${when}At ${reviewUrl()}`));
        actions.push(link(facts.listed ? "Open the review copy ↗" : "View your book ↗", reviewUrl()), copyAddress(reviewUrl()));
        if (step.state === "warn" && facts.pagesRun?.url) actions.push(link("See what GitHub said ↗", facts.pagesRun.url));
        if (step.state === "warn") actions.push(button("Make it again", () => runStage(), "secondary"));
      } else if (step.state === "current") {
        const go = button(facts.listed ? "Make the review copy" : "Publish", () => runStage(), "primary big");
        go.id = "pub-stage-go";
        go.disabled = busy;
        actions.push(go);
        if (facts.pagesRun?.url && facts.pagesRun.conclusion && facts.pagesRun.conclusion !== "success") {
          actions.push(link("See what GitHub said ↗", facts.pagesRun.url));
        }
      }
    }
    if (step.id === "publish") {
      if (step.state === "current") {
        const go = button("Publish to availabooks.org", () => runPublish(), "primary big");
        go.id = "pub-publish-go";
        go.disabled = busy;
        actions.push(go);
      } else if (step.state === "done") {
        extra.push(el("p", "tl-meta", `At ${facts.where.url}`));
        actions.push(link("View your book ↗", facts.where.url), copyAddress(facts.where.url));
      }
    }
    return { extra, actions };
  }

  function render() {
    if (!facts) return;
    const timeline = publishTimeline(facts);
    $("pub-main").removeAttribute("aria-busy");
    if (!overlay.publish || overlay.publish.state !== "done") $("pub-title").textContent = timeline.title;
    $("pub-intro").textContent = facts.listed
      ? "First make a review copy and read it through. When it looks right, publish it to availabooks.org: readers get exactly that copy."
      : `Your book is at its own web address, ${reviewUrl()}. Publishing builds it and puts the new writing there.`;
    const focused = document.activeElement?.id;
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
    if (focused && $(focused)) $(focused).focus({ preventScroll: true });
    watchPages(timeline);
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
    const where = await publishTarget(repo, {});
    const listed = where.target === "availabooks";
    const [comparison, manuscript, staged, published, runs] = await Promise.all([
      branch !== MANUSCRIPT_BRANCH ? gh.compare(repo, MANUSCRIPT_BRANCH, branch) : null,
      gh.headSha(repo, MANUSCRIPT_BRANCH),
      buildInfo(gh, repo, SITE_BRANCH),
      listed ? buildInfo(gh, repo, PUBLISHED_BRANCH) : null,
      gh.workflowRuns(repo, PAGES_WORKFLOW, 1).catch((err) => {
        app.log(`Couldn't read ${repo}'s GitHub Pages runs: ${err.message}`, "err");
        return [];
      }),
    ]);
    return {
      repo,
      branch,
      aheadBy: comparison?.aheadBy || 0,
      files: comparison?.files || [],
      manuscript,
      staged,
      published,
      listed,
      where,
      pagesRun: runs[0] || null,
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

  /** While GitHub Pages is putting a copy up (seen on arrival, not started here), look again every few seconds. */
  function watchPages(timeline) {
    clearTimeout(pollTimer);
    const waiting = timeline.steps.some((s) => s.state === "waiting") && !overlay.stage;
    if (!waiting || !visible || running) return;
    pollTimer = setTimeout(() => refresh().catch((err) => console.warn("Couldn't look at GitHub Pages again:", err)), PAGES_POLL_MS);
  }

  // ----- Making the review copy ----------------------------------------------

  /** Waits for the GitHub Pages run started after `since`: true when it's up, false when it's still going. */
  async function waitForPages(repo, since) {
    const started = Date.now();
    while (Date.now() - started < PAGES_WAIT_MS) {
      await new Promise((resolve) => setTimeout(resolve, PAGES_POLL_MS));
      let runs;
      try {
        runs = await app.gh().workflowRuns(repo, PAGES_WORKFLOW, 3);
      } catch (err) {
        console.warn(`Couldn't check ${repo}'s GitHub Pages run; trying again:`, err);
        continue;
      }
      const run = runs.find((r) => Date.parse(r.createdAt) >= since - 60_000);
      if (!run || run.status !== "completed") continue;
      if (run.conclusion === "success") return true;
      throw new PublishError("GitHub Pages couldn't put it up. Often making it again is enough.", { runUrl: run.url });
    }
    return false;
  }

  /** The check's problems under the review copy step: fix them with the AI, or go ahead anyway. */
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
    if (err.problems) actions.push(button(facts.listed ? "Make it anyway" : "Publish anyway", () => runStage({ ignoreProblems: true }), "secondary"));
    actions.push(button("Back to the preview", () => app.tab("preview"), "link-btn"));
    const it = errors.length === 1 ? "it" : "them";
    return {
      text: err.problems
        ? `${problemsHeading(errors).title}: readers would see ${it} broken. Ask your AI to fix ${it}, then try again; or go ahead as it is.`
        : `The book didn't build, so nothing was made. ${err.message.replace(/^The book didn't build: /, "")}`,
      extra,
      actions,
    };
  }

  async function runStage({ ignoreProblems = false } = {}) {
    if (running || app.isBusy() || !facts) return;
    const { repo, branch, listed } = facts;
    const merge = publishTimeline(facts).steps.find((s) => s.id === "merge")?.state === "todo";
    running = true;
    stopLiveWatch();
    delete overlay.publish; // a new copy: publishing it comes after
    app.busy(true);
    $("pub-copied").textContent = "";
    const parts = [
      ...(merge ? [part("Adding the new writing", "todo")] : []),
      part("Building and checking the book", "todo"),
      part(listed ? "Saving the review copy" : "Saving the book", "todo"),
      part("Putting it up on GitHub Pages", "todo"),
    ];
    const offset = merge ? 1 : 0;
    let current = 0;
    // Part i is happening (or failed): those before it are done.
    const at = (i, state, note = "") => {
      for (let j = 0; j < i; j++) if (parts[j].state !== "done") parts[j] = { ...parts[j], state: "done", note: "" };
      parts[i] = { ...parts[i], state, note };
      current = i;
      overlay.stage = { state: "running", text: `Making ${listed ? "the review copy" : "your book"}. Each part shows here as it happens.`, parts };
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
      const since = Date.now();
      let saving = 0;
      const staged = await stage({
        gh: app.gh(),
        repo,
        bundle: await app.bundle(),
        ignoreProblems,
        progress: (text, { detail = false } = {}) => {
          // Building until the check is done, then saving; never back.
          saving = Math.max(saving, stageStep(text) === "save" ? 1 : 0);
          at(offset + saving, "doing", detail ? text : text.replace(/…$/, ""));
        },
      });
      changed = true;
      const { errors, warnings } = staged.report;
      const left = errors
        ? `Made with ${errors} problem${errors === 1 ? "" : "s"} left as ${errors === 1 ? "it is" : "they are"}`
        : warnings
          ? `${warnings} thing${warnings === 1 ? "" : "s"} to look at, none that stop it`
          : "";
      for (const warning of staged.warnings) app.log(`Warning: ${warning}`);
      app.log(`Staged ${repo} from ${MANUSCRIPT_BRANCH} ${staged.commit.slice(0, 7)}.`, "ok");
      if (!staged.stagedUrl) {
        // A listed book can still be published without its GitHub Pages copy; the timeline says so.
        throw new PublishError(staged.warnings.join(" ") || "GitHub Pages didn't start putting it up.", { canPublish: listed });
      }
      at(offset + 2, "doing", "Usually a minute or two. You can close this page; it keeps going.");
      parts[offset] = { ...parts[offset], note: left };
      render();
      const ready = await waitForPages(repo, since);
      if (ready) {
        parts[offset + 2] = { ...parts[offset + 2], state: "done", note: "" };
        delete overlay.stage;
      } else {
        at(offset + 2, "doing", "Still going: GitHub is slow today. Look again in a few minutes.");
        delete overlay.stage; // the timeline shows GitHub still at it, and looks again by itself
      }
      delete overlay.merge;
    } catch (err) {
      app.log(`${listed ? "Making the review copy of" : "Publishing"} ${repo} stopped: ${err.message}`, "err");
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
          text: err.canPublish ? `${err.message} The review copy is saved, so you can still publish it.` : err.message,
          actions: [...(err.runUrl ? [link("See what GitHub said ↗", err.runUrl)] : []), button("Try again", () => runStage(), "secondary")],
        };
      }
      overlay.stage = { state: "fail", parts, ...view };
      if (err.canPublish) delete overlay.stage;
    } finally {
      running = false;
      app.busy(false);
      if (changed) app.onPublished?.();
      if (app.repo() === repo) {
        await refresh();
        // The next thing to press, in view.
        const next = $("pub-publish-go");
        if (next && !overlay.stage) {
          next.scrollIntoView({ behavior: "smooth", block: "center" });
          next.focus({ preventScroll: true });
        }
      }
    }
  }

  // ----- Publishing to availabooks.org -------------------------------------

  async function runPublish() {
    if (running || app.isBusy() || !facts) return;
    const { repo } = facts;
    running = true;
    stopLiveWatch();
    app.busy(true);
    $("pub-copied").textContent = "";
    const parts = [part("Pointing availabooks.org at the review copy", "doing"), part("availabooks.org puts it up", "todo")];
    const show = (state, text, extra = {}) => {
      overlay.publish = { state, text, parts: [...parts], ...extra };
      if (app.repo() === repo) render();
    };
    show("running", "Publishing the review copy, exactly as it is.");
    try {
      const result = await publishStaged({ gh: app.gh(), repo });
      const deploy = await requestDeploy(repo);
      const soon = deploy === "deploying" || deploy === "live";
      if (!soon) app.log(`availabooks.org's publisher answered "${deploy}"; its scheduled check will deploy the book instead, within 30 minutes.`);
      parts[0] = { ...parts[0], state: "done" };
      parts[1] = {
        ...parts[1],
        state: "doing",
        note: `${soon ? "About 2 to 3 minutes" : "Within 30 minutes"}. You can close this page; it keeps going.`,
      };
      show("running", `Readers will find it at ${result.url}.`);
      app.log(`Published ${repo}; waiting for it to be live at ${result.url}.`, "ok");
      app.onPublished?.();
      stopLiveWatch = watchLive({
        slug: result.slug,
        siteCommit: result.siteCommit,
        onLive: () => {
          app.log(`${repo} is live at ${result.url}.`, "ok");
          if (overlayRepo !== repo) return;
          parts[1] = { ...parts[1], state: "done", note: "" };
          show("done", "Your book is live. Readers on availabooks.org have this version.", {
            extra: [el("p", "tl-meta", `At ${result.url}`)],
            actions: [link("View your book ↗", result.url), copyAddress(result.url)],
          });
          if (app.repo() === repo) $("pub-title").textContent = "Your book is live";
        },
        onGiveUp: () => {
          app.log(
            `${repo} isn't live on availabooks.org after 45 minutes. If it still isn't there later, ask AvailaBooks to look at the Deploy availabooks.org workflow.`,
            "err",
          );
          if (overlayRepo !== repo) return;
          parts[1] = { ...parts[1], state: "fail", note: "It's taking far longer than it should." };
          show("fail", "availabooks.org hasn't put it up after 45 minutes. If it still isn't there later, ask AvailaBooks to look.");
        },
      });
    } catch (err) {
      app.log(`Publishing ${repo} stopped: ${err.message}`, "err");
      parts[0] = { ...parts[0], state: "fail" };
      show("fail", err.message, { actions: [button("Try again", () => runPublish(), "secondary")] });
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
      visible = true;
      if (running) return render();
      refresh();
    },
    hide() {
      visible = false;
      clearTimeout(pollTimer);
    },
    /** Another book is opening. */
    clear() {
      if (running) return;
      facts = null;
      showLoading();
    },
  };
}
