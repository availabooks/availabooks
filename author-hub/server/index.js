// The Availabooks authoring package's server. /mcp answers the owner's AI assistant through their
// hub (tools in tools.js); /api/activity gives the app's page what those tools changed, and when a tool last got
// through to an open Author Tools tab.
// github.js, drafts.js and instructions.js are author/js/github.js, author/js/drafts.js and author/js/instructions.js, copied in
// by scripts/build.mjs.

import { createGitHub } from "./github.js";
import * as drafts from "./drafts.js";
import { newBookFiles, slugify } from "./instructions.js";
import { CONTACT, SAVED_KEY, makeTools } from "./tools.js";
import { zip } from "./zip.js";
import SKILL from "./skill/SKILL.md"; // skill/availabooks-author/SKILL.md, copied in by the build; the hub imports it as text

const NAME = "availabooks-author";
const VERSION = "0.11.0";
const INSTRUCTIONS =
  "Tools for the owner's Availabooks books on GitHub: list books and create new ones, list branches and files, read files and the book's writing guide, write only to the owner's own draft of each book (draft-<login>) and bring the manuscript's new writing into it, list and restore the draft's saved versions, build previews in Author Tools (or get a link to one), highlight the paragraph being worked on in the author's preview (focus), see what the author is viewing in Author Tools and the controls on screen (current_view), and use those controls as the author would (use_page).";

const tools = makeTools({ createGitHub, drafts, newBookFiles, slugify });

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
      const contact = await env.CLOUD.data.get(CONTACT[0], CONTACT[1]).catch(() => null);
      // The token from the app's settings, or the one Author Tools gave it (never sent to the page).
      const saved = await env.CLOUD.data.get(SAVED_KEY[0], SAVED_KEY[1]).catch(() => null);
      return Response.json({ activity: items, tokenSet: Boolean(env.GITHUB_TOKEN || saved?.token), contact: contact || null });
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
