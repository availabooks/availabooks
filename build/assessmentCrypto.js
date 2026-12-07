// Web Crypto, in browsers and in Node (globalThis.crypto).
import { blake2b } from "./blake2b.js";

const webcrypto = globalThis.crypto;
const { subtle } = webcrypto;
const utf8 = (text) => new TextEncoder().encode(text);

/**
 * Big-endian 8-byte bit-length of byteLength — the "AL" value RFC 7518
 * §5.2.2.1 appends to the HMAC input for A256CBC-HS512.
 * @param {number} byteLength
 */
function bigEndianBitLength(byteLength) {
  const bits = BigInt(byteLength) * 8n;
  const out = new Uint8Array(8);
  let v = bits;
  for (let i = 7; i >= 0; i -= 1) {
    out[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  return out;
}

/**
 * Concatenates byte arrays.
 * @param {Uint8Array[]} arrays
 */
function concatBytes(...arrays) {
  const total = arrays.reduce((n, a) => n + a.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const a of arrays) {
    out.set(a, offset);
    offset += a.length;
  }
  return out;
}

/**
 * @param {Uint8Array} bytes
 */
function base64UrlEncode(bytes) {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/**
 * @param {string} b64url
 */
function base64UrlToBytes(b64url) {
  const base64 = b64url.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(base64 + "=".repeat((4 - (base64.length % 4)) % 4));
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}

/**
 * Derives the AES-KW key-encryption-key for an assessment/module id: a
 * BLAKE2b-256 digest of the id. Matches tools/system-files/dev/assessment.js's getKek()
 * (the browser-side decryptor) and tools/crypt.py's generate_module_jwk(),
 * so anything encrypted here decrypts correctly on the live assessment page.
 * @param {string} moduleId
 * @param {KeyUsage[]} usages
 */
async function getKek(moduleId, usages) {
  const kekBytes = blake2b(utf8(String(moduleId)), 32);
  return subtle.importKey("raw", kekBytes, { name: "AES-KW" }, false, usages);
}

/**
 * Encrypts data as a compact JWE (A256KW key wrap + A256CBC-HS512) — the
 * inverse of tools/system-files/dev/assessment.js's decryptJwe(). The key-encryption key
 * is derived from moduleId alone, so the client only needs to know which
 * assessment it's viewing to decrypt it; no key material travels with the post.
 * @param {object} data - Plain assessment JSON to encrypt.
 * @param {string} moduleId - The assessment's own id (its file base name).
 */
async function encryptJwe(data, moduleId) {
  const protectedHeader = { alg: "A256KW", enc: "A256CBC-HS512" };
  const protectedB64 = base64UrlEncode(utf8(JSON.stringify(protectedHeader)));

  // A256CBC-HS512's content encryption key is 64 bytes: a 32-byte HMAC key
  // followed by a 32-byte AES key (RFC 7518 §5.2.3).
  const cekBytes = webcrypto.getRandomValues(new Uint8Array(64));
  const macKeyBytes = cekBytes.slice(0, 32);
  const encKeyBytes = cekBytes.slice(32, 64);
  const iv = webcrypto.getRandomValues(new Uint8Array(16));

  const encKey = await subtle.importKey("raw", encKeyBytes, { name: "AES-CBC" }, false, ["encrypt"]);
  const plaintext = utf8(JSON.stringify(data));
  const ciphertext = new Uint8Array(await subtle.encrypt({ name: "AES-CBC", iv }, encKey, plaintext));

  const macKey = await subtle.importKey("raw", macKeyBytes, { name: "HMAC", hash: "SHA-512" }, false, ["sign"]);
  const aad = utf8(protectedB64);
  const al = bigEndianBitLength(aad.length);
  const macInput = concatBytes(aad, iv, ciphertext, al);
  const mac = new Uint8Array(await subtle.sign("HMAC", macKey, macInput));
  const tag = mac.slice(0, 32);

  const kek = await getKek(moduleId, ["wrapKey"]);
  const cekKey = await subtle.importKey(
    "raw",
    cekBytes,
    { name: "HMAC", hash: "SHA-512", length: 512 },
    true,
    ["sign"],
  );
  const wrappedKey = new Uint8Array(await subtle.wrapKey("raw", cekKey, kek, { name: "AES-KW" }));

  return [
    protectedB64,
    base64UrlEncode(wrappedKey),
    base64UrlEncode(iv),
    base64UrlEncode(ciphertext),
    base64UrlEncode(tag),
  ].join(".");
}

/**
 * Decrypts a compact JWE produced by encryptJwe() — the inverse operation,
 * and a Node port of tools/system-files/dev/assessment.js's own decryptJwe() (the browser-
 * side decryptor real assessment viewers use). Used here only to compare a
 * currently-published assignment's content against what's about to be
 * published, so it never needs the task-key re-encryption step that function
 * does to avoid holding plaintext answers in a page's memory.
 * @param {string} compact - protected.wrappedKey.iv.ciphertext.tag
 * @param {string} moduleId - The assessment's id (its file base name).
 */
async function decryptJwe(compact, moduleId) {
  const [protectedB64, encryptedKeyB64, ivB64, ciphertextB64, tagB64] = compact.split(".");

  const encryptedKey = base64UrlToBytes(encryptedKeyB64);
  const iv = base64UrlToBytes(ivB64);
  const ciphertext = base64UrlToBytes(ciphertextB64);
  const tag = base64UrlToBytes(tagB64);

  const kek = await getKek(moduleId, ["unwrapKey"]);

  const cekKey = await subtle.unwrapKey(
    "raw",
    encryptedKey,
    kek,
    { name: "AES-KW" },
    { name: "HMAC", hash: "SHA-512", length: 512 },
    true,
    ["sign"],
  );
  const rawCek = new Uint8Array(await subtle.exportKey("raw", cekKey));
  const macKeyBytes = rawCek.slice(0, 32);
  const encKeyBytes = rawCek.slice(32, 64);

  const macKey = await subtle.importKey("raw", macKeyBytes, { name: "HMAC", hash: "SHA-512" }, false, ["sign"]);
  const aad = utf8(protectedB64);
  const al = bigEndianBitLength(aad.length);
  const macInput = concatBytes(aad, iv, ciphertext, al);
  const computedMac = new Uint8Array(await subtle.sign("HMAC", macKey, macInput));
  const computedTag = computedMac.slice(0, 32);

  if (computedTag.length !== tag.length || !computedTag.every((b, i) => b === tag[i])) {
    throw new Error("Authentication tag mismatch — assessment content may be corrupt or the key is wrong");
  }

  const encKey = await subtle.importKey("raw", encKeyBytes, { name: "AES-CBC" }, false, ["decrypt"]);
  const plaintext = await subtle.decrypt({ name: "AES-CBC", iv }, encKey, ciphertext);
  return JSON.parse(new TextDecoder().decode(plaintext));
}

/**
 * Builds the full encrypted post content for an assessment file, so the
 * graded data (answer keys, etc.) is never visible to a casual viewer of the
 * published post. Mirrors publish-assessment.py's encryptAssessment().
 * @param {string} assessmentId - The assessment's id (its file base name).
 * @param {object} data - Parsed assessment JSON.
 */
async function encryptAssessmentDoc(assessmentId, data) {
  const compactJwe = await encryptJwe(data, assessmentId);
  return JSON.stringify({
    crypt: 3,
    published: new Date().toISOString(),
    data: compactJwe,
  });
}

export {
  encryptJwe,
  decryptJwe,
  encryptAssessmentDoc,
};
