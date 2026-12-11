// The book's Publish screen: one button that does everything the book needs
// to go out (js/publish-plan.js works out which): add the draft's writing to
// manuscript, build and check the book, save it as the review copy (the site
// branch, on the book's GitHub Pages), and put it on availabooks.org, or for
// a book at its own address wait for GitHub Pages. The check's problems stop
// it with a warning the author can publish past; a book that doesn't build
// stops it. The separate merge, stage and publish steps are still below,
// under Technical details (js/app.js).

import { MANUSCRIPT_BRANCH, PUBLISHED_BRANCH, SITE_BRANCH } from "../github.js";
import { buildInfo, mergeIntoManuscript, publishStaged, PublishError, stage } from "../publish.js";
import { pagesUrl, publishTarget } from "../preview/host.js";
import { requestDeploy, watchLive } from "../live-watch.js";
import { PAGES_WORKFLOW } from "../instructions.js";
import { publishPlan, stageStep } from "../publish-plan.js";
import { fixRequest, plainReport, problemsHeading } from "../check-words.js";
import { aiLink, chosenAi } from "../ai.js";
import { ghost, ghostLines } from "../skeleton.js";
import { forgetDrafts } from "./book-home.js";

const CHOICE_KEY = "author-tools.publishChoice";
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
  let facts = null; // what the plan was made from: { repo, branch, aheadBy, files, manuscript, staged, published, listed, where }
  let running = false;
  let stopLiveWatch = () => {};

  function choice() {
    return document.querySelector('input[name="pub-how"]:checked')?.value || "publish";
  }

  function plan() {
    return publishPlan({ ...facts, choice: facts.listed ? choice() : "publish" });
  }

  // ----- Before pressing Publish --------------------------------------------

  function showLoading() {
    $("pub-main").setAttribute("aria-busy", "true");
    $("pub-title").replaceChildren(ghost("ghost-heading"));
    $("pub-intro").replaceChildren(ghostLines(2));
    $("pub-choice").hidden = true;
    $("pub-go").disabled = true;
    $("pub-nothing").hidden = true;
    $("pub-steps").replaceChildren(...Array.from({ length: 3 }, () => stepItem({ doing: "" }, "todo", ghost("ghost-line", { width: "60%" }))));
    $("pub-outcome").replaceChildren();
    $("pub-progress-title").textContent = "After you press Publish";
  }

  /** How many chapters the draft changes, for the merge step's note. */
  function changedNote(files) {
    const chapters = files.filter((path) => /^chapters\/[^/]+\.md$/i.test(path)).length;
    if (chapters) return `${chapters} chapter${chapters === 1 ? "" : "s"} changed`;
    return `${files.length} file${files.length === 1 ? "" : "s"} changed`;
  }

  function renderPlan() {
    const p = plan();
    $("pub-main").removeAttribute("aria-busy");
    $("pub-title").textContent = p.title;
    $("pub-intro").textContent = facts.listed
      ? "Your book is on availabooks.org, so you can share a review copy first, or publish straight away."
      : `Your book is at its own web address, ${pagesUrl(facts.repo)}.${p.steps.length ? " Publishing puts the new writing there." : ""}`;
    $("pub-choice").hidden = !facts.listed;
    $("pub-go").textContent = facts.listed && choice() === "review" ? "Make the review copy" : "Publish";
    $("pub-go").disabled = running || app.isBusy() || !p.steps.length;
    $("pub-nothing").hidden = Boolean(p.steps.length);
    $("pub-nothing").textContent = p.nothing || "";
    if (running) return;
    $("pub-progress-title").textContent = p.steps.length ? "After you press Publish" : "Nothing to publish";
    $("pub-steps").replaceChildren(
      ...p.steps.map((step) => stepItem(step, "todo", step.id === "merge" && facts.files.length ? note(changedNote(facts.files)) : null)),
    );
    const outcome = [];
    if (p.steps.length) {
      outcome.push(heading("When it's done"));
      outcome.push(
        para(
          p.steps.at(-1).id === "publish" || !facts.listed
            ? `You'll see "Your book is live" here, with its address to share.`
            : "You'll get the review copy's address here, to read it or send to an editor.",
        ),
      );
    } else {
      outcome.push(viewLink());
    }
    $("pub-outcome").replaceChildren(...outcome);
  }

  for (const input of document.querySelectorAll('input[name="pub-how"]')) {
    input.addEventListener("change", () => {
      localStorage.setItem(CHOICE_KEY, choice());
      if (facts && !running) renderPlan();
    });
  }

  // ----- Pieces --------------------------------------------------------------

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }
  const heading = (text) => el("strong", "pub-outcome-title", text);
  const para = (text) => el("p", null, text);
  const note = (text) => el("span", "pub-note", text);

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

  function viewLink() {
    return link("View your book ↗", facts.listed ? facts.where.url : pagesUrl(facts.repo));
  }

  /** One step in the list: todo (a number), doing (a spinner), done (a tick) or failed. */
  function stepItem(step, kind, extra = null) {
    const li = el("li", `pub-step ${kind}`);
    li.dataset.step = step.id || "";
    const mark = el("span", "pub-mark");
    mark.setAttribute("aria-hidden", "true");
    if (kind === "done") mark.textContent = "✓";
    if (kind === "fail") mark.textContent = "!";
    const label = el("span", "pub-label", kind === "done" ? step.done : step.doing);
    const body = el("span", "pub-body");
    body.append(label);
    if (extra) body.append(extra);
    li.append(mark, body);
    return li;
  }

  /** Sets a step of the running plan: its state, and an optional note or link under it. */
  function setStep(step, kind, extra = null) {
    const old = $("pub-steps").querySelector(`[data-step="${step.id}"]`);
    const item = stepItem(step, kind, extra);
    if (kind === "doing") item.setAttribute("aria-current", "step");
    if (old) old.replaceWith(item);
    else $("pub-steps").append(item);
  }

  async function copy(text) {
    try {
      await navigator.clipboard.writeText(text);
      $("pub-copied").textContent = `Copied. Paste it into ${aiLink(chosenAi(), facts.repo).name}.`;
    } catch (err) {
      app.log(`Couldn't copy to the clipboard: ${err.message}`, "err");
      $("pub-copied").textContent = "Your browser didn't let this page copy. The activity log below has the details.";
    }
  }

  // ----- Loading where the book stands ------------------------------------

  async function load(repo, branch) {
    const gh = app.gh();
    const where = await publishTarget(repo, {});
    const listed = where.target === "availabooks";
    const [comparison, manuscript, staged, published] = await Promise.all([
      branch !== MANUSCRIPT_BRANCH ? gh.compare(repo, MANUSCRIPT_BRANCH, branch) : null,
      gh.headSha(repo, MANUSCRIPT_BRANCH),
      buildInfo(gh, repo, SITE_BRANCH),
      listed ? buildInfo(gh, repo, PUBLISHED_BRANCH) : null,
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
    };
  }

  // ----- Pressing Publish -----------------------------------------------------

  /** Waits for the GitHub Pages run started after `since`: true when it's done, false when it's still going. */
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
      throw new PublishError("GitHub Pages couldn't put it up. Often staging again is enough.", { runUrl: run.url });
    }
    return false;
  }

  /** The check's problems, with what the author can do: fix them with their AI, or publish anyway. */
  function showProblems(err) {
    const items = plainReport(err.report, err.config || null, err.paths || []);
    const errors = items.filter((item) => item.severity === "error");
    const shown = errors.length ? errors : items;
    const outcome = [heading(err.problems ? problemsHeading(errors).title : "The book didn't build")];
    outcome.push(
      para(
        err.problems
          ? "Readers would see these broken. Ask your AI to fix them, then publish again; or publish it as it is."
          : `${err.message.replace(/^The book didn't build: /, "")} Nothing was published.`,
      ),
    );
    const list = el("ul", "problems");
    for (const item of shown.slice(0, 6)) {
      const li = el("li", `problem ${item.severity}`);
      li.append(el("strong", null, item.title), el("p", null, item.text));
      list.append(li);
    }
    if (shown.length) outcome.push(list);
    if (shown.length > 6) outcome.push(para(`And ${shown.length - 6} more: the preview lists them all.`));
    const actions = el("div", "pub-actions");
    if (shown.length) actions.append(button("Copy a fix request for your AI", () => copy(fixRequest(shown, { repo: facts.repo, branch: MANUSCRIPT_BRANCH })), "primary"));
    if (err.problems) actions.append(button("Publish anyway", () => run({ ignoreProblems: true })));
    actions.append(button("Back to the preview", () => app.tab("preview"), "link-btn"));
    outcome.push(actions);
    $("pub-outcome").replaceChildren(...outcome);
  }

  function showDone(p, { url, slow = false }) {
    const last = p.steps.at(-1).id;
    const review = facts.listed && last !== "publish";
    const outcome = [];
    if (review) {
      outcome.push(heading(slow ? "Your review copy is on its way" : "Your review copy is ready"));
      outcome.push(para(`Read it, or send it to an editor: ${url}. Readers on availabooks.org keep the current version until you publish.`));
    } else {
      outcome.push(heading(slow ? "Your book is on its way" : "Your book is live"));
      outcome.push(para(slow ? `GitHub is still putting it up. It will be at ${url} in a few minutes.` : `Share it with this address: ${url}`));
    }
    const actions = el("div", "pub-actions");
    actions.append(link(review ? "Open the review copy ↗" : "View your book ↗", url));
    actions.append(button("Copy the address", () => copyAddress(url), "link-btn"));
    if (review) {
      actions.append(
        button("Publish it to availabooks.org", () => {
          document.querySelector('input[name="pub-how"][value="publish"]').checked = true;
          localStorage.setItem(CHOICE_KEY, "publish");
          refresh();
        }),
      );
    }
    outcome.push(actions);
    $("pub-outcome").replaceChildren(...outcome);
  }

  async function copyAddress(url) {
    try {
      await navigator.clipboard.writeText(url);
      $("pub-copied").textContent = "Copied the address.";
    } catch (err) {
      app.log(`Couldn't copy to the clipboard: ${err.message}`, "err");
      $("pub-copied").textContent = `Your browser didn't let this page copy. The address is ${url}.`;
    }
  }

  async function run({ ignoreProblems = false } = {}) {
    if (running || app.isBusy() || !facts) return;
    const { repo, branch } = facts;
    const p = plan();
    if (!p.steps.length) return;
    running = true;
    stopLiveWatch();
    app.busy(true);
    $("pub-go").disabled = true;
    $("pub-copied").textContent = "";
    $("pub-progress-title").textContent = "Publishing";
    $("pub-outcome").replaceChildren();
    $("pub-steps").replaceChildren(...p.steps.map((step) => stepItem(step, "todo")));
    const step = (id) => p.steps.find((s) => s.id === id);
    let current = null;
    let changed = false;
    try {
      if (step("merge")) {
        current = step("merge");
        setStep(current, "doing");
        const merged = await mergeIntoManuscript(app.gh(), repo, branch);
        changed = true;
        forgetDrafts(repo);
        setStep(current, "done", note(merged.upToDate ? "It was already there" : changedNote(facts.files)));
        app.log(`Merged ${branch} into ${MANUSCRIPT_BRANCH} in ${repo}.`, "ok");
      }

      let staged = null;
      if (step("build")) {
        const order = ["build", "save"];
        let at = 0;
        current = step("build");
        setStep(current, "doing");
        const since = Date.now();
        staged = await stage({
          gh: app.gh(),
          repo,
          bundle: await app.bundle(),
          ignoreProblems,
          progress: (text, { detail = false } = {}) => {
            // Building until the check is done, then saving; never back.
            const next = Math.max(at, order.indexOf(stageStep(text)));
            if (next !== at) {
              setStep(step(order[at]), "done");
              at = next;
              current = step(order[at]);
            }
            setStep(current, "doing", note(detail ? text : text.replace(/…$/, "")));
          },
        });
        changed = true;
        const { errors, warnings } = staged.report;
        const left = errors
          ? `Published with ${errors} problem${errors === 1 ? "" : "s"} left as ${errors === 1 ? "it is" : "they are"}`
          : warnings
            ? `${warnings} thing${warnings === 1 ? "" : "s"} to look at, none that stop it`
            : null;
        setStep(step("build"), "done", left ? note(left) : null);
        current = step("save");
        setStep(current, "done", staged.stagedUrl && facts.listed ? link("Open the review copy ↗", staged.stagedUrl) : null);
        for (const warning of staged.warnings) app.log(`Warning: ${warning}`);
        app.log(`Staged ${repo} from ${MANUSCRIPT_BRANCH} ${staged.commit.slice(0, 7)}.`, "ok");

        if (step("pages")) {
          current = step("pages");
          if (!staged.stagedUrl) {
            throw new PublishError(staged.warnings.join(" ") || "GitHub Pages didn't start putting it up.");
          }
          setStep(current, "doing", note("Usually a minute or two. You can close this page; it keeps going."));
          const ready = await waitForPages(repo, since);
          setStep(current, ready ? "done" : "doing", ready ? link(staged.stagedUrl, staged.stagedUrl) : note("Still going: GitHub is slow today."));
          showDone(p, { url: staged.stagedUrl, slow: !ready });
        }
      }

      if (step("publish")) {
        current = step("publish");
        setStep(current, "doing");
        const result = await publishStaged({ gh: app.gh(), repo });
        changed = true;
        const deploy = await requestDeploy(repo);
        if (deploy !== "deploying" && deploy !== "live") {
          app.log(`availabooks.org's publisher answered "${deploy}"; its scheduled check will deploy the book instead, within 30 minutes.`);
        }
        const soon = deploy === "deploying" || deploy === "live";
        setStep(current, "doing", note(soon ? "About 2 to 3 minutes. You can close this page; it keeps going." : "Within 30 minutes. You can close this page; it keeps going."));
        app.log(`Published ${repo}; waiting for it to be live at ${result.url}.`, "ok");
        const shown = current;
        stopLiveWatch = watchLive({
          slug: result.slug,
          siteCommit: result.siteCommit,
          onLive: () => {
            app.log(`${repo} is live at ${result.url}.`, "ok");
            if (app.repo() !== repo || !$("pub-steps").querySelector(`[data-step="publish"]`)) return;
            setStep(shown, "done", link(result.url, result.url));
            showDone(p, { url: result.url });
          },
          onGiveUp: () =>
            app.log(
              `${repo} isn't live on availabooks.org after 45 minutes. If it still isn't there later, ask AvailaBooks to look at the Deploy availabooks.org workflow.`,
              "err",
            ),
        });
        $("pub-outcome").replaceChildren(heading("Almost there"), para(`You'll see "Your book is live" here when readers can see it, at ${result.url}.`));
      }
    } catch (err) {
      app.log(`Publishing ${repo} stopped: ${err.message}`, "err");
      if (current) setStep(current, "fail", note(err.conflict ? "Your book and the new writing changed the same lines." : err.message));
      if (err instanceof PublishError && err.report) showProblems(err);
      else if (err.conflict) {
        const ask = `Please merge ${MANUSCRIPT_BRANCH} into ${branch} in my book ${repo}, resolve the conflicts so both sets of changes are kept, and save.`;
        $("pub-outcome").replaceChildren(
          heading("Your AI needs to combine two versions"),
          para(`${branch} and your book both changed the same lines, so they can't be put together automatically.`),
          button("Copy a request for your AI", () => copy(ask), "primary"),
        );
      } else {
        const outcome = [heading("Publishing stopped"), para(err.message)];
        if (err.runUrl) outcome.push(link("See what GitHub said ↗", err.runUrl));
        outcome.push(button("Try again", () => refresh().then(() => run()), "link-btn"));
        $("pub-outcome").replaceChildren(...outcome);
      }
    } finally {
      running = false;
      app.busy(false);
      if (changed) app.onPublished?.();
      if (app.repo() === repo) {
        // What's left to do now, for the button; the steps and outcome stay as they ended.
        try {
          facts = await load(repo, branch);
        } catch (err) {
          app.log(`Couldn't read ${repo} again after publishing: ${err.message}`, "err");
        }
        $("pub-go").disabled = !plan().steps.length;
        $("pub-go").textContent = facts.listed && choice() === "review" ? "Make the review copy" : "Publish";
      }
    }
  }

  $("pub-go").addEventListener("click", () => run());
  $("pub-back").addEventListener("click", (event) => {
    event.preventDefault();
    app.tab("preview");
  });

  async function refresh() {
    const repo = app.repo();
    const branch = app.branch();
    if (!repo || !branch || running) return;
    showLoading();
    try {
      const loaded = await load(repo, branch);
      if (app.repo() !== repo || running) return;
      // Another branch was chosen meanwhile: load that one.
      if (app.branch() !== branch) return refresh();
      facts = loaded;
      renderPlan();
    } catch (err) {
      if (app.repo() !== repo) return;
      app.log(`Couldn't find out where ${repo} stands: ${err.message}`, "err");
      $("pub-main").removeAttribute("aria-busy");
      $("pub-title").textContent = "Couldn't load this book";
      $("pub-intro").textContent = err.message;
      $("pub-steps").replaceChildren();
      $("pub-outcome").replaceChildren(button("Try again", () => refresh(), "link-btn"));
    }
  }

  const saved = localStorage.getItem(CHOICE_KEY);
  if (saved) {
    const input = document.querySelector(`input[name="pub-how"][value="${saved}"]`);
    if (input) input.checked = true;
  }

  return {
    /** The Publish screen is showing: where the book stands, and what Publish would do. Not while publishing. */
    show() {
      if (running) return;
      refresh();
    },
    /** Another book is opening. */
    clear() {
      if (!running) {
        facts = null;
        showLoading();
      }
    },
  };
}
