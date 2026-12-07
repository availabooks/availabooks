# System modules

Source for system files that need a build. Each directory here is one script the reader
loads. Vite bundles it, dependencies included, into
[`../system/<name>.js`](../system/).

`node_modules` lives once, in this directory. It is not installed inside each module, and
it is not copied into `runtime/system`. Books load the single generated file.

```sh
cd runtime/modules
npm install        # once
npm run build      # every module → runtime/system/<name>.js (+ .map)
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
written to `runtime/system`; still run `npm run build` before committing.

Add a module by creating `runtime/modules/<name>/src/index.js`. The build picks up any
direct child with that entry and writes `runtime/system/<name>.js`. Dependencies go in
this directory's `package.json` (pinned).

The generated file is committed. Book builds copy `runtime/system/` without running a
build. Each module's `test/build.test.mjs` rebuilds in memory and fails if the committed
file differs, so CI catches a source change pushed without `npm run build`.
