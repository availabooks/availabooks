// publish.availabooks.org and admin.availabooks.org: the server that decides what availabooks.org may
// publish.
//
// An AvailaBooks admin signs in at admin.availabooks.org with their own useMyCloud hub (one of ADMIN_HUBS)
// and authorizes a book: its repository and the slug it has on availabooks.org. From then on its author
// publishes it there from Author Tools, as often as they like: this Worker records the approved build and
// starts the availabooks.org deploy. availabooks.org serves only approved builds of listed books
// (site/scripts/assemble.mjs reads GET /approved), so moving a book's `published` branch changes nothing
// there, and a book nobody authorized can't get on.
//
// publish.availabooks.org (public):
//   POST /   { "repository": "owner/name", "commit": "<site build sha>" }
//   -> 200 { status: "deploying" | "live" | "approved", slug }  approved; deploy started, already live, or left to the 30-minute check
//      404 { status: "not-listed" }   AvailaBooks hasn't authorized the book (it isn't in site/catalog.json or an admin's list)
//      409 { status: "not-published" }  the commit isn't the head of the book's published branch (or there's none)
//      409 { status: "not-manuscript" }  the build wasn't made from the book's manuscript (its build.json names no
//                                        commit, or one the manuscript branch doesn't have)
//      503 { status: "not-ready" }    the approvals store (KV) isn't there
//     Without "commit", the head of the book's `published` branch (as Author Tools before 16 Dec 2026 sent).
//   GET /approved -> { books: { "<owner/name, lowercase>": { repository, commit, at } }, listed: [{ slug, repository }] }
//   GET /catalog  -> { books: [{ slug, repository }] }   every book availabooks.org lists (catalog.json and admins')
//
// admin.availabooks.org: the admin page (admin/) and its API. Each call carries the admin's hub (X-Hub) and
// their token for this site (Authorization: Bearer). The hub must be one of ADMIN_HUBS, and the hub itself
// must accept the token for https://admin.availabooks.org (GET /api/v1/me), which only its owner can
// have approved.
//   GET    /api/books                                 every listed book, its approval and what's live
//   POST   /api/books   { repository, slug }          authorize (and list) a book
//   DELETE /api/books   { repository }                take an admin-listed book off availabooks.org
//   POST   /api/deploy                                start a deploy now
//
// The commit must be the head of the book's `published` branch. That is how the publisher knows who is asking:
// only someone with write access to the book's repository can move that branch, GitHub sees to it, and nobody has
// to send this Worker a GitHub token. Author Tools points `published` at the staged build, then asks. Anyone else
// can ask only for the build the book's own writers already chose to publish. And the build must have been made
// from the manuscript: its build.json names the source commit, which must be on the book's `manuscript` branch.
// Authors write in drafts (draft-<login>); only the manuscript is published, and this is where that's enforced,
// since Author Tools runs in the author's browser.
//
// Secret: GITHUB_TOKEN, a fine-grained token with Actions: Read and write on availabooks/availabooks only
// (it can start workflow runs; it can't change code). Var: ADMIN_HUBS, the admins' hub addresses. KV
// namespace APPROVALS keeps each book's approval ("book:") and the admins' list ("listing:").

const PLATFORM = "availabooks/availabooks";
const WORKFLOW = "deploy-site.yml";
const CATALOG = `https://raw.githubusercontent.com/${PLATFORM}/main/site/catalog.json`;
const DEPLOY_JSON = "https://availabooks.org/deploy.json";
export const ADMIN_ORIGIN = "https://admin.availabooks.org";
const ADMIN_HOST = new URL(ADMIN_ORIGIN).hostname;
const REPOSITORY = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const COMMIT = /^[0-9a-f]{40}$/;
// As site/scripts/assemble.mjs checks them: keep the two in step.
const SLUG = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;
const RESERVED_SLUGS = new Set(["dev", "stable", "me", "catalog.json", "index.html", "404.html", "assets", "authoring-chapters.md", "deploy.json", "admin"]);
const ORIGINS = new Set(["https://author.availabooks.org", "http://localhost:8080"]);
const APPROVAL_PREFIX = "book:";
const LISTING_PREFIX = "listing:";

function cors(request) {
  const origin = request.headers.get("Origin");
  return {
    "Access-Control-Allow-Origin": ORIGINS.has(origin) ? origin : "https://author.availabooks.org",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    Vary: "Origin",
  };
}

const OPEN = { "Access-Control-Allow-Origin": "*" };

function reply(request, status, body, headers = cors(request)) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });
}

function github(env, fetchImpl, path, init = {}) {
  return fetchImpl(`https://api.github.com${path}`, {
    ...init,
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${env.GITHUB_TOKEN}`,
      "User-Agent": "availabooks-publisher",
      "X-GitHub-Api-Version": "2022-11-28",
      ...(init.body ? { "Content-Type": "application/json" } : {}),
    },
  });
}

const lower = (repository) => repository.toLowerCase();

/** Every key's metadata under a prefix: { "<rest of key>": metadata }. One list reads them all. */
async function listed(kv, prefix) {
  const found = {};
  let cursor;
  do {
    const page = await kv.list({ prefix, cursor });
    for (const { name, metadata } of page.keys) if (metadata) found[name.slice(prefix.length)] = metadata;
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
  return found;
}

/** Every approval: { "<owner/name, lowercase>": { repository, commit, at } }. */
export async function approvals(kv) {
  const all = await listed(kv, APPROVAL_PREFIX);
  return Object.fromEntries(Object.entries(all).filter(([, value]) => value.commit));
}

/** The books admins authorized: [{ slug, repository, by, at }]. */
export async function listings(kv) {
  return Object.values(await listed(kv, LISTING_PREFIX)).filter((book) => book.slug && book.repository);
}

/** The books site/catalog.json lists. */
async function catalogBooks(fetchImpl) {
  const response = await fetchImpl(CATALOG, { cf: { cacheTtl: 60 } });
  if (!response.ok) throw new Error(`catalog: HTTP ${response.status}`);
  return (await response.json()).books;
}

/**
 * Every book availabooks.org lists: catalog.json's, then the admins' (one per repository and per slug;
 * catalog.json wins). Each is { slug, repository, source: "catalog" | "admin", by?, at? }.
 */
export async function allBooks(env, fetchImpl) {
  const books = (await catalogBooks(fetchImpl)).map((book) => ({ slug: book.slug, repository: book.repository, source: "catalog" }));
  const repositories = new Set(books.map((book) => lower(book.repository)));
  const slugs = new Set(books.map((book) => book.slug));
  for (const book of env.APPROVALS ? await listings(env.APPROVALS) : []) {
    if (repositories.has(lower(book.repository)) || slugs.has(book.slug)) continue;
    repositories.add(lower(book.repository));
    slugs.add(book.slug);
    books.push({ ...book, source: "admin" });
  }
  return books;
}

const find = (books, repository) => books.find((book) => lower(book.repository) === lower(repository)) || null;

/** A branch's head commit, or null when the repository has no such branch. */
async function head(env, fetchImpl, repository, branch) {
  const ref = await github(env, fetchImpl, `/repos/${repository}/git/ref/heads/${branch}`);
  if (ref.status === 404) return null;
  if (!ref.ok) throw new Error(`${branch} branch of ${repository}: HTTP ${ref.status}`);
  return (await ref.json()).object.sha;
}

/**
 * Whether a build commit was made from the book's manuscript: its build.json's `commit` (the source it built) is
 * the manuscript branch's head or in its history.
 */
async function builtFromManuscript(env, fetchImpl, repository, buildCommit) {
  const file = await github(env, fetchImpl, `/repos/${repository}/contents/build.json?ref=${buildCommit}`);
  if (file.status === 404) return false;
  if (!file.ok) throw new Error(`build.json of ${repository} at ${buildCommit}: HTTP ${file.status}`);
  let source;
  try {
    const { content } = await file.json();
    source = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(content.replace(/\s/g, "")), (c) => c.charCodeAt(0)))).commit;
  } catch {
    return false;
  }
  if (typeof source !== "string" || !COMMIT.test(source)) return false;
  // base = the build's source, head = manuscript: "ahead" or "identical" means the manuscript has the source.
  const compare = await github(env, fetchImpl, `/repos/${repository}/compare/${source}...manuscript`);
  if (compare.status === 404) return false;
  if (!compare.ok) throw new Error(`comparing ${source} with manuscript in ${repository}: HTTP ${compare.status}`);
  const { status } = await compare.json();
  return status === "ahead" || status === "identical";
}

/** The live site's deploy.json, or null. */
async function liveDeploy(fetchImpl) {
  try {
    const response = await fetchImpl(DEPLOY_JSON, { cf: { cacheTtl: 0 } });
    return response.ok ? await response.json() : null;
  } catch {
    return null;
  }
}

/** Starts the availabooks.org deploy (check: true, so it only deploys what changed). True when GitHub took it. */
async function startDeploy(env, fetchImpl) {
  const dispatch = await github(env, fetchImpl, `/repos/${PLATFORM}/actions/workflows/${WORKFLOW}/dispatches`, {
    method: "POST",
    body: JSON.stringify({ ref: "main", inputs: { check: "true" } }),
  });
  if (!dispatch.ok) console.error(`starting ${WORKFLOW}: HTTP ${dispatch.status} ${await dispatch.text()}`);
  return dispatch.ok;
}

async function readBody(request) {
  try {
    return (await request.json()) || {};
  } catch {
    return null;
  }
}

// ----- Publishing (Author Tools) -----------------------------------------------------------------

async function approve(request, env, fetchImpl) {
  const body = await readBody(request);
  if (!body) return reply(request, 400, { error: 'Send JSON: { "repository": "owner/name", "commit": "…" }' });
  const { repository } = body;
  if (typeof repository !== "string" || !REPOSITORY.test(repository)) return reply(request, 400, { error: "repository must be owner/name" });
  if (body.commit !== undefined && (typeof body.commit !== "string" || !COMMIT.test(body.commit))) {
    return reply(request, 400, { error: "commit must be the build's 40-character commit id" });
  }

  const book = find(await allBooks(env, fetchImpl), repository);
  if (!book) return reply(request, 404, { status: "not-listed" });
  if (!env.APPROVALS) return reply(request, 503, { status: "not-ready", slug: book.slug });

  // Being the published branch's head is the proof that someone with write access chose this build.
  const published = await head(env, fetchImpl, book.repository, "published");
  const commit = body.commit ?? published;
  if (!commit || commit !== published) return reply(request, 409, { status: "not-published", slug: book.slug });
  if (!(await builtFromManuscript(env, fetchImpl, book.repository, commit))) return reply(request, 409, { status: "not-manuscript", slug: book.slug });

  const approval = { repository: book.repository, commit, at: new Date().toISOString() };
  await env.APPROVALS.put(APPROVAL_PREFIX + lower(book.repository), JSON.stringify(approval), { metadata: approval });

  if ((await liveDeploy(fetchImpl))?.books?.[book.slug]?.published === commit) return reply(request, 200, { status: "live", slug: book.slug });
  // Approved either way: if GitHub didn't take the run, the scheduled check deploys it within 30 minutes.
  const started = await startDeploy(env, fetchImpl);
  return reply(request, 200, { status: started ? "deploying" : "approved", slug: book.slug });
}

// ----- Admins ------------------------------------------------------------------------------------

/** The admins' hubs, as origins (https://cloud-hub.<name>.workers.dev), from ADMIN_HUBS (commas or spaces). */
export function adminHubs(env) {
  return String(env.ADMIN_HUBS || "")
    .split(/[\s,]+/)
    .map(hubOrigin)
    .filter(Boolean);
}

function hubOrigin(value) {
  try {
    const url = new URL(String(value || "").trim());
    return url.protocol === "https:" ? url.origin : null;
  } catch {
    return null;
  }
}

/**
 * Who is asking: their hub, when it is an admin's and accepts their token for this site; otherwise a
 * reply to send back ({ refused }).
 */
async function signedIn(request, env, fetchImpl) {
  const auth = request.headers.get("Authorization") || "";
  const hub = hubOrigin(request.headers.get("X-Hub"));
  if (!auth.startsWith("Bearer ") || !hub) return { refused: reply(request, 401, { status: "sign-in" }, {}) };
  if (!adminHubs(env).includes(hub)) return { refused: reply(request, 403, { status: "not-admin", hub }, {}) };
  let info = null;
  try {
    const me = await fetchImpl(`${hub}/api/v1/me`, { headers: { Authorization: auth, Origin: ADMIN_ORIGIN } });
    info = me.ok ? await me.json() : null;
  } catch {
    return { refused: reply(request, 502, { status: "hub-unreachable", hub }, {}) };
  }
  if (info?.origin !== ADMIN_ORIGIN) return { refused: reply(request, 401, { status: "not-connected", hub }, {}) };
  return { hub };
}

async function adminBooks(request, env, fetchImpl) {
  const [books, approved, live] = await Promise.all([
    allBooks(env, fetchImpl),
    env.APPROVALS ? approvals(env.APPROVALS) : {},
    liveDeploy(fetchImpl),
  ]);
  return books.map((book) => ({
    ...book,
    approved: approved[lower(book.repository)] || null,
    live: live?.books?.[book.slug]?.published || null,
  }));
}

async function authorize(request, env, fetchImpl, hub) {
  const body = await readBody(request);
  const repository = typeof body?.repository === "string" ? body.repository.trim() : "";
  const slug = typeof body?.slug === "string" ? body.slug.trim() : "";
  if (!REPOSITORY.test(repository)) return reply(request, 400, { status: "bad-repository", error: "The repository is owner/name, as on GitHub." }, {});
  if (!SLUG.test(slug) || RESERVED_SLUGS.has(slug)) {
    return reply(request, 400, { status: "bad-slug", error: "The address is lowercase letters, digits and dashes, and isn't one the site uses." }, {});
  }
  const books = await allBooks(env, fetchImpl);
  const same = find(books, repository);
  if (same) return reply(request, 409, { status: "already-listed", book: same }, {});
  const taken = books.find((book) => book.slug === slug);
  if (taken) return reply(request, 409, { status: "slug-taken", book: taken }, {});
  const repo = await github(env, fetchImpl, `/repos/${repository}`);
  if (repo.status === 404) return reply(request, 404, { status: "no-repository" }, {});
  if (!repo.ok) throw new Error(`${repository}: HTTP ${repo.status}`);
  const name = (await repo.json()).full_name || repository;

  const book = { slug, repository: name, by: hub, at: new Date().toISOString() };
  await env.APPROVALS.put(LISTING_PREFIX + lower(name), JSON.stringify(book), { metadata: book });
  return reply(request, 200, { status: "authorized", book: { ...book, source: "admin" } }, {});
}

async function takeOff(request, env, fetchImpl) {
  const body = await readBody(request);
  const repository = typeof body?.repository === "string" ? body.repository.trim() : "";
  if (!REPOSITORY.test(repository)) return reply(request, 400, { status: "bad-repository" }, {});
  const book = find(await allBooks(env, fetchImpl), repository);
  if (!book) return reply(request, 404, { status: "not-listed" }, {});
  if (book.source !== "admin") return reply(request, 409, { status: "in-catalog", book }, {});
  await Promise.all([env.APPROVALS.delete(LISTING_PREFIX + lower(book.repository)), env.APPROVALS.delete(APPROVAL_PREFIX + lower(book.repository))]);
  const started = await startDeploy(env, fetchImpl);
  return reply(request, 200, { status: started ? "deploying" : "removed", book }, {});
}

async function adminApi(request, env, fetchImpl, pathname) {
  if (!env.APPROVALS) return reply(request, 503, { status: "not-ready" }, {});
  const who = await signedIn(request, env, fetchImpl);
  if (who.refused) return who.refused;
  if (pathname === "/api/books") {
    if (request.method === "GET") return reply(request, 200, { admin: who.hub, books: await adminBooks(request, env, fetchImpl) }, { "Cache-Control": "no-store" });
    if (request.method === "POST") return authorize(request, env, fetchImpl, who.hub);
    if (request.method === "DELETE") return takeOff(request, env, fetchImpl);
    return reply(request, 405, { error: "GET, POST or DELETE /api/books" }, {});
  }
  if (pathname === "/api/deploy") {
    if (request.method !== "POST") return reply(request, 405, { error: "POST /api/deploy" }, {});
    return reply(request, 200, { status: (await startDeploy(env, fetchImpl)) ? "deploying" : "not-started" }, {});
  }
  return reply(request, 404, { error: "Not found" }, {});
}

// ----- Routing -----------------------------------------------------------------------------------

export async function handle(request, env, fetchImpl = fetch) {
  const { hostname, pathname } = new URL(request.url);
  if (hostname === ADMIN_HOST) {
    if (pathname.startsWith("/api/")) return adminApi(request, env, fetchImpl, pathname);
    return env.ASSETS ? env.ASSETS.fetch(request) : new Response("Not found", { status: 404 });
  }

  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(request) });
  if (pathname === "/approved") {
    if (request.method !== "GET") return reply(request, 405, { error: "GET /approved" });
    if (!env.APPROVALS) return reply(request, 503, { status: "not-ready" }, OPEN);
    const [books, listed] = await Promise.all([approvals(env.APPROVALS), listings(env.APPROVALS)]);
    return reply(request, 200, { books, listed: listed.map(({ slug, repository }) => ({ slug, repository })) }, { ...OPEN, "Cache-Control": "no-store" });
  }
  if (pathname === "/catalog") {
    if (request.method !== "GET") return reply(request, 405, { error: "GET /catalog" });
    const books = (await allBooks(env, fetchImpl)).map(({ slug, repository }) => ({ slug, repository }));
    return reply(request, 200, { books }, { ...OPEN, "Cache-Control": "max-age=60" });
  }
  if (pathname !== "/") return reply(request, 404, { error: "Not found" });
  if (request.method !== "POST") return reply(request, 405, { error: "POST { repository, commit } to publish a book's build on availabooks.org." });
  return approve(request, env, fetchImpl);
}

export default {
  async fetch(request, env) {
    try {
      return await handle(request, env);
    } catch (error) {
      console.error(error.message);
      return reply(request, 502, { error: "Couldn't reach GitHub. Try again in a minute." });
    }
  },
};
