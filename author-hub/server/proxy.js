// The GitHub proxy Author Tools uses instead of holding the owner's token (see index.js).

const METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE"]);
const PASS_HEADERS = ["accept", "content-type", "x-github-api-version"];

/**
 * Sends one GitHub call for Author Tools with the owner's token. The request is
 * { method, url, headers, body } with url on https://api.github.com/; the answer is
 * { status, contentType, body } with body in base64, so any file survives the trip.
 */
export async function proxyGitHub(request, env, fetchImpl = (...a) => fetch(...a)) {
  if (!env.GITHUB_TOKEN) return Response.json({ error: "no_token", message: "The GitHub token isn't set." }, { status: 409 });
  const call = await request.json().catch(() => null);
  const method = String(call?.method || "GET").toUpperCase();
  let target;
  try {
    target = new URL(call?.url);
  } catch {
    target = null;
  }
  if (!METHODS.has(method) || !target || target.origin !== "https://api.github.com") {
    return Response.json({ error: "bad_request", message: "Only api.github.com calls are sent." }, { status: 400 });
  }
  const headers = { "User-Agent": "availabooks-author", "X-GitHub-Api-Version": "2022-11-28" };
  for (const [name, value] of Object.entries(call.headers || {})) {
    if (PASS_HEADERS.includes(name.toLowerCase()) && typeof value === "string") headers[name] = value;
  }
  headers.Authorization = `Bearer ${env.GITHUB_TOKEN}`;
  const upstream = await fetchImpl(target.href, {
    method,
    headers,
    body: method === "GET" || call.body == null ? undefined : String(call.body),
  });
  const bytes = new Uint8Array(await upstream.arrayBuffer());
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return Response.json(
    { status: upstream.status, contentType: upstream.headers.get("Content-Type") || "", body: btoa(binary) },
    { headers: { "Cache-Control": "no-store" } },
  );
}
