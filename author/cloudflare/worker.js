// The Worker for Author Tools' PR previews (.github/workflows/preview-author.yml). Production is GitHub
// Pages, which needs no script. Every file is a static asset, except pandoc.wasm: Cloudflare serves no
// file over 25 MiB, so scripts/layout.mjs --split-wasm stores it in parts, and this joins them,
// streaming, when the app asks for it. Only that path runs this script (run_worker_first in wrangler.jsonc).

const WASM_PATH = "/vendor/pandoc/pandoc.wasm";

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname !== WASM_PATH) return env.ASSETS.fetch(request);

    const manifest = await env.ASSETS.fetch(new URL(`${WASM_PATH}.parts.json`, url));
    if (!manifest.ok) return new Response("pandoc.wasm isn't in this preview.", { status: 404 });
    const { size, parts } = await manifest.json();

    const { readable, writable } = new FixedLengthStream(size);
    const join = async () => {
      for (const part of parts) {
        const response = await env.ASSETS.fetch(new URL(`/vendor/pandoc/${part.name}`, url));
        if (!response.ok) throw new Error(`${part.name}: HTTP ${response.status}`);
        await response.body.pipeTo(writable, { preventClose: true });
      }
      await writable.close();
    };
    // Keeps the Worker running until the last part has been sent.
    ctx.waitUntil(join().catch((error) => writable.abort(error)));
    return new Response(readable, {
      headers: { "Content-Type": "application/wasm", "Cache-Control": "public, max-age=3600" },
    });
  },
};
