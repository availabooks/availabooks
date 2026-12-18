// The page's screens: each a <section class="view" data-view="name">, one
// shown at a time, chosen by the address's hash so Back and reload work:
//   #/sign-in, #/books, #/book/<owner>/<repo>[/<tab>]
// A book's tab is one of BOOK_TABS; none means its first, the overview.
//
// redirect(route) may name another screen to show instead (such as sign-in
// when signed out), before anything is shown. onChange({ view, repo }) runs
// whenever the shown screen changes.

/** A book's tabs, in the order its navigation shows them. */
export const BOOK_TABS = ["overview", "preview", "publish", "narration", "tools", "settings", "details", "history"];

/** Reads a hash such as "#/book/availabooks/sql/preview" into { view, repo, tab }. */
export function parseRoute(hash) {
  const parts = hash.replace(/^#\/?/, "").split("/").filter(Boolean).map(decodeURIComponent);
  if (parts[0] === "book" && parts.length >= 3) {
    return { view: "book", repo: `${parts[1]}/${parts[2]}`, tab: BOOK_TABS.includes(parts[3]) ? parts[3] : BOOK_TABS[0] };
  }
  if (parts[0] === "books") return { view: "books", repo: null, tab: null };
  if (parts[0] === "sign-in") return { view: "sign-in", repo: null, tab: null };
  return { view: null, repo: null, tab: null };
}

/** The hash for a screen. */
export function routeHash({ view, repo = null, tab = null }) {
  if (view === "book" && repo) {
    const base = `#/book/${repo.split("/").map(encodeURIComponent).join("/")}`;
    return tab && tab !== BOOK_TABS[0] ? `${base}/${tab}` : base;
  }
  return `#/${view}`;
}

/** A route with its defaults filled in. */
function normal({ view, repo = null, tab = null }) {
  return { view, repo: view === "book" ? repo : null, tab: view === "book" ? (BOOK_TABS.includes(tab) ? tab : BOOK_TABS[0]) : null };
}

/**
 * @param {{
 *   onChange: (route: { view: string, repo: string | null, tab: string | null }, before: object) => void,
 *   redirect?: (route: { view: string, repo: string | null, tab: string | null }) => ({ view: string, repo?: string | null, tab?: string | null } | null),
 * }} options
 */
export function createViews({ onChange, redirect = () => null }) {
  const views = new Map([...document.querySelectorAll("section.view")].map((el) => [el.dataset.view, el]));
  let current = { view: null, repo: null, tab: null };

  function show(asked) {
    const instead = redirect(asked);
    const route = normal(instead ?? asked);
    if (instead && location.hash !== routeHash(route)) history.replaceState(null, "", routeHash(route));
    for (const [name, el] of views) el.hidden = name !== route.view;
    const before = current;
    const changed = route.view !== before.view || route.repo !== before.repo;
    current = route;
    if (changed) {
      const heading = views.get(route.view)?.querySelector("h1, h2");
      if (heading) {
        heading.setAttribute("tabindex", "-1");
        heading.focus({ preventScroll: true });
      }
      window.scrollTo(0, 0);
    }
    if (changed || route.tab !== before.tab) onChange(route, before);
  }

  window.addEventListener("hashchange", () => {
    const route = parseRoute(location.hash);
    if (route.view) show(route);
  });

  return {
    get current() {
      return current;
    },
    /** The screen the address asks for, if any. */
    requested: () => parseRoute(location.hash),
    /** Shows a screen; replace keeps it out of the Back history (such as sign-in redirects). */
    go(route, { replace = false } = {}) {
      const hash = routeHash(route);
      if (location.hash !== hash) {
        if (replace) history.replaceState(null, "", hash);
        else history.pushState(null, "", hash);
      }
      show(normal(route));
    },
  };
}
