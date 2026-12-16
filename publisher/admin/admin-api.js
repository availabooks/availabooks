// The admin page's calls to its own Worker (publisher/src/index.js, /api/*). Each carries the admin's hub
// and their token for this site, which the Worker checks with the hub itself.

/**
 * The site's token for the connected hub. The SDK keeps it to itself (its own `cloud.worker` sends it the
 * same way); a useMyCloud release that shows it publicly can replace this.
 * @param {{ _session?: { token?: string } | null }} cloud
 */
export function tokenOf(cloud) {
  return cloud?._session?.token || null;
}

export class AdminError extends Error {
  constructor(status, body = {}) {
    super(body.error || status);
    this.status = status;
    this.body = body;
  }
}

/** What an answer from the Worker means, in plain words. */
export const MESSAGES = {
  "sign-in": "Sign in with your cloud first.",
  "not-admin": "This cloud isn't one of AvailaBooks' admins.",
  "not-connected": "Your cloud no longer lets this page in. Sign in again.",
  "hub-unreachable": "Your cloud didn't answer. Check that it's running, then try again.",
  "not-ready": "The approvals store isn't set up yet: deploy the publisher once (deploy-publisher.yml).",
  "bad-repository": "The repository is owner/name, as on GitHub.",
  "bad-slug": "The address is lowercase letters, digits and dashes, and isn't one the site uses.",
  "already-listed": "availabooks.org already lists that book.",
  "slug-taken": "Another book has that address on availabooks.org.",
  "no-repository": "GitHub has no public repository by that name.",
  "in-catalog": "That book is in site/catalog.json: take it off with a pull request there.",
  "not-listed": "availabooks.org doesn't list that book.",
};

export function messageFor(err) {
  if (!(err instanceof AdminError)) return err?.message || "Something went wrong.";
  return MESSAGES[err.status] || err.body?.error || `The server said ${err.status}.`;
}

/**
 * @param {{ cloud: object, fetchImpl?: typeof fetch, base?: string }} options
 */
export function createAdminApi({ cloud, fetchImpl = (...args) => globalThis.fetch(...args), base = "" }) {
  async function call(path, { method = "GET", json } = {}) {
    const token = tokenOf(cloud);
    if (!cloud.connected || !token) throw new AdminError("sign-in");
    let response;
    try {
      response = await fetchImpl(`${base}${path}`, {
        method,
        headers: { Authorization: `Bearer ${token}`, "X-Hub": cloud.hub, ...(json ? { "Content-Type": "application/json" } : {}) },
        body: json ? JSON.stringify(json) : undefined,
      });
    } catch {
      throw new AdminError("offline", { error: "Couldn't reach admin.availabooks.org. Check your connection." });
    }
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new AdminError(body.status || `http-${response.status}`, body);
    return body;
  }
  return {
    books: () => call("/api/books"),
    authorize: (repository, slug) => call("/api/books", { method: "POST", json: { repository, slug } }),
    takeOff: (repository) => call("/api/books", { method: "DELETE", json: { repository } }),
    deploy: () => call("/api/deploy", { method: "POST" }),
  };
}

/** The address a repository would get on availabooks.org: its name, lowercase, with dashes. */
export function slugFor(repository) {
  const name = String(repository || "").split("/").pop() || "";
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 63);
}
