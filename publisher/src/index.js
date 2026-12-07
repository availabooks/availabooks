// publish.availabooks.org: Author Tools calls this right after an author publishes a listed book
// (points its `published` branch at a staged build), so availabooks.org deploys within minutes
// instead of at its next scheduled check.
//
//   POST /   { "repository": "availabooks/<book>" }
//   -> 200 { status: "deploying" | "live", slug }   deploy started, or that build is already live
//      404 { status: "not-listed" }                 the repository isn't in site/catalog.json
//      409 { status: "not-published" }              the repository has no published branch
//
// The address is public, so it only acts on a real change: a listed book whose published commit differs
// from the one availabooks.org/deploy.json records. Then it starts the "Deploy availabooks.org"
// workflow with check: true, which compares again before deploying. GitHub's concurrency group keeps
// at most one deploy running and one waiting, so repeated calls can't pile up runs.
//
// Secret GITHUB_TOKEN: a fine-grained token with Actions: Read and write on availabooks/availabooks
// only. It can start workflow runs; it can't change code.

const PLATFORM = "availabooks/availabooks";
const WORKFLOW = "deploy-site.yml";
const CATALOG = `https://raw.githubusercontent.com/${PLATFORM}/main/site/catalog.json`;
const DEPLOY_JSON = "https://availabooks.org/deploy.json";
const REPOSITORY = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const ORIGINS = new Set(["https://author.availabooks.org", "http://localhost:8080"]);

function cors(request) {
  const origin = request.headers.get("Origin");
  return {
    "Access-Control-Allow-Origin": ORIGINS.has(origin) ? origin : "https://author.availabooks.org",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    Vary: "Origin",
  };
}

function reply(request, status, body) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...cors(request) } });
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

/** The commit the live site serves for a book, or null. */
async function liveCommit(fetchImpl, slug) {
  try {
    const response = await fetchImpl(DEPLOY_JSON, { cf: { cacheTtl: 0 } });
    return response.ok ? (await response.json()).books?.[slug]?.published || null : null;
  } catch {
    return null;
  }
}

export async function handle(request, env, fetchImpl = fetch) {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(request) });
  if (request.method !== "POST") return reply(request, 405, { error: "POST { repository } to ask availabooks.org to deploy a published book." });

  let repository;
  try {
    ({ repository } = await request.json());
  } catch {
    return reply(request, 400, { error: "Send JSON: { \"repository\": \"owner/name\" }" });
  }
  if (typeof repository !== "string" || !REPOSITORY.test(repository)) return reply(request, 400, { error: "repository must be owner/name" });

  const book = await listed(fetchImpl, repository);
  if (!book) return reply(request, 404, { status: "not-listed" });

  const ref = await github(env, fetchImpl, `/repos/${book.repository}/git/ref/heads/published`);
  if (ref.status === 404) return reply(request, 409, { status: "not-published", slug: book.slug });
  if (!ref.ok) throw new Error(`published branch of ${book.repository}: HTTP ${ref.status}`);
  const published = (await ref.json()).object.sha;

  if ((await liveCommit(fetchImpl, book.slug)) === published) return reply(request, 200, { status: "live", slug: book.slug });

  const dispatch = await github(env, fetchImpl, `/repos/${PLATFORM}/actions/workflows/${WORKFLOW}/dispatches`, {
    method: "POST",
    body: JSON.stringify({ ref: "main", inputs: { check: "true" } }),
  });
  if (!dispatch.ok) throw new Error(`starting ${WORKFLOW}: HTTP ${dispatch.status} ${await dispatch.text()}`);
  return reply(request, 200, { status: "deploying", slug: book.slug });
}

export default {
  async fetch(request, env) {
    try {
      return await handle(request, env);
    } catch (error) {
      console.error(error.message);
      return reply(request, 502, { error: "Couldn't reach GitHub; availabooks.org will pick the book up at its next scheduled check." });
    }
  },
};
