// Builds a book's finished static site from its source files. This is the one
// path from a book's markdown to its published pages: the author tools run it
// in the browser to preview a branch and to publish (the output is committed
// to the book repository's `site` branch), and the tests run it in Node.
//
// Ported from book-tools' author/core/staticSite.js. What changed:
//   - files in, files out: no file system, no child processes;
//   - markdown is converted by remark (remark/index.js), which writes the HTML
//     pandoc and pandoc-crossref did, figures numbered included;
//   - spoken tutor lines are not recorded during the build (that needed
//     edge-tts): a line whose clip is on the audio branch plays it, and one
//     without plays silently on its estimated time, and is reported;
//   - no Pagefind index: the publish workflow indexes the site;
//   - build.json records which build made the site and the details
//     availabooks.org lists the book with.

import { versionNames, sourceBaseForChapterId, listImages, listAssessments } from "./book.js";
import { localChapterHtml, chapterModules } from "./markdown.js";
import { markdownToHtml } from "./remark/index.js";
import { loadSkills, skillsForVersion, addProfileBoxes, skillsBookJson } from "./skills.js";
import {
  prependChapterHeading,
  insertChapterModuleScripts,
  splitAroundPost,
  joinAroundPost,
  replacePostBodyContent,
  setTitleSpanText,
  sectionsFromChapterHtml,
  markPagefindBody,
  removeDivsWithAnyClass,
  chapterNumberFromFilename,
  chapterDisplayNumber,
  chapterDisplayLabel,
  rewriteBookLinks,
  collectFigureNumbers,
  rewriteFigureLinks,
  injectChapterAudio,
  narrationClips,
  injectBlockIds,
  removeRetiredBlocks,
  injectTutorLessons,
  injectTutorActs,
  applyTutorClipDurations,
  buildAudioManifestScript,
} from "./html.js";
import { sha1Hex } from "./sha1.js";
import { buildTocHtml, buildBookJson } from "./toc.js";
import { encryptAssessmentDoc } from "./assessmentCrypto.js";
import { BUILD_VERSION, CONVERTER } from "./version.js";

/** Where availabooks.org serves the system files (/dev/, /stable/) every page loads. */
export const SYSTEM_FILES_ORIGIN = "https://availabooks.org";

/**
 * The system-files version a book uses: config.json's "system", "dev" unless
 * it says "stable".
 * @param {object} config
 */
export function systemVersionFor(config) {
  return config.system === "stable" ? "stable" : "dev";
}

/**
 * The page template's address. The caller fetches it (the build itself does
 * no I/O) and passes its text as `template`.
 * @param {object} config
 */
export function templateUrlFor(config) {
  return `${SYSTEM_FILES_ORIGIN}/${systemVersionFor(config)}/template.html`;
}

// Clip paths pages name: narration manifests, tutor lessons and acts.
const CLIP_PATH_PATTERN = /\/audio\/([_A-Za-z0-9][_A-Za-z0-9-]*)\/([0-9a-z]{4,12}(?:-[0-9]+)?)\.mp3/g;

/** Every clip id named in a page's HTML. */
export function clipIdsInHtml(html, into = new Set()) {
  for (const match of html.matchAll(CLIP_PATH_PATTERN)) into.add(match[2]);
  return into;
}

const MANIFEST_PATTERN = /<script type="application\/json" id="audio-manifest">[^]*?<\/script>/g;
const CLIP_IN_PAGE_PATTERN = /data-audio-id="([0-9a-z]{4,12}(?:-[0-9]+)?)"|\/audio\/[_A-Za-z0-9][_A-Za-z0-9-]*\/([0-9a-z]{4,12}(?:-[0-9]+)?)\.mp3/g;

/**
 * A chapter's clip ids in the order a reader meets them: narrated blocks
 * (data-audio-id), and lesson and act lines (their clip paths), where they
 * sit in the page. The narration manifest at the end is left out: it repeats them.
 */
export function clipIdsInReadingOrder(html) {
  const ids = new Set();
  for (const match of html.replace(MANIFEST_PATTERN, "").matchAll(CLIP_IN_PAGE_PATTERN)) ids.add(match[1] || match[2]);
  return [...ids];
}

/** The start of a clip's words, enough to find it in the chapter. */
function clipSnippet(text) {
  const clean = String(text || "").replace(/\s+/g, " ").trim();
  return clean.length > 140 ? `${clean.slice(0, 139)}…` : clean;
}

/**
 * One clip in clip-order.json: its id; `text`, the start of its words, to find it by; `say`, the whole of
 * what is narrated (see narrationClips in html.js); `voice`, "heading" or "body"; and `mid: true` for a part
 * of a long paragraph with another part after it. A lesson or act line has no element in the page, so it
 * says its own words in the body voice.
 * @param {string} id
 * @param {string | undefined} words - The clip's words, as its id was made from.
 * @param {{ say: string, voice: string, mid: boolean } | undefined} spoken
 */
function clipOrderEntry(id, words, spoken) {
  const entry = {
    id,
    text: clipSnippet(words),
    say: spoken ? spoken.say : String(words || "").replace(/\s+/g, " ").trim(),
    voice: spoken ? spoken.voice : "body",
  };
  if (spoken && spoken.mid) entry.mid = true;
  return entry;
}

/**
 * clip-order.json: every chapter's narration clips in reading order (see clipOrderEntry). Author Tools
 * lists a book's clips from it, and narrates them. A clip in two versions is listed once, where it comes first.
 * @param {{ page: string, title: string, clips: { id: string, text: string, say: string, voice: string, mid?: boolean }[] }[]} order
 * @param {{ commit?: string }} source
 */
function clipOrderJson(order, source) {
  const seen = new Set();
  const chapters = order.map((chapter) => ({
    ...chapter,
    clips: chapter.clips.filter(({ id }) => !seen.has(id) && seen.add(id)),
  }));
  // One clip per line, so a change to the book shows as a small diff.
  const chapterLines = chapters.map((chapter) => {
    const head = `  { "page": ${JSON.stringify(chapter.page)}, "title": ${JSON.stringify(chapter.title)}, "clips": [`;
    if (!chapter.clips.length) return `${head}] }`;
    return `${head}\n${chapter.clips.map((clip) => `    ${JSON.stringify(clip)}`).join(",\n")}\n  ] }`;
  });
  return `{\n "commit": ${JSON.stringify(source.commit || null)},\n "chapters": [\n${chapterLines.join(",\n")}\n ]\n}\n`;
}

// edge-tts made constant-bitrate 48 kbps clips; a clip without a measured
// length in clips.json is estimated from its size that way.
const ESTIMATE_BITS_PER_MS = 48;

/**
 * A clip's length in ms, from the audio branch's clips.json entry, or null.
 * @param {{ bytes?: number, ms?: number } | undefined} clip
 */
function clipMs(clip) {
  if (!clip) return null;
  if (clip.ms) return clip.ms;
  return clip.bytes ? (clip.bytes * 8) / ESTIMATE_BITS_PER_MS : null;
}

/** Splices content into the template's post-body div and sets its title. */
function splicePage(templateHtml, bodyHtml, title) {
  const split = splitAroundPost(templateHtml);
  if (!split) {
    throw new Error("Could not find the post-body div in the page template (template.html).");
  }
  const spliced = joinAroundPost(split.before, replacePostBodyContent(split.content, bodyHtml), split.after);
  return setTitleSpanText(spliced, title);
}

/**
 * The details availabooks.org lists a book with (its catalog.json entry).
 * @param {object} config
 */
export function catalogEntryFor(config) {
  const entry = { title: config.title };
  if (Array.isArray(config.authors) && config.authors.length) entry.authors = config.authors;
  if (config.subject) entry.subject = config.subject;
  if (config.description) entry.description = config.description;
  const chapterCounts = Object.values(config.versions || {}).map((version) => (version.chapters || []).length);
  if (chapterCounts.length) entry.chapters = Math.max(...chapterCounts);
  return entry;
}

/**
 * @typedef {object} BuildOptions
 * @property {import("./book.js").BookFiles} book - The book's source files.
 * @property {object} config - Its parsed config.json.
 * @property {string} template - The text of templateUrlFor(config).
 * @property {string} slug - The book's slug: its address on availabooks.org and
 *   the namespace of its clip ids. config.appSlug, or the repository's name.
 * @property {"pages" | "availabooks"} target - Where the site is served:
 *   "pages" serves narration clips from the site itself (audio/), and
 *   "availabooks" from audio.availabooks.org.
 * @property {Record<string, { bytes?: number, ms?: number }>} [clips] - The
 *   audio branch's clips.json: which clips exist.
 * @property {{ repository?: string, commit?: string }} [source] - Recorded in build.json.
 * @property {(text: string) => void} [log]
 */

/**
 * @typedef {object} BuiltSite
 * @property {Map<string, string | Uint8Array>} files - Generated files by path.
 * @property {Map<string, string>} copies - Output path -> source path, for files
 *   copied unchanged from the book (images), so a publish can reuse their blobs.
 * @property {Map<string, string>} clips - Output path -> clip id, for clips the
 *   site serves itself (target "pages"); they come from the audio branch.
 * @property {string[]} missingClips - Clip ids pages name that the audio branch lacks.
 * @property {string[]} warnings
 * @property {number} chapterCount
 */

/**
 * Builds the whole site.
 * @param {BuildOptions} options
 * @returns {Promise<BuiltSite>}
 */
export async function buildBook(options) {
  const { book, config, template, slug, target = "pages", clips = {}, source = {}, log = () => {} } = options;
  if (!template) throw new Error("buildBook needs the page template's text.");
  if (!slug) throw new Error("buildBook needs the book's slug.");

  const systemVersion = systemVersionFor(config);
  const systemFilesBase = SYSTEM_FILES_ORIGIN;
  const templateHtml = template
    .replace("{{BOOK_TITLE}}", config.title || "Availabooks")
    .replaceAll("{{SYSTEM_VERSION}}", systemVersion)
    .replaceAll("{{SYSTEM_FILES_BASE}}", systemFilesBase);
  const allVersionNames = versionNames(config);
  if (!allVersionNames.length) {
    throw new Error('config.json has no "versions", so there are no chapters to build.');
  }
  const flat = allVersionNames.length === 1;

  const site = {
    files: new Map(),
    copies: new Map(),
    clips: new Map(),
    missingClips: [],
    warnings: [],
    chapterCount: 0,
  };
  const warn = (text) => {
    site.warnings.push(text);
    log(`Warning: ${text}`);
  };
  const audio = {
    clipBase: target === "pages" ? (flat ? "audio/" : "../audio/") : null,
    clipIds: new Set(),
    texts: new Map(), // clip id -> its words, for clip-order.json
    order: [], // each chapter's clips in reading order, for clip-order.json
  };

  for (const versionName of allVersionNames) {
    const prefix = flat ? "" : `${versionName}/`;
    const result = await buildOneVersion({
      book, config, templateHtml, prefix, versionName, allVersionNames, systemVersion, systemFilesBase, slug, clips, audio,
      site, log, warn,
    });
    site.chapterCount += result.chapterCount;
  }

  if (!flat) {
    const links = allVersionNames
      .map((name) => `<div class="book-chapter"><a href="${name}/index.html">${name}</a></div>`)
      .join("\n");
    const chooserHtml = `<div class="book-title">${config.title || ""}</div>\n<div class="book-toc"><div class="book-chapters">\n${links}\n</div></div>`;
    const chooserPage = splicePage(templateHtml, chooserHtml, config.title || "Choose a version");
    site.files.set("index.html", insertChapterModuleScripts(chooserPage, [], systemVersion, systemFilesBase));
  }

  if (audio.order.some((chapter) => chapter.clips.length)) {
    site.files.set("clip-order.json", clipOrderJson(audio.order, source));
  }

  for (const id of [...audio.clipIds].sort()) {
    if (clips[id]) {
      if (target === "pages") site.clips.set(`audio/${id}.mp3`, id);
    } else {
      site.missingClips.push(id);
    }
  }
  if (site.missingClips.length && config.audioEnabled) {
    log(`${site.missingClips.length} clip(s) aren't recorded yet; readers' players skip them.`);
  }

  site.files.set(
    "build.json",
    `${JSON.stringify(
      {
        build: BUILD_VERSION,
        converter: CONVERTER,
        builtAt: new Date().toISOString(),
        slug,
        target,
        ...(source.repository ? { repository: source.repository } : {}),
        ...(source.commit ? { commit: source.commit } : {}),
        catalog: catalogEntryFor(config),
      },
      null,
      2,
    )}\n`,
  );
  return site;
}

/**
 * config.json's authorBios, ready for the table of contents' About the
 * Author(s) section: each listed author's bio as HTML and photo file, by name.
 * A photo missing from images/ is left out (the reader sees a silhouette),
 * with a warning.
 * @param {import("./book.js").BookFiles} book
 * @param {object} config
 * @param {(text: string) => void} warn
 * @returns {{ bios: Record<string, string>, photos: Record<string, string> }}
 */
export function aboutAuthors(book, config, warn = () => {}) {
  const bios = {};
  const photos = {};
  const entries = config.authorBios && typeof config.authorBios === "object" ? config.authorBios : {};
  for (const name of Array.isArray(config.authors) ? config.authors : []) {
    const entry = Object.prototype.hasOwnProperty.call(entries, name) ? entries[name] : null;
    if (!entry || typeof entry !== "object") continue;
    if (typeof entry.bio === "string" && entry.bio.trim()) bios[name] = markdownToHtml(entry.bio);
    if (typeof entry.photo === "string" && entry.photo.trim()) {
      if (book.has(`images/${entry.photo}`)) photos[name] = entry.photo;
      else warn(`config.json's photo for ${name}, '${entry.photo}', is not in images/, so About the Authors shows a silhouette.`);
    }
  }
  return { bios, photos };
}

/**
 * Makes a page ask for the book.json built with it, by adding a hash of that
 * file to the address the template fetches. GitHub Pages lets browsers keep
 * files for 10 minutes, so with a plain address a reader who reloads just
 * after a publish gets the new chapter with the old contents menu.
 * @param {string} page - Full page HTML.
 * @param {string} bookJson - The version's book.json.
 */
function pinBookJson(page, bookJson) {
  return page.replace("fetch('book.json')", `fetch('book.json?v=${sha1Hex(bookJson).slice(0, 12)}')`);
}

/** Builds one version's pages into `prefix` (empty for a book with one version). */
async function buildOneVersion(ctx) {
  const {
    book, config, templateHtml, prefix, versionName, allVersionNames, systemVersion, systemFilesBase, slug, clips, audio,
    site, log, warn,
  } = ctx;
  const chapterLabel = config.chapterLabel || "Chapter";
  const versionChapters = config.versions[versionName].chapters || [];
  const otherVersionNames = allVersionNames.filter((name) => name !== versionName);
  // One id namespace per book, shared by every chapter, so two paragraphs in
  // different chapters never share a clip or an annotation anchor.
  const usedAudioIds = new Set();
  const usedBlockIds = new Set();

  for (const name of listImages(book)) {
    site.copies.set(`${prefix}images/${name}`, `images/${name}`);
  }
  if (config.heroImage && !book.has(`images/${config.heroImage}`)) {
    warn(`config.json's heroImage '${config.heroImage}' is not in images/, so the table of contents has no background image.`);
  }
  const about = aboutAuthors(book, config, warn);

  // skills.yaml turns on the learner profile. A broken one stops the build
  // rather than publishing profiles that silently leave skills out.
  const skills = config.learnerProfileEnabled === false ? null : loadSkills(book);
  if (skills && skills.errors.length > 0) {
    throw new Error(`skills.yaml has problems:\n  ${skills.errors.join("\n  ")}`);
  }

  const built = [];
  for (const chapter of versionChapters) {
    const base = sourceBaseForChapterId(book, chapter.id);
    // A number for a regular chapter, a letter ("A") for an appendix.
    const chapterNumber = chapter.appendix
      ? chapterDisplayNumber(chapter, versionChapters)
      : Number(chapterNumberFromFilename(chapter.filename));
    log(`Building ${prefix}${chapter.filename} from chapters/${base}.md`);
    const rawHtml = localChapterHtml(book, base, chapterNumber);
    const stripped = removeDivsWithAnyClass(rawHtml, otherVersionNames);
    const linked = rewriteBookLinks(stripped, chapterLabel, versionChapters);
    built.push({ chapter, base, html: linked });
    // Let the page (or worker) breathe between chapters.
    await Promise.resolve();
  }

  // Where each skill is taught depends on the version's chapter order.
  let skillsJson = null;
  if (skills) {
    const { htmls, taughtIn, warnings } = skillsForVersion(
      skills.catalog, built.map(({ chapter, html }) => ({ id: chapter.id, html })),
    );
    for (const warning of warnings) warn(`skills: ${warning}`);
    built.forEach((entry, index) => {
      entry.html = addProfileBoxes(htmls[index]);
    });
    skillsJson = skillsBookJson(skills.catalog, taughtIn);
  }

  for (const entry of built) {
    const { chapter } = entry;
    const heading = `${chapterDisplayLabel(chapter, versionChapters, chapterLabel)}: ${chapter.title}`;
    // Tutor lessons first: each ::: {.tutor} YAML block becomes an empty div,
    // so the block-id and narration passes below never see its text.
    const tutor = injectTutorLessons(entry.html, slug, usedAudioIds, chapter.title);
    const acts = injectTutorActs(tutor.html, chapter.title, slug, usedAudioIds);
    for (const clip of [...tutor.tutorClips, ...acts.clips]) audio.texts.set(clip.id, clip.text);
    entry.heading = heading;
    tutor.html = acts.html;
    entry.hasTutor = tutor.tutorClips.length > 0;
    entry.hasActs = acts.count > 0;
    if (entry.hasTutor) {
      const durations = new Map(tutor.tutorClips.map((clip) => [clip.id, clipMs(clips[clip.id])]));
      const unrecorded = tutor.tutorClips.filter((clip) => !clips[clip.id]).length;
      if (unrecorded) warn(`${chapter.title}: ${unrecorded} tutor line(s) have no recording yet, so they play silently.`);
      tutor.html = applyTutorClipDurations(tutor.html, durations);
    }
    if (acts.count > 0 && !config.audioEnabled) {
      warn(`${chapter.title} has acts, but this book has narration off ("audioEnabled" in config.json), so they will not play.`);
    }
    const { html: headed, contentHash } = injectBlockIds(prependChapterHeading(removeRetiredBlocks(tutor.html), heading), usedBlockIds);
    entry.contentHash = contentHash;
    if (!config.audioEnabled) {
      entry.html = headed;
      entry.audioClips = [];
      continue;
    }
    const { html: withAudioIds, audioClips, texts } = injectChapterAudio(headed, slug, usedAudioIds, {
      chunkWords: config.audioChunkWords,
    });
    for (const [id, text] of texts) audio.texts.set(id, text);
    entry.html = withAudioIds + buildAudioManifestScript(audioClips);
    entry.audioClips = audioClips;
  }

  // A cross-chapter figure link needs the target figure's number, known only
  // once its chapter is built, so every chapter is built before any is linked.
  const figureNumbers = {};
  for (const { html } of built) Object.assign(figureNumbers, collectFigureNumbers(html));
  for (const entry of built) {
    entry.html = rewriteFigureLinks(entry.html, figureNumbers, versionChapters);
    clipIdsInHtml(entry.html, audio.clipIds);
    const ids = clipIdsInReadingOrder(entry.html);
    const spoken = narrationClips(entry.html);
    audio.order.push({
      page: `${prefix}${entry.chapter.filename}`,
      title: entry.heading,
      clips: ids.map((id) => clipOrderEntry(id, audio.texts.get(id), spoken.get(id))),
    });
  }

  const tocChapters = built.map(({ chapter, html, contentHash }) => ({
    label: chapterDisplayLabel(chapter, versionChapters, chapterLabel),
    id: chapter.id,
    href: chapter.filename,
    text: chapter.title,
    sections: sectionsFromChapterHtml(html),
    // Annotations compare it to the hash they were anchored against.
    contentHash,
  }));
  const tocHtml = buildTocHtml(config, tocChapters, log, about);
  const tocPage = splicePage(templateHtml, tocHtml, config.title || "Table of Contents");
  // currentVersion tells annotations which variant of a multi-version book
  // they were made in.
  const bookJsonInfo = {
    ...config,
    ...(skillsJson ? { skills: skillsJson } : {}),
    ...(allVersionNames.length > 1 ? { currentVersion: versionName } : {}),
  };
  const bookJson = buildBookJson(bookJsonInfo, tocChapters);
  site.files.set(`${prefix}book.json`, bookJson);

  for (const { chapter, base, html, audioClips, hasTutor, hasActs } of built) {
    const modules = chapterModules(book, base);
    if (audioClips.length > 0) modules.push("audio-player");
    // A one-tool lesson or a chapter act both run from tutor.js.
    if (hasTutor || hasActs) modules.push("tutor");
    if (config.feedbackEnabled !== false) modules.push("feedback");
    if (skillsJson) modules.push("learner-profile");
    if (config.annotationsEnabled !== false) modules.push("annotations-anchor", "annotations");
    if (config.comprehensionPromptEnabled) modules.push("comprehension-prompt");
    let page = insertChapterModuleScripts(
      markPagefindBody(splicePage(templateHtml, html, chapter.title)),
      modules,
      systemVersion,
      systemFilesBase,
    );
    if (audio.clipBase) {
      page = page.replace("</head>", `<meta name="availabooks-clip-base" content="${audio.clipBase}">
</head>`);
    }
    site.files.set(`${prefix}${chapter.filename}`, pinBookJson(page, bookJson));
  }

  const tocPageWithScripts = insertChapterModuleScripts(tocPage, [], systemVersion, systemFilesBase);
  site.files.set(`${prefix}index.html`, pinBookJson(tocPageWithScripts, bookJson));

  for (const fileName of listAssessments(book)) {
    const data = JSON.parse(book.read(`assessments/${fileName}`));
    const dot = fileName.lastIndexOf(".");
    const baseName = dot > 0 ? fileName.slice(0, dot) : fileName;
    site.files.set(`${prefix}assessments/${fileName}`, await encryptAssessmentDoc(baseName, data));
  }

  return { chapterCount: built.length };
}
