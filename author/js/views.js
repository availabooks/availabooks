// The page's screens: each a <section class="view" data-view="name">, one
// shown at a time, chosen by the address's hash so Back and reload work:
//   #/sign-in, #/books, #/book/<owner>/<repo>
//
// redirect(route) may name another screen to show instead (such as sign-in
// when signed out), before anything is shown. onChange({ view, repo }) runs
// whenever the shown screen changes.

/** Reads a hash such as "#/book/availabooks/sql" into { view, repo }. */
export function parseRoute(hash) {
  const parts = hash.replace(/^#\/?/, "").split("/").filter(Boolean).map(decodeURIComponent);
  if (parts[0] === "book" && parts.length >= 3) return { view: "book", repo: `${parts[1]}/${parts[2]}` };
  if (parts[0] === "books") return { view: "books", repo: null };
  if (parts[0] === "sign-in") return { view: "sign-in", repo: null };
  return { view: null, repo: null };
}

/** The hash for a screen. */
export function routeHash({ view, repo = null }) {
  if (view === "book" && repo) return `#/book/${repo.split("/").map(encodeURIComponent).join("/")}`;
  return `#/${view}`;
}

/**
 * @param {{
 *   onChange: (route: { view: string, repo: string | null }) => void,
 *   redirect?: (route: { view: string, repo: string | null }) => ({ view: string, repo?: string | null } | null),
 * }} options
 */
export function createViews({ onChange, redirect = () => null }) {
  const views = new Map([...document.querySelectorAll("section.view")].map((el) => [el.dataset.view, el]));
  let current = { view: null, repo: null };

  function show(asked) {
    const instead = redirect(asked);
    const route = instead ? { view: instead.view, repo: instead.repo ?? null } : asked;
    if (instead && location.hash !== routeHash(route)) history.replaceState(null, "", routeHash(route));
    for (const [name, el] of views) el.hidden = name !== route.view;
    const changed = route.view !== current.view || route.repo !== current.repo;
    current = route;
    if (changed) {
      const heading = views.get(route.view)?.querySelector("h1, h2");
      if (heading) {
        heading.setAttribute("tabindex", "-1");
        heading.focus({ preventScroll: true });
      }
      window.scrollTo(0, 0);
      onChange(route);
    }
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
      show({ view: route.view, repo: route.repo ?? null });
    },
  };
}
