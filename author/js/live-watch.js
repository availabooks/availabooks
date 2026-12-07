// After a book is published to availabooks.org: when the site will next look for it, and noticing
// when it's live. availabooks.org's deploy workflow (.github/workflows/deploy-site.yml) checks every
// 10 minutes at minute 3, 13, 23, ... and publishes /deploy.json, which records each book's site
// commit. GitHub can start those checks a few minutes late, so the time is "around".

export const DEPLOY_JSON = "https://availabooks.org/deploy.json";
/** The schedule's minutes: cron "3-59/10 * * * *" in deploy-site.yml. Change both together. */
const CHECK_EVERY = 10;
const CHECK_OFFSET = 3;

/** The next scheduled check after `now` (cron minutes are the same in every time zone). */
export function nextCheckAt(now = new Date()) {
  const next = new Date(now);
  next.setSeconds(0, 0);
  do next.setMinutes(next.getMinutes() + 1);
  while (next.getMinutes() % CHECK_EVERY !== CHECK_OFFSET);
  return next;
}

/** "12:13 PM", in the author's own clock. */
export function clockTime(date) {
  return date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

/** Whether availabooks.org's deploy.json shows this book at this site commit. */
export function isLive(deploy, slug, siteCommit) {
  return deploy?.books?.[slug]?.site === siteCommit;
}

/**
 * Checks deploy.json every `intervalMs` until the book's site commit is live, then calls onLive;
 * gives up after `timeoutMs` and calls onGiveUp. Returns a function that stops watching.
 */
export function watchLive({ slug, siteCommit, onLive, onGiveUp, fetchImpl = fetch, intervalMs = 30_000, timeoutMs = 45 * 60_000, now = Date.now }) {
  const started = now();
  let timer = null;
  let stopped = false;
  const check = async () => {
    if (stopped) return;
    try {
      const response = await fetchImpl(DEPLOY_JSON, { cache: "no-store" });
      if (response.ok && isLive(await response.json(), slug, siteCommit)) {
        stopped = true;
        onLive();
        return;
      }
    } catch {
      // offline for a moment: try again next time
    }
    if (stopped) return;
    if (now() - started >= timeoutMs) {
      stopped = true;
      onGiveUp();
      return;
    }
    timer = setTimeout(check, intervalMs);
  };
  check();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
