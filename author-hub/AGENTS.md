# Availabooks authoring package

Read `README.md` first: what the package is, its tools, and how to build, test and publish it.

- Plain JavaScript for Cloudflare Workers, with no npm dependencies at run time. The hub runs `server/index.js`
  as an ES module. `dist/` is what gets deployed: build it with `npm run build -w author-hub`.
- `server/github.js` is a build-time copy of `author/js/github.js`. Change GitHub calls there, not in a copy.
- Tool descriptions and the MCP `instructions` reach the owner's assistant word for word. Describe the tool and
  nothing else: CODE reviews flag text that tells an assistant what to do. How to work belongs in the skill
  (`skill/availabooks-author/SKILL.md`).
- Keep the write rules in `server/tools.js` (`PROTECTED_BRANCHES`, `PROTECTED_FOLDERS`) in step with what Author
  Tools and `instructions/skill/SKILL.md` say an assistant must not touch.
- Each published version is permanent: raise `version` in `code.json` (and `VERSION` in `server/index.js`) for
  every change you publish.
