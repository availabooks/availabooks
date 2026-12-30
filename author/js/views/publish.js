// The book's Publish screen: a timeline of what it takes to get the book out
// (js/publish-plan.js). Add the draft to the manuscript (js/views/drafts.js, which asks about files both
// changed), then stage the manuscript:
// build, check, save the build to the site branch and put a review copy on the
// book's GitHub Pages. Then publish exactly that staged version: to
// availabooks.org for a book an AvailaBooks admin authorized (at
// admin.availabooks.org; publish.availabooks.org checks the authorization),
// otherwise to a website in the author's own cloud. The check's problems stop
// staging, told in plain words with a fix request and "Stage anyway"; a book
// that doesn't build stops it. Merging a branch on its own is under Technical
// details (js/app.js).

import { MANUSCRIPT_BRANCH, PUBLISHED_BRANCH, SITE_BRANCH } from "../github.js";
import { buildInfo, publishStagedToCloud, publishToAvailabooks, PublishError, stage } from "../publish.js";
import { pagesUrl, publishTarget } from "../preview/host.js";
import { liveCommit, requestApproval, watchLive } from "../live-watch.js";
import { changedNote, cloudPart, publishTimeline, stagePart, whereItIs } from "../publish-plan.js";
import { isCoauthorsDraft } from "../drafts.js";
import { savedAgo } from "../book-home.js";
import { fixRequest, plainReport, problemsHeading } from "../check-words.js";
import { aiLink, chosenAi } from "../ai.js";
import { ghost, ghostLines } from "../skeleton.js";
import { forgetDrafts } from "./book-home.js";

/**
 * @param {object} app
 * @param {() => any} app.gh
 * @param {ReturnType<import("./drafts.js").createDraftFlow>} app.drafts - Adds a draft to the manuscript, asking about conflicts.
 * @param {() => ReturnType<import("../vault.js").createVault>} app.vault
 * @param {(text: string, kind?: string) => void} app.log
 * @param {() => string | null} app.repo
 * @param {() => string | null} app.login - The signed-in GitHub account.
 * @param {() => string | null} app.branch - The branch to publish: the one previewed.
 * @param {() => Promise<object>} app.bundle - gen/instructions.json, for staging (the GitHub Pages workflow).
 * @param {() => boolean} app.isBusy
 * @param {(on: boolean) => void} app.busy
 * @param {() => Promise<void>} app.allowWebsites - Connects the cloud again with the "websites" scope (from a click).
 * @param {() => string} app.hubUrl - The author's cloud's address, for its dashboard.
 * @param {(tab: string) => void} app.tab
 * @param {() => void} [app.onPublished] - Something changed on GitHub: refresh what shows it.
 */
export function createPublishView(app) {
  const $ = (id) => document.getElementById(id);
  let facts = null; // { repo, branch, aheadBy, files, theirs, manuscript, staged, stagedUrl, listed, published, live, cloud, cloudReady, where }
  let stageNotes = { repo: null, warnings: [] }; // the last staging's warnings, shown under its step
  // What's happening now, over what's saved: step id -> { state, text?, parts?, extra?, actions? }.
  let overlay = {};
  let overlayRepo = null;
  let overlayBranch = null;
  let running = false;
  let stopLiveWatch = () => {};
  let watching = null; // `${repo} ${site commit}` being watched until it's live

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
    todo: "Part of staging",
    theirs: "Not included",
    waiting: "Going live",
    current: "Next",
    option: "Optional",
  };

  /** What a step shows when nothing is running: links when it's done, its button when it's next. */
  function settled(step) {
    const extra = [];
    const actions = [];
    const busy = running || app.isBusy();
    const { staged, stagedUrl, cloud } = facts;
    if (step.id === "stage") {
      if (step.state === "done") {
        extra.push(el("p", "tl-meta", `Staged ${savedAgo(staged.builtAt)}.${stagedUrl ? ` At ${stagedUrl} (a new version takes GitHub Pages a minute or two).` : ""}`));
        if (stageNotes.repo === facts.repo) for (const warning of stageNotes.warnings) extra.push(el("p", "tl-meta", `Note: ${warning}`));
        if (stagedUrl) actions.push(link("Read the staged copy ↗", stagedUrl), copyAddress(stagedUrl));
      } else {
        const go = button("Stage", () => runStage(), "primary big");
        go.id = "pub-stage-go";
        go.disabled = busy;
        actions.push(go);
        if (staged && stagedUrl) actions.push(link("Read the older staged copy ↗", stagedUrl));
      }
    }
    if (step.id === "publish" && facts.listed) {
      if (step.state === "current") {
        const go = button("Publish to availabooks.org", () => runPublish(), "primary big");
        go.id = "pub-publish-go";
        go.disabled = busy;
        actions.push(go);
      } else if (step.state === "done") {
        extra.push(el("p", "tl-meta", `At ${facts.where.url}`));
        actions.push(link("View it on availabooks.org ↗", facts.where.url), copyAddress(facts.where.url));
      }
    }
    if (step.id === "publish" && !facts.listed) {
      if (step.state === "done") {
        extra.push(el("p", "tl-meta", `Published ${savedAgo(cloud.publishedAt || cloud.builtAt)}. At ${cloud.url}`));
        actions.push(link("View your book ↗", cloud.url), copyAddress(cloud.url));
      } else if (step.state === "current") {
        if (cloud) extra.push(el("p", "tl-meta", `Online now: an older version, at ${cloud.url}`));
        if (facts.cloudReady === "allow") {
          const allow = button("Let Author Tools publish", () => allowWebsites(), "primary big");
          allow.id = "pub-allow-go";
          allow.disabled = busy;
          actions.push(allow);
        } else if (facts.cloudReady === "unsupported") {
          // Nothing the author can press here: the text says why.
        } else if (facts.cloudReady === "update" || facts.cloudReady === "hosting") {
          if (app.hubUrl()) actions.push(link("Open your cloud's dashboard ↗", app.hubUrl()));
          actions.push(button("Check again", () => refresh(), "secondary"));
        } else {
          const go = button("Publish to your cloud", () => runCloud(), "primary big");
          go.id = "pub-cloud-go";
          go.disabled = busy;
          actions.push(go);
        }
        if (cloud) actions.push(link("View what's online ↗", cloud.url));
      } else if (cloud) {
        actions.push(link("View what's online ↗", cloud.url));
      }
    }
    return { extra, actions };
  }

  function render() {
    if (!facts) return;
    const timeline = publishTimeline(facts);
    $("pub-main").removeAttribute("aria-busy");
    $("pub-title").textContent = timeline.title;
    $("pub-where").replaceChildren(
      ...whereItIs(facts).map(({ id, label, text }) => {
        const row = el("div");
        row.dataset.where = id;
        row.append(el("dt", null, label), el("dd", null, text));
        return row;
      }),
    );
    $("pub-intro").textContent =
      "Staging puts a review copy of your book on GitHub Pages, to read before anything goes live. Publishing then puts exactly that version " +
      (facts.listed
        ? "on availabooks.org, which AvailaBooks has authorized for this book."
        : "online at its own address in your cloud. (availabooks.org takes a book once AvailaBooks has authorized it.)");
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
  }

  function showLoading() {
    $("pub-main").setAttribute("aria-busy", "true");
    $("pub-title").replaceChildren(ghost("ghost-heading"));
    $("pub-intro").replaceChildren(ghostLines(2));
    $("pub-where").replaceChildren();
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
    const [comparison, manuscript, staged, pages, published, live, cloud, support] = await Promise.all([
      branch !== MANUSCRIPT_BRANCH ? gh.compare(repo, MANUSCRIPT_BRANCH, branch) : null,
      gh.headSha(repo, MANUSCRIPT_BRANCH),
      buildInfo(gh, repo, SITE_BRANCH),
      gh.pages(repo).catch(() => undefined),
      listed ? buildInfo(gh, repo, PUBLISHED_BRANCH) : null,
      listed ? liveCommit(where.slug) : null,
      !listed && vault.connected
        ? vault.loadBookSite(repo).catch((err) => {
            app.log(`Couldn't read where ${repo} is published in your cloud: ${err.message}`, "err");
            return null;
          })
        : null,
      listed ? { state: "ready" } : vault.websiteSupport(),
    ]);
    if (comparison) app.drafts.learn(repo, [{ name: branch, authors: comparison.authors }]);
    return {
      repo,
      branch,
      theirs: isCoauthorsDraft(branch, app.login(), comparison?.authors),
      label: app.drafts.named(branch),
      aheadBy: comparison?.aheadBy || 0,
      files: comparison?.files || [],
      manuscript,
      staged,
      // Pages off (null) means no review copy; unknown (undefined) still shows its address.
      stagedUrl: pages === null ? null : pagesUrl(repo),
      listed,
      published,
      live,
      cloud,
      cloudReady: support.state,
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
    } else if (overlayBranch !== branch && !running) {
      // What stopped was about the other branch.
      delete overlay.stage;
      delete overlay.merge;
    }
    if (!running) overlayBranch = branch;
    if (!facts || facts.repo !== repo) showLoading();
    try {
      const loaded = await load(repo, branch);
      if (app.repo() !== repo) return;
      // Another branch was chosen meanwhile: load that one.
      if (app.branch() !== branch) return refresh();
      facts = loaded;
      render();
      watchGoingLive();
    } catch (err) {
      if (app.repo() !== repo) return;
      app.log(`Couldn't find out where ${repo} stands: ${err.message}`, "err");
      $("pub-main").removeAttribute("aria-busy");
      $("pub-title").textContent = "Couldn't load this book";
      $("pub-intro").textContent = err.message;
      $("pub-where").replaceChildren();
      $("pub-timeline").replaceChildren(button("Try again", () => refresh(), "link-btn"));
    }
  }

  /** Published but not up yet, such as after the page was closed and opened again: says so when it's live. */
  function watchGoingLive() {
    if (overlay.publish || publishTimeline(facts).steps.at(-1).state !== "waiting") return;
    const { repo, staged, where } = facts;
    const key = `${repo} ${staged.sha}`;
    if (watching === key) return;
    stopLiveWatch();
    watching = key;
    stopLiveWatch = watchLive({
      slug: where.slug,
      siteCommit: staged.sha,
      onLive: () => {
        watching = null;
        app.log(`${repo} is live at ${where.url}.`, "ok");
        if (app.repo() === repo) refresh();
      },
      onGiveUp: () => {
        watching = null;
        app.log(`${repo} isn't live on availabooks.org after 45 minutes. If it still isn't there later, ask AvailaBooks to look at the Deploy availabooks.org workflow.`, "err");
      },
    });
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

  // ----- Staging ---------------------------------------------------------------

  /** The check's problems under the stage step: fix them with the AI, or go ahead anyway. */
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
    if (err.problems) actions.push(button("Stage anyway", () => runStage({ ignoreProblems: true }), "secondary"));
    actions.push(button("Back to the preview", () => app.tab("preview"), "link-btn"));
    const it = errors.length === 1 ? "it" : "them";
    return {
      text: err.problems
        ? `${problemsHeading(errors).title}: readers would see ${it} broken. Ask your AI to fix ${it}, then try again; or go ahead as it is.`
        : `The book didn't build, so nothing was staged. ${err.message.replace(/^The book didn't build: /, "")}`,
      extra,
      actions,
    };
  }

  async function runStage({ ignoreProblems = false } = {}) {
    if (running || app.isBusy() || !facts) return;
    const { repo, branch } = facts;
    const merge = publishTimeline(facts).steps.find((s) => s.id === "merge")?.state === "todo";
    running = true;
    stopLiveWatch();
    watching = null;
    delete overlay.publish; // a new version: publishing comes after
    app.busy(true);
    $("pub-copied").textContent = "";
    const parts = [
      ...(merge ? [part("Adding the new writing to the manuscript", "todo")] : []),
      part("Building and checking the book", "todo"),
      part(`Saving it to the ${SITE_BRANCH} branch`, "todo"),
      part("Putting the review copy on GitHub Pages", "todo"),
    ];
    const offset = merge ? 1 : 0;
    const PARTS = { build: 0, save: 1, pages: 2 };
    let current = 0;
    // Part i is happening (or failed): those before it are done.
    const at = (i, state, note = "") => {
      for (let j = 0; j < i; j++) if (parts[j].state !== "done") parts[j] = { ...parts[j], state: "done", note: "" };
      parts[i] = { ...parts[i], state, note };
      current = i;
      overlay.stage = { state: "running", text: "Staging your book. Each part shows here as it happens.", parts };
      render();
    };
    let changed = false;
    try {
      if (merge) {
        at(0, "doing");
        const added = await app.drafts.add(repo, branch);
        if (!added) throw new PublishError("Nothing was added or staged: choose what to keep in each file both changed, then stage again.", { chooser: true });
        changed = true;
        forgetDrafts(repo);
        overlay.merge = {
          state: "done",
          text: added.status === "nothing-new" ? "The manuscript already had this writing." : `Added: ${changedNote(added.files || facts.files)}.`,
        };
      }
      at(offset, "doing");
      let reached = 0;
      const result = await stage({
        gh: app.gh(),
        repo,
        bundle: await app.bundle(),
        ignoreProblems,
        progress: (text, { detail = false } = {}) => {
          // Building, then saving, then GitHub Pages; never back. A count stays with its part.
          const which = stagePart(text);
          if (which) reached = Math.max(reached, PARTS[which]);
          at(offset + reached, "doing", detail ? text : text.replace(/…$/, ""));
        },
      });
      changed = true;
      for (const warning of result.warnings) app.log(`Warning: ${warning}`);
      stageNotes = { repo, warnings: result.stagedUrl ? [] : result.warnings.filter((w) => /GitHub Pages/.test(w)) };
      app.log(
        `Staged ${repo} (${MANUSCRIPT_BRANCH} ${result.commit.slice(0, 7)})${result.stagedUrl ? `; the review copy will be at ${result.stagedUrl}` : ""}.`,
        "ok",
      );
      delete overlay.stage;
      delete overlay.merge;
    } catch (err) {
      app.log(`Staging ${repo} stopped: ${err.message}`, "err");
      parts[current] = { ...parts[current], state: "fail", note: err.chooser || err.report ? "" : err.message };
      let view;
      if (err instanceof PublishError && err.report) view = problemsView(err);
      else if (err.chooser) {
        const ask = `In my book ${repo}, call sync_draft to bring the manuscript into my draft, and where we both changed a file, combine both versions in my draft and keep mine.`;
        view = {
          text: `${facts.label[0].toUpperCase()}${facts.label.slice(1)} and the manuscript both changed the same files. Stage again to choose which version of each to keep, or ask your AI to combine them in your draft.`,
          actions: [
            button("Choose and stage", () => runStage({ ignoreProblems }), "primary"),
            button("Copy a request for your AI", () => copy(ask, `Copied. Paste it into ${aiLink(chosenAi(), repo).name}.`), "secondary"),
          ],
        };
      } else {
        view = { text: err.message, actions: [button("Try again", () => runStage({ ignoreProblems }), "secondary")] };
      }
      overlay.stage = { state: "fail", parts, ...view };
    } finally {
      running = false;
      app.busy(false);
      if (changed) app.onPublished?.();
      if (app.repo() === repo) await refresh();
    }
  }

  // ----- Publishing to the author's cloud -------------------------------------

  async function runCloud() {
    if (running || app.isBusy() || !facts) return;
    const { repo } = facts;
    running = true;
    app.busy(true);
    $("pub-copied").textContent = "";
    const parts = [part("Gathering the staged version", "doing"), part("Putting it online in your cloud", "todo")];
    const PARTS = { gather: 0, cloud: 1 };
    let reached = 0;
    const show = (state, text, extra = {}) => {
      overlay.publish = { state, text, parts: [...parts], ...extra };
      if (app.repo() === repo) render();
    };
    show("running", "Publishing the staged version, exactly as it is.");
    try {
      const result = await publishStagedToCloud({
        gh: app.gh(),
        vault: app.vault(),
        repo,
        progress: (text, { detail = false } = {}) => {
          const which = cloudPart(text);
          if (which) reached = Math.max(reached, PARTS[which]);
          for (let j = 0; j < reached; j++) parts[j] = { ...parts[j], state: "done", note: "" };
          parts[reached] = { ...parts[reached], state: "doing", note: detail ? text : text.replace(/…$/, "") };
          show("running", "Publishing the staged version, exactly as it is.");
        },
      });
      app.log(`Published ${repo}'s staged version (${MANUSCRIPT_BRANCH} ${(result.commit || "").slice(0, 7)}) to your cloud at ${result.url}.`, "ok");
      delete overlay.publish;
    } catch (err) {
      app.log(`Publishing ${repo} to your cloud stopped: ${err.message}`, "err");
      parts[reached] = { ...parts[reached], state: "fail", note: "" };
      show("fail", err.message, {
        actions: [
          ...(err.cloud && app.hubUrl() ? [link("Open your cloud's dashboard ↗", app.hubUrl())] : []),
          button("Try again", () => { delete overlay.publish; runCloud(); }, "secondary"),
        ],
      });
    } finally {
      running = false;
      app.busy(false);
      if (app.repo() === repo) await refresh();
    }
  }

  // ----- Publishing to availabooks.org -------------------------------------

  async function runPublish() {
    if (running || app.isBusy() || !facts) return;
    const { repo } = facts;
    running = true;
    stopLiveWatch();
    watching = null;
    app.busy(true);
    $("pub-copied").textContent = "";
    const parts = [part("availabooks.org takes this version", "doing"), part("availabooks.org puts it up", "todo")];
    const show = (state, text, extra = {}) => {
      overlay.publish = { state, text, parts: [...parts], ...extra };
      if (app.repo() === repo) render();
    };
    show("running", "Publishing the staged version, exactly as it is.");
    try {
      const result = await publishToAvailabooks({ gh: app.gh(), repo, approve: requestApproval });
      const soon = result.deploy === "deploying" || result.deploy === "live";
      parts[0] = { ...parts[0], state: "done" };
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
          // Loaded again, so the whole screen says it's published.
          delete overlay.publish;
          if (app.repo() === repo) refresh();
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
      show("fail", err.message, {
        actions: [button("Try again", () => { delete overlay.publish; render(); }, "secondary")],
      });
    } finally {
      running = false;
      app.busy(false);
      if (app.repo() === repo) await refresh();
    }
  }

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
