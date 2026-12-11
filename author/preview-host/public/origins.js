// Which Author Tools goes with which preview site. Book previews run on their own origin
// (preview.availabooks.org), apart from Author Tools (author.availabooks.org), so a previewed book's
// scripts can't reach the author's GitHub token. Both origins are on availabooks.org, the same site, so
// browsers (Safari included) treat the preview as first-party: its service worker and storage work in
// the frame, and are the same ones a new tab sees.
//
// One file for both sides: the preview page imports it next to itself, and Author Tools imports it as
// preview-host/public/origins.js (scripts/layout.mjs copies it there on the deployed app).

const PRODUCTION_APP = "https://author.availabooks.org";
const PRODUCTION_PREVIEW = "https://preview.availabooks.org";

// Cloudflare PR previews: pr-<n>-availabooks-author.<subdomain>.workers.dev and
// pr-<n>-availabooks-previews.<subdomain>.workers.dev (.github/workflows/preview-author.yml).
const PR_HOST = /^pr-(\d+)-availabooks-(author|previews)\.([a-z0-9-]+)\.workers\.dev$/;
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1"]);

/**
 * The preview site Author Tools at this address shows previews on.
 * Locally (npm run serve) it's the next port: http://localhost:8080 → http://localhost:8081.
 * @param {{ protocol: string, hostname: string, port: string }} app - Author Tools' location.
 */
export function previewOriginFor(app) {
  const pr = PR_HOST.exec(app.hostname);
  if (pr && pr[2] === "author") return `https://pr-${pr[1]}-availabooks-previews.${pr[3]}.workers.dev`;
  if (LOCAL_HOSTS.has(app.hostname)) return `${app.protocol}//${app.hostname}:${Number(app.port || 80) + 1}`;
  return PRODUCTION_PREVIEW;
}

/**
 * The one Author Tools a preview site takes books from: the reverse of previewOriginFor.
 * @param {{ protocol: string, hostname: string, port: string }} preview - The preview site's location.
 * @returns {string | null}
 */
export function appOriginFor(preview) {
  const pr = PR_HOST.exec(preview.hostname);
  if (pr && pr[2] === "previews") return `https://pr-${pr[1]}-availabooks-author.${pr[3]}.workers.dev`;
  if (LOCAL_HOSTS.has(preview.hostname)) return `${preview.protocol}//${preview.hostname}:${Number(preview.port || 80) - 1}`;
  if (`${preview.protocol}//${preview.hostname}` === PRODUCTION_PREVIEW) return PRODUCTION_APP;
  return null;
}
