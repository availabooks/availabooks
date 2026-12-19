/**
 * Builds the toc post HTML (visible book title, author and chapter list).
 * @param {object} bookInfo - Parsed config.json.
 * @param {object[]} chapters - TOC chapter objects with label, id, text, sections,
 *   and optionally href (the chapter's page filename, when it differs from
 *   the classic `${id}.html` convention — see the versioned build in staticSite.js).
 * @param {(text: string) => void} [log] - Output sink for progress lines
 *   (see extension.js/outputChannel.js) — optional, so this can still be
 *   called without one (e.g. from a test).
 * @param {{ bios?: Record<string, string>, photos?: Record<string, string> }} [about] -
 *   Each author's bio as HTML and photo (a file in images/) by name, for the
 *   About the Author(s) section; see aboutAuthorsHtml.
 */
function buildTocHtml(bookInfo, chapters, log, about = {}) {
  const authors = bookInfo.authors || [];
  const authorLine = authors.join(" and ");
  const lines = [];
  // Optional full-page background behind the TOC — config.json's heroImage
  // names a file in the book's images/ folder (copied next to index.html by
  // staticSite.js's copyImages). css.css's .book-hero pins it behind the page
  // and washes it pale so the chapter list stays readable. The url() must be
  // set as background-image right here: a relative url() passed through a
  // custom property resolves against css.css's origin, not this page.
  if (bookInfo.heroImage) {
    lines.push(
      `<div class="book-hero" style="background-image: url('images/${encodeURIComponent(bookInfo.heroImage)}')" aria-hidden="true"></div>`,
    );
  }
  lines.push(
    `<div class="book-title">${bookInfo.title || ""}</div>`,
    `<div class="book-author">${authorLine}</div>`,
    '<div class="book-toc">',
    '<div class="book-chapters">',
  );
  for (const chapter of chapters) {
    lines.push(
      `<div class="book-chapter">${chapter.label}: ` +
        `<a href="${chapter.href || `${chapter.id}.html`}">${chapter.text}</a></div>`,
    );
  }
  lines.push("</div></div>");
  const aboutHtml = aboutAuthorsHtml(authors, about);
  if (aboutHtml) lines.push(aboutHtml);
  return lines.join("\n");
}

// Stands in for an author with no photo yet (css.css's .book-about-placeholder colours it).
const SILHOUETTE =
  '<svg viewBox="0 0 64 64" aria-hidden="true" focusable="false"><circle cx="32" cy="24" r="12" fill="currentColor"/>' +
  '<path d="M10 58c0-12 10-20 22-20s22 8 22 20z" fill="currentColor"/></svg>';

function escapeHtml(text) {
  return String(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * The "About the Author(s)" section that follows the chapter list: every
 * author in config.json's order, with their photo (or a silhouette) and bio
 * (or just their name) from config.json's authorBios. Empty when the book
 * names no authors. The <img> carries its size so a book on the frozen
 * stable css.css, which doesn't style the section, still shows it sensibly.
 * @param {string[]} authors
 * @param {{ bios?: Record<string, string>, photos?: Record<string, string> }} about
 */
function aboutAuthorsHtml(authors, { bios = {}, photos = {} } = {}) {
  const names = authors.filter((name) => typeof name === "string" && name.trim());
  if (!names.length) return "";
  const has = (map, name) => Object.prototype.hasOwnProperty.call(map, name) && map[name];
  const lines = [
    '<section class="book-about" aria-labelledby="book-about-title">',
    `<h2 id="book-about-title">About the Author${names.length > 1 ? "s" : ""}</h2>`,
  ];
  for (const name of names) {
    const photo = has(photos, name)
      ? `<img class="book-about-photo" src="images/${encodeURIComponent(photos[name])}" alt="${escapeHtml(name)}" width="160" height="160" loading="lazy">`
      : `<div class="book-about-photo book-about-placeholder">${SILHOUETTE}</div>`;
    lines.push(
      '<div class="book-about-author">',
      photo,
      '<div class="book-about-text">',
      `<h3 class="book-about-name">${escapeHtml(name)}</h3>`,
    );
    if (has(bios, name)) lines.push(`<div class="book-about-bio">${bios[name].trim()}</div>`);
    lines.push("</div></div>");
  }
  lines.push("</section>");
  return lines.join("\n");
}

/**
 * Builds the pure-JSON content for the book post (bookInfo + chapters TOC data).
 * @param {object} bookInfo - Parsed config.json.
 * @param {object[]} chapters - TOC chapter objects with label, id, text, sections.
 */
function buildBookJson(bookInfo, chapters) {
  const withChapters = { ...bookInfo, chapters };
  return JSON.stringify(withChapters, null, 2);
}

export {
  aboutAuthorsHtml,
  buildTocHtml,
  buildBookJson,
};
