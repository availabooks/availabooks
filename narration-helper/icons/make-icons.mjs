// Draws the Narration Helper's icon, a white microphone on a red rounded square, as
// icon-16/32/48/128.png in this folder. No dependencies: each shape is a
// distance function, sampled 4×4 per pixel for smooth edges.
//
//   node narration-helper/icons/make-icons.mjs
//
// (The retired side panel extension drew the same microphone in another colour.)

import { writeFileSync } from "node:fs";
import { deflateSync } from "node:zlib";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const RED = [211, 47, 47];
const WHITE = [255, 255, 255];

// Shapes on a 128×128 grid.
const inRoundedRect = (x, y, x0, y0, x1, y1, r) => {
  if (x < x0 || x > x1 || y < y0 || y > y1) return false;
  const cx = Math.min(Math.max(x, x0 + r), x1 - r);
  const cy = Math.min(Math.max(y, y0 + r), y1 - r);
  return Math.hypot(x - cx, y - cy) <= r;
};
const inCapsule = (x, y, cx, y0, y1, r) => Math.hypot(x - cx, y - Math.min(Math.max(y, y0), y1)) <= r;

function microphone(x, y) {
  if (inCapsule(x, y, 64, 36, 56, 16)) return true; // the head
  const d = Math.hypot(x - 64, y - 56);
  if (y >= 54 && Math.abs(d - 27) <= 4.5) return true; // the holder
  if (x >= 59.5 && x <= 68.5 && y >= 84 && y <= 100) return true; // the stem
  return inRoundedRect(x, y, 42, 97, 86, 106, 4.5); // the base
}

function pixel(x, y) {
  if (!inRoundedRect(x, y, 2, 2, 126, 126, 26)) return null;
  return microphone(x, y) ? WHITE : RED;
}

function render(size) {
  const samples = 4;
  const rows = [];
  for (let py = 0; py < size; py++) {
    const row = Buffer.alloc(1 + size * 4); // filter byte 0, then RGBA
    for (let px = 0; px < size; px++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let sy = 0; sy < samples; sy++) {
        for (let sx = 0; sx < samples; sx++) {
          const color = pixel(((px + (sx + 0.5) / samples) * 128) / size, ((py + (sy + 0.5) / samples) * 128) / size);
          if (!color) continue;
          r += color[0]; g += color[1]; b += color[2]; a += 1;
        }
      }
      const o = 1 + px * 4;
      if (a) {
        row[o] = Math.round(r / a); row[o + 1] = Math.round(g / a); row[o + 2] = Math.round(b / a);
        row[o + 3] = Math.round((a / (samples * samples)) * 255);
      }
    }
    rows.push(row);
  }
  return png(size, Buffer.concat(rows));
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, "ascii");
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}
function png(size, raw) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8; // bit depth
  header[9] = 6; // RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

for (const size of [16, 32, 48, 128]) {
  writeFileSync(join(here, `icon-${size}.png`), render(size));
}
console.log("Wrote icon-16, -32, -48 and -128.png.");
