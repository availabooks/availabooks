// Local dev server for one module: `npm run dev <name>` (or `npm run dev` for a picker).
// Serves runtime/modules/<name>/dev/index.html when it exists, else a bare page that loads
// the module. Edits to src/ reload the page, so a module can be tried without a book.
// This never writes to runtime/system; `npm run build` is still what produces the shipped file.
import { existsSync, readFileSync } from "node:fs"
import path from "node:path"
import { createServer } from "vite"
import { modulesRoot, moduleNames } from "./build.js"

const names = moduleNames()
const name = process.argv[2]
if (!name || !names.includes(name)) {
    console.error(`Usage: npm run dev <module>\nModules: ${names.join(", ")}`)
    process.exit(1)
}

const custom = path.join(modulesRoot, name, "dev", "index.html")
const fallback = `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${name} (dev)</title></head>
<body style="font-family:system-ui;max-width:640px;margin:2rem auto;padding:0 16px">
<p>Bare harness for <code>${name}</code>. Add <code>${name}/dev/index.html</code> with the
markup a chapter would hold.</p>
<script type="module" src="/${name}/src/index.js"></script>
</body></html>`

const server = await createServer({
    configFile: false,
    root: modulesRoot,
    publicDir: false,
    clearScreen: false,
    server: { open: `/${name}/dev/`, host: "localhost" },
    plugins: [{
        name: "module-harness",
        configureServer(s) {
            s.middlewares.use(async (req, res, next) => {
                const [url, query] = (req.url || "").split("?")
                // The bare address has nothing on it, so send it to this module's page.
                if (url === "/" || url === `/${name}` || url === `/${name}/dev`) {
                    res.statusCode = 302
                    res.setHeader("Location", `/${name}/dev/` + (query ? "?" + query : ""))
                    return res.end()
                }
                if (url !== `/${name}/dev/` && url !== `/${name}/dev/index.html`) return next()
                const html = existsSync(custom) ? readFileSync(custom, "utf8") : fallback
                res.setHeader("Content-Type", "text/html")
                res.end(await s.transformIndexHtml(url, html))
            })
        },
    }],
})
await server.listen()
server.printUrls()
const local = (server.resolvedUrls && server.resolvedUrls.local[0]) || "http://localhost:5173/"
console.log(`\n  Open ${new URL(`/${name}/dev/`, local)} to try ${name}.\n`)
