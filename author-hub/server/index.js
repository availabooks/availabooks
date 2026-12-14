// The Availabooks authoring package's server. /mcp answers the owner's AI assistant through their
// hub (tools in tools.js); /api/activity gives the app's page what those tools changed.
// github.js is author/js/github.js, copied in by scripts/build.mjs.

import { createGitHub } from "./github.js";
import { makeTools } from "./tools.js";
import { proxyGitHub } from "./proxy.js";
import { zip } from "./zip.js";
import SKILL from "./skill/SKILL.md"; // skill/availabooks-author/SKILL.md, copied in by the build; the hub imports it as text

const NAME = "availabooks-author";
const VERSION = "0.3.0";
const INSTRUCTIONS =
  "Tools for reading and writing the owner's Availabooks books on GitHub: list books, branches and files, read files and the book's writing guide, write on working branches, and build previews in Author Tools (or get a link to one).";

const tools = makeTools({ createGitHub });

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === "/mcp") {
      return env.CLOUD.mcp.serve(request, { tools, name: NAME, version: VERSION, instructions: INSTRUCTIONS }, ctx);
    }
    if (url.pathname === "/api/activity" && request.method === "GET") {
      if (!(await env.CLOUD.isOwner(request))) return new Response("Forbidden", { status: 403 });
      const page = await env.CLOUD.data.list("activity", { limit: 100 });
      const items = page.items.map((item) => item.value); // newest first (see logActivity)
      return Response.json({ activity: items, tokenSet: Boolean(env.GITHUB_TOKEN) });
    }
    // Author Tools (author.availabooks.org) never holds the owner's token: it sends its GitHub calls here
    // and this adds the token. Owner only.
    if (url.pathname === "/api/github/status" && request.method === "GET") {
      if (!(await env.CLOUD.isOwner(request))) return new Response("Forbidden", { status: 403 });
      return Response.json({ tokenSet: Boolean(env.GITHUB_TOKEN) }, { headers: { "Cache-Control": "no-store" } });
    }
    if (url.pathname === "/api/github" && request.method === "POST") {
      if (!(await env.CLOUD.isOwner(request))) return new Response("Forbidden", { status: 403 });
      return proxyGitHub(request, env);
    }
    if (url.pathname === "/availabooks-author-skill.zip" && request.method === "GET") {
      return new Response(zip([["availabooks-author/SKILL.md", SKILL]]), {
        headers: {
          "Content-Type": "application/zip",
          "Content-Disposition": 'attachment; filename="availabooks-author-skill.zip"',
        },
      });
    }
    return new Response("Not found", { status: 404 });
  },
};
