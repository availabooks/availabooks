// Authorization codes for publishing a book to availabooks.org.
//
// AvailaBooks gives an author a code for one book; the author types it in Author Tools when they
// publish to availabooks.org, and this Worker checks it (src/index.js). A code names no one and needs no
// storage: it is the day it stops working and an HMAC-SHA256 of the book's repository and that day,
// keyed with the Worker's secret PUBLISH_CODE_SECRET. Only someone with the secret can make one
// (scripts/issue-code.mjs), and one book's code doesn't work for another. Changing the secret ends
// every code at once.
//
// Format: 16 characters of Crockford base32 in groups of four, e.g. 7K2M-QX9D-0RT4-HV8N. 10 bytes: the
// last valid day (days since 2026-01-01, 2 bytes) and the first 8 bytes of the HMAC. Typing is
// forgiving: case, spaces and dashes don't matter, and O, I and L read as 0, 1 and 1.

const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const EPOCH = Date.UTC(2026, 0, 1);
const DAY = 86_400_000;
const MAC_BYTES = 8;
const encoder = new TextEncoder();

/** Day number (since 2026-01-01, UTC) of a time. */
export const dayOf = (ms) => Math.floor((ms - EPOCH) / DAY);

/** The last moment (UTC) a code for this day works. */
export const endOfDay = (day) => new Date(EPOCH + (day + 1) * DAY - 1);

function base32(bytes) {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

function unbase32(text) {
  const bytes = [];
  let bits = 0;
  let value = 0;
  for (const char of text) {
    const n = ALPHABET.indexOf(char);
    if (n < 0) return null;
    value = ((value << 5) | n) & 0xffff;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return new Uint8Array(bytes);
}

/** A code as typed, in canonical characters (no separators), or "" when it can't be one. */
export function normalizeCode(typed) {
  const text = String(typed || "")
    .toUpperCase()
    .replace(/[\s-]+/g, "")
    .replace(/O/g, "0")
    .replace(/[IL]/g, "1");
  return /^[0-9A-HJKMNP-TV-Z]{16}$/.test(text) ? text : "";
}

async function mac(secret, repository, day) {
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const message = `availabooks-publish-code/1\n${repository.toLowerCase()}\n${day}`;
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(message))).slice(0, MAC_BYTES);
}

/**
 * Makes a code for a book.
 * @param {string} secret - PUBLISH_CODE_SECRET
 * @param {string} repository - "owner/name"
 * @param {number} lastDay - the last day it works (dayOf)
 */
export async function issueCode(secret, repository, lastDay) {
  if (!secret) throw new Error("No secret to make the code with.");
  if (!Number.isInteger(lastDay) || lastDay < 0 || lastDay > 0xffff) throw new Error("The code's last day is out of range.");
  const bytes = new Uint8Array(2 + MAC_BYTES);
  bytes[0] = lastDay >> 8;
  bytes[1] = lastDay & 255;
  bytes.set(await mac(secret, repository, lastDay), 2);
  return base32(bytes).match(/.{4}/g).join("-");
}

/**
 * Checks a code for a book.
 * @returns {Promise<{ ok: true, expires: string } | { ok: false, reason: "missing" | "wrong" | "expired" }>}
 */
export async function checkCode(secret, repository, typed, now = Date.now()) {
  if (!String(typed || "").trim()) return { ok: false, reason: "missing" };
  const text = normalizeCode(typed);
  const bytes = text && unbase32(text);
  if (!bytes || bytes.length !== 2 + MAC_BYTES) return { ok: false, reason: "wrong" };
  const lastDay = (bytes[0] << 8) | bytes[1];
  const expected = await mac(secret, repository, lastDay);
  let diff = 0;
  for (let i = 0; i < MAC_BYTES; i++) diff |= expected[i] ^ bytes[2 + i];
  if (diff !== 0) return { ok: false, reason: "wrong" };
  if (dayOf(now) > lastDay) return { ok: false, reason: "expired" };
  return { ok: true, expires: endOfDay(lastDay).toISOString() };
}
