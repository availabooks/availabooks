// Runs the official pandoc WebAssembly build (pandoc.wasm, from pandoc's own
// GitHub release; see scripts/fetch-pandoc.mjs) in a browser, a Web Worker or
// Node. Adapted from the pandoc-wasm package's src/core.js
// (https://github.com/pandoc/pandoc-wasm, GPL-2.0-or-later), keeping only
// `convert`: pandoc reads its options as a JSON defaults file, stdin, and any
// other files from an in-memory file system.

import { ConsoleStdout, File, OpenFile, PreopenDirectory, WASI } from "@bjorn3/browser_wasi_shim";

/**
 * @param {ArrayBuffer | Uint8Array | WebAssembly.Module} wasm - pandoc.wasm's bytes, or a compiled module.
 * @returns {Promise<{ convert: (options: object, stdin: string | null, files?: Record<string, string | Uint8Array>) =>
 *   { stdout: string, stderr: string, warnings: object[] } }>}
 */
export async function createPandoc(wasm) {
  const args = ["pandoc.wasm", "+RTS", "-H64m", "-RTS"];
  const fileSystem = new Map();
  const fds = [
    new OpenFile(new File(new Uint8Array(), { readonly: true })),
    ConsoleStdout.lineBuffered(() => {}),
    ConsoleStdout.lineBuffered(() => {}),
    new PreopenDirectory("/", fileSystem),
  ];
  const wasi = new WASI(args, [], fds, { debug: false });
  const imports = { wasi_snapshot_preview1: wasi.wasiImport };
  const instance =
    wasm instanceof WebAssembly.Module
      ? await WebAssembly.instantiate(wasm, imports)
      : (await WebAssembly.instantiate(wasm, imports)).instance;

  wasi.initialize(instance);
  instance.exports.__wasm_call_ctors();

  const encoder = new TextEncoder();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const view = () => new DataView(instance.exports.memory.buffer);

  // hs_init with the RTS options above.
  const argcPtr = instance.exports.malloc(4);
  view().setUint32(argcPtr, args.length, true);
  const argv = instance.exports.malloc(4 * (args.length + 1));
  for (let i = 0; i < args.length; i++) {
    const bytes = encoder.encode(args[i]);
    const ptr = instance.exports.malloc(bytes.length + 1);
    new Uint8Array(instance.exports.memory.buffer, ptr, bytes.length).set(bytes);
    view().setUint8(ptr + bytes.length, 0);
    view().setUint32(argv + 4 * i, ptr, true);
  }
  view().setUint32(argv + 4 * args.length, 0, true);
  const argvPtr = instance.exports.malloc(4);
  view().setUint32(argvPtr, argv, true);
  instance.exports.hs_init_with_rtsopts(argcPtr, argvPtr);

  function convert(options, stdin, files = {}) {
    const optionBytes = encoder.encode(JSON.stringify(options));
    const optionPtr = instance.exports.malloc(optionBytes.length);
    new Uint8Array(instance.exports.memory.buffer, optionPtr, optionBytes.length).set(optionBytes);

    fileSystem.clear();
    const stdinFile = new File(stdin ? encoder.encode(stdin) : new Uint8Array(), { readonly: true });
    const stdoutFile = new File(new Uint8Array(), { readonly: false });
    const stderrFile = new File(new Uint8Array(), { readonly: false });
    const warningsFile = new File(new Uint8Array(), { readonly: false });
    fileSystem.set("stdin", stdinFile);
    fileSystem.set("stdout", stdoutFile);
    fileSystem.set("stderr", stderrFile);
    fileSystem.set("warnings", warningsFile);
    for (const [name, data] of Object.entries(files)) {
      fileSystem.set(name, new File(typeof data === "string" ? encoder.encode(data) : data, { readonly: true }));
    }

    instance.exports.convert(optionPtr, optionBytes.length);
    instance.exports.free?.(optionPtr);

    let warnings = [];
    const rawWarnings = decoder.decode(warningsFile.data);
    if (rawWarnings) {
      try {
        warnings = JSON.parse(rawWarnings);
      } catch {
        // not JSON
      }
    }
    return { stdout: decoder.decode(stdoutFile.data), stderr: decoder.decode(stderrFile.data), warnings };
  }

  return { convert };
}
