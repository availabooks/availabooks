// publish.availabooks.org: the server that decides what availabooks.org may publish. An author publishes
// a listed book from Author Tools with an authorization code from AvailaBooks (src/codes.js); this
// Worker checks the code, records the approved build, and starts the availabooks.org deploy.
// availabooks.org serves only approved builds (site/scripts/assemble.mjs reads GET /approved), so moving
// a book's `published` branch without a code changes nothing there.
//
//   POST /   { "repository": "owner/name", "commit": "<site build sha>", "code": "XXXX-XXXX-XXXX-XXXX" }
//   -> 200 { status: "deploying" | "live", slug, expires }  approved; deploy started, or already live
//      403 { status: "code-missing" | "code-wrong" | "code-expired" }
//      404 { status: "not-listed" }       the repository isn't in site/catalog.json
//      409 { status: "not-staged" }       the commit is neither the book's site nor its published branch
//      503 { status: "codes-off" }        PUBLISH_CODE_SECRET isn't set, so nothing can be approved
//   GET /approved
//   -> 200 { books: { "<owner/name, lowercase>": { repository, commit, at } } }
//
// The commit must be the head of the book's `site` (the build Author Tools just made) or `published`
// branch, so an approval is always for a build the book's own repository holds.
//
// Secrets: GITHUB_TOKEN, a fine-grained token with Actions: Read and write on availabooks/availabooks only
// (it can start workflow runs; it can't change code), and PUBLISH_CODE_SECRET, which makes and checks
// codes. KV namespace APPROVALS keeps one approval per book.

import { checkCode } from "./codes.js";

const PLATFORM = "availabooks/availabooks";
const WORKFLOW = "deploy-site.yml";
const CATALOG = `https://raw.githubusercontent.com/${PLATFORM}/main/site/catalog.json`;
const DEPLOY_JSON = "https://availabooks.org/deploy.json";
const REPOSITORY = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const COMMIT = /^[0-9a-f]{40}$/;
const ORIGINS = new Set(["https://author.availabooks.org", "http://localhost:8080"]);
const APPROVAL_PREFIX = "book:";

function cors(request) {
  const origin = request.headers.get("Origin");
  return {
    "Access-Control-Allow-Origin": ORIGINS.has(origin) ? origin : "https://author.availabooks.org",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    Vary: "Origin",
  };
}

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

/** The catalog entry for a repository (case-insensitive, as GitHub names are), or null. */
async function listed(fetchImpl, repository) {
  const response = await fetchImpl(CATALOG, { cf: { cacheTtl: 60 } });
  if (!response.ok) throw new Error(`catalog: HTTP ${response.status}`);
  const { books } = await response.json();
  return books.find((book) => book.repository.toLowerCase() === repository.toLowerCase()) || null;
}

/** A branch's head commit, or null when the repository has no such branch. */
async function head(env, fetchImpl, repository, branch) {
  const ref = await github(env, fetchImpl, `/repos/${repository}/git/ref/heads/${branch}`);
  if (ref.status === 404) return null;
  if (!ref.ok) throw new Error(`${branch} branch of ${repository}: HTTP ${ref.status}`);
  return (await ref.json()).object.sha;
}

/** The commit the live site serves for a book, or null. */
async function liveCommit(fetchImpl, slug) {
  try {
    const response = await fetchImpl(DEPLOY_JSON, { cf: { cacheTtl: 0 } });
    return response.ok ? (await response.json()).books?.[slug]?.published || null : null;
  } catch {
    return null;
  }
}

/** Every approval: { "<owner/name, lowercase>": { repository, commit, at } }. Kept in each key's metadata, so one list reads them all. */
export async function approvals(kv) {
  const books = {};
  let cursor;
  do {
    const page = await kv.list({ prefix: APPROVAL_PREFIX, cursor });
    for (const { name, metadata } of page.keys) if (metadata?.commit) books[name.slice(APPROVAL_PREFIX.length)] = metadata;
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
  return books;
}

async function approve(request, env, fetchImpl) {
  let body;
  try {
    body = await request.json();
  } catch {
    return reply(request, 400, { error: 'Send JSON: { "repository": "owner/name", "commit": "…", "code": "…" }' });
  }
  const { repository, commit, code } = body || {};
  if (typeof repository !== "string" || !REPOSITORY.test(repository)) return reply(request, 400, { error: "repository must be owner/name" });

  const book = await listed(fetchImpl, repository);
  if (!book) return reply(request, 404, { status: "not-listed" });
  if (!env.PUBLISH_CODE_SECRET || !env.APPROVALS) return reply(request, 503, { status: "codes-off", slug: book.slug });

  const checked = await checkCode(env.PUBLISH_CODE_SECRET, book.repository, code);
  if (!checked.ok) return reply(request, 403, { status: `code-${checked.reason}`, slug: book.slug });

  if (typeof commit !== "string" || !COMMIT.test(commit)) return reply(request, 400, { error: "commit must be the staged build's 40-character commit id" });
  const [site, published] = await Promise.all([head(env, fetchImpl, book.repository, "site"), head(env, fetchImpl, book.repository, "published")]);
  if (commit !== site && commit !== published) return reply(request, 409, { status: "not-staged", slug: book.slug });

  const approval = { repository: book.repository, commit, at: new Date().toISOString() };
  await env.APPROVALS.put(APPROVAL_PREFIX + book.repository.toLowerCase(), JSON.stringify(approval), { metadata: approval });

  if ((await liveCommit(fetchImpl, book.slug)) === commit) return reply(request, 200, { status: "live", slug: book.slug, expires: checked.expires });

  const dispatch = await github(env, fetchImpl, `/repos/${PLATFORM}/actions/workflows/${WORKFLOW}/dispatches`, {
    method: "POST",
    body: JSON.stringify({ ref: "main", inputs: { check: "true" } }),
  });
  if (!dispatch.ok) {
    // Approved all the same: the scheduled check deploys it within 30 minutes.
    console.error(`starting ${WORKFLOW}: HTTP ${dispatch.status} ${await dispatch.text()}`);
    return reply(request, 200, { status: "approved", slug: book.slug, expires: checked.expires });
  }
  return reply(request, 200, { status: "deploying", slug: book.slug, expires: checked.expires });
}

export async function handle(request, env, fetchImpl = fetch) {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(request) });
  const { pathname } = new URL(request.url);
  if (pathname === "/approved") {
    if (request.method !== "GET") return reply(request, 405, { error: "GET /approved" });
    if (!env.APPROVALS) return reply(request, 503, { status: "codes-off" }, { "Access-Control-Allow-Origin": "*" });
    return reply(request, 200, { books: await approvals(env.APPROVALS) }, { "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store" });
  }
  if (pathname !== "/") return reply(request, 404, { error: "Not found" });
  if (request.method !== "POST") return reply(request, 405, { error: "POST { repository, commit, code } to publish a book's staged build on availabooks.org." });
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
