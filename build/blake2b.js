const BLAKE2B_MASK64 = (1n << 64n) - 1n;

const BLAKE2B_IV = [
  0x6a09e667f3bcc908n, 0xbb67ae8584caa73bn, 0x3c6ef372fe94f82bn, 0xa54ff53a5f1d36f1n,
  0x510e527fade682d1n, 0x9b05688c2b3e6c1fn, 0x1f83d9abfb41bd6bn, 0x5be0cd19137e2179n,
];

const BLAKE2B_SIGMA = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
  [14, 10, 4, 8, 9, 15, 13, 6, 1, 12, 0, 2, 11, 7, 5, 3],
  [11, 8, 12, 0, 5, 2, 15, 13, 10, 14, 3, 6, 7, 1, 9, 4],
  [7, 9, 3, 1, 13, 12, 11, 14, 2, 6, 5, 10, 4, 0, 15, 8],
  [9, 0, 5, 7, 2, 4, 10, 15, 14, 1, 11, 12, 6, 8, 3, 13],
  [2, 12, 6, 10, 0, 11, 8, 3, 4, 13, 7, 5, 15, 14, 1, 9],
  [12, 5, 1, 15, 14, 13, 4, 10, 0, 7, 6, 3, 9, 2, 8, 11],
  [13, 11, 7, 14, 12, 1, 3, 9, 5, 0, 15, 4, 8, 6, 2, 10],
  [6, 15, 14, 9, 11, 3, 0, 8, 12, 2, 13, 7, 1, 4, 10, 5],
  [10, 2, 8, 4, 7, 6, 1, 5, 15, 11, 9, 14, 3, 12, 13, 0],
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
  [14, 10, 4, 8, 9, 15, 13, 6, 1, 12, 0, 2, 11, 7, 5, 3],
];

function rotr64(x, n) {
  return ((x >> BigInt(n)) | (x << BigInt(64 - n))) & BLAKE2B_MASK64;
}

function readWordsLE(block) {
  const words = new Array(16);
  for (let i = 0; i < 16; i += 1) {
    let w = 0n;
    for (let j = 7; j >= 0; j -= 1) {
      w = (w << 8n) | BigInt(block[i * 8 + j]);
    }
    words[i] = w;
  }
  return words;
}

function compress(h, block, t, isLast) {
  const m = readWordsLE(block);
  const v = new Array(16);
  for (let i = 0; i < 8; i += 1) v[i] = h[i];
  for (let i = 0; i < 8; i += 1) v[8 + i] = BLAKE2B_IV[i];

  v[12] ^= t & BLAKE2B_MASK64;
  v[13] ^= (t >> 64n) & BLAKE2B_MASK64; // always 0 for our short inputs
  if (isLast) v[14] = ~v[14] & BLAKE2B_MASK64;

  function g(a, b, c, d, x, y) {
    v[a] = (v[a] + v[b] + x) & BLAKE2B_MASK64;
    v[d] = rotr64(v[d] ^ v[a], 32);
    v[c] = (v[c] + v[d]) & BLAKE2B_MASK64;
    v[b] = rotr64(v[b] ^ v[c], 24);
    v[a] = (v[a] + v[b] + y) & BLAKE2B_MASK64;
    v[d] = rotr64(v[d] ^ v[a], 16);
    v[c] = (v[c] + v[d]) & BLAKE2B_MASK64;
    v[b] = rotr64(v[b] ^ v[c], 63);
  }

  for (let round = 0; round < 12; round += 1) {
    const s = BLAKE2B_SIGMA[round];
    g(0, 4, 8, 12, m[s[0]], m[s[1]]);
    g(1, 5, 9, 13, m[s[2]], m[s[3]]);
    g(2, 6, 10, 14, m[s[4]], m[s[5]]);
    g(3, 7, 11, 15, m[s[6]], m[s[7]]);
    g(0, 5, 10, 15, m[s[8]], m[s[9]]);
    g(1, 6, 11, 12, m[s[10]], m[s[11]]);
    g(2, 7, 8, 13, m[s[12]], m[s[13]]);
    g(3, 4, 9, 14, m[s[14]], m[s[15]]);
  }

  for (let i = 0; i < 8; i += 1) {
    h[i] = (h[i] ^ v[i] ^ v[8 + i]) & BLAKE2B_MASK64;
  }
}

/**
 * BLAKE2b (RFC 7693), unkeyed. A port of the copy already living in
 * tools/system-files/dev/assessment.js (which matches Python's hashlib.blake2b(data,
 * digest_size=outlenBytes)) — kept as its own module so both the browser-side
 * decryptor and this extension's encryptor derive identical key material from
 * an assessment id.
 * @param {Uint8Array} data
 * @param {number} [outlenBytes]
 */
function blake2b(data, outlenBytes = 32) {
  const h = BLAKE2B_IV.slice();
  h[0] = (h[0] ^ 0x01010000n ^ BigInt(outlenBytes)) & BLAKE2B_MASK64;

  const blockSize = 128;
  let offset = 0;
  let remaining = data.length;

  if (remaining === 0) {
    compress(h, new Uint8Array(blockSize), 0n, true);
  } else {
    while (remaining > blockSize) {
      const block = data.subarray(offset, offset + blockSize);
      offset += blockSize;
      remaining -= blockSize;
      compress(h, block, BigInt(offset), false);
    }
    const lastBlock = new Uint8Array(blockSize);
    lastBlock.set(data.subarray(offset, offset + remaining));
    offset += remaining;
    compress(h, lastBlock, BigInt(offset), true);
  }

  const out = new Uint8Array(outlenBytes);
  let pos = 0;
  for (let i = 0; i < Math.ceil(outlenBytes / 8) && pos < outlenBytes; i += 1) {
    let w = h[i];
    for (let j = 0; j < 8 && pos < outlenBytes; j += 1) {
      out[pos] = Number(w & 0xffn);
      pos += 1;
      w >>= 8n;
    }
  }
  return out;
}

export { blake2b };
