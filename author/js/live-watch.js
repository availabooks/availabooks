// Publishing a book to availabooks.org: asking publish.availabooks.org (the repository's publisher/
// Worker) to approve its saved build, and noticing when it's live. The publisher checks that an
// AvailaBooks admin authorized the book (at admin.availabooks.org), records the approved commit and
// starts the deploy; availabooks.org serves only approved builds, and publishes /deploy.json, which records each
// book's commit. If starting the deploy fails, availabooks.org's 30-minute scheduled check picks the
// approved build up.

export const DEPLOY_JSON = "https://availabooks.org/deploy.json";
export const PUBLISHER = "https://publish.availabooks.org/";

/**
 * Asks availabooks.org to approve and deploy a book's saved build.
 * @param {string} repository - "owner/name"
 * @param {string} commit - the staged build's commit, which the book's published branch must already point at
 * @returns {Promise<{ status: "deploying" | "live" | "approved" | "not-listed" | "not-published" | "not-manuscript" | "not-ready" | "unreachable",
 *   slug?: string }>}
 */
export async function requestApproval(repository, commit, fetchImpl = fetch) {
  try {
    const response = await fetchImpl(PUBLISHER, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ repository, commit }),
    });
    const body = await response.json().catch(() => ({}));
    return { ...body, status: body.status || "unreachable" };
  } catch {
    return { status: "unreachable" };
  }
}

/**
 * The build availabooks.org is serving of a book: its site commit, null when it has none, undefined when
 * availabooks.org couldn't be asked.
 */
export async function liveCommit(slug, fetchImpl = fetch) {
  try {
    const response = await fetchImpl(DEPLOY_JSON, { cache: "no-store" });
    if (!response.ok) return undefined;
    return (await response.json())?.books?.[slug]?.published || null;
  } catch {
    return undefined;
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
