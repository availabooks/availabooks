// The pages assemble.mjs generates: the home page catalog, the 404 page, and /catalog.json.

const ORIGIN = "https://availabooks.org";

export function escapeHtml(text) {
  return String(text ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

function byTitle(a, b) {
  return (a.title || a.slug).localeCompare(b.title || b.slug, "en", { sensitivity: "base" });
}

/** What other sites and tools may read about the catalog. */
export function publicCatalog(books) {
  return {
    books: [...books].sort(byTitle).map((book) => ({
      slug: book.slug,
      title: book.title,
      ...(book.authors?.length ? { authors: book.authors } : {}),
      ...(book.subject ? { subject: book.subject } : {}),
      ...(book.description ? { description: book.description } : {}),
      ...(book.chapters ? { chapters: book.chapters } : {}),
      url: `${ORIGIN}/${book.slug}/`,
    })),
  };
}

const STYLE = `
  body { font-family: system-ui, -apple-system, "Segoe UI", sans-serif; max-width: 46rem; margin: 3rem auto; padding: 0 1rem; line-height: 1.5; color: #1b1b1b; }
  h1 { margin-bottom: .25rem; }
  .lede { color: #555; margin-top: 0; }
  .book { display: block; padding: 1rem 1.25rem; border: 1px solid #ddd; border-radius: .5rem; text-decoration: none; color: inherit; margin: 1rem 0; }
  .book:hover, .book:focus-visible { border-color: #2f7d4f; }
  .book h2 { margin: 0 0 .25rem; font-size: 1.15rem; color: #2f7d4f; }
  .book p { margin: 0; color: #555; }
  .book .description { margin-top: .5rem; color: #333; }
  @media (prefers-color-scheme: dark) {
    body { background: #121212; color: #e8e8e8; }
    .lede, .book p { color: #aaa; }
    .book { border-color: #333; }
    .book .description { color: #ccc; }
    .book h2 { color: #6cc08f; }
  }`;

function page(title, body) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>${STYLE}
</style>
</head>
<body>
${body}
</body>
</html>
`;
}

function bookCard(book) {
  const meta = [book.authors?.join(", "), book.subject, book.chapters ? `${book.chapters} chapters` : null]
    .filter(Boolean)
    .map(escapeHtml)
    .join(" · ");
  const description = book.description ? `\n  <p class="description">${escapeHtml(book.description)}</p>` : "";
  return `<a class="book" href="/${escapeHtml(book.slug)}/">
  <h2>${escapeHtml(book.title || book.slug)}</h2>${meta ? `\n  <p>${meta}</p>` : ""}${description}
</a>`;
}

export function renderHome(books) {
  const cards = [...books].sort(byTitle).map(bookCard).join("\n");
  return page(
    "AvailaBooks — free online textbooks",
    `<h1>AvailaBooks</h1>
<p class="lede">Free online textbooks.</p>
${cards || "<p>No books are published yet.</p>"}`,
  );
}

export function renderNotFound() {
  return page(
    "Page not found — AvailaBooks",
    `<h1>Page not found</h1>
<p>That page isn't on AvailaBooks. <a href="/">See all books</a>.</p>`,
  );
}
