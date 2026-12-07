# System modules

Source for system files that need a build. Each directory here is one script the reader
loads. Vite bundles it, dependencies included, into
[`../system-files/dev/<name>.js`](../system-files/dev/).

`node_modules` lives once, in this directory. It is not installed inside each module, and
it is not copied into `system-files`. Books load the single generated file.

```sh
cd tools/modules
npm install        # once
npm run build      # every module → system-files/dev/<name>.js (+ .map)
npm test
```

`npm run build simmy` builds one module.

## Trying a module locally

```sh
npm run dev muse-simulator
```

Starts a Vite dev server on the module's real `src/` (no build, no book) and opens
`<name>/dev/`. Edits hot-reload. It serves `<name>/dev/index.html` if the module has one
(the muse-simulator one has a setup picker and a dark toggle), otherwise a bare page that
just loads the module. Put the markup a chapter would contain in that file. Nothing is
written to `system-files`; still run `npm run build` before committing.

Add a module by creating `tools/modules/<name>/src/index.js`. The build picks up any
direct child with that entry and writes `system-files/dev/<name>.js`. Dependencies go in
this directory's `package.json` (pinned).

The generated file is committed. Book builds and the `dev` → `stable` promotion copy
`system-files/` without running a build. Each module's `test/build.test.mjs` rebuilds in
memory and fails if the committed file differs.

Pushing `modules/` (or a hand edit under `system-files/dev/`) runs
[Build modules](../.github/workflows/build-modules.yml). That workflow rebuilds every
module, runs the tests, and commits `system-files/dev/` back to the same branch, including
`main`, when the committed files were stale. On `main` it then asks
[availabooks.org](https://github.com/availabooks/site) to redeploy. The site copies
`system-files/dev/` and `system-files/stable/` as committed on `main`, so promoting to
`stable/` publishes once the promotion is committed and pushed. To redeploy without a
change, run [Deploy system files](../.github/workflows/deploy.yml) by hand. Both need the
`SITE_DISPATCH_TOKEN` secret on `availabooks/book-tools`.
