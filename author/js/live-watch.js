// After a listed book is published (its published branch moved to a staged build): asking
// availabooks.org to deploy it now, and noticing when it's live. publish.availabooks.org (the
// repository's publisher/ Worker) starts the deploy when the book's published commit isn't live yet;
// availabooks.org publishes /deploy.json, which records each book's published commit. If the request
// fails, availabooks.org's 30-minute scheduled check still picks the book up.

export const DEPLOY_JSON = "https://availabooks.org/deploy.json";
export const PUBLISHER = "https://publish.availabooks.org/";

/**
 * Asks availabooks.org to deploy a just-published book.
 * @returns {Promise<"deploying" | "live" | "not-listed" | "not-published" | "unreachable">}
 */
export async function requestDeploy(repository, fetchImpl = fetch) {
  try {
    const response = await fetchImpl(PUBLISHER, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ repository }),
    });
    const body = await response.json().catch(() => ({}));
    return body.status || "unreachable";
  } catch {
    return "unreachable";
  }
}

/** Whether availabooks.org's deploy.json shows this book at this published commit. */
export function isLive(deploy, slug, siteCommit) {
  return deploy?.books?.[slug]?.published === siteCommit;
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
