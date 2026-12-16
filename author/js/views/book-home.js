// The book's home (its Overview tab): the one next step, its chapters, the
// author's AI, and narration. What to say is worked out in js/book-home.js;
// this file loads the facts from GitHub and draws them, with placeholders
// (js/skeleton.js) while they load.

import { MANUSCRIPT_BRANCH, PUBLISHED_BRANCH, SITE_BRANCH, AUDIO_BRANCH } from "../github.js";
import { draftBranches } from "../book-status.js";
import { changedChapters, chapterList, nameList, newestDraft, nextStep, savedAgo } from "../book-home.js";
import { buildInfo } from "../publish.js";
import { publishTarget } from "../preview/host.js";
import { ghost, ghostLines } from "../skeleton.js";
import { AIS, aiLink, chooseAi, chosenAi } from "../ai.js";

const PROMPTS = ["Let's plan the book.", "Write the next chapter from my notes.", "Fix what the preview found."];

// Drafts checked against manuscript; most books have a handful.
const MOST_DRAFTS = 12;

// The drafts each book was last found to have, for a few seconds: the Overview and Preview both ask.
const draftsCache = new Map(); // repo -> { at, promise }
const DRAFTS_FRESH_MS = 15_000;

/**
 * The book's branches, and each draft's writing that manuscript doesn't have and when it was last saved.
 * @returns {Promise<{ branches: { name: string, sha: string }[], manuscript: string | null,
 *   drafts: { name: string, aheadBy: number, files: string[], savedAt: string | null }[] }>}
 */
export function loadDrafts(gh, repo, { fresh = false } = {}) {
  const cached = draftsCache.get(repo);
  if (!fresh && cached && Date.now() - cached.at < DRAFTS_FRESH_MS) return cached.promise;
  const promise = (async () => {
    const branches = await gh.listBranches(repo);
    const manuscript = branches.find((b) => b.name === MANUSCRIPT_BRANCH)?.sha || null;
    const drafts = manuscript
      ? await Promise.all(
          draftBranches(branches)
            .filter((b) => b.sha !== manuscript)
            .slice(0, MOST_DRAFTS)
            .map(async (b) => {
              const comparison = await gh.compare(repo, MANUSCRIPT_BRANCH, b.name);
              return { name: b.name, aheadBy: comparison.aheadBy, files: comparison.files, savedAt: comparison.commits.at(-1)?.date || null };
            }),
        )
      : [];
    return { branches, manuscript, drafts };
  })();
  draftsCache.set(repo, { at: Date.now(), promise });
  // A failed load isn't kept: the next ask tries again.
  promise.catch(() => draftsCache.get(repo)?.promise === promise && draftsCache.delete(repo));
  return promise;
}

/** Drafts change when one is merged or saved: the next ask for this book loads them again. */
export function forgetDrafts(repo) {
  draftsCache.delete(repo);
}

/**
 * @param {object} app
 * @param {() => any} app.gh
 * @param {(text: string, kind?: string) => void} app.log
 * @param {(branch: string) => void} app.preview - Preview a branch.
 * @param {() => void} app.publish - Go to publishing.
 * @param {(path: string, branch: string, title: string) => void} app.editChapter - Opens a chapter in the editor dialog.
 * @param {(branch: string) => void} app.addChapter - Asks for a new chapter's title and adds it on that branch.
 * @param {(tab: string) => void} app.tab
 * @param {(facts: object) => void} [app.onFacts] - What the overview learned, such as the book's title.
 */
export function createBookHome(app) {
  const $ = (id) => document.getElementById(id);
  let shown = null; // the repo shown, so a slow load for another book is dropped

  // ----- Your AI -----------------------------------------------------------

  const choice = $("ai-choice");
  for (const ai of AIS) choice.add(new Option(ai.name, ai.id));
  choice.value = chosenAi().id;
  choice.addEventListener("change", () => {
    chooseAi(choice.value);
    renderAi();
  });

  for (const text of PROMPTS) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "prompt";
    button.textContent = `"${text}"`;
    button.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(text);
        $("ai-copied").textContent = `Copied. Paste it into ${aiLink(currentAi(), shown).name}.`;
      } catch (err) {
        app.log(`Couldn't copy to the clipboard: ${err.message}`, "err");
        $("ai-copied").textContent = "Your browser didn't let this page copy. Select the words and copy them yourself.";
      }
    });
    $("ai-prompts").appendChild(button);
  }

  // When the author's AI last reached this page through their cloud, or null: then the card shows that, and keeps the
  // getting-started steps folded away until "Show how to reconnect".
  let contact = null;
  let startShown = false;
  $("ai-reconnect").addEventListener("click", () => {
    startShown = !startShown;
    renderContact();
  });

  function renderContact() {
    const known = Boolean(contact);
    $("ai-last").hidden = !known;
    $("ai-start").hidden = known && !startShown;
    $("ai-title").textContent = known ? "Your AI" : "Write with your own AI";
    $("ai-reconnect").textContent = startShown ? "Hide how to reconnect" : "Show how to reconnect";
    $("ai-reconnect").setAttribute("aria-expanded", String(!known || startShown));
    if (!known) return;
    const when = new Date(contact.at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
    $("ai-last-text").textContent = `${contact.ai || "Your AI"} last reached this page through your cloud on ${when}.`;
  }

  function currentAi() {
    return AIS.find((ai) => ai.id === choice.value) || AIS[0];
  }

  function renderAi() {
    const ai = currentAi();
    const repo = shown || "";
    const link = $("ai-open");
    const where = aiLink(ai, repo);
    link.href = where.href;
    link.textContent = where.text;
    $("ai-how").textContent = repo ? ai.how(repo) : "";
    $("ai-copied").textContent = "";
  }

  // ----- Loading -----------------------------------------------------------

  function showLoading() {
    const card = $("next-step");
    card.setAttribute("aria-busy", "true");
    $("next-eyebrow").textContent = "Next step";
    $("next-title").replaceChildren(ghost("ghost-heading"));
    $("next-text").replaceChildren(ghostLines(2));
    $("next-progress").hidden = true;
    $("next-actions").replaceChildren(ghost("ghost-button"));
    $("chapter-add-open").hidden = true;
    const list = $("home-chapter-list");
    list.setAttribute("aria-busy", "true");
    list.replaceChildren(...Array.from({ length: 4 }, () => {
      const li = document.createElement("li");
      li.className = "ghost-row";
      li.append(ghost("ghost-line", { width: "45%" }));
      return li;
    }));
    $("listen-text").replaceChildren(ghostLines(2));
    $("listen-go").textContent = "";
  }

  /** Everything the overview needs, from GitHub and availabooks.org's catalog. */
  async function loadFacts(repo) {
    const gh = app.gh();
    const [{ branches, drafts }, manuscriptFiles, where, staged] = await Promise.all([
      loadDrafts(gh, repo),
      gh.branchFiles(repo, MANUSCRIPT_BRANCH),
      publishTarget(repo, {}),
      buildInfo(gh, repo, SITE_BRANCH).catch((err) => {
        app.log(`Couldn't read ${repo}'s review copy: ${err.message}`, "err");
        return null;
      }),
    ]);
    const names = new Set(branches.map((b) => b.name));
    const listed = where.target === "availabooks";
    const manuscript = manuscriptFiles.commitSha || null;
    const published = listed && names.has(PUBLISHED_BRANCH) ? await buildInfo(gh, repo, PUBLISHED_BRANCH) : null;

    let config = null;
    if (manuscriptFiles.files["config.json"]) {
      try {
        config = JSON.parse(await gh.blobText(repo, manuscriptFiles.files["config.json"].sha));
      } catch (err) {
        app.log(`${repo}'s config.json on ${MANUSCRIPT_BRANCH} isn't valid JSON: ${err.message}`, "err");
      }
    }

    const chapters = chapterList(config, Object.keys(manuscriptFiles.files));
    const draft = newestDraft(drafts);
    // Chapters a draft adds aren't in manuscript yet: list them too.
    const draftChapters = draft ? chapterList(config, draft.files) : [];
    for (const chapter of draftChapters) if (!chapters.some((c) => c.path === chapter.path)) chapters.push({ ...chapter, isNew: true });
    chapters.sort((a, b) => a.path.localeCompare(b.path, undefined, { numeric: true, sensitivity: "base" }));

    return {
      repo,
      config,
      chapters,
      draft,
      changed: draft ? changedChapters(chapters, draft.files) : [],
      step: nextStep({ manuscript, draft, staged, published, listed }),
      listed,
      where,
      hasNarration: names.has(AUDIO_BRANCH),
      narrationOn: config?.audioEnabled === true,
    };
  }

  // ----- Drawing -----------------------------------------------------------

  function button(text, onClick, kind = "primary") {
    const el = document.createElement("button");
    el.type = "button";
    el.className = kind;
    el.textContent = text;
    el.addEventListener("click", onClick);
    return el;
  }

  function link(text, href) {
    const el = document.createElement("a");
    el.href = href;
    el.target = "_blank";
    el.rel = "noopener";
    el.textContent = text;
    return el;
  }

  function paragraph(...parts) {
    const p = document.createElement("p");
    p.append(...parts);
    return p;
  }

  function bold(text) {
    const b = document.createElement("b");
    b.textContent = text;
    return b;
  }

  function renderNextStep(facts) {
    const { step, draft, changed, repo, where, listed } = facts;
    const title = $("next-title");
    const text = $("next-text");
    const actions = $("next-actions");
    $("next-step").removeAttribute("aria-busy");
    $("next-step").dataset.kind = step.kind;
    $("next-progress").hidden = !["new-writing", "changed", "review-copy"].includes(step.kind);
    [...$("next-progress").children].forEach((li, i) => {
      li.className = i < step.stage ? "done" : i === step.stage ? "current" : "";
      if (i === step.stage) li.setAttribute("aria-current", "step");
      else li.removeAttribute("aria-current");
    });
    $("next-progress").children[0].querySelector(".label").textContent = step.stage > 0 ? "✓ Written" : "Written";
    $("next-eyebrow").textContent = step.kind === "up-to-date" ? "All done" : "Next step";
    actions.replaceChildren();

    if (step.kind === "no-manuscript") {
      title.textContent = "This book needs a manuscript branch";
      text.replaceChildren(
        paragraph(
          `Everything Availabooks publishes comes from the book's ${MANUSCRIPT_BRANCH} branch, and this repository doesn't have one. `,
          "Ask your AI to make it from your main branch, or make it on GitHub.",
        ),
      );
      actions.append(link("Open it on GitHub ↗", `https://github.com/${repo}/branches`));
    } else if (step.kind === "new-writing") {
      title.textContent = "Your AI has new writing for you";
      const what = changed.length
        ? [`It changed ${changed.length} chapter${changed.length === 1 ? "" : "s"}: `, bold(nameList(changed.map((c) => c.title))), ". "]
        : ["It changed the book's files. "];
      text.replaceChildren(paragraph(`Saved ${savedAgo(draft.savedAt)}. `, ...what, "Readers won't see it until you publish."));
      actions.append(
        button("Preview the new writing", () => app.preview(draft.name)),
        link("See exactly what changed ↗", `https://github.com/${repo}/compare/${MANUSCRIPT_BRANCH}...${encodeURIComponent(draft.name)}`),
      );
    } else if (step.kind === "start") {
      title.textContent = "Start writing with your AI";
      const steps = document.createElement("ol");
      steps.className = "start-steps";
      for (const line of [
        "Open your AI (on the right) and start a session on this book.",
        'Say "Let\'s plan the book." It asks you about the book and drafts a chapter list.',
        "When it has saved some writing, it shows up here for you to preview.",
      ]) {
        const li = document.createElement("li");
        li.textContent = line;
        steps.appendChild(li);
      }
      text.replaceChildren(paragraph("Your book isn't online yet. Your AI does the writing; this page shows it to you and publishes it."), steps);
      actions.append(button("Preview what's there now", () => app.preview(MANUSCRIPT_BRANCH), "secondary"));
    } else if (step.kind === "changed") {
      title.textContent = "Your book has changes that aren't online yet";
      text.replaceChildren(paragraph("New writing has been added to the book since it last went online. Preview it, then publish it."));
      actions.append(button("Preview and publish", () => app.preview(MANUSCRIPT_BRANCH)));
    } else if (step.kind === "review-copy") {
      title.textContent = "Your review copy is ready to publish";
      text.replaceChildren(paragraph("The review copy has writing readers on availabooks.org don't see yet. Read it through, then publish it."));
      actions.append(button("Publish to availabooks.org", () => app.publish()));
      const staged = document.getElementById("repo-staged-link")?.href;
      if (staged) actions.append(link("Read the review copy ↗", staged));
    } else {
      title.textContent = "Your book is up to date";
      text.replaceChildren(
        paragraph(
          listed ? "Readers on availabooks.org see everything you've written. " : "Readers see everything you've written. ",
          "When you want more, ask your AI for the next chapter.",
        ),
      );
      actions.append(link("View your book ↗", where.url));
    }
  }

  function renderChapters(facts) {
    const list = $("home-chapter-list");
    list.removeAttribute("aria-busy");
    list.replaceChildren();
    const changed = new Set(facts.changed.map((c) => c.path));
    // A new chapter goes where the newest writing is: the draft, when there is one.
    const add = $("chapter-add-open");
    add.hidden = facts.step.kind === "no-manuscript";
    add.onclick = () => app.addChapter(facts.draft?.name || MANUSCRIPT_BRANCH);
    if (!facts.chapters.length) {
      const li = document.createElement("li");
      li.className = "muted";
      li.textContent = "No chapters yet. Your AI adds them as it writes.";
      list.appendChild(li);
      return;
    }
    for (const chapter of facts.chapters) {
      const li = document.createElement("li");
      const name = document.createElement("span");
      name.className = "chapter-name";
      name.textContent = chapter.title;
      li.appendChild(name);
      if (changed.has(chapter.path)) {
        const chip = document.createElement("span");
        chip.className = "chip chip-new";
        chip.textContent = chapter.isNew ? "New chapter" : "New writing";
        li.appendChild(chip);
      }
      // Edits go where the newest writing is: the draft, for a chapter it changed.
      const branch = changed.has(chapter.path) ? facts.draft.name : MANUSCRIPT_BRANCH;
      const edit = button("Edit", () => app.editChapter(chapter.path, branch, chapter.title), "link-btn");
      edit.setAttribute("aria-label", `Edit ${chapter.title}`);
      li.appendChild(edit);
      list.appendChild(li);
    }
  }

  function renderListen(facts) {
    const go = $("listen-go");
    if (facts.hasNarration) {
      $("listen-title").textContent = "Narration";
      $("listen-text").textContent = facts.narrationOn
        ? "Readers can listen to this book. Record new clips after the text changes."
        : "This book has recorded clips, but narration is turned off, so readers can't play them.";
      go.textContent = "Manage narration";
    } else {
      $("listen-title").textContent = "Let readers listen";
      $("listen-text").textContent = "Add narration so every page can be read aloud. Optional, and best done once the text is settled.";
      go.textContent = "Set up narration";
    }
  }

  // ----- Showing a book ----------------------------------------------------

  $("listen-go").addEventListener("click", (event) => {
    event.preventDefault();
    app.tab("narration");
  });
  $("listen-go").href = "#";

  return {
    /**
     * When the author's AI last reached this page through their cloud.
     * @param {{ at: string, ai?: string | null } | null} value
     */
    setAiContact(value) {
      contact = value && Number.isFinite(Date.parse(value.at)) ? value : null;
      renderContact();
    },
    /** Shows a book's overview, loading it again (it's cheap, and the AI may have saved since). */
    async show(repo) {
      shown = repo;
      renderAi();
      showLoading();
      try {
        const facts = await loadFacts(repo);
        if (shown !== repo) return;
        renderNextStep(facts);
        renderChapters(facts);
        renderListen(facts);
        app.onFacts?.(facts);
      } catch (err) {
        if (shown !== repo) return;
        app.log(`Couldn't load ${repo}'s overview: ${err.message}`, "err");
        $("next-step").removeAttribute("aria-busy");
        $("next-title").textContent = "Couldn't load this book";
        $("next-text").replaceChildren(paragraph(err.message));
        $("next-actions").replaceChildren(button("Try again", () => this.show(repo), "secondary"));
        $("home-chapter-list").removeAttribute("aria-busy");
        $("home-chapter-list").replaceChildren();
      }
    },
    /** Another book is opening: placeholders, so the last book's overview doesn't show meanwhile. */
    clear() {
      shown = null;
      showLoading();
    },
  };
}
