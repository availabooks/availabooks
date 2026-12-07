// Downloads the official pandoc WebAssembly build into vendor/pandoc/pandoc.wasm.
// It is too big for git (about 60 MB), so it isn't committed: run this once
// after cloning, and the Pages workflow runs it before deploying.
//   npm run fetch-pandoc
//
// PANDOC_VERSION is the build library's pinned pandoc. Change it on purpose,
// together with the build version in build/version.js.

import { mkdirSync, writeFileSync, existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { inflateRawSync } from "node:zlib";
import { PANDOC_VERSION } from "../build/version.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = join(root, "vendor", "pandoc");
const outFile = join(outDir, "pandoc.wasm");
const stampFile = join(outDir, "VERSION");

if (existsSync(outFile) && existsSync(stampFile) && readFileSync(stampFile, "utf8").trim() === PANDOC_VERSION) {
  console.log(`pandoc ${PANDOC_VERSION} wasm is already in vendor/pandoc.`);
  process.exit(0);
}

const url = `https://github.com/jgm/pandoc/releases/download/${PANDOC_VERSION}/pandoc-${PANDOC_VERSION}-wasm.zip`;
console.log(`Downloading ${url}…`);
const response = await fetch(url);
if (!response.ok) throw new Error(`Download failed: HTTP ${response.status}`);
const zip = Buffer.from(await response.arrayBuffer());

// Find pandoc.wasm in the zip's central directory and inflate it.
const eocd = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
const entries = zip.readUInt16LE(eocd + 10);
let offset = zip.readUInt32LE(eocd + 16);
let wasm = null;
for (let i = 0; i < entries; i++) {
  const method = zip.readUInt16LE(offset + 10);
  const compressedSize = zip.readUInt32LE(offset + 20);
  const nameLength = zip.readUInt16LE(offset + 28);
  const extraLength = zip.readUInt16LE(offset + 30);
  const commentLength = zip.readUInt16LE(offset + 32);
  const localOffset = zip.readUInt32LE(offset + 42);
  const name = zip.toString("utf8", offset + 46, offset + 46 + nameLength);
  if (name.endsWith("pandoc.wasm")) {
    const dataStart = localOffset + 30 + zip.readUInt16LE(localOffset + 26) + zip.readUInt16LE(localOffset + 28);
    const data = zip.subarray(dataStart, dataStart + compressedSize);
    wasm = method === 0 ? data : inflateRawSync(data);
    break;
  }
  offset += 46 + nameLength + extraLength + commentLength;
}
if (!wasm) throw new Error("pandoc.wasm wasn't in the release zip.");

mkdirSync(outDir, { recursive: true });
writeFileSync(outFile, wasm);
writeFileSync(stampFile, `${PANDOC_VERSION}\n`);
console.log(`Wrote vendor/pandoc/pandoc.wasm (${(wasm.length / 1024 / 1024).toFixed(1)} MB, pandoc ${PANDOC_VERSION}).`);
