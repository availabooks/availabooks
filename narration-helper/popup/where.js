// Where the active tab is, for the toolbar popup: a book's Narration tab in Author Tools, somewhere else in Author
// Tools, or another site. Author Tools addresses its screens by hash: #/book/<owner>/<repo>/narration.

export const AUTHOR_TOOLS = "https://author.availabooks.org/";

/** Author Tools' own origins: the real one, and a local copy (npm run serve). */
export function isAuthorTools(url) {
  return url.origin === "https://author.availabooks.org" || (url.protocol === "http:" && url.hostname === "localhost");
}

/**
 * @param {string} href - The active tab's address.
 * @returns {{ kind: "narration", repo: string }
 *   | { kind: "author", repo: string | null, link: string }
 *   | { kind: "other", link: string }}
 *   link is where to go: the open book's Narration tab, else Author Tools' book list.
 */
export function whereIs(href) {
  let url;
  try {
    url = new URL(href || "");
  } catch {
    return { kind: "other", link: `${AUTHOR_TOOLS}#/books` };
  }
  if (!isAuthorTools(url)) return { kind: "other", link: `${AUTHOR_TOOLS}#/books` };
  const parts = url.hash.replace(/^#\/?/, "").split("/").filter(Boolean);
  const repo = parts[0] === "book" && parts[1] && parts[2] ? `${decodeURIComponent(parts[1])}/${decodeURIComponent(parts[2])}` : null;
  if (repo && parts[3] === "narration") return { kind: "narration", repo };
  const base = `${url.origin}${url.pathname}`;
  return { kind: "author", repo, link: repo ? `${base}#/book/${parts[1]}/${parts[2]}/narration` : `${base}#/books` };
}
