// Book details (#/book/<owner>/<repo>/details): a form over the book's
// config.json on manuscript, reached from Settings. It saves by itself a moment
// after the author stops typing (at once for a checkbox, a list or a new
// order), one commit per save, changing only the fields the author changed
// (applyDetails in js/book-details.js), so an AI assistant's edits made
// meanwhile are kept. Undo puts back what was there before the last save.
//
// Beside the form, a card shows the book's first page roughly as readers see
// it, updating as the author types.

import {
  CHAPTER_LABELS,
  COVER_TYPES,
  FEATURES,
  applyDetails,
  chapterLabels,
  configTextLike,
  describeChange,
  detailsProblems,
  readDetails,
} from "../book-details.js";
import { coverColor } from "../book-status.js";
import { MANUSCRIPT_BRANCH } from "../github.js";
import { ghost, ghostLines } from "../skeleton.js";
import { savedAgo } from "./settings.js";

// How long after the last keystroke a typed change saves.
const TYPING_PAUSE = 1000;
// The largest cover picture the page uploads: GitHub takes more, but a book page shouldn't load more.
const MAX_COVER_BYTES = 5 * 1024 * 1024;
const OTHER = "__other";

const $ = (id) => document.getElementById(id);

/**
 * @param {{
 *   gh: () => ReturnType<import("../github.js").createGitHub>,
 *   log: (text: string, kind?: string) => void,
 *   repo: () => string | null,
 *   target: () => ({ target: string, url: string } | null),
 *   go: (tab: string) => void,
 *   onSaved: (form: object) => void,
 * }} app
 */
export function createBookDetails(app) {
  const s = {
    repo: null, // the book the form shows
    base: null, // the form as it is on GitHub (loaded, or last saved)
    form: null, // the form as the author has it
    undo: [], // earlier saved forms, newest last
    images: [], // the book's pictures, as names in images/
    loadedAt: 0,
    loads: 0,
    timer: null,
    saving: null, // the save running, a promise
    again: false, // the form changed during a save
    savedAt: null,
    error: "",
    visible: false,
  };
  const pictureUrls = new Map(); // "repo:name" -> object URL

  // ----- Loading -------------------------------------------------------------

  async function load() {
    const repo = app.repo();
    const mine = ++s.loads;
    s.repo = repo;
    s.form = s.base = null;
    s.undo = [];
    s.savedAt = null;
    s.error = "";
    renderLoading();
    try {
      const { files } = await app.gh().branchFiles(repo, MANUSCRIPT_BRANCH);
      if (!files["config.json"]) throw new Error(`This book has no config.json on ${MANUSCRIPT_BRANCH}.`);
      const text = await app.gh().blobText(repo, files["config.json"].sha);
      if (mine !== s.loads) return;
      let config;
      try {
        config = JSON.parse(text);
      } catch (err) {
        throw new Error(`config.json isn't valid JSON (${err.message}), so the form can't show it. Fix it under Settings, Advanced.`);
      }
      s.images = Object.keys(files)
        .filter((path) => path.startsWith("images/") && COVER_TYPES.test(path))
        .map((path) => path.slice("images/".length))
        .sort();
      s.base = readDetails(config);
      s.form = structuredClone(s.base);
      s.loadedAt = Date.now();
      fill();
    } catch (err) {
      if (mine !== s.loads) return;
      s.error = err.message;
      app.log(`Couldn't load ${repo}'s details: ${err.message}`, "err");
      renderError();
    }
  }

  function renderLoading() {
    $("bd-form").setAttribute("aria-busy", "true");
    $("bd-status").textContent = "Loading the book's details…";
    $("bd-error").hidden = true;
    for (const el of $("bd-form").elements) el.disabled = true;
    for (const id of ["bd-title", "bd-subject", "bd-description", "bd-slug", "bd-author-add", "bd-label-other"]) $(id).value = "";
    for (const chip of $("bd-authors").querySelectorAll(".author-chip")) chip.remove();
    $("bd-bios").replaceChildren(ghostLines(3));
    const chapters = $("bd-chapters");
    chapters.replaceChildren(...[0, 1, 2, 3].map(() => ghostRow()));
    $("bd-features").replaceChildren(...FEATURES.map(() => ghostRow()));
    $("bd-address").replaceChildren(ghost("ghost-line", { width: "14rem" }));
    $("bd-cover-thumb").style.backgroundImage = "";
    $("bd-cover-name").textContent = "";
    $("bd-look-title").replaceChildren(ghost("ghost-line", { width: "60%" }));
    $("bd-look-subject").textContent = "";
    $("bd-look-authors").textContent = "";
    $("bd-look-chapters").replaceChildren(ghostLines(4));
    $("bd-saved").textContent = "";
    $("bd-undo").disabled = true;
  }

  function ghostRow() {
    const li = document.createElement("li");
    li.className = "ghost-row";
    li.append(ghost("ghost-line", { width: `${55 + Math.round(Math.random() * 35)}%` }));
    return li;
  }

  function renderError() {
    $("bd-form").setAttribute("aria-busy", "false");
    $("bd-status").textContent = "";
    $("bd-error").textContent = s.error;
    $("bd-error").hidden = false;
    $("bd-chapters").replaceChildren();
    $("bd-bios").replaceChildren();
    $("bd-features").replaceChildren();
    $("bd-address").textContent = "";
    $("bd-look-title").textContent = "";
    $("bd-look-chapters").replaceChildren();
  }

  // ----- Showing the form ------------------------------------------------------

  /** Puts the form's values in its fields (after loading, or Undo). */
  function fill() {
    const f = s.form;
    $("bd-form").setAttribute("aria-busy", "false");
    $("bd-status").textContent = "";
    $("bd-error").hidden = true;
    for (const el of $("bd-form").elements) el.disabled = false;
    $("bd-title").value = f.title;
    $("bd-subject").value = f.subject;
    $("bd-description").value = f.description;
    $("bd-slug").value = f.appSlug;
    $("bd-system").value = f.system;
    const select = $("bd-label");
    select.replaceChildren(...CHAPTER_LABELS.map((label) => new Option(label, label)), new Option("Other…", OTHER));
    const known = CHAPTER_LABELS.includes(f.chapterLabel);
    select.value = known ? f.chapterLabel : OTHER;
    $("bd-label-other-wrap").hidden = known;
    $("bd-label-other").value = known ? "" : f.chapterLabel;
    renderAuthors();
    renderChapters();
    renderFeatures();
    renderCover();
    renderEditions();
    update();
  }

  /** Everything that follows from the form: the reader's card, the address, problems and the save state. */
  function update() {
    const f = s.form;
    if (!f) return;
    const problems = detailsProblems(f);
    for (const [field, id] of [["title", "bd-title-problem"], ["authors", "bd-authors-problem"], ["appSlug", "bd-slug-problem"]]) {
      $(id).textContent = problems[field] || "";
      $(id).hidden = !problems[field];
    }
    $("bd-title").setAttribute("aria-invalid", String(Boolean(problems.title)));
    $("bd-slug").setAttribute("aria-invalid", String(Boolean(problems.appSlug)));
    const labels = chapterLabels(f.chapters, f.chapterLabel);
    for (const [i, li] of [...$("bd-chapters").children].entries()) {
      const label = li.querySelector(".order-num");
      if (label) label.textContent = labels[i]?.replace(/^.* /, "") ?? "";
      li.querySelector("input")?.setAttribute("aria-invalid", String(Boolean(problems[`chapter-${i}`])));
    }

    // How readers see it
    $("bd-look-subject").textContent = f.subject;
    $("bd-look-title").textContent = f.title || "Untitled";
    $("bd-look-authors").textContent = f.authors.join(", ");
    const hero = $("bd-look-hero");
    const picture = f.heroImage ? pictureUrls.get(`${s.repo}:${f.heroImage}`) : null;
    hero.style.backgroundColor = coverColor(s.repo || "");
    hero.style.backgroundImage = picture ? `linear-gradient(rgba(0,0,0,0.05), rgba(0,0,0,0.55)), url("${picture}")` : "";
    $("bd-look-chapters").replaceChildren(
      ...f.chapters.map((chapter, i) => {
        const li = document.createElement("li");
        li.textContent = `${labels[i]}: ${chapter.title}`;
        return li;
      }),
    );

    // Web address
    const where = app.target();
    const address = $("bd-address");
    if (where?.target === "availabooks") {
      const slug = document.createElement("b");
      slug.textContent = f.appSlug;
      address.replaceChildren("availabooks.org/", slug);
    } else {
      address.textContent = (where?.url || "").replace(/^https:\/\//, "");
    }
    renderSaved();
  }

  function renderAuthors() {
    const box = $("bd-authors");
    for (const chip of box.querySelectorAll(".author-chip")) chip.remove();
    const add = $("bd-author-add");
    for (const [i, name] of s.form.authors.entries()) {
      const chip = document.createElement("span");
      chip.className = "author-chip";
      chip.textContent = name;
      const remove = document.createElement("button");
      remove.type = "button";
      remove.textContent = "×";
      remove.setAttribute("aria-label", `Remove ${name}`);
      remove.addEventListener("click", () => {
        s.form.authors.splice(i, 1);
        dropBio(name);
        renderAuthors();
        changed(0);
        add.focus();
      });
      chip.append(remove);
      box.insertBefore(chip, add);
    }
    renderBios();
  }

  // ----- About the authors -----------------------------------------------------

  /** An author taken off the list takes their bio and photo along, unless they're still listed twice. */
  function dropBio(name) {
    if (!s.form.authors.includes(name)) delete s.form.authorBios[name];
  }

  /** One block per author: a photo (chosen from the book's pictures or uploaded) and a bio. */
  function renderBios() {
    const box = $("bd-bios");
    const names = [...new Set(s.form.authors)];
    if (!names.length) {
      const empty = document.createElement("p");
      empty.className = "hint";
      empty.textContent = "Add an author above, then their photo and bio here.";
      box.replaceChildren(empty);
      return;
    }
    box.replaceChildren(...names.map((name, i) => bioBlock(name, i)));
  }

  function bioBlock(name, i) {
    const entry = () => s.form.authorBios[name] || (s.form.authorBios[name] = { photo: "", bio: "" });
    const current = s.form.authorBios[name] || { photo: "", bio: "" };
    const block = document.createElement("div");
    block.className = "bio-block";
    const heading = document.createElement("h4");
    heading.textContent = name;

    const row = document.createElement("div");
    row.className = "cover-row";
    const thumb = document.createElement("div");
    thumb.className = "cover-thumb bio-thumb";
    const actions = document.createElement("div");
    actions.className = "cover-actions";
    const pickLabel = document.createElement("label");
    pickLabel.className = "small";
    pickLabel.textContent = "Photo from the book's pictures ";
    const pick = document.createElement("select");
    pickLabel.append(pick);
    const buttons = document.createElement("span");
    buttons.className = "cover-buttons";
    const file = document.createElement("input");
    file.type = "file";
    file.accept = "image/jpeg,image/png,image/webp,image/gif";
    file.className = "sr-only";
    file.id = `bd-bio-file-${i}`;
    const upload = document.createElement("label");
    upload.className = "button outline small-button";
    upload.htmlFor = file.id;
    upload.textContent = "Upload a photo";
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "small-button";
    remove.textContent = "Remove";
    const status = document.createElement("span");
    status.className = "hint";
    status.setAttribute("role", "status");
    buttons.append(file, upload, remove);
    actions.append(pickLabel, buttons, status);
    row.append(thumb, actions);

    const bioLabel = document.createElement("label");
    bioLabel.className = "field";
    bioLabel.textContent = `About ${name}`;
    const bio = document.createElement("textarea");
    bio.className = "text-field";
    bio.rows = 4;
    bio.placeholder = "A few sentences: who they are and why they wrote this book. Markdown links work.";
    bio.value = current.bio;
    bioLabel.append(bio);

    const showPhoto = () => {
      const photo = s.form.authorBios[name]?.photo || "";
      pick.replaceChildren(new Option("None", ""), ...s.images.map((n) => new Option(n, n)));
      if (photo && !s.images.includes(photo)) pick.add(new Option(`${photo} (not in images/)`, photo));
      pick.value = photo;
      remove.hidden = !photo;
      thumb.style.backgroundImage = "";
      if (photo && s.images.includes(photo)) {
        pictureUrl(photo)
          .then((url) => {
            if (s.form?.authorBios[name]?.photo === photo) thumb.style.backgroundImage = `url("${url}")`;
          })
          .catch((err) => app.log(`Couldn't show ${name}'s photo ${photo}: ${err.message}`, "err"));
      }
    };
    const setPhoto = (photo) => {
      entry().photo = photo;
      showPhoto();
      changed(0);
    };
    pick.addEventListener("change", () => setPhoto(pick.value));
    remove.addEventListener("click", () => setPhoto(""));
    file.addEventListener("change", () => {
      const chosen = file.files[0];
      file.value = "";
      if (chosen) uploadPicture(chosen, status, `${name}'s photo`, (photo) => s.form?.authors.includes(name) && setPhoto(photo));
    });
    bio.addEventListener("input", () => {
      entry().bio = bio.value;
      changed(TYPING_PAUSE);
    });
    bio.addEventListener("blur", flush);
    showPhoto();

    block.append(heading, row, bioLabel);
    return block;
  }

  function renderChapters() {
    const list = $("bd-chapters");
    list.replaceChildren(
      ...s.form.chapters.map((chapter, i) => {
        const li = document.createElement("li");
        li.className = "order-row";
        li.dataset.index = String(i);
        const handle = document.createElement("span");
        handle.className = "order-handle";
        handle.setAttribute("aria-hidden", "true");
        handle.textContent = "⋮⋮";
        handle.addEventListener("pointerdown", () => (li.draggable = true));
        const num = document.createElement("span");
        num.className = "order-num";
        const input = document.createElement("input");
        input.className = "order-title";
        input.value = chapter.title;
        input.autocomplete = "off";
        input.setAttribute("aria-label", `${chapterLabels(s.form.chapters, s.form.chapterLabel)[i]} title`);
        input.addEventListener("input", () => {
          chapter.title = input.value;
          changed(TYPING_PAUSE);
        });
        input.addEventListener("blur", flush);
        li.append(handle, num, input);
        if (chapter.appendix) {
          const tag = document.createElement("span");
          tag.className = "chip";
          tag.textContent = "Appendix";
          li.append(tag);
        }
        const moves = document.createElement("span");
        moves.className = "order-moves";
        for (const [step, mark, word] of [[-1, "↑", "up"], [1, "↓", "down"]]) {
          const button = document.createElement("button");
          button.type = "button";
          button.className = "icon-btn";
          button.textContent = mark;
          button.setAttribute("aria-label", `Move ${chapter.title || "this chapter"} ${word}`);
          button.disabled = i + step < 0 || i + step >= s.form.chapters.length;
          button.addEventListener("click", () => {
            move(i, i + step);
            list.children[i + step]?.querySelectorAll("button")[step < 0 ? 0 : 1]?.focus();
          });
          moves.append(button);
        }
        li.append(moves);

        li.addEventListener("dragstart", (event) => {
          event.dataTransfer.effectAllowed = "move";
          event.dataTransfer.setData("text/plain", String(i));
          li.classList.add("dragging");
        });
        li.addEventListener("dragend", () => {
          li.draggable = false;
          li.classList.remove("dragging");
          for (const row of list.children) row.classList.remove("drop-before", "drop-after");
        });
        li.addEventListener("dragover", (event) => {
          event.preventDefault();
          const after = event.offsetY > li.offsetHeight / 2;
          li.classList.toggle("drop-before", !after);
          li.classList.toggle("drop-after", after);
        });
        li.addEventListener("dragleave", () => li.classList.remove("drop-before", "drop-after"));
        li.addEventListener("drop", (event) => {
          event.preventDefault();
          const from = Number(event.dataTransfer.getData("text/plain"));
          const after = li.classList.contains("drop-after");
          let to = i + (after ? 1 : 0);
          if (from < to) to--;
          if (Number.isInteger(from) && from !== to) move(from, to);
        });
        return li;
      }),
    );
  }

  function move(from, to) {
    const [chapter] = s.form.chapters.splice(from, 1);
    s.form.chapters.splice(to, 0, chapter);
    renderChapters();
    changed(0);
  }

  function renderFeatures() {
    $("bd-features").replaceChildren(
      ...FEATURES.map((feature) => {
        const label = document.createElement("label");
        label.className = "feature";
        const box = document.createElement("input");
        box.type = "checkbox";
        box.checked = s.form.features[feature.name];
        box.addEventListener("change", () => {
          s.form.features[feature.name] = box.checked;
          changed(0);
        });
        const text = document.createElement("span");
        const title = document.createElement("span");
        title.className = "feature-title";
        title.textContent = feature.title;
        const more = document.createElement("span");
        more.className = "muted small";
        more.textContent = feature.text;
        if (feature.name === "listen") {
          const link = document.createElement("a");
          link.textContent = "Narration";
          link.href = "#";
          link.addEventListener("click", (event) => {
            event.preventDefault();
            app.go("narration");
          });
          more.append(" Voices and speed are on the ", link, " tab.");
        }
        text.append(title, more);
        label.append(box, text);
        return label;
      }),
    );
  }

  function renderEditions() {
    const { editions, edition } = s.form;
    const note = $("bd-editions");
    note.hidden = editions.length < 2;
    note.textContent = `This book has ${editions.length} editions (${editions.join(", ")}). This is the order of "${edition}"; change the others as text, under Advanced.`;
    $("bd-editions-adv").textContent = editions.length
      ? `Editions (versions): ${editions.map((name) => `"${name}"`).join(", ")}`
      : "This book has no editions (versions) yet, so it has no chapters.";
  }

  // ----- The cover picture -----------------------------------------------------

  function renderCover() {
    const f = s.form;
    const pick = $("bd-cover-pick");
    pick.replaceChildren(new Option("None", ""), ...s.images.map((name) => new Option(name, name)));
    if (f.heroImage && !s.images.includes(f.heroImage)) pick.add(new Option(`${f.heroImage} (not in images/)`, f.heroImage));
    pick.value = f.heroImage;
    $("bd-cover-name").textContent = f.heroImage || "No cover picture: readers see the book's colour.";
    $("bd-cover-remove").hidden = !f.heroImage;
    const thumb = $("bd-cover-thumb");
    thumb.style.backgroundColor = coverColor(s.repo || "");
    thumb.style.backgroundImage = "";
    if (f.heroImage && s.images.includes(f.heroImage)) {
      pictureUrl(f.heroImage)
        .then((url) => {
          if (s.form?.heroImage !== f.heroImage) return;
          thumb.style.backgroundImage = `url("${url}")`;
          update();
        })
        .catch((err) => app.log(`Couldn't show the cover picture ${f.heroImage}: ${err.message}`, "err"));
    }
  }

  /** An object URL for one of the book's pictures, loaded from GitHub once. */
  async function pictureUrl(name) {
    const key = `${s.repo}:${name}`;
    if (pictureUrls.has(key)) return pictureUrls.get(key);
    const repo = s.repo;
    const { files } = await app.gh().branchFiles(repo, MANUSCRIPT_BRANCH);
    const file = files[`images/${name}`];
    if (!file) throw new Error(`images/${name} isn't in the book.`);
    const bytes = await app.gh().blobBytes(repo, file.sha);
    const url = URL.createObjectURL(new Blob([bytes], { type: pictureType(name) }));
    pictureUrls.set(key, url);
    return url;
  }

  async function uploadCover(file) {
    await uploadPicture(file, $("bd-cover-status"), "the cover picture", (name) => {
      s.form.heroImage = name;
      renderCover();
      changed(0);
    });
  }

  /**
   * Adds a picture to the book's images/ on manuscript, then hands its name to done.
   * @param {File} file
   * @param {HTMLElement} status - Where to say how it's going.
   * @param {string} what - The picture, for the commit message and the log: "the cover picture".
   * @param {(name: string) => void} done
   */
  async function uploadPicture(file, status, what, done) {
    if (!/^image\/(jpeg|png|webp|gif)$/.test(file.type)) {
      status.textContent = "Choose a JPEG, PNG, WebP or GIF picture.";
      return;
    }
    if (file.size > MAX_COVER_BYTES) {
      status.textContent = `That picture is ${(file.size / 1048576).toFixed(1)} MB. Choose one under 5 MB, so the book loads quickly.`;
      return;
    }
    const repo = s.repo;
    const name = freeName(file.name);
    status.textContent = "Uploading…";
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const sha = await app.gh().createBlob(repo, bytes);
      await app.gh().commitToBranch(repo, MANUSCRIPT_BRANCH, async () => ({ message: `Add ${what} ${name} (Author Tools)`, put: { [`images/${name}`]: sha } }));
      if (s.repo !== repo) return;
      pictureUrls.set(`${repo}:${name}`, URL.createObjectURL(new Blob([bytes], { type: file.type })));
      s.images = [...s.images, name].sort();
      app.log(`Added images/${name} to ${repo}.`, "ok");
      status.textContent = "";
      done(name);
    } catch (err) {
      status.textContent = `Couldn't upload it: ${err.message}`;
      app.log(`Couldn't upload ${what} to ${repo}: ${err.message}`, "err");
    }
  }

  /** A file name for an uploaded picture: plain, and not one the book already has. */
  function freeName(original) {
    const dot = original.lastIndexOf(".");
    const ext = (dot > 0 ? original.slice(dot + 1) : "jpg").toLowerCase().replace("jpeg", "jpg");
    const stem =
      (dot > 0 ? original.slice(0, dot) : original)
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "") || "cover";
    let name = `${stem}.${ext}`;
    for (let n = 2; s.images.includes(name); n++) name = `${stem}-${n}.${ext}`;
    return name;
  }

  // ----- Saving ----------------------------------------------------------------

  /** The form changed: save after wait ms (0: now). */
  function changed(wait) {
    update();
    clearTimeout(s.timer);
    s.timer = setTimeout(() => {
      s.timer = null;
      save();
    }, wait);
    renderSaved();
  }

  /** Saves now any change waiting for the author to stop typing. */
  function flush() {
    clearTimeout(s.timer);
    s.timer = null;
    return save();
  }

  function dirty() {
    return Boolean(s.form && s.base) && JSON.stringify(s.form) !== JSON.stringify(s.base);
  }

  async function save({ undoing = false } = {}) {
    if (s.saving) {
      s.again = true;
      return s.saving;
    }
    if (!dirty()) return renderSaved();
    const problems = detailsProblems(s.form);
    if (Object.keys(problems).length) {
      s.error = "";
      return renderSaved();
    }
    const repo = s.repo;
    const base = s.base;
    const form = structuredClone(s.form);
    if (form.appSlug !== base.appSlug) {
      const ok = confirm(
        `Change the book's web address from "${base.appSlug}" to "${form.appSlug}"? Links people have already shared to the old ` +
          "address stop working once it's published, and its narration clips are kept under the address.",
      );
      if (!ok) {
        s.form.appSlug = base.appSlug;
        $("bd-slug").value = base.appSlug;
        update();
        return;
      }
    }
    const what = describeChange(base, form);
    s.error = "";
    s.saving = (async () => {
      renderSaved();
      try {
        const result = await app.gh().commitToBranch(repo, MANUSCRIPT_BRANCH, async ({ readText }) => {
          const text = await readText("config.json");
          if (text === null) throw new Error(`config.json isn't on ${MANUSCRIPT_BRANCH} any more.`);
          let latest;
          try {
            latest = JSON.parse(text);
          } catch (err) {
            throw new Error(`config.json on GitHub isn't valid JSON now (${err.message}), so this wasn't saved. Fix it under Settings, Advanced.`);
          }
          const out = configTextLike(text, applyDetails(latest, base, form));
          return out === text ? null : { message: `Book details: ${what || "changes"} (Author Tools)`, putText: { "config.json": out } };
        });
        if (s.repo !== repo) return;
        if (!undoing) s.undo.push(base);
        s.base = form;
        s.savedAt = Date.now();
        if (result) app.log(`Saved ${repo}'s details: ${what} (${result.commitSha.slice(0, 7)}).`, "ok");
        app.onSaved(form);
      } catch (err) {
        if (s.repo !== repo) return;
        s.error = err.message;
        app.log(`Couldn't save ${repo}'s details: ${err.message}`, "err");
      } finally {
        s.saving = null;
      }
      if (s.again) {
        s.again = false;
        if (dirty() && !s.error) await save();
      }
      renderSaved();
    })();
    return s.saving;
  }

  function renderSaved() {
    const text = $("bd-saved");
    text.className = "save-state";
    text.replaceChildren();
    $("bd-undo").disabled = !s.form || Boolean(s.saving) || (!s.undo.length && !dirty());
    const last = s.undo.length ? describeChange(s.undo.at(-1), s.base) : "";
    $("bd-undo").title = dirty() ? "Put back what was saved" : last ? `Put back ${last} as it was` : "";
    if (!s.form) return;
    const problems = Object.values(detailsProblems(s.form));
    if (s.saving) {
      text.textContent = "Saving…";
    } else if (s.error) {
      text.classList.add("err");
      const again = document.createElement("button");
      again.type = "button";
      again.className = "link-btn";
      again.textContent = "Try again";
      again.addEventListener("click", () => save());
      text.append(`Not saved: ${s.error} `, again);
    } else if (problems.length && dirty()) {
      text.classList.add("warn");
      text.textContent = `Not saved yet: ${problems[0]}`;
    } else if (dirty()) {
      text.textContent = "Saving in a moment…";
    } else if (s.savedAt) {
      text.classList.add("ok");
      text.textContent = `✓ Saved automatically · ${savedAgo(s.savedAt)}`;
    } else {
      text.textContent = "Changes save automatically.";
    }
  }


  async function undo() {
    if (s.saving || !s.form) return;
    clearTimeout(s.timer);
    s.timer = null;
    if (dirty()) {
      s.form = structuredClone(s.base);
    } else {
      const previous = s.undo.pop();
      if (!previous) return;
      s.form = structuredClone(previous);
    }
    fill();
    await save({ undoing: true });
  }

  // ----- Events ----------------------------------------------------------------

  function typed(id, field) {
    $(id).addEventListener("input", () => {
      if (!s.form) return;
      s.form[field] = $(id).value;
      changed(TYPING_PAUSE);
    });
    $(id).addEventListener("blur", flush);
  }
  typed("bd-title", "title");
  typed("bd-subject", "subject");
  typed("bd-description", "description");
  // The web address saves when the author leaves the field, not while typing: changing it asks first.
  $("bd-slug").addEventListener("input", () => {
    if (!s.form) return;
    s.form.appSlug = $("bd-slug").value.trim();
    update();
  });
  $("bd-slug").addEventListener("change", () => changed(0));

  $("bd-label").addEventListener("change", () => {
    const value = $("bd-label").value;
    $("bd-label-other-wrap").hidden = value !== OTHER;
    if (value === OTHER) {
      $("bd-label-other").focus();
      return;
    }
    s.form.chapterLabel = value;
    changed(0);
  });
  $("bd-label-other").addEventListener("input", () => {
    s.form.chapterLabel = $("bd-label-other").value.trim() || "Chapter";
    changed(TYPING_PAUSE);
  });
  $("bd-label-other").addEventListener("blur", flush);
  $("bd-system").addEventListener("change", () => {
    s.form.system = $("bd-system").value;
    changed(0);
  });

  const addAuthor = () => {
    const input = $("bd-author-add");
    const name = input.value.trim();
    if (!name || !s.form) return;
    s.form.authors.push(name);
    input.value = "";
    renderAuthors();
    changed(0);
  };
  $("bd-author-add").addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === ",") {
      event.preventDefault();
      addAuthor();
    } else if (event.key === "Backspace" && !event.target.value && s.form?.authors.length) {
      dropBio(s.form.authors.pop());
      renderAuthors();
      changed(TYPING_PAUSE);
    }
  });
  $("bd-author-add").addEventListener("blur", addAuthor);
  $("bd-authors").addEventListener("click", (event) => {
    if (event.target === $("bd-authors")) $("bd-author-add").focus();
  });

  $("bd-cover-pick").addEventListener("change", () => {
    s.form.heroImage = $("bd-cover-pick").value;
    renderCover();
    changed(0);
  });
  $("bd-cover-remove").addEventListener("click", () => {
    s.form.heroImage = "";
    renderCover();
    changed(0);
  });
  $("bd-cover-file").addEventListener("change", () => {
    const file = $("bd-cover-file").files[0];
    $("bd-cover-file").value = "";
    if (file) uploadCover(file);
  });
  $("bd-form").addEventListener("submit", (event) => event.preventDefault());
  $("bd-undo").addEventListener("click", undo);

  // The "a few seconds ago" moves on while the screen is up.
  setInterval(() => {
    if (s.visible && s.savedAt && !s.saving) renderSaved();
  }, 30_000);

  return {
    /** Shows the open book's details, loading them when it's another book or they may have changed on GitHub. */
    show() {
      s.visible = true;
      const repo = app.repo();
      if (!repo) return;
      const stale = Date.now() - s.loadedAt > 30_000;
      if (repo !== s.repo || s.error || (stale && !dirty() && !s.saving && !s.timer)) load();
      else update();
    },
    /** Leaving the screen saves any change still waiting. */
    hide() {
      s.visible = false;
      flush();
    },
    /** Another book: saves what's waiting for this one, then forgets it. */
    clear() {
      flush();
      s.loads++;
      s.repo = null;
      s.form = s.base = null;
      s.loadedAt = 0;
    },
    flush,
    /** A change not saved yet. */
    isDirty: () => Boolean(s.timer || s.saving) || dirty(),
  };
}

function pictureType(name) {
  const ext = name.split(".").pop().toLowerCase();
  return { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif", avif: "image/avif", svg: "image/svg+xml" }[ext] || "application/octet-stream";
}
