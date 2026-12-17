import * as cheerio from "cheerio";
import yaml from "js-yaml";
import { decodeHTML } from "entities";
import { sha1, sha1Hex } from "./sha1.js";

// Keyspace for paragraphHashId's 6-character base36 ids (36^6 = 2,176,782,336).
// 4 characters (36^4 = 1,679,616) gave a ~25% chance of at least one collision
// in a 1,000-paragraph book once ids became book-wide rather than per-chapter
// (audio is now a flat /audio/<slug>/<id>.mp3 namespace); 6 characters keeps
// that risk under 0.03% even for a very large book, with the "-2", "-3", ...
// dedup suffix below as a safety net regardless.
const AUDIO_ID_KEYSPACE = 36 ** 6;

const POST_BODY_OPEN_TAG = /<div\b[^>]*\bclass=(["'])[^"']*\bpost-body\b[^"']*\1[^>]*>/i;
const DIV_TAG = /<div\b[^>]*>|<\/div>/gi;

/**
 * Marks the start of the theme's per-post title span, e.g.
 * `<h1 class='post-title entry-title' ...><span id='title'>2. Understanding
 * SQL</span></h1>`. Lives just outside the post-body div (in splitAroundPost's
 * `before`), so it's chapter-specific chrome, not part of `content`.
 */
const TITLE_SPAN_MARKER = "id='title'>";

/**
 * Reads the text currently inside a page's id='title' span, or null if the
 * page has no such span.
 * @param {string} html - Full page HTML.
 */
function getTitleSpanText(html) {
  const markerIndex = html.indexOf(TITLE_SPAN_MARKER);
  if (markerIndex === -1) {
    return null;
  }
  const afterMarker = html.slice(markerIndex + TITLE_SPAN_MARKER.length);
  const closingSpanIndex = afterMarker.indexOf("</span>");
  return closingSpanIndex === -1 ? null : afterMarker.slice(0, closingSpanIndex);
}

/**
 * Returns html with the text inside its id='title' span replaced by newTitle.
 * No-op (returns html unchanged) if the page has no such span.
 * @param {string} html - Full page HTML.
 * @param {string} newTitle - Replacement title text.
 */
function setTitleSpanText(html, newTitle) {
  const markerIndex = html.indexOf(TITLE_SPAN_MARKER);
  if (markerIndex === -1) {
    return html;
  }
  const before = html.slice(0, markerIndex);
  const afterMarker = html.slice(markerIndex + TITLE_SPAN_MARKER.length);
  const closingSpanIndex = afterMarker.indexOf("</span>");
  const after = closingSpanIndex === -1 ? afterMarker : afterMarker.slice(closingSpanIndex + "</span>".length);
  return `${before}${TITLE_SPAN_MARKER}${newTitle}</span>${after}`;
}

/**
 * Loads an HTML fragment the way BeautifulSoup('html.parser') would: no
 * auto-inserted <html>/<head>/<body> wrapper.
 * @param {string} html - HTML (a full chapter body, not a full document).
 */
function loadFragment(html) {
  return cheerio.load(html, {}, false);
}

/**
 * template.html's (tools/system-files/<version>/template.html) marker for
 * where a page's own chapter-module <script> tags go, in its <head> — see
 * insertChapterModuleScripts.
 */
const CHAPTER_MODULE_SCRIPTS_PLACEHOLDER = "<!--CHAPTER_MODULE_SCRIPTS-->";

/**
 * Replaces the CHAPTER_MODULE_SCRIPTS_PLACEHOLDER marker in a built page
 * with one deferred <script> tag per module name declared in that chapter's
 * frontmatter (see markdown.js's chapterModules) — matching the template's
 * own {{SYSTEM_VERSION}}/{{SYSTEM_FILES_BASE}} substitution so module
 * scripts load from the same system-files version and base as
 * system.js/css.css. Empty moduleNames just removes the marker.
 * @param {string} html - Full page HTML containing the marker.
 * @param {string[]} moduleNames - Module names to load for this page.
 * @param {string} systemVersion - "dev" or "stable" — this book's
 *   config.json "system" field.
 * @param {string} systemFilesBase - "" (root-relative) or the production
 *   origin, see staticSite.js's systemFilesBaseFor.
 */
function insertChapterModuleScripts(html, moduleNames, systemVersion, systemFilesBase) {
  const scriptsHtml = moduleNames
    .map((name) => `<script src="${systemFilesBase}/${systemVersion}/${name}.js" defer></script>`)
    .join("\n");
  return html.replace(CHAPTER_MODULE_SCRIPTS_PLACEHOLDER, scriptsHtml);
}

/**
 * Blocks for retired modules (markdown.js's REMOVED_MODULES): AbilityBy
 * embeds (```abby), graded AbilityBy orals (::: {.abby-assignment}) and the
 * app's sign-in panel (```auth). Nothing renders them any more, so they are
 * left out of the page instead of showing as an empty box or raw code.
 * `availabooks check` warns about them (check.js).
 */
const RETIRED_BLOCK_SELECTOR = "pre.abby, pre.auth, div.abby-assignment";

/**
 * A-quiz attributes for its retired graded mode, which sent scores to the
 * app's gradebook. Without them every quiz is practice, checked as the reader
 * goes. Pandoc writes attributes it doesn't know with a data- prefix, so both
 * spellings go.
 */
const RETIRED_QUIZ_ATTRIBUTES = ["submit", "assessment-id", "origin"].flatMap((name) => [name, `data-${name}`]);

/**
 * Removes RETIRED_BLOCK_SELECTOR blocks (and a sourceCode wrapper left empty),
 * and turns graded quizzes into practice ones (RETIRED_QUIZ_ATTRIBUTES).
 * @param {string} html - Chapter body HTML fragment.
 */
function removeRetiredBlocks(html) {
  const $ = loadFragment(html);
  const blocks = $(RETIRED_BLOCK_SELECTOR);
  const quizzes = $("pre.a-quiz").filter((_, el) => RETIRED_QUIZ_ATTRIBUTES.some((name) => $(el).attr(name) !== undefined));
  if (blocks.length === 0 && quizzes.length === 0) {
    return html;
  }
  quizzes.each((_, el) => {
    for (const name of RETIRED_QUIZ_ATTRIBUTES) {
      $(el).removeAttr(name);
    }
  });
  blocks.each((_, el) => {
    const $el = $(el);
    const $wrapper = $el.parent("div.sourceCode");
    if ($wrapper.length && $wrapper.children().length === 1) {
      $wrapper.remove();
    } else {
      $el.remove();
    }
  });
  return $.html();
}

/**
 * Prepends an `<h1>` with headingText as the first element of a chapter's
 * body content, e.g. "Lesson 1: Becoming an Electrician". Carries
 * data-pagefind-meta="title" so Pagefind's search index (see
 * pagefindIndex.js) uses this per-chapter heading as each result's title
 * instead of falling back to the page's <title> tag, which is the same
 * book-wide title on every page (see template.html).
 * @param {string} html - Generated chapter HTML.
 * @param {string} headingText - Full chapter name for the heading.
 */
function prependChapterHeading(html, headingText) {
  const $ = loadFragment(html);
  const $heading = $("<h1></h1>").attr("data-pagefind-meta", "title").text(headingText);
  $.root().prepend($heading);
  return $.html();
}

/**
 * Collects h2 headings as TOC section entries.
 * @param {string} html - Generated chapter HTML.
 */
function sectionsFromChapterHtml(html) {
  const $ = loadFragment(html);
  const sections = [];
  $("h2").each((_, el) => {
    const $heading = $(el);
    const id = $heading.attr("id");
    // headings inside a captured AI reply belong to the reply, not the chapter
    if (!id || $heading.closest(".ai-conversation").length) {
      return;
    }
    const text = $heading.text().replace(/\s+/g, " ").trim();
    sections.push({ text, id });
  });
  return sections;
}

const MONTH_NAMES = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

/**
 * Formats a "YYYY-MM-DD" (or full ISO) capture date as "September 26, 2026",
 * reading the date parts directly so the reader's time zone can't shift the day.
 * Returns the input unchanged if it isn't in that form.
 * @param {string} captured - The div's data-captured value.
 */
function formatCaptureDate(captured) {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(captured);
  if (!match) {
    return captured;
  }
  const month = MONTH_NAMES[Number(match[2]) - 1];
  return month ? `${month} ${Number(match[3])}, ${match[1]}` : captured;
}

/**
 * The caption naming where an AI reply came from, built from the div's
 * data-assistant, data-model, data-captured and data-status attributes
 * (e.g. "Reply from Gemini, captured September 26, 2026"), or null when the
 * div carries none of them.
 * @param {import("cheerio").CheerioAPI} $ - The loaded fragment.
 * @param {import("cheerio").Cheerio} $aiDiv - One div.ai-conversation.
 */
function aiSourceCaption($, $aiDiv) {
  const assistant = $aiDiv.attr("data-assistant");
  const model = $aiDiv.attr("data-model");
  const captured = $aiDiv.attr("data-captured");
  if ($aiDiv.attr("data-status") === "pending") {
    return $('<div class="ai-source ai-source-pending"></div>').text("Reply not captured yet");
  }
  if (!assistant && !captured) {
    return null;
  }
  const parts = [assistant ? `Reply from ${assistant}` : "Reply"];
  if (captured) {
    parts.push(`captured ${formatCaptureDate(captured)}`);
  }
  const $caption = $('<div class="ai-source"></div>').text(parts.join(", "));
  if (model) {
    $caption.attr("title", `Model: ${model}`);
  }
  return $caption;
}

/**
 * Injects a clickable AI-prompt affordance into each div.ai-conversation's
 * first blockquote, sourced from the div's data-prompt attribute, and a
 * caption just after it naming the assistant and capture date.
 * @param {string} html - Chapter HTML that may contain ai-conversation divs.
 */
function makeAiConversation(html) {
  const $ = loadFragment(html);
  const aiDivs = $("div.ai-conversation");
  if (aiDivs.length === 0) {
    return html;
  }
  aiDivs.each((_, el) => {
    const $aiDiv = $(el);
    const $blockquote = $aiDiv.find("blockquote").first();
    if ($blockquote.length === 0) {
      return;
    }
    const $promptDiv = $('<div class="ai-prompt"></div>');
    const $textSpan = $('<span class="ai-prompt-text"></span>').text($aiDiv.attr("data-prompt") || "");
    const $xSpan = $(
      '<span class="ai-prompt-x material-symbols-outlined" onclick="copyThisPrompt(event)">send</span>',
    );
    $promptDiv.append($textSpan).append($xSpan);
    $blockquote.prepend($promptDiv);
    const $caption = aiSourceCaption($, $aiDiv);
    if ($caption) {
      $blockquote.after($caption);
    }
  });
  return $.html();
}

/**
 * Runs post-conversion HTML preprocessing. Currently just the AI-conversation
 * prompt injection; mirrors tools/utils.py's runPreProcess.
 * @param {string} html - Chapter HTML fresh from the converter (remark/index.js).
 */
function runPreProcess(html) {
  return makeAiConversation(html);
}

/**
 * A short, content-derived id for a narratable element (see
 * injectChapterAudio): 6 base36 characters (0-9, a-z) from a SHA-1 hash of
 * its own normalized text — stable across rebuilds and independent of its
 * position, so inserting or removing a *different* element elsewhere in
 * the book never changes it (editing this element's own wording does
 * change it, which is correct: the old clip no longer matches the new
 * words anyway). Collisions (two different elements hashing to the same 6
 * characters) are deduped with a "-2", "-3", ... suffix, same convention as
 * sections.ts's heading ids.
 * @param {string} text - Normalized element text.
 * @param {Set<string>} usedIds - Ids already assigned earlier in this BOOK
 *   (shared across every chapter, not reset per chapter — see
 *   injectChapterAudio) — mutated to record the id this call returns.
 */
function paragraphHashId(text, usedIds) {
  const digest = sha1(text);
  const first32 = ((digest[0] << 24) | (digest[1] << 16) | (digest[2] << 8) | digest[3]) >>> 0;
  const base = (first32 % AUDIO_ID_KEYSPACE).toString(36).padStart(6, "0");
  let id = base;
  let suffix = 2;
  while (usedIds.has(id)) {
    id = `${base}-${suffix}`;
    suffix += 1;
  }
  usedIds.add(id);
  return id;
}

/**
 * Sets data-audio-id="<hash>" on every narratable element in a chapter
 * fragment, in document order, using paragraphHashId, and collects the
 * chapter's audio manifest ({id, src} pairs, in document order) listing
 * every one of them. src points at "/audio/<bookSlug>/<id>.mp3" — the
 * public, independently-uploadable endpoint (see
 * app/src/routes/api/audio.ts), not a build-time copy of a local file.
 * Whether a given clip actually exists yet is a runtime concern the player
 * itself handles (audio-player.js), since clips can be uploaded or
 * replaced at any time without a rebuild.
 *
 * "Narratable" = any element with its own text that is a direct child of
 * the chapter body (not nested inside another narratable element) — so a
 * callout div like .learning is one narration unit as a whole, not
 * paragraph-by-paragraph inside it, and a heading is narratable too, same
 * as a plain <p>. The one exception is a top-level <ul>/<ol>: rather than
 * the whole list being one unit, each of its own <li> children is marked
 * individually (so a reader can play/re-record one bullet at a time) — a
 * nested sub-list inside one of those <li>s is not split further, it stays
 * absorbed into that <li>'s own flattened text, same as nested content
 * inside a callout. The one exclusion is the auto-generated footnotes
 * section (`<section class="footnotes">`, from a chapter's `[^n]:`
 * definitions) — footnotes are reference notes, not chapter content.
 * paragraphHashId hashes the element's own *text* (via cheerio's .text(),
 * which strips all tags), not its markup, so reformatting an element
 * (wrapping it differently, changing inline emphasis, etc.) without
 * changing its wording never changes its id or orphans its clip.
 *
 * A dedicated data-audio-id attribute is used rather than the plain id
 * attribute deliberately: a heading already carries a real id for anchor
 * navigation (Pandoc's own slug, used by cross-chapter book-links and the
 * on-page outline) — overwriting that would break existing links.
 * @param {string} html - Chapter body HTML fragment.
 * @param {string} bookSlug - The book's folder name under books/ — audio
 *   lives in one flat namespace per book, not per chapter.
 * @param {Set<string>} usedIds - Ids already assigned earlier in this BOOK
 *   build — the caller must create ONE Set per book (not per chapter) and
 *   pass the same instance to every chapter's call, since ids now share a
 *   single flat namespace across the whole book rather than one per chapter.
 * @param {{ chunkWords?: number }} [options] - chunkWords is config.json's
 *   audioChunkWords: a <p> or <li> longer than that is narrated as several
 *   clips, each a run of whole sentences wrapped in
 *   `<span class="audio-chunk" data-audio-id>` (see wrapAudioChunks). A
 *   shorter block keeps one clip and the same id as before. 0 never splits.
 */
function injectChapterAudio(html, bookSlug, usedIds, { chunkWords = DEFAULT_AUDIO_CHUNK_WORDS } = {}) {
  const $ = loadFragment(html);
  const audioClips = [];
  // Each clip's words, for clip-order.json; not put in the page.
  const texts = new Map();

  for (const el of chapterBlocks($)) {
    // A spoken act contributes its own clip, in this position, without
    // putting the line into the chapter.
    if ($(el).hasClass("availatutor-act")) {
      let data = null;
      try {
        data = JSON.parse($(el).attr("data-act") || "");
      } catch (error) {
        data = null;
      }
      if (data && data.clip && data.clip.id && data.clip.src) {
        audioClips.push({ id: data.clip.id, src: data.clip.src });
      }
      continue;
    }
    const text = blockText($, el);
    if (!text) {
      continue;
    }
    const chunks = wrapAudioChunks($, el, chunkWords);
    for (const target of chunks.length ? chunks : [el]) {
      const words = chunks.length ? blockText($, target) : text;
      const id = paragraphHashId(words, usedIds);
      $(target).attr("data-audio-id", id);
      audioClips.push({ id, src: `/audio/${bookSlug}/${id}.mp3` });
      texts.set(id, words);
    }
  }

  return { html: $.html(), audioClips, texts };
}

// ----- What each clip says, and in which voice --------------------------------------
//
// A port of the narration extensions' rules (narrationTextFor and narrationRoleFor in
// the retired page-narration/content/extractBook.js), which read them from the published page with the DOM. The build
// works them out here instead, so clip-order.json carries each clip's full words and voice and Author Tools
// can narrate without the page. Kept rule for rule, except that labels are always read: a callout's ("Note: ")
// before its first paragraph, and the learning objectives' lead-in before the list. (The extensions looked for a
// callout's label spot in a <blockquote> and for objectives inside the clip's element, which the build never
// makes, so they never read them.)

const NARRATION_CALLOUT_LABELS = {
  note: "Note: ",
  tip: "Tip: ",
  term: "Term: ",
  caution: "Caution: ",
  review: "Review: ",
};
const NARRATION_OBJECTIVES_LABEL = "After completing this lesson, the successful student will be able to: ";
// Each of these is one run of text: read whole, not split further.
const NARRATION_PARAGRAPH_TAGS = new Set(["p", "li", "h1", "h2", "h3", "h4", "h5", "h6"]);
const NARRATION_HEADING_TAGS = new Set(["h1", "h2", "h3", "h4", "h5", "h6"]);
// Read by the heading voice, like headings; everything else (figure captions too) is the body voice's.
const NARRATION_HEADING_CLASSES = [...Object.keys(NARRATION_CALLOUT_LABELS), "learning"];

function isElementNode(node) {
  return node.type === "tag" || node.type === "script" || node.type === "style";
}

function collectNarrationParagraphs($, node, out) {
  if (node.type === "text") {
    const text = node.data.trim();
    if (text) out.push(text);
    return;
  }
  if (!isElementNode(node)) return;
  if (NARRATION_PARAGRAPH_TAGS.has(node.name) || $(node).hasClass("audio-chunk")) {
    const text = $(node).text().replace(/\s+/g, " ").trim();
    if (text) out.push(text);
    return;
  }
  for (const child of node.children || []) collectNarrationParagraphs($, child, out);
}

/**
 * The words a clip's element is narrated with: footnote markers left out, a heading's section number read
 * first, and each inner block its own paragraph (joined with blank lines).
 * @param {import("cheerio").CheerioAPI} $
 * @param {import("domhandler").Element} el - The element with the clip's data-audio-id.
 */
function narrationText($, el) {
  const clone = $(el).clone();
  clone.find(".footnote-ref").remove();
  const paragraphs = [];
  const number = clone.find(".header-section-number").first();
  if (number.length) {
    const text = number.text().trim();
    number.remove();
    if (text) paragraphs.push(text);
  }
  for (const [className, label] of Object.entries(NARRATION_CALLOUT_LABELS)) {
    if (!clone.hasClass(className)) continue;
    // Before the callout's first paragraph (in its quote, if it has one), else before all of it.
    const quoted = clone.find("blockquote p:first-child").first();
    const first = quoted.length ? quoted : clone.find("p").first();
    (first.length ? first : clone).prepend(escapedText(label));
  }
  const objectives = clone.hasClass("objectives") ? clone : clone.find(".objectives").first();
  objectives.prepend(escapedText(NARRATION_OBJECTIVES_LABEL));
  collectNarrationParagraphs($, clone[0], paragraphs);
  return paragraphs.length ? paragraphs.join("\n\n") : clone.text().trim().replace(/\s+/g, " ");
}

/** Text for cheerio's prepend, escaped so it is read as text, not markup. */
function escapedText(text) {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;");
}

/**
 * Which voice reads a clip's element: "heading" (headings, callouts, learning objectives) or "body".
 * @param {import("cheerio").CheerioAPI} $
 * @param {import("domhandler").Element} el
 */
function narrationVoice($, el) {
  if (NARRATION_HEADING_TAGS.has(el.name)) return "heading";
  return NARRATION_HEADING_CLASSES.some((className) => $(el).hasClass(className)) ? "heading" : "body";
}

/**
 * Every narrated element's clip in a chapter's finished HTML: what it says, in which voice, and whether it is
 * one part of a long paragraph with another part after it (`mid`, which gets a shorter pause at its end).
 * Lesson and act lines have no element; they aren't in the map.
 * @param {string} html - The chapter's body, as built.
 * @returns {Map<string, { say: string, voice: "heading" | "body", mid: boolean }>}
 */
function narrationClips(html) {
  const $ = loadFragment(html);
  const clips = new Map();
  $("[data-audio-id]").each((_, el) => {
    const id = $(el).attr("data-audio-id");
    if (clips.has(id)) return;
    const next = $(el).next();
    clips.set(id, {
      say: narrationText($, el),
      voice: narrationVoice($, el),
      mid: $(el).hasClass("audio-chunk") && next.length > 0 && next.hasClass("audio-chunk"),
    });
  });
  return clips;
}

/**
 * A chapter fragment's top-level blocks in document order: each direct child
 * of the body, except that a top-level <ul>/<ol> contributes its own <li>s
 * instead, and the footnotes section is left out. A knowledge check is left
 * out too: what it holds is the author's notes to the tutor, not chapter
 * text, so it is neither narrated nor annotatable. The narration units of
 * injectChapterAudio and the annotation anchors of injectBlockIds.
 * @param {import("cheerio").CheerioAPI} $ - Loaded chapter fragment.
 */
function chapterBlocks($) {
  const blocks = [];
  $.root()
    .children()
    .filter((_, el) => !$(el).hasClass("footnotes") && !$(el).hasClass("knowledge-check") && !$(el).hasClass("recap"))
    .each((_, el) => {
      const tagName = el.tagName ? el.tagName.toLowerCase() : "";
      if (tagName === "ul" || tagName === "ol") {
        $(el)
          .children("li")
          .each((_, li) => {
            blocks.push(li);
          });
        return;
      }
      blocks.push(el);
    });
  return blocks;
}

/**
 * A block's text with tags stripped and whitespace collapsed — what its
 * hash id is computed from.
 * @param {import("cheerio").CheerioAPI} $ - Loaded chapter fragment.
 * @param {import("domhandler").Element} el - One of chapterBlocks($).
 */
function blockText($, el) {
  return $(el).text().replace(/\s+/g, " ").trim();
}

// Default for config.json's audioChunkWords: a block longer than this many
// words is narrated as several clips, cut at sentence ends.
const DEFAULT_AUDIO_CHUNK_WORDS = 120;

// A final chunk shorter than this joins the one before it, so a long
// paragraph doesn't end on a clip of a few words.
const MIN_TAIL_CHUNK_WORDS = 30;

// A sentence "ending" with one of these is really an abbreviation, so the
// sentence goes on. Case-insensitive; each is matched as a whole word.
const NON_FINAL_ABBREVIATIONS = [
  "mr", "mrs", "ms", "messrs", "dr", "st", "mt", "ft", "gen", "col", "capt", "lt", "maj", "sgt", "gov", "rev", "hon",
  "jr", "sr", "prof", "pres", "sen", "rep", "no", "vol", "ch", "pp", "cf", "vs", "viz", "e\\.g", "i\\.e", "a\\.m", "p\\.m",
];
const ABBREVIATION_END = new RegExp(`(?:^|[\\s("“'‘])(?:${NON_FINAL_ABBREVIATIONS.join("|")})\\.["”'’)]*\\s*$`, "i");
// "J. Smith", "U.S. Grant": a single capital letter and a period.
const INITIAL_END = /(?:^|[\s(."“'‘])[A-Z]\.\s*$/;

/** Words in a string (runs of non-space). */
function wordCount(text) {
  const words = text.trim().match(/\S+/g);
  return words ? words.length : 0;
}

/**
 * Splits text into sentences, each with its offsets into `text`. The
 * pieces cover `text` exactly, in order: a sentence's trailing space is
 * part of it. Uses Intl.Segmenter, then joins back breaks it made after an
 * abbreviation ("Mr.", "e.g."), an initial ("J."), or before a lowercase
 * word.
 * @param {string} text
 * @returns {{ start: number, end: number, text: string }[]}
 */
function splitSentences(text) {
  const segmenter = new Intl.Segmenter("en", { granularity: "sentence" });
  const sentences = [];
  for (const { segment, index } of segmenter.segment(text)) {
    const piece = { start: index, end: index + segment.length, text: segment };
    const previous = sentences[sentences.length - 1];
    const joinsPrevious = previous && (
      ABBREVIATION_END.test(previous.text) ||
      INITIAL_END.test(previous.text) ||
      /^\s*[a-z]/.test(segment) ||
      !segment.trim()
    );
    if (joinsPrevious) {
      previous.end = piece.end;
      previous.text += segment;
    } else {
      sentences.push(piece);
    }
  }
  return sentences;
}

/**
 * Groups sentences into narration chunks of at most `maxWords` words. A
 * sentence longer than that is a chunk of its own, and a last chunk under
 * `minTail` words joins the one before it.
 * @param {{ start: number, end: number, text: string }[]} sentences - From splitSentences.
 * @param {{ maxWords?: number, minTail?: number }} [options]
 * @returns {{ start: number, end: number, words: number }[]}
 */
function chunkSentences(sentences, { maxWords = DEFAULT_AUDIO_CHUNK_WORDS, minTail = MIN_TAIL_CHUNK_WORDS } = {}) {
  const chunks = [];
  let current = null;
  for (const sentence of sentences) {
    const words = wordCount(sentence.text);
    if (current && current.words + words <= maxWords) {
      current.end = sentence.end;
      current.words += words;
      continue;
    }
    current = { start: sentence.start, end: sentence.end, words };
    chunks.push(current);
  }
  if (chunks.length > 1 && chunks[chunks.length - 1].words < minTail) {
    const tail = chunks.pop();
    const last = chunks[chunks.length - 1];
    last.end = tail.end;
    last.words += tail.words;
  }
  return chunks;
}

// Tags that make a block more than one run of text; such a block (a callout,
// a list item holding a sub-list) is always narrated whole.
const BLOCK_LEVEL_TAGS = "p, div, ul, ol, li, blockquote, table, pre, figure, section, h1, h2, h3, h4, h5, h6";

/**
 * Wraps a long block's text in `<span class="audio-chunk">` runs, one per
 * narration chunk, and returns those spans (empty when the block stays one
 * clip). Only plain <p> and <li> blocks of inline content are split.
 * Chunk boundaries fall only at sentence ends between the block's own
 * children, never inside an inline element (an <em>, a link, a footnote
 * marker), so the markup inside the block is never cut.
 * @param {import("cheerio").CheerioAPI} $
 * @param {import("domhandler").Element} el - One of chapterBlocks($).
 * @param {number} maxWords - config.json's audioChunkWords; 0 never splits.
 * @returns {import("domhandler").Element[]}
 */
function wrapAudioChunks($, el, maxWords) {
  const tagName = el.tagName ? el.tagName.toLowerCase() : "";
  if (!maxWords || (tagName !== "p" && tagName !== "li") || $(el).find(BLOCK_LEVEL_TAGS).length) {
    return [];
  }
  const raw = $(el).text();
  if (wordCount(raw) <= maxWords) {
    return [];
  }
  // A sentence that ends inside an inline element (`<em>two dogs. They</em>`)
  // runs on into the next, since a chunk can only end between children.
  const inside = [];
  let offset = 0;
  for (const child of el.children) {
    const length = child.type === "text" ? child.data.length : $(child).text().length;
    if (child.type !== "text") inside.push([offset, offset + length]);
    offset += length;
  }
  const sentences = [];
  for (const sentence of splitSentences(raw)) {
    const previous = sentences[sentences.length - 1];
    if (previous && inside.some(([start, end]) => previous.end > start && previous.end < end)) {
      previous.end = sentence.end;
      previous.text += sentence.text;
    } else {
      sentences.push({ ...sentence });
    }
  }
  const chunks = chunkSentences(sentences, { maxWords });
  if (chunks.length < 2) {
    return [];
  }
  const cuts = chunks.slice(0, -1).map((chunk) => chunk.end);

  // Sort the block's children into groups, splitting text nodes at the cuts.
  // Nothing in the block changes until every group is known.
  const groups = [[]];
  let position = 0;
  let cutIndex = 0;
  for (const child of el.children) {
    if (child.type === "text") {
      let rest = child.data;
      let restStart = position;
      while (cutIndex < cuts.length && cuts[cutIndex] < restStart + rest.length) {
        const at = cuts[cutIndex] - restStart;
        cutIndex += 1;
        if (at > 0) {
          groups[groups.length - 1].push(new child.constructor(rest.slice(0, at)));
          rest = rest.slice(at);
          restStart += at;
        }
        if (groups[groups.length - 1].length) groups.push([]);
      }
      if (rest) groups[groups.length - 1].push(new child.constructor(rest));
      position = restStart + rest.length;
      continue;
    }
    groups[groups.length - 1].push(child);
    position += $(child).text().length;
    let crossed = false;
    while (cutIndex < cuts.length && cuts[cutIndex] <= position) {
      cutIndex += 1;
      crossed = true;
    }
    if (crossed) groups.push([]);
  }

  const hasText = (group) => group.some((node) => $(node).text().trim());
  if (groups.filter(hasText).length < 2) {
    return [];
  }
  // A group with no text (stray whitespace) stays as it is, between spans.
  const spans = [];
  const children = [];
  for (const group of groups) {
    if (!hasText(group)) {
      children.push(...group);
      continue;
    }
    const span = $('<span class="audio-chunk"></span>').get(0);
    setChildren(span, group);
    spans.push(span);
    children.push(span);
  }
  setChildren(el, children);
  return spans;
}

/**
 * Replaces a node's children, linking parent, prev and next the way
 * domhandler expects. (Cheerio's before/after do nothing on a text node.)
 * @param {import("domhandler").Element} parent
 * @param {import("domhandler").ChildNode[]} nodes
 */
function setChildren(parent, nodes) {
  parent.children = nodes;
  nodes.forEach((node, index) => {
    node.parent = parent;
    node.prev = nodes[index - 1] || null;
    node.next = nodes[index + 1] || null;
  });
}

/**
 * Sets data-block-id="<hash>" on every block with text (see chapterBlocks),
 * for every book — reader notes and highlights anchor to these
 * (system-files/dev/annotations-anchor.js). Same paragraphHashId content hash
 * as data-audio-id, kept as its own attribute so audio stays opt-in.
 * Also returns the chapter's contentHash, a hash of all its block text, which
 * book.json publishes so the reader can tell whether a chapter changed since
 * a note was anchored.
 * @param {string} html - Chapter body HTML fragment.
 * @param {Set<string>} usedIds - Block ids already assigned in this book
 *   build; one Set per book, shared across chapters (as for injectChapterAudio).
 */
function injectBlockIds(html, usedIds) {
  const $ = loadFragment(html);
  // The author's notes inside a knowledge check are hidden from readers by CSS, but Pagefind reads
  // the HTML, so without this they would turn up in search results.
  $(".knowledge-check, .recap").attr("data-pagefind-ignore", "");
  const texts = [];
  for (const el of chapterBlocks($)) {
    const text = blockText($, el);
    if (!text) {
      continue;
    }
    $(el).attr("data-block-id", paragraphHashId(text, usedIds));
    texts.push(text);
  }
  const contentHash = sha1Hex(texts.join("\n")).slice(0, 12);
  return { html: $.html(), contentHash };
}

/**
 * Turns each `pre.tutor` (from a `::: {.tutor}` fenced div, see markdown.js)
 * into an empty `<div class="availatutor-lesson" data-lesson='{json}'>` that
 * system-files/dev/tutor.js mounts. The div has no text, so chapterBlocks
 * never narrates it or gives it a block id.
 *
 * The lesson is a YAML list of steps, or `{ target, steps }`. A step is one
 * optional action key (`type`, `run`, `wait`, ...) plus an optional `say`
 * (its narration; a step with no `say` is silent and runs at normal speed). Each `say` gets a content-hash clip id from
 * paragraphHashId, so unchanged lines keep their audio across rebuilds.
 * The lesson's tool is the element just before the div, unless the div has
 * `target="<css selector>"`. A tool may have only one lesson.
 * @param {string} html - Chapter body HTML fragment.
 * @param {string} bookSlug - The book's folder name (clips live at /audio/<slug>/<id>.mp3).
 * @param {Set<string>} usedIds - Book-wide clip ids, shared with injectChapterAudio.
 * @param {string} [chapterName] - For error messages.
 * @returns {{ html: string, tutorClips: { id: string, src: string, text: string }[] }}
 */
function injectTutorLessons(html, bookSlug, usedIds, chapterName = "chapter") {
  const $ = loadFragment(html);
  const tutorClips = [];
  const targetsSeen = new Set();

  $("pre.tutor").each((index, el) => {
    const where = `${chapterName}, tutor lesson ${index + 1}`;
    let parsed;
    try {
      parsed = yaml.load($(el).text());
    } catch (error) {
      throw new Error(`${where}: the YAML is invalid — ${error.message}`);
    }
    const steps = Array.isArray(parsed) ? parsed : parsed && parsed.steps;
    const target = (parsed && !Array.isArray(parsed) && parsed.target) || $(el).attr("data-target") || null;
    if (!Array.isArray(steps) || steps.length === 0) {
      throw new Error(`${where}: expected a list of steps.`);
    }

    let targetKey;
    if (target) {
      targetKey = `selector:${target}`;
    } else {
      const previous = $(el).prev();
      if (previous.length === 0 || previous.is("pre.tutor, .availatutor-lesson")) {
        throw new Error(`${where}: there is no tool before it. Put the lesson right after the block it teaches, or add target="#id".`);
      }
      targetKey = `previous:${$(el).prevAll().length}`;
    }
    if (targetsSeen.has(targetKey)) {
      throw new Error(`${where}: this tool already has a lesson (a tool may have only one).`);
    }
    targetsSeen.add(targetKey);

    const lessonSteps = steps.map((step, stepIndex) => {
      const stepWhere = `${where}, step ${stepIndex + 1}`;
      if (!step || typeof step !== "object" || Array.isArray(step)) {
        throw new Error(`${stepWhere}: a step must be a mapping like "type: {...}" plus "say: ...".`);
      }
      const { say, ...rest } = step;
      const actionKeys = Object.keys(rest);
      if (actionKeys.length > 1) {
        throw new Error(`${stepWhere}: a step may have only one action, found ${actionKeys.join(", ")}.`);
      }
      // A step with no `say` is silent: no audio, and its action runs at normal speed.
      if (say === undefined || say === null || (typeof say === "string" && !say.trim())) {
        if (say !== undefined && say !== null) {
          throw new Error(`${stepWhere}: "say" is empty. Leave it out for a step with no narration.`);
        }
        if (actionKeys.length === 0) {
          throw new Error(`${stepWhere}: a step needs a "say" line, an action, or both.`);
        }
        return { action: actionKeys[0], args: rest[actionKeys[0]] ?? null, silent: true };
      }
      if (typeof say !== "string") {
        throw new Error(`${stepWhere}: "say" must be text.`);
      }
      const text = say.replace(/\s+/g, " ").trim();
      const id = paragraphHashId(`tutor:${text}`, usedIds);
      const src = `/audio/${bookSlug}/${id}.mp3`;
      tutorClips.push({ id, src, text });
      const out = { say: text, clip: { id, src } };
      if (actionKeys.length === 1) {
        out.action = actionKeys[0];
        out.args = rest[actionKeys[0]] ?? null;
      }
      return out;
    });

    const lesson = { version: 1, target, steps: lessonSteps };
    $(el).replaceWith(
      $("<div></div>").addClass("availatutor-lesson").attr("data-lesson", JSON.stringify(lesson)),
    );
  });

  return { html: $.html(), tutorClips };
}

/**
 * Turns each `pre.act` (from a `::: {.act}` fenced div) into an empty
 * `<div class="availatutor-act" data-act='{json}'>`. The div has no text, so
 * chapter narration never voices its steps. A bare list of steps is bound at
 * runtime to the closest preceding narrated block. A mapping with `say` and
 * `steps` is the tutor's own line — not chapter text — and gets its own clip
 * (`act:` plus the line, so it never shares an id with a paragraph). The walk
 * runs those steps while that clip plays.
 * A step is exactly one action (`type`, `run`, `scroll`, `start`, ...). Tool
 * steps put `on` inside the action value; page steps use `selector` and no `on`.
 * @param {string} html - Chapter body HTML fragment.
 * @param {string} [chapterName] - For error messages.
 * @param {string} [bookSlug] - The book's folder name, for a `say` clip's src.
 * @param {Set<string>} [usedIds] - Book-wide clip ids, shared with injectChapterAudio.
 */
function injectTutorActs(html, chapterName = "chapter", bookSlug = "", usedIds = new Set()) {
  const $ = loadFragment(html);
  const clips = [];
  let count = 0;

  $("pre.act").each((index, el) => {
    const where = `${chapterName}, act ${index + 1}`;
    // Narration and the manifest work on the chapter's own top-level blocks, so an act inside a
    // callout, list or quote would have its clip made and uploaded but never played.
    if (!el.parent || el.parent.type !== "root") {
      throw new Error(`${where}: an act has to sit directly in the chapter, not inside a callout, list or other block. Move it out, after the paragraph it goes with.`);
    }
    let parsed;
    try {
      parsed = yaml.load($(el).text());
    } catch (error) {
      throw new Error(`${where}: the YAML is invalid — ${error.message}`);
    }
    let say = "";
    let rawSteps = parsed;
    if (parsed && !Array.isArray(parsed) && typeof parsed === "object") {
      say = typeof parsed.say === "string" ? parsed.say.replace(/\s+/g, " ").trim() : "";
      rawSteps = parsed.steps;
      if (!say) {
        throw new Error(`${where}: a spoken act needs a "say" line.`);
      }
    }
    if (!Array.isArray(rawSteps) || rawSteps.length === 0) {
      throw new Error(`${where}: expected a list of steps.`);
    }
    const steps = rawSteps.map((step, stepIndex) => {
      const stepWhere = `${where}, step ${stepIndex + 1}`;
      if (!step || typeof step !== "object" || Array.isArray(step)) {
        throw new Error(`${stepWhere}: a step must be a mapping like "type: {...}".`);
      }
      const actionKeys = Object.keys(step);
      if (actionKeys.length !== 1) {
        throw new Error(`${stepWhere}: a step must have exactly one action, found ${actionKeys.join(", ") || "none"}.`);
      }
      const action = actionKeys[0];
      return { action, args: step[action] ?? null };
    });
    const act = { version: 1, steps };
    if (say) {
      const id = paragraphHashId(`act:${say}`, usedIds);
      const src = `/audio/${bookSlug}/${id}.mp3`;
      clips.push({ id, src, text: say });
      act.clip = { id, src };
    }
    $(el).replaceWith(
      $("<div></div>").addClass("availatutor-act").attr("data-act", JSON.stringify(act)),
    );
    count += 1;
  });

  return { html: $.html(), count, clips };
}

/**
 * Records, in every lesson div, how long each step's clip is (`ms`). A step
 * whose clip couldn't be made loses its `clip`, so the player runs it silently
 * on its estimated time instead of requesting a missing file.
 * @param {string} html - Chapter HTML containing .availatutor-lesson divs.
 * @param {Map<string, number | null>} durations - Clip id -> duration in ms,
 *   or null when no clip exists.
 */
function applyTutorClipDurations(html, durations) {
  const $ = loadFragment(html);
  $(".availatutor-lesson").each((_, el) => {
    const lesson = JSON.parse($(el).attr("data-lesson"));
    for (const step of lesson.steps) {
      const ms = step.clip ? durations.get(step.clip.id) : null;
      if (ms) {
        step.ms = Math.round(ms);
      } else {
        delete step.clip;
      }
    }
    $(el).attr("data-lesson", JSON.stringify(lesson));
  });
  return $.html();
}

/**
 * A <script type="application/json"> tag embedding a chapter's audio
 * manifest (see injectChapterAudio) for audio-player.js to read at
 * runtime — "" when there are no clips, so it's safe to always append to
 * a chapter's html.
 * @param {{id: string, src: string}[]} audioClips - Ordered clip manifest.
 */
function buildAudioManifestScript(audioClips) {
  if (audioClips.length === 0) {
    return "";
  }
  return `<script type="application/json" id="audio-manifest">${JSON.stringify(audioClips)}</script>`;
}

/**
 * Removes every <div> whose class list includes any of classNames. Used by
 * the versioned static-site build (see staticSite.js) to drop content meant
 * only for a sibling version — e.g. a `<div class="beta">` block is stripped
 * out when building the "alpha" version.
 * @param {string} html - Chapter HTML.
 * @param {string[]} classNames - Class names to strip divs for.
 */
function removeDivsWithAnyClass(html, classNames) {
  if (classNames.length === 0) {
    return html;
  }
  const $ = loadFragment(html);
  $("div").each((_, el) => {
    const $div = $(el);
    if (classNames.some((name) => $div.hasClass(name))) {
      $div.remove();
    }
  });
  return $.html();
}

/**
 * A version chapter's display number, derived from its own published
 * filename rather than its position in the list, e.g. "2.html" -> "2".
 * @param {string} filename - A version chapter's filename, from config.json.
 */
function chapterNumberFromFilename(filename) {
  const name = filename.split("/").pop();
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(0, dot) : name;
}

/**
 * A version chapter's display number. A regular chapter's number comes from
 * its published filename (see chapterNumberFromFilename). A chapter marked
 * `"appendix": true` in config.json is lettered instead, by its order among
 * this version's appendices: the first is "A", the second "B", and so on.
 * Appendix filenames can be anything (e.g. "appendix-a.html"), since they are
 * never read as numbers.
 * @param {{filename: string, appendix?: boolean}} chapter - A version chapter, from config.json.
 * @param {{filename: string, appendix?: boolean}[]} versionChapters - This version's chapter list.
 * @returns {string} e.g. "3" or "A".
 */
function chapterDisplayNumber(chapter, versionChapters) {
  if (!chapter.appendix) {
    return chapterNumberFromFilename(chapter.filename);
  }
  const index = versionChapters.filter((entry) => entry.appendix).indexOf(chapter);
  return String.fromCharCode("A".charCodeAt(0) + Math.max(index, 0));
}

/**
 * A version chapter's display label, e.g. "Chapter 3" or "Appendix A".
 * @param {{filename: string, appendix?: boolean}} chapter - A version chapter, from config.json.
 * @param {{filename: string, appendix?: boolean}[]} versionChapters - This version's chapter list.
 * @param {string} chapterLabel - config.json's chapterLabel (e.g. "Chapter").
 */
function chapterDisplayLabel(chapter, versionChapters, chapterLabel) {
  const word = chapter.appendix ? "Appendix" : chapterLabel;
  return `${word} ${chapterDisplayNumber(chapter, versionChapters)}`;
}

/**
 * Rewrites each `class="book-link"` anchor for one built version of a book.
 * Such a link comes out of pandoc as `<a class="book-link" href="chapter-id">
 * link text</a>` (from markdown `[link text](chapter-id){.book-link}`) — its
 * href is a bare chapter id, not a real filename. This replaces that href
 * with the target chapter's filename plus a "#"-anchor generated from the
 * link's own text, and prefixes the link text with the target chapter's
 * number (its published filename, e.g. "2.html" -> "2"), label and title,
 * e.g. "Chapter 2. Your First Lines of Code: link text". When the link text
 * already matches the target chapter's title, the title and colon are
 * omitted (avoiding "Chapter 2. Your First Lines of Code: Your First Lines
 * of Code") and the result is just "Chapter 2. Your First Lines of Code".
 * Anchors whose href doesn't match any chapter in versionChapters are left
 * untouched.
 * @param {string} html - Chapter HTML.
 * @param {string} chapterLabel - config.json's chapterLabel (e.g. "Chapter").
 * @param {{id: string, title: string, filename: string}[]} versionChapters - This version's chapter list, from config.json.
 */
function rewriteBookLinks(html, chapterLabel, versionChapters) {
  const $ = loadFragment(html);
  $("a.book-link").each((_, el) => {
    const $link = $(el);
    const targetId = ($link.attr("href") || "").trim();
    const target = versionChapters.find((chapter) => chapter.id === targetId);
    if (!target) {
      return;
    }
    const linkText = $link.text();
    const anchor = linkText.trim().toLowerCase().replace(/\s+/g, "-");
    $link.attr("href", `${target.filename}#${anchor}`);
    const prefix = `${chapterDisplayLabel(target, versionChapters, chapterLabel)}. ${target.title}`;
    $link.text(
      linkText.trim() === target.title.trim() ? prefix : `${prefix}: ${linkText}`,
    );
  });
  return $.html();
}

/**
 * Prefixes every formal figure's number with its chapter number, e.g.
 * pandoc-crossref's own "Figure 1: caption" becomes "Figure 6.1: caption" for
 * chapter 6 — matching the section-numbering convention h2 headings already
 * get from pandoc's own `-N --number-offset` (see markdown.js processDocument). Figure
 * numbering itself is unaffected: pandoc-crossref still restarts its own
 * counter at 1 every chapter (each chapter is converted on its own, see
 * markdown.js), this only changes the displayed text. Three places carry that
 * literal number as text (verified against a real pandoc + pandoc-crossref
 * run — neither figures nor their reference links carry any machine-readable
 * number attribute the way numbered headings do):
 *   - `<figure id="fig:xxx"><figcaption aria-hidden="true">Figure 1: ...</figcaption>`
 *   - the sibling `<img alt="Figure 1: ...">` (pandoc-crossref duplicates the
 *     caption into alt)
 *   - a same-chapter reference's own `<a href="#fig:xxx">fig. 1</a>` (from
 *     `[@fig:xxx]`, resolved natively by pandoc-crossref since it's within the
 *     same pandoc invocation)
 * Each is matched on its trailing digits rather than exact wording/casing
 * ("Figure "/"fig. "), so this isn't brittle against a pandoc-crossref
 * version that phrases either one differently.
 * @param {string} html - Chapter HTML fresh from pandoc (already crossref-numbered).
 * @param {number} chapterNumber - This chapter's number, e.g. 6 for "6.html".
 */
function prefixFigureNumbers(html, chapterNumber) {
  const $ = loadFragment(html);
  const NUMBER_SUFFIX_RE = /^(.*?)(\d+)$/;

  function prefixTrailingNumber(text) {
    const beforeColon = text.indexOf(":");
    const head = beforeColon === -1 ? text : text.slice(0, beforeColon);
    const tail = beforeColon === -1 ? "" : text.slice(beforeColon);
    const match = NUMBER_SUFFIX_RE.exec(head);
    if (!match) {
      return null;
    }
    return `${match[1]}${chapterNumber}.${match[2]}${tail}`;
  }

  $("figure[id^='fig:']").each((_, el) => {
    const $figure = $(el);
    const $figcaption = $figure.find("figcaption").first();
    const $img = $figure.find("img").first();
    const captionText = $figcaption.text();
    const newCaption = prefixTrailingNumber(captionText);
    if (newCaption === null) {
      return;
    }
    $figcaption.text(newCaption);
    const altText = $img.attr("alt");
    if (altText) {
      const newAlt = prefixTrailingNumber(altText);
      if (newAlt !== null) {
        $img.attr("alt", newAlt);
      }
    }
  });

  $("a[href^='#fig:']").each((_, el) => {
    const $link = $(el);
    const newText = prefixTrailingNumber($link.text());
    if (newText !== null) {
      $link.text(newText);
    }
  });

  return $.html();
}

/**
 * Collects every formal figure's chapter-prefixed display number out of one
 * already-built chapter's HTML (i.e. after prefixFigureNumbers has run),
 * keyed by its `fig:xxx` id — e.g. `{"fig:dehn": "6.1"}`. Used to resolve
 * cross-chapter figure references (see rewriteFigureLinks): those need the
 * real number of a figure that lives in a *different* chapter's own separate
 * pandoc invocation, which is only known once that chapter has been built.
 * @param {string} html - One chapter's built HTML (post prefixFigureNumbers).
 */
function collectFigureNumbers(html) {
  const $ = loadFragment(html);
  const numbers = {};
  $("figure[id^='fig:']").each((_, el) => {
    const $figure = $(el);
    const id = $figure.attr("id");
    const captionText = $figure.find("figcaption").first().text();
    // An appendix's figures are lettered, e.g. "Figure A.1".
    const match = /^Figure\s+([A-Z\d][\d.]*):/.exec(captionText);
    if (id && match) {
      numbers[id] = match[1];
    }
  });
  return numbers;
}

/**
 * Rewrites each `class="figure-link"` anchor for one built version of a
 * book — the cross-chapter counterpart to rewriteBookLinks, for a reference
 * to a figure in a *different* chapter (see chapterMarkdownExtensions/
 * figureRef.js). Such a link comes out of pandoc as
 * `<a class="figure-link" href="chapter-id#fig:some-id">placeholder</a>`
 * (from markdown `[...](chapter-id#fig:some-id){.figure-link}`) — pandoc-
 * crossref can't resolve this itself, since the figure's label lives in a
 * different chapter's own separate pandoc invocation (unlike a same-chapter
 * `[@fig:some-id]`, which it resolves natively). This replaces the href with
 * the target chapter's real filename plus the figure's own anchor, and
 * replaces the link text with "fig. <number>" — matching pandoc-crossref's
 * own same-chapter reference wording (see prefixFigureNumbers) so a reader
 * sees the same phrasing either way. An anchor whose chapter id doesn't match
 * any chapter in versionChapters, or whose figure id isn't in figureNumbers,
 * is left untouched, same "silently broken" convention rewriteBookLinks
 * already uses for a bad `.book-link`.
 * @param {string} html - Chapter HTML.
 * @param {Record<string, string>} figureNumbers - Book-wide fig-id -> display-number map, from collectFigureNumbers.
 * @param {{id: string, title: string, filename: string}[]} versionChapters - This version's chapter list, from config.json.
 */
function rewriteFigureLinks(html, figureNumbers, versionChapters) {
  const $ = loadFragment(html);
  $("a.figure-link").each((_, el) => {
    const $link = $(el);
    const href = ($link.attr("href") || "").trim();
    const hashIndex = href.indexOf("#");
    if (hashIndex === -1) {
      return;
    }
    const targetChapterId = href.slice(0, hashIndex);
    const figId = href.slice(hashIndex + 1);
    const target = versionChapters.find((chapter) => chapter.id === targetChapterId);
    const number = figureNumbers[figId];
    if (!target || !number) {
      return;
    }
    $link.attr("href", `${target.filename}#${figId}`);
    $link.text(`fig. ${number}`);
  });
  return $.html();
}

/**
 * Marks a built page's post-body div with data-pagefind-body, scoping
 * Pagefind's per-site index (see pagefindIndex.js) to chapter content only.
 * Once any element on a site carries data-pagefind-body, Pagefind indexes
 * only marked regions across every page in that site — so applying this to
 * chapter pages but not the TOC/version-chooser pages (which don't call this)
 * keeps those content-free pages out of search results entirely.
 * @param {string} html - Full page HTML (post splicePage).
 */
function markPagefindBody(html) {
  const split = splitAroundPost(html);
  if (!split) {
    return html;
  }
  const openTagEnd = split.content.indexOf(">");
  const openTag = split.content.slice(0, openTagEnd);
  if (openTag.includes("data-pagefind-body")) {
    return html;
  }
  const markedContent = `${openTag} data-pagefind-body${split.content.slice(openTagEnd)}`;
  return joinAroundPost(split.before, markedContent, split.after);
}

/**
 * Normalizes HTML so local generation can be compared to the Blogger feed's content.
 * @param {string} htmlText - Raw HTML string.
 */
function normalizeHtmlForCompare(htmlText) {
  const text = htmlText.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  return decodeHTML(text).trim();
}

/**
 * True when local and remote chapter HTML match after normalization.
 * @param {string} localHtml - HTML generated from markdown.
 * @param {string} remoteHtml - content.$t from the chapter feed entry.
 */
function htmlContentEquals(localHtml, remoteHtml) {
  return normalizeHtmlForCompare(localHtml) === normalizeHtmlForCompare(remoteHtml);
}

/**
 * Splits a full Blogger page into the template chrome before the post, the
 * post itself, and the chrome after, using the theme's
 * `<div class='post-body ...'>...</div>` as the post boundary (found by
 * brace-matching nested divs, since Blogger's own markup nests divs inside
 * it). Every chapter page shares the same before/after chrome; only the post
 * differs. `content` is the whole post-body div, tags included, so its own
 * per-post attributes (e.g. data-post-id) travel with it rather than getting
 * overwritten by another chapter's. Returns null when no post-body div is found.
 * @param {string} html - Full downloaded chapter page HTML.
 */
function splitAroundPost(html) {
  const openMatch = POST_BODY_OPEN_TAG.exec(html);
  if (!openMatch) {
    return null;
  }
  const startIndex = openMatch.index;
  DIV_TAG.lastIndex = startIndex;
  let depth = 0;
  let match;
  while ((match = DIV_TAG.exec(html))) {
    if (match[0].toLowerCase() === "</div>") {
      depth -= 1;
      if (depth === 0) {
        const endIndex = match.index + match[0].length;
        return { before: html.slice(0, startIndex), content: html.slice(startIndex, endIndex), after: html.slice(endIndex) };
      }
    } else {
      depth += 1;
    }
  }
  return null;
}

/**
 * Reassembles a page from template chrome and the post-body block, inverse of splitAroundPost.
 * @param {string} before - Chrome before the post-body div.
 * @param {string} content - The post-body div, tags included.
 * @param {string} after - Chrome after the post-body div.
 */
function joinAroundPost(before, content, after) {
  return `${before}${content}${after}`;
}

/**
 * Swaps the inner HTML of a post-body div (as returned in splitAroundPost's
 * `content`) while keeping its own opening/closing tags — and so its own
 * data-post-id and similar per-post attributes — intact.
 * @param {string} postBodyBlock - The post-body div, tags included.
 * @param {string} newInnerHtml - Replacement HTML for everything between its tags.
 */
function replacePostBodyContent(postBodyBlock, newInnerHtml) {
  const openTagEnd = postBodyBlock.indexOf(">") + 1;
  return `${postBodyBlock.slice(0, openTagEnd)}${newInnerHtml}</div>`;
}

export {
  loadFragment,
  CHAPTER_MODULE_SCRIPTS_PLACEHOLDER,
  insertChapterModuleScripts,
  prependChapterHeading,
  getTitleSpanText,
  setTitleSpanText,
  sectionsFromChapterHtml,
  markPagefindBody,
  makeAiConversation,
  runPreProcess,
  injectChapterAudio,
  narrationClips,
  splitSentences,
  chunkSentences,
  injectBlockIds,
  removeRetiredBlocks,
  injectTutorLessons,
  injectTutorActs,
  applyTutorClipDurations,
  buildAudioManifestScript,
  removeDivsWithAnyClass,
  chapterNumberFromFilename,
  chapterDisplayNumber,
  chapterDisplayLabel,
  rewriteBookLinks,
  prefixFigureNumbers,
  collectFigureNumbers,
  rewriteFigureLinks,
  normalizeHtmlForCompare,
  htmlContentEquals,
  splitAroundPost,
  joinAroundPost,
  replacePostBodyContent,
  TITLE_SPAN_MARKER,
};
