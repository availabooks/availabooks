// usemycloud.js — UseMyCloud client SDK.
// Zero-dependency ES module that lets any static website save data, files and
// AI requests into its visitor's own Personal Cloud Hub.
//
//   import { UseMyCloud } from 'https://usemycloud.org/sdk/v0/usemycloud.js';
//   const cloud = new UseMyCloud({ scopes: ['data'] });
//   button.onclick = () => cloud.connect(nameInput.value);   // must run in a click
//   await cloud.db.collection('notes').put('a', { text: 'hi' });
//
// The hub only ever sees this site's origin; it keeps every site's data apart.
// With { encrypt: true }, values and files are locked in the browser before they
// are sent, with a key only the visitor's own devices can unlock.

export const SDK_VERSION = '0.12.0';

const SESSION_KEY = 'usemycloud:session';
const HUB_KEY = 'usemycloud:hub';
// A connectLink() waiting for its return page: { state, hub, access, at }.
const PENDING_KEY = 'usemycloud:pending-connect';
const PENDING_MS = 30 * 60 * 1000;
const SCOPES = ['data', 'files', 'ai', 'channel', 'websites'];
const NAME_RE = /^[A-Za-z0-9._~-]{1,128}$/;
const SUBDOMAIN_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;
// Aliases: the hub picks a current model, so sites keep working as Cloudflare retires models.
const TEXT_MODEL = 'chat';
const EMBED_MODEL = 'embed';

export class CloudError extends Error {
  /**
   * @param {string} code    stable machine code, e.g. "denied", "site_quota_exceeded"
   * @param {string} [message] human-readable explanation
   * @param {number} [status]  HTTP status from the hub, 0 when not from the hub
   */
  constructor(code, message, status = 0) {
    super(message || code);
    this.name = 'CloudError';
    this.code = code;
    this.status = status;
  }
}

/**
 * Turns what a person types into a hub origin:
 *   "alice"                                   -> https://cloud-hub.alice.workers.dev
 *   "cloud-hub.alice.workers.dev"             -> https://cloud-hub.alice.workers.dev
 *   "https://usemycloud-hub.alice.workers.dev/whatever" -> https://usemycloud-hub.alice.workers.dev (older hubs)
 *   "localhost:8787"                          -> http://localhost:8787 (local development)
 */
export function normalizeHubUrl(input) {
  let s = String(input ?? '').trim();
  if (!s) throw new CloudError('invalid_hub', 'Enter your cloud name or hub address.');
  if (SUBDOMAIN_RE.test(s) && s.toLowerCase() !== 'localhost') {
    return `https://cloud-hub.${s.toLowerCase()}.workers.dev`;
  }
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) {
    s = (/^(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/i.test(s) ? 'http://' : 'https://') + s;
  }
  let url;
  try {
    url = new URL(s);
  } catch {
    throw new CloudError('invalid_hub', 'That does not look like a cloud address.');
  }
  const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  if (!(url.protocol === 'https:' || (url.protocol === 'http:' && local))) {
    throw new CloudError('invalid_hub', 'Cloud addresses must start with https://');
  }
  return url.origin;
}

function parseScopes(scopes) {
  const list = [...new Set(scopes || ['data'])];
  for (const s of list) {
    if (!SCOPES.includes(s)) throw new CloudError('invalid_scope', `Unknown scope "${s}". Use ${SCOPES.join(', ')}.`);
  }
  return list.length ? list : ['data'];
}

function memoryStorage() {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
  };
}

function defaultStorage() {
  try {
    const ls = globalThis.localStorage;
    ls.getItem(SESSION_KEY);
    return ls;
  } catch {
    return memoryStorage(); // private mode or storage blocked: stay connected for this page only
  }
}

/** For connections made on a shared computer: forgotten when the tab closes. */
function defaultSharedStorage() {
  try {
    const ss = globalThis.sessionStorage;
    ss.getItem(SESSION_KEY);
    return ss;
  } catch {
    return memoryStorage();
  }
}

function randomState() {
  const bytes = crypto.getRandomValues(new Uint8Array(18));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function checkName(value, what) {
  if (typeof value !== 'string' || !NAME_RE.test(value)) {
    throw new CloudError(`invalid_${what}`, `A ${what} must be 1-128 characters of A-Z a-z 0-9 . _ ~ -`);
  }
  return value;
}

// ---------- encryption (User-Held Store envelope, draft v1) ----------
// Values are stored as { enc: "usemycloud/v1", iv, ct }: AES-256-GCM with a
// 12-byte random IV, the JSON text as plaintext, and the collection and key as
// additional data, so a host cannot swap one item's ciphertext for another's.
// Files are "UMCE1" + IV + AES-GCM(2-byte type length, content type, bytes).

const ENC_TAG = 'usemycloud/v1';
const FILE_MAGIC = [0x55, 0x4d, 0x43, 0x45, 0x31]; // "UMCE1"
const textEnc = new TextEncoder();
const textDec = new TextDecoder();
const aad = (...parts) => textEnc.encode([ENC_TAG, ...parts].join('|'));
const SHARE_AAD = aad('share');
const SHARE_FILE_AAD = aad('share-file');

export function toB64(bytes) {
  bytes = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = '';
  for (let i = 0; i < bytes.length; i += 24576) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 24576));
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromB64(str) {
  const s = String(str);
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

const importAesKey = (raw) => crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);

/** True for a value written by an encrypting site. */
export const isEncrypted = (v) =>
  !!v && typeof v === 'object' && v.enc === ENC_TAG && typeof v.iv === 'string' && typeof v.ct === 'string';

async function sealValue(key, value, additional) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plain = textEnc.encode(JSON.stringify(value ?? null));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: additional }, key, plain);
  return { enc: ENC_TAG, iv: toB64(iv), ct: toB64(ct) };
}

async function openValue(key, sealed, additional) {
  try {
    const pt = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: fromB64(sealed.iv), additionalData: additional },
      key,
      fromB64(sealed.ct),
    );
    return JSON.parse(textDec.decode(pt));
  } catch {
    throw new CloudError('decrypt_failed', 'This item could not be unlocked. It may have been saved with a different key.');
  }
}

async function sealFile(key, bytes, contentType, additional) {
  const type = textEnc.encode(String(contentType || 'application/octet-stream').slice(0, 200));
  const plain = new Uint8Array(2 + type.length + bytes.length);
  plain[0] = type.length >> 8;
  plain[1] = type.length & 255;
  plain.set(type, 2);
  plain.set(bytes, 2 + type.length);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: additional }, key, plain));
  const out = new Uint8Array(FILE_MAGIC.length + 12 + ct.length);
  out.set(FILE_MAGIC, 0);
  out.set(iv, FILE_MAGIC.length);
  out.set(ct, FILE_MAGIC.length + 12);
  return out;
}

const isEncryptedFile = (bytes) => bytes.length > FILE_MAGIC.length + 12 && FILE_MAGIC.every((b, i) => bytes[i] === b);

async function openFile(key, bytes, additional) {
  let plain;
  try {
    const iv = bytes.subarray(FILE_MAGIC.length, FILE_MAGIC.length + 12);
    const ct = bytes.subarray(FILE_MAGIC.length + 12);
    plain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: additional }, key, ct));
  } catch {
    throw new CloudError('decrypt_failed', 'This file could not be unlocked. It may have been saved with a different key.');
  }
  const len = (plain[0] << 8) | plain[1];
  return new Blob([plain.subarray(2 + len)], { type: textDec.decode(plain.subarray(2, 2 + len)) });
}

async function toBytes(data) {
  if (data instanceof Blob) return new Uint8Array(await data.arrayBuffer());
  if (typeof data === 'string') return textEnc.encode(data);
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  return new Uint8Array(data);
}

// ---------- protected pages (usemycloud-access v1) ----------
// A static site encrypts a file (say premium.js) with a random content key, and gives
// that key to chosen clouds: for each, a "grant" locked to the cloud's public access key
// (published at <hub>/.well-known/usemycloud-access-key) and to the site's origin.
// The visitor's hub opens their grant in the /connect pop-up and hands the page the key.
//
//   access.json: { format: "usemycloud-access", version: 1, origin, grants: [ grant… ] }
//   grant:       { hub, kid, epk, iv, wrapped, label? }   (ECDH P-256 + HKDF-SHA256 + AES-256-GCM)
//   file:        "UMCA1" + 12-byte IV + AES-256-GCM(content key, bytes, aad "usemycloud/access-file/v1")

const ACCESS_INFO = 'usemycloud/access/v1\n';
const ACCESS_FILE_MAGIC = [0x55, 0x4d, 0x43, 0x41, 0x31]; // "UMCA1"
const ACCESS_FILE_AAD = textEnc.encode('usemycloud/access-file/v1');
const P256 = { name: 'ECDH', namedCurve: 'P-256' };

async function hkdfBytes(ikm, salt, info) {
  const k = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, k, 256));
}

/** A new random content key (32 bytes) for a protected file. Keep it secret. */
export function newContentKey() {
  return crypto.getRandomValues(new Uint8Array(32));
}

/** Encrypts a file's bytes (or text) with a content key, in the UMCA1 format. */
export async function encryptAccessFile(contentKey, data) {
  const bytes = typeof data === 'string' ? textEnc.encode(data) : await toBytes(data);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const k = await crypto.subtle.importKey('raw', contentKey, 'AES-GCM', false, ['encrypt']);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: ACCESS_FILE_AAD }, k, bytes));
  const out = new Uint8Array(ACCESS_FILE_MAGIC.length + 12 + ct.length);
  out.set(ACCESS_FILE_MAGIC, 0);
  out.set(iv, ACCESS_FILE_MAGIC.length);
  out.set(ct, ACCESS_FILE_MAGIC.length + 12);
  return out;
}

/** Decrypts a UMCA1 file. Throws CloudError "access_changed" if this key doesn't open it. */
export async function decryptAccessFile(contentKey, bytes) {
  bytes = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (bytes.length < ACCESS_FILE_MAGIC.length + 12 + 16 || !ACCESS_FILE_MAGIC.every((b, i) => bytes[i] === b)) {
    throw new CloudError('not_protected', 'That file is not a protected (UMCA1) file.');
  }
  const iv = bytes.slice(ACCESS_FILE_MAGIC.length, ACCESS_FILE_MAGIC.length + 12);
  try {
    const k = await crypto.subtle.importKey('raw', contentKey, 'AES-GCM', false, ['decrypt']);
    return new Uint8Array(
      await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: ACCESS_FILE_AAD }, k, bytes.slice(ACCESS_FILE_MAGIC.length + 12)),
    );
  } catch {
    throw new CloudError('access_changed', 'Access to this page has changed. Connect again.');
  }
}

/** The key id of a public access key: base64url(SHA-256(raw point)), first 22 characters. */
async function accessKid(publicKey) {
  const k = await crypto.subtle.importKey('jwk', { kty: 'EC', crv: 'P-256', x: publicKey.x, y: publicKey.y }, P256, true, []);
  const raw = new Uint8Array(await crypto.subtle.exportKey('raw', k));
  return toB64(new Uint8Array(await crypto.subtle.digest('SHA-256', raw))).slice(0, 22);
}

/**
 * Looks up a cloud's public access key, by cloud name or hub address.
 * @returns {Promise<{hub: string, kid: string, publicKey: {kty, crv, x, y}}>}
 *   Throws CloudError "no_access_key" if that cloud hasn't set one up yet (its owner sets it
 *   up by opening a protected page once), or "hub_not_found".
 */
export async function fetchAccessKey(hubInput, { fetch: fetchFn = (...a) => globalThis.fetch(...a) } = {}) {
  const hub = normalizeHubUrl(hubInput);
  let res;
  try {
    res = await fetchFn(`${hub}/.well-known/usemycloud-access-key`, { cache: 'no-store' });
  } catch {
    throw new CloudError('hub_not_found', `Could not reach a cloud at ${hub.replace('https://', '')}.`);
  }
  if (res.status === 404) {
    const data = await res.json().catch(() => ({}));
    if (data.error === 'no_access_key') {
      throw new CloudError('no_access_key', 'That cloud has not set up its access key yet. Ask its owner to open your protected page and connect once.', 404);
    }
    throw new CloudError('hub_not_found', `There is no cloud at ${hub.replace('https://', '')}.`, 404);
  }
  if (!res.ok) throw new CloudError('hub_not_found', `That cloud did not answer (${res.status}).`, res.status);
  const data = await res.json();
  const pk = data && data.publicKey;
  if (!pk || pk.kty !== 'EC' || pk.crv !== 'P-256' || (await accessKid(pk)) !== data.kid) {
    throw new CloudError('invalid_access_key', 'That cloud published an access key that does not check out.');
  }
  return { hub: data.hub || hub, kid: data.kid, publicKey: { kty: 'EC', crv: 'P-256', x: pk.x, y: pk.y } };
}

/**
 * Locks a content key for one cloud and one site (origin). The result goes in access.json.
 * @param {{contentKey: Uint8Array, accessKey: {hub, kid, publicKey}, origin: string, label?: string}} args
 */
export async function grantAccess({ contentKey, accessKey, origin, label }) {
  const site = new URL(origin).origin;
  if ((await accessKid(accessKey.publicKey)) !== accessKey.kid) throw new CloudError('invalid_access_key', 'The access key and its id do not match.');
  const recipient = await crypto.subtle.importKey('jwk', { ...accessKey.publicKey }, P256, false, []);
  const eph = await crypto.subtle.generateKey(P256, true, ['deriveBits']);
  const epkRaw = new Uint8Array(await crypto.subtle.exportKey('raw', eph.publicKey));
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: recipient }, eph.privateKey, 256));
  const kek = await crypto.subtle.importKey('raw', await hkdfBytes(shared, epkRaw, textEnc.encode(ACCESS_INFO + site)), 'AES-GCM', false, ['encrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const additionalData = textEnc.encode(`${ACCESS_INFO}${site}\n${accessKey.kid}`);
  const wrapped = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData }, kek, contentKey));
  return { hub: accessKey.hub, kid: accessKey.kid, epk: toB64(epkRaw), iv: toB64(iv), wrapped: toB64(wrapped), ...(label ? { label: String(label) } : {}) };
}

/** The grant in an access.json for this hub (also matching its older usemycloud-hub address). */
function grantFor(access, hub) {
  const grants = access && Array.isArray(access.grants) ? access.grants : [];
  const same = (h) => {
    try {
      const n = normalizeHubUrl(h);
      return n === hub || n.replace('://usemycloud-hub.', '://cloud-hub.') === hub.replace('://usemycloud-hub.', '://cloud-hub.');
    } catch {
      return false;
    }
  };
  return grants.find((g) => g && same(g.hub)) || null;
}

// ---------- connecting with a phone (hub 0.13+) ----------
// For when the pop-up can't be used. The site shows a QR code the visitor scans with their
// phone, or the visitor types a code from their hub; they allow it on the phone and this
// page polls for the token. An encrypting site sends a one-time ECDH P-256 public key, and
// the phone seals the site key to it: HKDF-SHA256 (salt: the phone's public key, info:
// CONNECT_INFO + origin + "\n" + request id) and AES-256-GCM with the info as additional data.

const CONNECT_INFO = 'usemycloud/connect-seal/v1\n';

async function newConnectKey() {
  const pair = await crypto.subtle.generateKey(P256, false, ['deriveBits']);
  return { privateKey: pair.privateKey, epk: toB64(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey))) };
}

/**
 * Opens a key the phone sealed ({ epk, iv, ct }) for this origin and request.
 * purpose: "site-key" (an encrypting site's key) or "access-key" (a protected page's content key).
 */
async function openSealedKey(privateKey, sealed, origin, requestId, purpose) {
  const epkRaw = fromB64(sealed.epk);
  const phone = await crypto.subtle.importKey('raw', epkRaw, P256, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: phone }, privateKey, 256));
  const info = textEnc.encode(`${CONNECT_INFO}${purpose}\n${origin}\n${requestId}`);
  const kek = await crypto.subtle.importKey('raw', await hkdfBytes(shared, epkRaw, info), 'AES-GCM', false, ['decrypt']);
  return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64(sealed.iv), additionalData: info }, kek, fromB64(sealed.ct)));
}

/** What a protected page asks the hub for: its grant for this cloud (re-serialized), or "1" to set up the access key. */
function accessRequest(access, hub) {
  if (!access) return null;
  const g = grantFor(access, hub);
  return g ? JSON.stringify({ kid: g.kid, epk: g.epk, iv: g.iv, wrapped: g.wrapped }) : '1';
}

/** Clouds set up before December 2026 live at usemycloud-hub.<name>.workers.dev. */
const olderHubAddress = (hub) => {
  const older = hub.replace(/^https:\/\/cloud-hub\./, 'https://usemycloud-hub.');
  return older === hub ? null : older;
};

const cancelled = () => new CloudError('cancelled', 'Connecting was cancelled.');

function pause(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) return reject(cancelled());
    const t = setTimeout(() => {
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(cancelled());
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
  });
}

function encodePath(path) {
  const segs = String(path ?? '').split('/');
  if (!segs.length || segs.some((s) => !s || s === '.' || s === '..')) {
    throw new CloudError('invalid_path', 'File paths look like "folder/name.txt" (no empty parts, "." or "..").');
  }
  return segs.map(encodeURIComponent).join('/');
}

export class UseMyCloud extends EventTarget {
  /**
   * @param {object} [options]
   * @param {string[]} [options.scopes]  what to ask for: any of "data", "files", "ai", "channel", "websites" (default ["data"])
   * @param {boolean} [options.encrypt]  lock values and files in the browser before saving them (default false)
   * @param {Storage} [options.storage]  where to remember the connection (default localStorage)
   * @param {Storage} [options.sharedStorage]  where to keep a shared-computer connection (default sessionStorage)
   * @param {typeof fetch} [options.fetch]  for tests
   * @param {Window} [options.window]       for tests
   * @param {number} [options.pollInterval] for tests: how often to ask the hub while waiting for the phone (ms)
   */
  constructor(options = {}) {
    super();
    this.scopes = parseScopes(options.scopes);
    this.encrypt = !!options.encrypt;
    this._win = options.window ?? globalThis.window;
    this._storage = options.storage ?? defaultStorage();
    this._sharedStorage = options.sharedStorage ?? defaultSharedStorage();
    this._fetch = options.fetch ?? ((...args) => globalThis.fetch(...args));
    this._pollMs = options.pollInterval ?? 2000;
    this._session = this._load();
    this.db = new CloudDb(this);
    this.files = new CloudFiles(this);
    this.ai = new CloudAi(this);
    this.websites = new CloudWebsites(this);
    this.worker = new CloudWorker(this);
  }

  /**
   * A channel to an app installed in the visitor's cloud that names this site as a companion (needs the
   * "channel" scope). Messages from the app are someone else's code talking: treat them as data.
   * @param {string} app the app's package id, such as "owner/name" (or, for an app the visitor built, its name)
   * @returns {CloudChannel}
   */
  channel(app) {
    if (typeof app !== 'string' || !app.trim()) throw new CloudError('invalid_peer', 'Name the app by its package id, such as "owner/name".');
    return new CloudChannel(this, app.trim());
  }

  /**
   * The address in the visitor's cloud that opens the install screen for a CODE package (hub 0.49.0 or later), or
   * its update screen when it's already installed. The visitor reviews it there and approves it with their Cloud
   * Key; nothing is installed until they do. Open it in a new tab, or send them there.
   * @param {string} code an install code such as "code@alice/notes", as CODE's "Apps you publish" shows it
   */
  installUrl(code) {
    if (!this.connected) throw new CloudError('not_connected', 'Connect to your cloud first.');
    const text = typeof code === 'string' ? code.trim() : '';
    if (!/^code@[a-z0-9.-]+\/[a-z0-9-]+(?:\?t=[A-Za-z0-9_-]{20,128})?$/.test(text)) {
      throw new CloudError('invalid_install_code', 'Use an install code such as "code@alice/notes".');
    }
    return `${this.hub}/#install-code=${encodeURIComponent(text)}`;
  }

  /** True when this site has a token for the visitor's hub. */
  get connected() {
    return !!this._session;
  }

  /** The connected hub's address, e.g. https://cloud-hub.alice.workers.dev */
  get hub() {
    return this._session ? this._session.hub : null;
  }

  /**
   * This site's token for the visitor's hub (a bearer token, bound to this site's origin), or null when not
   * connected. For calls the SDK doesn't wrap: send it only to `hub` or to your worker in that cloud, never to your
   * own server or anyone else. It stops working when the visitor removes this site; the SDK then forgets it.
   */
  get token() {
    return this._session ? this._session.token : null;
  }

  /**
   * True when this connection was made on a shared computer (the visitor signed in with
   * their phone, or connect() was asked for one). It is kept only in this tab and ends
   * when the visitor's sign-in on that computer does (30 minutes to 8 hours, as they chose on
   * their phone): see `expiresAt`.
   */
  get sharedComputer() {
    return !!(this._session && this._session.shared);
  }

  /** When a shared-computer connection ends (a Date), or null for a lasting one. */
  get expiresAt() {
    return this._session && this._session.expiresAt ? new Date(this._session.expiresAt * 1000) : null;
  }

  /**
   * On a protected page (connected with `{ access }`): `{ granted, kid }`, where `kid` is the
   * visitor's access key id. null if the page didn't ask, or the hub is too old to answer.
   * After connecting with a phone, `{ granted: false, kid: null, popupNeeded: true }`: the
   * protected parts open only after connecting once with the pop-up.
   */
  get access() {
    const a = this._session && this._session.access;
    if (!a) return null;
    if (a.status === 'popup_needed') return { granted: false, kid: null, popupNeeded: true };
    return { granted: a.status === 'granted' && !!a.key, kid: a.kid };
  }

  /**
   * Downloads a protected (UMCA1) file and decrypts it with the key this visitor was given.
   * Throws CloudError "no_access" if they weren't given access, or "access_changed" if the
   * file was re-encrypted since (connect again to get the new key).
   * @returns {Promise<Uint8Array>}
   */
  async openProtected(url) {
    const a = this._session && this._session.access;
    if (!a || !a.key) throw new CloudError('no_access', 'Your cloud has not been given access to this page.');
    const res = await this._fetch(url, { cache: 'no-cache' });
    if (!res.ok) throw new CloudError('not_found', `Could not download ${url} (${res.status}).`, res.status);
    return decryptAccessFile(fromB64(a.key), new Uint8Array(await res.arrayBuffer()));
  }

  /**
   * Decrypts a protected JavaScript module and runs it; resolves with its exports.
   * The page's Content-Security-Policy must allow `script-src blob:`.
   */
  async loadProtectedScript(url) {
    const code = await this.openProtected(url);
    const blobUrl = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
    try {
      return await import(/* @vite-ignore */ blobUrl);
    } finally {
      URL.revokeObjectURL(blobUrl);
    }
  }

  /** What the visitor allowed when connecting. The hub owner can narrow this later. */
  get grantedScopes() {
    return this._session ? [...this._session.scopes] : [];
  }

  /** The last hub this browser connected to (kept after disconnect, handy to pre-fill a form). */
  get lastHub() {
    try {
      return this._storage.getItem(HUB_KEY);
    } catch {
      return null;
    }
  }

  /**
   * Opens the visitor's hub in a pop-up where they sign in with their passkey
   * and approve this site. Call it directly from a click handler, or the
   * browser may block the pop-up.
   * @param {string} [hubInput] cloud name or hub address; defaults to lastHub
   * @param {{sharedComputer?: boolean, access?: object}} [options] access: this page's access.json
   *   (a protected page): the hub sets up the visitor's access key and, if the page has a grant
   *   for their cloud, opens it; then see `access`, `openProtected()` and `loadProtectedScript()`.
   *   sharedComputer: the visitor is on a shared or public computer. The connection ends when
   *   the visitor chose on their phone (30 minutes to 8 hours) and is forgotten when the tab
   *   closes. In a browser this skips the pop-up and shows the phone dialog straight away.
   *   fallback (default true): if the pop-up is blocked, show a small built-in dialog to connect
   *   with a phone instead (a QR code to scan, or a code from the visitor's hub). false: reject
   *   with "popup_blocked", for sites that build their own screen with startPhoneConnect() and
   *   connectWithCode().
   * @param {{sharedComputer?: boolean, access?: object, fallback?: boolean}} [options]
   * @returns {Promise<{hub: string, scopes: string[], sharedComputer: boolean}>}
   */
  connect(hubInput, { sharedComputer = false, access, fallback = true } = {}) {
    let hub;
    try {
      hub = normalizeHubUrl(hubInput ?? this.lastHub);
    } catch (err) {
      return Promise.reject(err);
    }
    const win = this._win;
    if (!win) return Promise.reject(new CloudError('no_window', 'connect() only works in a browser.'));
    const dialog = fallback && canShowDialog(win);
    if (sharedComputer && dialog) return phoneDialog(this, hub, { sharedComputer, access, reason: 'shared' });
    const state = randomState();
    const query = new URLSearchParams({ origin: win.location.origin, scopes: this.scopes.join(','), state });
    if (this.encrypt) query.set('keys', '1');
    if (sharedComputer) query.set('shared', '1');
    if (access) query.set('access', accessRequest(access, hub));
    const popup = win.open(`${hub}/connect?${query}`, 'usemycloud-connect', 'popup,width=480,height=700');
    if (!popup) {
      if (dialog) return phoneDialog(this, hub, { sharedComputer, access, reason: 'blocked' });
      return Promise.reject(
        new CloudError('popup_blocked', 'Your browser blocked the sign-in window. Allow pop-ups for this site and try again.'),
      );
    }

    return new Promise((resolve, reject) => {
      let finished = false;
      const finish = (fn, value) => {
        if (finished) return;
        finished = true;
        win.removeEventListener('message', onMessage);
        clearInterval(timer);
        fn(value);
      };
      const onMessage = (event) => {
        // Accept replies only from the hub window we opened, for this request.
        if (event.origin !== hub || event.source !== popup) return;
        const data = event.data;
        if (!data || data.state !== state) return;
        if (data.type === 'usemycloud:connected' && typeof data.token === 'string') {
          try {
            finish(resolve, this._connected(hub, data, !!access));
          } catch (err) {
            finish(reject, err);
          }
        } else if (data.type === 'usemycloud:denied') {
          finish(reject, new CloudError('denied', 'You chose not to connect this site.'));
        }
      };
      const timer = setInterval(() => {
        if (!popup.closed) return;
        clearInterval(timer);
        // Give a reply sent just before the window closed a moment to arrive.
        setTimeout(async () => {
          if (finished) return;
          const reachable = await this._fetch(`${hub}/version`).then((r) => r.ok, () => false);
          if (reachable) return finish(reject, new CloudError('cancelled', 'The sign-in window was closed before connecting.'));
          // Clouds set up before December 2026 live at usemycloud-hub.<name>.workers.dev.
          const older = hub.replace(/^https:\/\/cloud-hub\./, 'https://usemycloud-hub.');
          if (older !== hub && (await this._fetch(`${older}/version`).then((r) => r.ok, () => false))) {
            return finish(
              reject,
              Object.assign(new CloudError('hub_old_address', `Your cloud uses its full address: ${older.replace('https://', '')}. Enter that and try again.`), { hub: older }),
            );
          }
          finish(reject, new CloudError('hub_not_found', 'Could not find a cloud at that address. Check the name and try again.'));
        }, 300);
      }, 400);
      win.addEventListener('message', onMessage);
    });
  }

  /**
   * Saves the connection the hub sent (from the pop-up, or the return page) and says what it is.
   * @returns {{hub: string, scopes: string[], sharedComputer: boolean}}
   */
  _connected(hub, data, askedAccess) {
    const scopes = Array.isArray(data.scopes) ? data.scopes.filter((s) => SCOPES.includes(s)) : this.scopes;
    const session = { hub, token: data.token, scopes };
    if (data.shared) {
      session.shared = true;
      if (Number.isFinite(data.expiresAt)) session.expiresAt = data.expiresAt;
    }
    if (askedAccess && (data.access === 'granted' || data.access === 'not_granted')) {
      session.access = { status: data.access, kid: typeof data.accessKid === 'string' ? data.accessKid : null };
      if (data.access === 'granted' && typeof data.accessKey === 'string') session.access.key = data.accessKey;
    }
    if (this.encrypt) {
      let raw = null;
      try {
        raw = fromB64(data.siteKey);
      } catch {
        /* missing or malformed */
      }
      if (!raw || raw.length !== 32) throw new CloudError('encryption_unavailable', 'This cloud cannot encrypt data yet. Ask its owner to update it.');
      session.key = data.siteKey;
      session.keyId = data.keyId;
    }
    this._save(session);
    return { hub, scopes, sharedComputer: !!session.shared };
  }

  /**
   * Connecting without a pop-up, for pages that run where `window.opener` doesn't work (an Office add-in's dialog, an
   * app's WebView) or that would rather move the whole page. Returns the hub's /connect address; open it however suits
   * (`location.assign(url)`, Office's `displayDialogAsync(url)`). After the visitor allows the site, their hub sends the
   * browser to `returnTo` on this site's origin, with the connection in the URL fragment; that page calls
   * completeConnect(). The site lists `returnTo` in `/.well-known/usemycloud-connect.json` (`{"return": ["/connected.html"]}`)
   * so no one else can send a connection anywhere else on it. Needs a cloud updated to hub 0.41.0 or later.
   * @param {string} [hubInput] cloud name or hub address; defaults to lastHub
   * @param {{returnTo: string, sharedComputer?: boolean, access?: object}} options returnTo: a path on this origin, such as "/connected.html"
   * @returns {{url: string, state: string}}
   */
  connectLink(hubInput, { returnTo, sharedComputer = false, access } = {}) {
    const hub = normalizeHubUrl(hubInput ?? this.lastHub);
    if (typeof returnTo !== 'string' || !/^\/(?!\/)[A-Za-z0-9._~!$&'()*+,;=:@%/-]{0,300}$/.test(returnTo)) {
      throw new CloudError('invalid_return', 'returnTo must be a path on this site, such as "/connected.html", without ? or #.');
    }
    const win = this._win;
    if (!win) throw new CloudError('no_window', 'connectLink() only works in a browser.');
    const state = randomState();
    const query = new URLSearchParams({ origin: win.location.origin, scopes: this.scopes.join(','), state, return: returnTo });
    if (this.encrypt) query.set('keys', '1');
    if (sharedComputer) query.set('shared', '1');
    if (access) query.set('access', accessRequest(access, hub));
    try {
      this._storage.setItem(PENDING_KEY, JSON.stringify({ state, hub, access: !!access, at: Date.now() }));
    } catch {
      /* storage blocked: completeConnect() will say so */
    }
    return { url: `${hub}/connect?${query}`, state };
  }

  /**
   * On the return page (or wherever it is passed to): finishes a connectLink() connection. Reads the fragment the hub
   * sent (`fragment`: "#…", a full URL, or the current page's hash by default, which is then cleared). Resolves like
   * connect(); rejects "denied" if the visitor chose not to connect, or "state_mismatch" if it isn't the answer to
   * this browser's last connectLink().
   * @param {string} [fragment]
   * @returns {Promise<{hub: string, scopes: string[], sharedComputer: boolean}>}
   */
  async completeConnect(fragment) {
    const win = this._win;
    let text = fragment;
    if (text === undefined) {
      text = win?.location?.hash || '';
      // The token shouldn't stay in the address bar or the history.
      if (text) win.history?.replaceState?.(null, '', win.location.pathname + win.location.search);
    }
    text = String(text);
    const at = text.indexOf('#');
    const p = new URLSearchParams(at >= 0 ? text.slice(at + 1) : text);
    let pending = null;
    try {
      pending = JSON.parse(this._storage.getItem(PENDING_KEY) || 'null');
    } catch {
      /* none */
    }
    if (!pending || !p.get('state') || p.get('state') !== pending.state || Date.now() - pending.at > PENDING_MS) {
      throw new CloudError('state_mismatch', 'This isn’t the answer to a connection this page started. Connect again.');
    }
    try {
      this._storage.removeItem(PENDING_KEY);
    } catch {
      /* ignore */
    }
    if (p.get('type') === 'denied') throw new CloudError('denied', 'You chose not to connect this site.');
    if (p.get('type') !== 'connected' || !p.get('token')) throw new CloudError('invalid_answer', 'The cloud’s answer was incomplete. Connect again.');
    const data = {
      token: p.get('token'),
      scopes: (p.get('scopes') || '').split(',').filter(Boolean),
      shared: p.get('shared') === '1',
      expiresAt: p.has('expiresAt') ? Number(p.get('expiresAt')) : undefined,
      siteKey: p.get('siteKey') || undefined,
      keyId: p.get('keyId') || undefined,
      access: p.get('access') || undefined,
      accessKid: p.get('accessKid') || undefined,
      accessKey: p.get('accessKey') || undefined,
    };
    return this._connected(pending.hub, data, pending.access);
  }

  /**
   * Connect with a phone, by QR code: asks the hub for a request and returns what to show.
   * The visitor scans the QR code, unlocks with their Cloud Key, taps the `check` number and
   * allows the site; `done` then resolves like connect(). connect() shows all this for you
   * when the pop-up is blocked; use this to build your own screen.
   * @param {string} [hubInput] cloud name or hub address; defaults to lastHub
   * @param {{sharedComputer?: boolean, access?: object, signal?: AbortSignal}} [options]
   *   access: this page's access.json (a protected page), as for connect().
   * @returns {Promise<{hub: string, url: string, qr: {size: number, path: string}, qrImage: string, check: string,
   *   expiresAt: Date, done: Promise<{hub: string, scopes: string[], sharedComputer: boolean}>, cancel: () => void}>}
   *   qr: the QR code as an SVG path in a size × size box (margin included), to draw inline: black
   *   on white. qrImage: the same as an image URL on the hub. cancel() stops waiting (done rejects "cancelled").
   */
  async startPhoneConnect(hubInput, { sharedComputer = false, access, signal } = {}) {
    const wanted = normalizeHubUrl(hubInput ?? this.lastHub);
    const accessReq = accessRequest(access, wanted);
    const keys = this.encrypt || accessReq ? await newConnectKey() : null;
    const { hub, data } = await this._connectPost(wanted, 'start', this._connectBody(keys, sharedComputer, accessReq));
    const ctrl = new AbortController();
    if (signal) {
      if (signal.aborted) ctrl.abort();
      else signal.addEventListener('abort', () => ctrl.abort(), { once: true });
    }
    const done = this._pollConnect(hub, data, { keys, access: accessReq, signal: ctrl.signal });
    done.catch(() => {}); // a page that never awaits done shouldn't see an unhandled rejection
    const shape = data.qrShape;
    return {
      hub,
      url: data.url,
      qr: shape && Number.isInteger(shape.size) && typeof shape.path === 'string' ? { size: shape.size, path: shape.path } : null,
      qrImage: data.qr,
      check: data.check,
      expiresAt: new Date(data.expiresAt * 1000),
      done,
      cancel: () => ctrl.abort(),
    };
  }

  /**
   * Connect with a code the visitor made in their hub ("Connect a site with a code", 6
   * characters, good for 5 minutes). Resolves like connect() once they allow the site on
   * their phone; onStatus("pending") fires when the code was right and the phone is asking.
   * Rejects with CloudError "wrong_code", "too_many_attempts", "denied", "expired",
   * "cancelled", "phone_connect_off" or "phone_connect_unsupported".
   * @param {string} hubInput cloud name or hub address
   * @param {string} code as shown on the phone (case, spaces and dashes don't matter)
   * @param {{sharedComputer?: boolean, access?: object, signal?: AbortSignal, onStatus?: (status: string) => void}} [options]
   */
  async connectWithCode(hubInput, code, { sharedComputer = false, access, signal, onStatus } = {}) {
    const wanted = normalizeHubUrl(hubInput ?? this.lastHub);
    const accessReq = accessRequest(access, wanted);
    const keys = this.encrypt || accessReq ? await newConnectKey() : null;
    const { hub, data } = await this._connectPost(wanted, 'redeem', {
      code: String(code ?? ''),
      ...this._connectBody(keys, sharedComputer, accessReq),
    });
    if (onStatus) onStatus('pending');
    return this._pollConnect(hub, data, { keys, access: accessReq, signal });
  }

  /** keys: the one-time key pair (an encrypting site or a protected page); accessReq: see accessRequest(). */
  _connectBody(keys, sharedComputer, accessReq) {
    return {
      scopes: this.scopes,
      ...(this.encrypt ? { keys: true } : {}),
      ...(keys ? { epk: keys.epk } : {}),
      ...(accessReq ? { access: accessReq } : {}),
      ...(sharedComputer ? { shared: true } : {}),
    };
  }

  /** POST /api/v1/connect/<action>, trying a cloud's older address if the new one isn't there. */
  async _connectPost(hub, action, body) {
    const post = (h) =>
      this._fetch(`${h}/api/v1/connect/${action}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    let res;
    let used = hub;
    try {
      res = await post(hub);
    } catch {
      const older = olderHubAddress(hub);
      if (older) {
        try {
          res = await post(older);
          used = older;
        } catch {
          /* not there either */
        }
      }
      if (!res) throw new CloudError('hub_not_found', 'Could not find a cloud at that address. Check the name and try again.');
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (res.status === 404 && (!data.error || data.error === 'not_found')) {
        throw new CloudError('phone_connect_unsupported', 'This cloud needs an update to connect with a phone. Use the pop-up instead.', 404);
      }
      throw new CloudError(data.error || `http_${res.status}`, data.message || 'Could not connect to that cloud.', res.status);
    }
    return { hub: used, data };
  }

  /** Waits for the phone's answer, then saves the connection. */
  async _pollConnect(hub, { id, secret, expiresAt }, { keys, access, signal }) {
    // The hub says "expired" itself; this only stops a page that lost its connection.
    const deadline = (Number(expiresAt) || Date.now() / 1000 + 300) * 1000 + 60_000;
    for (;;) {
      await pause(this._pollMs, signal);
      let r;
      try {
        const res = await this._fetch(`${hub}/api/v1/connect/poll`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id, secret }),
        });
        r = await res.json();
      } catch {
        if (Date.now() > deadline) throw new CloudError('expired', 'Nobody allowed the connection in time. Try again.');
        continue; // a network blip: ask again
      }
      if (signal && signal.aborted) throw cancelled();
      if (r.status === 'pending') continue;
      if (r.status === 'denied') throw new CloudError('denied', 'The connection was not allowed on the phone (or a different number was tapped).');
      if (r.status !== 'approved' || typeof r.token !== 'string') throw new CloudError('expired', 'Nobody allowed the connection in time. Try again.');

      const scopes = Array.isArray(r.scopes) ? r.scopes.filter((s) => SCOPES.includes(s)) : this.scopes;
      const session = { hub, token: r.token, scopes };
      if (r.shared) {
        session.shared = true;
        if (Number.isFinite(r.expiresAt)) session.expiresAt = r.expiresAt;
      }
      if (this.encrypt) {
        let raw = null;
        try {
          raw = await openSealedKey(keys.privateKey, r.sealed, this._origin(), id, 'site-key');
        } catch {
          /* missing, or sealed for something else */
        }
        if (!raw || raw.length !== 32) {
          throw new CloudError('encryption_unavailable', 'Your cloud could not hand over this site’s key. Try again, or use the pop-up.');
        }
        session.key = toB64(raw);
        session.keyId = r.keyId;
      }
      if (access) {
        // A protected page: the phone set up the visitor's access key and opened the page's
        // grant if it has one, sealing the content key to this page's one-time key.
        const a = r.access;
        if (a && (a.status === 'granted' || a.status === 'not_granted')) {
          session.access = { status: a.status, kid: typeof a.kid === 'string' ? a.kid : null };
          if (a.status === 'granted') {
            try {
              session.access.key = toB64(await openSealedKey(keys.privateKey, a.sealed, this._origin(), id, 'access-key'));
            } catch {
              session.access.status = 'not_granted';
            }
          }
        } else {
          session.access = { status: 'popup_needed', kid: null }; // no answer about access: the pop-up can still open it
        }
      }
      this._save(session);
      return { hub, scopes, sharedComputer: !!session.shared };
    }
  }

  _origin() {
    return (this._win && this._win.location && this._win.location.origin) || (globalThis.location && globalThis.location.origin) || '';
  }

  /**
   * Signs this site out of the visitor's cloud: forgets the token in this browser at once
   * (`connected` turns false and `change` fires), then cancels the token on the hub so a
   * copy of it can't be used either. Share links this site made stop working too.
   *
   * Returns a Promise that resolves once the hub has answered. It never rejects: if the
   * hub is offline, too old to know this request, or already refuses the token, the
   * token is still gone from this browser. Await it only to wait for the hub's answer.
   * @returns {Promise<void>}
   */
  disconnect() {
    const s = this._session;
    this._drop();
    if (!s) return Promise.resolve();
    // Not this.request(): it needs a session, and the token is already forgotten.
    return this._fetch(`${s.hub}/api/v1/disconnect`, { method: 'POST', headers: { Authorization: `Bearer ${s.token}` } }).then(
      () => undefined,
      () => undefined,
    );
  }

  /**
   * The hub's capabilities report for this site: { origin, scopes, features,
   * files: {used, quota} | null, store, capabilities: { data, files, share, ai, encryption, export, worker, channel } }
   */
  me() {
    return this.request('/api/v1/me');
  }

  /** True when values and files are locked in this browser before saving. */
  get encrypted() {
    return this.encrypt && !!(this._session && this._session.key);
  }

  /**
   * A copy of everything this site saved in the visitor's cloud, in the
   * User-Held Store export format. Encrypted items stay encrypted.
   * @param {{files?: boolean}} [options] include files (default true; needs the "files" scope)
   */
  exportData({ files = true } = {}) {
    return this.request(`/api/v1/export${files ? '' : '?files=0'}`);
  }

  /**
   * Imports this site's entry from an export file. For each item the newer copy wins.
   * @returns {Promise<{origin, data: {written, skipped}, files?: {written, skipped, failed}}>}
   */
  importData(exported) {
    return this.request('/api/v1/import', { method: 'POST', json: exported });
  }

  /**
   * Opens a share link made by any site; no connection needed. Links to encrypted
   * items carry their key after "#", which never reaches a server.
   * @returns {Promise<{kind: 'data', value, updatedAt, expiresAt} | {kind: 'file', blob: Blob, name: string}>}
   */
  static async openShared(link, { fetch: doFetch = (...a) => globalThis.fetch(...a) } = {}) {
    const [url, fragment = ''] = String(link).split('#');
    const k = new URLSearchParams(fragment).get('k');
    let res;
    try {
      res = await doFetch(url);
    } catch {
      throw new CloudError('network', 'Could not reach the cloud this link points to.');
    }
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new CloudError(data.error || `http_${res.status}`, data.message || 'This link does not work any more.', res.status);
    }
    const disposition = res.headers.get('Content-Disposition') || '';
    const key = async () => {
      if (!k) throw new CloudError('key_missing', 'This link is missing the part after "#" that unlocks it.');
      return importAesKey(fromB64(k));
    };
    if (!disposition.startsWith('attachment') && (res.headers.get('Content-Type') || '').startsWith('application/json')) {
      const body = await res.json();
      const value = isEncrypted(body.value) ? await openValue(await key(), body.value, SHARE_AAD) : body.value;
      return { kind: 'data', value, updatedAt: body.updatedAt, expiresAt: body.expiresAt };
    }
    const name = (/filename="([^"]*)"/.exec(disposition) || [])[1] || 'file';
    const bytes = new Uint8Array(await res.arrayBuffer());
    const blob = isEncryptedFile(bytes)
      ? await openFile(await key(), bytes, SHARE_FILE_AAD)
      : new Blob([bytes], { type: res.headers.get('Content-Type') || 'application/octet-stream' });
    return { kind: 'file', blob, name };
  }

  /** This site's AES key (encrypting mode only). */
  async _key() {
    const raw = this._session && this._session.key;
    if (!raw) throw new CloudError('locked', "Connect to your cloud again to unlock this site's data.");
    if (!this._cryptoKey || this._cryptoKeyRaw !== raw) {
      this._cryptoKey = await importAesKey(fromB64(raw));
      this._cryptoKeyRaw = raw;
    }
    return this._cryptoKey;
  }

  /** A fresh key for one share link, and the "#k=…" part that carries it. */
  async _shareKey() {
    const raw = crypto.getRandomValues(new Uint8Array(32));
    return { key: await importAesKey(raw), fragment: `#k=${toB64(raw)}` };
  }

  /** Low-level authenticated call to the hub API. Most apps use db / files / ai instead. */
  async request(path, { method = 'GET', json, body, headers = {}, as = 'json', signal } = {}) {
    const session = this._session;
    if (!session) throw new CloudError('not_connected', 'Connect to your cloud first.');
    const h = { Authorization: `Bearer ${session.token}`, ...headers };
    let payload = body;
    if (json !== undefined) {
      h['Content-Type'] = 'application/json';
      payload = JSON.stringify(json);
    }
    let res;
    try {
      res = await this._fetch(session.hub + path, { method, headers: h, body: payload, ...(signal ? { signal } : {}) });
    } catch (err) {
      if (signal && signal.aborted) throw new CloudError('cancelled', 'Stopped.');
      throw new CloudError('network', 'Could not reach your cloud. Check your connection and try again.');
    }
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      const code = data.error || `http_${res.status}`;
      // The token is gone for good (revoked, replaced or invalid): forget it.
      if (res.status === 401) this._drop();
      throw new CloudError(code, data.message || code, res.status);
    }
    return as === 'blob' ? res.blob() : res.json();
  }

  _load() {
    // A shared-computer connection (this tab only) comes first.
    for (const store of [this._sharedStorage, this._storage]) {
      try {
        const s = JSON.parse(store.getItem(SESSION_KEY));
        // An encrypting site needs its key; a session saved without one must connect again.
        if (!s || typeof s.hub !== 'string' || typeof s.token !== 'string' || !Array.isArray(s.scopes) || (this.encrypt && !s.key)) continue;
        if (s.expiresAt && s.expiresAt * 1000 <= Date.now()) {
          store.removeItem(SESSION_KEY);
          continue;
        }
        return s;
      } catch {
        /* missing or corrupt */
      }
    }
    return null;
  }

  _save(session) {
    this._session = session;
    try {
      if (session.shared) {
        // Kept only in this tab, and nothing left behind in this browser for the next person
        // (not even the cloud's address).
        this._sharedStorage.setItem(SESSION_KEY, JSON.stringify(session));
      } else {
        this._storage.setItem(SESSION_KEY, JSON.stringify(session));
        this._storage.setItem(HUB_KEY, session.hub);
      }
    } catch {
      /* storage full or blocked: still connected for this page */
    }
    this.dispatchEvent(new Event('change'));
  }

  _drop() {
    if (!this._session) return;
    this._session = null;
    for (const store of [this._sharedStorage, this._storage]) {
      try {
        store.removeItem(SESSION_KEY);
      } catch {
        /* ignore */
      }
    }
    this.dispatchEvent(new Event('change'));
  }
}

/** Private Database: JSON documents grouped in named collections. */
class CloudDb {
  constructor(cloud) {
    this._cloud = cloud;
  }

  /** @param {string} name 1-128 chars of A-Z a-z 0-9 . _ ~ - */
  collection(name) {
    return new Collection(this._cloud, checkName(name, 'collection'));
  }

  /** A unique key that sorts by creation time, e.g. for notes or bookmarks. */
  newKey() {
    const rand = [...crypto.getRandomValues(new Uint8Array(6))].map((b) => (b % 36).toString(36)).join('');
    return `${Date.now().toString(36).padStart(9, '0')}-${rand}`;
  }
}

class Collection {
  constructor(cloud, name) {
    this._cloud = cloud;
    this.name = name;
  }

  _path(key) {
    return `/api/v1/data/${this.name}${key === undefined ? '' : `/${checkName(key, 'key')}`}`;
  }

  async _seal(key, value, encrypt = true) {
    if (!this._cloud.encrypt || !encrypt) return value;
    return sealValue(await this._cloud._key(), value, aad('data', this.name, key));
  }

  /** Values saved before a site turned on encryption are returned as they are. */
  async _open(key, value) {
    if (!this._cloud.encrypt || !isEncrypted(value)) return value;
    return openValue(await this._cloud._key(), value, aad('data', this.name, key));
  }

  /** The stored value, or null if there is none. */
  async get(key) {
    let stored;
    try {
      stored = (await this._cloud.request(this._path(key))).value;
    } catch (err) {
      if (err.code === 'not_found') return null;
      throw err;
    }
    return this._open(key, stored);
  }

  /**
   * Saves any JSON value (up to 512 KB as stored; encryption adds about a third). Returns { key, updatedAt }.
   * @param {{encrypt?: boolean}} [options] encrypt: false saves this one value unlocked on an encrypting
   *   site (it still reads back as usual).
   */
  put(key, value, { encrypt = true } = {}) {
    const path = this._path(key); // validates now, before anything async
    return this._seal(key, value, encrypt).then((json) => this._cloud.request(path, { method: 'PUT', json }));
  }

  /**
   * A read-only link to one value that anyone holding it can open (with
   * UseMyCloud.openShared), valid for `expiresIn` seconds (1 minute to 30 days, default 7 days).
   * By default the link shows the value as it is when opened; `snapshot: true`
   * shares a copy as it is now. Encrypting sites always share a copy, locked
   * with a new key that travels after the link's "#".
   * @returns {Promise<{url: string, id: string, expiresAt: number}>}
   */
  share(key, options = {}) {
    checkName(key, 'key'); // validates now, before anything async
    return this._share(key, options);
  }

  async _share(key, { expiresIn, snapshot = false } = {}) {
    if (!this._cloud.encrypt && !snapshot) {
      return this._cloud.request('/api/v1/share', { method: 'POST', json: { collection: this.name, key, expiresIn } });
    }
    const value = await this.get(key);
    if (value === null) throw new CloudError('not_found', 'Nothing is saved under that key.', 404);
    if (!this._cloud.encrypt) return this._cloud.request('/api/v1/share', { method: 'POST', json: { value, expiresIn } });
    const { key: shareKey, fragment } = await this._cloud._shareKey();
    const sealed = await sealValue(shareKey, value, SHARE_AAD);
    const link = await this._cloud.request('/api/v1/share', { method: 'POST', json: { value: sealed, expiresIn } });
    return { ...link, url: link.url + fragment };
  }

  delete(key) {
    return this._cloud.request(this._path(key), { method: 'DELETE' });
  }

  /**
   * One page of documents in key order.
   * @returns {Promise<{items: {key, value, updatedAt}[], next: string|null}>}
   */
  async list({ prefix, after, limit } = {}) {
    const q = new URLSearchParams();
    if (prefix) q.set('prefix', prefix);
    if (after) q.set('after', after);
    if (limit) q.set('limit', String(limit));
    const qs = q.toString();
    const page = await this._cloud.request(this._path() + (qs ? `?${qs}` : ''));
    if (this._cloud.encrypt) {
      page.items = await Promise.all(page.items.map(async (i) => ({ ...i, value: await this._open(i.key, i.value) })));
    }
    return page;
  }

  /** Every document (follows pages). */
  async all({ prefix } = {}) {
    const out = [];
    let after;
    do {
      const page = await this.list({ prefix, after, limit: 1000 });
      out.push(...page.items);
      after = page.next;
    } while (after);
    return out;
  }
}

/**
 * Files in this site's folder of the visitor's cloud: the R2 File Vault when the
 * visitor has one, otherwise small files kept in the hub's database (see
 * `(await cloud.me()).capabilities.files` for the storage kind and room left).
 */
class CloudFiles {
  constructor(cloud) {
    this._cloud = cloud;
  }

  /**
   * @param {string} path e.g. "photos/cat.jpg"
   * @param {Blob|ArrayBuffer|Uint8Array|string} data
   * @param {{contentType?: string, ifMatch?: string, ifNoneMatch?: '*', encrypt?: boolean}} [options]
   *   ifMatch: save only over that version (the etag from upload or list), else a
   *   CloudError with status 412 "precondition_failed", so two devices can't
   *   silently overwrite each other. ifNoneMatch: '*' saves only if no file exists yet.
   *   encrypt: false saves this one file unlocked on an encrypting site (it still downloads as usual).
   * @returns {Promise<{path, size, etag, uploaded}>} uploaded is an ISO time, as in list()
   */
  upload(path, data, options = {}) {
    encodePath(path); // validates now, before anything async
    return this._upload(path, data, options);
  }

  async _upload(path, data, { contentType, ifMatch, ifNoneMatch, encrypt = true } = {}) {
    const conditions = {};
    if (ifMatch) conditions['If-Match'] = ifMatch;
    if (ifNoneMatch) conditions['If-None-Match'] = ifNoneMatch;
    const type =
      contentType ||
      (data instanceof Blob && data.type) ||
      (typeof data === 'string' ? 'text/plain;charset=utf-8' : 'application/octet-stream');
    if (this._cloud.encrypt && encrypt) {
      const sealed = await sealFile(await this._cloud._key(), await toBytes(data), type, aad('file', path));
      return this._put(path, new Blob([sealed], { type: 'application/octet-stream' }), undefined, conditions);
    }
    return this._put(path, data instanceof Blob ? data : new Blob([data], { type }), contentType, conditions);
  }

  _put(path, blob, contentType, conditions = {}) {
    return this._cloud.request(`/api/v1/files/${encodePath(path)}`, {
      method: 'PUT',
      body: blob,
      headers: {
        'Content-Type': contentType || blob.type || 'application/octet-stream',
        // Browsers set this themselves; other runtimes need it for the hub's size checks.
        'Content-Length': String(blob.size),
        ...conditions,
      },
    });
  }

  /** @returns {Promise<Blob>} */
  download(path) {
    const request = this._cloud.request(`/api/v1/files/${encodePath(path)}`, { as: 'blob' });
    return this._cloud.encrypt ? request.then((blob) => this._unseal(path, blob)) : request;
  }

  async _unseal(path, blob) {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    // Files saved before the site turned on encryption are returned as they are.
    return isEncryptedFile(bytes) ? openFile(await this._cloud._key(), bytes, aad('file', path)) : blob;
  }

  /** @returns {Promise<{files: {path, size, uploaded, etag}[], cursor: string|null}>} */
  list({ prefix, cursor, limit } = {}) {
    const q = new URLSearchParams();
    if (prefix) q.set('prefix', prefix);
    if (cursor) q.set('cursor', cursor);
    if (limit) q.set('limit', String(limit));
    const qs = q.toString();
    return this._cloud.request(`/api/v1/files${qs ? `?${qs}` : ''}`);
  }

  delete(path) {
    return this._cloud.request(`/api/v1/files/${encodePath(path)}`, { method: 'DELETE' });
  }

  /**
   * A download link anyone can open, valid for `expiresIn` seconds (1 minute to 30 days, default 7 days).
   * Encrypting sites share a copy saved under "umc.shares/", locked with a new
   * key that travels after the link's "#"; open it with UseMyCloud.openShared.
   * @returns {Promise<{url: string, id: string, expiresAt: number}>}
   */
  share(path, options = {}) {
    encodePath(path); // validates now, before anything async
    return this._share(path, options);
  }

  async _share(path, { expiresIn } = {}) {
    if (!this._cloud.encrypt) return this._cloud.request('/api/v1/share', { method: 'POST', json: { path, expiresIn } });
    const blob = await this.download(path);
    const { key, fragment } = await this._cloud._shareKey();
    const sealed = await sealFile(key, new Uint8Array(await blob.arrayBuffer()), blob.type, SHARE_FILE_AAD);
    const copy = `umc.shares/${this._cloud.db.newKey()}/${path.split('/').pop()}`;
    await this._put(copy, new Blob([sealed], { type: 'application/octet-stream' }));
    const link = await this._cloud.request('/api/v1/share', { method: 'POST', json: { path: copy, expiresIn } });
    return { ...link, url: link.url + fragment };
  }
}

/** AI on the visitor's own free Workers AI allowance. */
class CloudAi {
  constructor(cloud) {
    this._cloud = cloud;
  }

  /**
   * @param {string | {role: string, content: string}[]} input a prompt or chat messages
   * @param {{maxTokens?: number, model?: string}} [options]
   * @returns {Promise<string>} the model's reply
   */
  async chat(input, { maxTokens, model = TEXT_MODEL } = {}) {
    const payload = typeof input === 'string' ? { prompt: input } : { messages: input };
    if (maxTokens) payload.max_tokens = maxTokens;
    const { result } = await this.run(model, payload);
    return (result && result.response) || '';
  }

  /** @returns {Promise<number[][]>} one vector per input string */
  async embed(text) {
    const { result } = await this.run(EMBED_MODEL, { text });
    return result && result.data;
  }

  /** Calls any model the hub allows. Returns { model, result }. */
  run(model, input) {
    return this._cloud.request('/api/v1/ai', { method: 'POST', json: { model, input } });
  }

  /** The models this hub allows. */
  async models() {
    return (await this._cloud.request('/api/v1/ai')).models;
  }
}

const WEBSITE_BATCH = 40 * 1024 * 1024; // base64 characters in one upload request

/** Standard base64 with padding, which is what the hub stores and Cloudflare expects. */
function plainB64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 24576) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 24576));
  return btoa(s);
}

const hexOf = (buf) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');

/** A website file as the hub knows it: Cloudflare's asset hash and git's blob id, worked out here. */
async function websiteFile(path, data) {
  if (typeof path !== 'string' || !path) throw new CloudError('invalid_path', 'Each website file needs a path, like "index.html".');
  const bytes = await toBytes(data);
  const b64 = plainB64(bytes);
  const base = path.split('/').pop();
  const dot = base.lastIndexOf('.');
  const hash = hexOf(await crypto.subtle.digest('SHA-256', textEnc.encode(b64 + (dot > 0 ? base.slice(dot + 1) : ''))));
  const head = textEnc.encode(`blob ${bytes.length}\0`);
  const all = new Uint8Array(head.length + bytes.length);
  all.set(head);
  all.set(bytes, head.length);
  return { path: path.replace(/^\/+/, ''), size: bytes.length, hash: hash.slice(0, 32), gitSha: hexOf(await crypto.subtle.digest('SHA-1', all)), b64 };
}

function websiteEntries(files) {
  if (files instanceof Map) return [...files.entries()];
  if (Array.isArray(files)) return files.map((f) => [f && f.path, f && f.content]);
  if (files && typeof files === 'object') return Object.entries(files);
  throw new CloudError('invalid_files', 'Give the website’s files as a list of {path, content}, an object or a Map.');
}

/**
 * Websites this site publishes in the visitor's cloud (needs the "websites" scope), at
 * https://site-<name>.<their-subdomain>.workers.dev. The site sees and changes only websites it made.
 */
class CloudWebsites {
  constructor(cloud) {
    this._cloud = cloud;
  }

  /** @returns {Promise<{name, title, url, access, status, publishedAt, unpublishedChanges, lastError}[]>} */
  async list() {
    return (await this._cloud.request('/api/v1/websites')).websites;
  }

  get(name) {
    return this._cloud.request(`/api/v1/websites/${encodeURIComponent(name)}`);
  }

  delete(name) {
    return this._cloud.request(`/api/v1/websites/${encodeURIComponent(name)}`, { method: 'DELETE' });
  }

  /**
   * Publishes a whole website. Only files the cloud doesn't already have are uploaded.
   * @param {string} name lowercase letters, digits and dashes, e.g. "my-novel"
   * @param {{path: string, content: string|Blob|ArrayBuffer|Uint8Array}[] | Record<string, any> | Map<string, any>} files
   * @param {{title?: string, access?: 'public'|'private', onProgress?: (p: {stage: string, done?: number, total?: number}) => void}} [options]
   * @returns {Promise<{name, title, url, access, status, publishedAt, uploaded}>}
   */
  async publish(name, files, { title, access, onProgress } = {}) {
    const say = (p) => {
      try {
        if (onProgress) onProgress(p);
      } catch {
        /* the page's problem, not the upload's */
      }
    };
    const base = `/api/v1/websites/${encodeURIComponent(name)}`;
    const entries = websiteEntries(files);
    say({ stage: 'preparing', done: 0, total: entries.length });
    const list = [];
    for (const [path, content] of entries) list.push(await websiteFile(path, content));
    const { missing } = await this._cloud.request(`${base}/missing`, { method: 'POST', json: { hashes: list.map((f) => f.hash) } });
    const want = new Set(missing);
    const send = list.filter((f) => want.delete(f.hash));
    let done = 0;
    say({ stage: 'uploading', done, total: send.length });
    while (send.length) {
      const form = new FormData();
      const paths = {};
      let chars = 0;
      while (send.length && (chars === 0 || chars + send[0].b64.length <= WEBSITE_BATCH)) {
        const f = send.shift();
        paths[f.hash] = f.path;
        form.append(f.hash, new Blob([f.b64], { type: 'text/plain' }), f.hash);
        chars += f.b64.length;
        done++;
      }
      form.append('paths', JSON.stringify(paths));
      await this._cloud.request(`${base}/blobs`, { method: 'POST', body: form });
      say({ stage: 'uploading', done, total: done + send.length });
    }
    await this._cloud.request(`${base}/draft`, {
      method: 'POST',
      json: { title, files: list.map(({ path, size, hash, gitSha }) => ({ path, size, hash, gitSha })) },
    });
    for (;;) {
      say({ stage: 'publishing' });
      const r = await this._cloud.request(`${base}/publish`, { method: 'POST', json: access ? { access } : {} });
      if (!r.pending) return r;
      say({ stage: 'publishing', remaining: r.remaining });
    }
  }
}

const CHANNEL_STOPS = new Set(['scope_missing', 'not_installed', 'not_paired', 'not_connected', 'token_revoked', 'token_expired', 'origin_mismatch']);
const HIDDEN_PAUSE_MS = 5 * 60 * 1000;

/**
 * Messages between this site and an app in the visitor's cloud. The hub keeps them for a while (10 minutes by
 * default, at most an hour) and says who sent each one; neither side can read the other's data through it.
 */
class CloudChannel {
  constructor(cloud, app) {
    this._cloud = cloud;
    this.app = app;
  }

  _path(action, params = {}) {
    const q = new URLSearchParams({ peer: this.app });
    for (const [k, v] of Object.entries(params)) {
      if (v === undefined || v === null || v === '') continue;
      q.set(k, Array.isArray(v) ? v.join(',') : String(v));
    }
    return `/api/v1/channel/${action}?${q}`;
  }

  _check() {
    const s = this._cloud._session;
    if (s && !s.scopes.includes('channel')) {
      throw new CloudError('scope_missing', 'Connect again asking for the "channel" scope: new UseMyCloud({ scopes: [..., "channel"] }).', 403);
    }
  }

  /** True when the app is installed in the visitor's cloud and names this site as a companion. */
  async installed() {
    const r = await this.status();
    return !!(r.installed && r.paired);
  }

  /**
   * Whether the app is installed and names this site, and (hub 0.54.0) its installed version and a newer one, if one
   * is out: { installed, paired, version, update: { version } | null }. version is null for an app the visitor built
   * themselves, and on an older hub. With check, the hub looks for a newer version first (at most once an hour);
   * send the visitor to installUrl() to install or update it.
   * @param {{ check?: boolean }} [options]
   */
  async status({ check = false } = {}) {
    this._check();
    const r = await this._cloud.request(this._path('status', { check: check ? 1 : undefined }));
    return { installed: !!r.installed, paired: !!r.paired, version: r.version ?? null, update: r.update?.version ? { version: String(r.update.version) } : null };
  }

  /** { listening, lastSeen }: whether the app's server has waited on this channel in the last minute. */
  async presence() {
    this._check();
    return this._cloud.request(this._path('presence'));
  }

  /**
   * Posts a message to the app.
   * @param {string} type 1-64 characters the two sides agree on, such as "preview.result"
   * @param {*} body any JSON value, at most 64 KB
   * @param {{replyTo?: number, ttlSeconds?: number}} [options]
   * @returns {Promise<{id: number, createdAt: number, expiresAt: number}>}
   */
  async post(type, body, { replyTo, ttlSeconds } = {}) {
    this._check();
    return this._cloud.request(this._path('messages'), { method: 'POST', json: { type, body, replyTo, ttlSeconds } });
  }

  /**
   * Messages after `after`, oldest first. `from` defaults to the app's.
   * @returns {Promise<{messages: {id, from, type, body, replyTo, createdAt, expiresAt}[], next: number|null}>}
   */
  async list({ after = 0, from = 'app', types, limit } = {}) {
    this._check();
    return this._cloud.request(this._path('messages', { after, from, types, limit }));
  }

  /** The first matching message after `after`, or null when none came within timeoutMs (at most 25000). */
  async wait({ after = 0, from = 'app', types, timeoutMs, signal } = {}) {
    this._check();
    return (await this._cloud.request(this._path('wait', { after, from, types, timeoutMs }), { signal })).message;
  }

  /**
   * Waits for the app's messages and calls `handler` with each, in order, while this page is open. The page counts
   * as present to the app while it listens. It resumes after the last message it handled (kept in this browser),
   * pauses when the tab has been hidden for 5 minutes, and stops on disconnect, sign-out and pagehide.
   * @param {(msg: {id, from, type, body, replyTo, createdAt, expiresAt}) => any} handler
   * @param {{types?: string[], after?: number, onError?: (err: CloudError) => void}} [options]
   * @returns {() => void} stop
   */
  listen(handler, { types, after, onError } = {}) {
    this._check();
    const cloud = this._cloud;
    const win = cloud._win;
    const doc = win && win.document;
    const key = `usemycloud:channel:${cloud._session ? cloud._session.hub : ''}:${this.app}`;
    const store = cloud._storage;
    let last = after;
    if (last === undefined) {
      try {
        last = Number(store.getItem(key)) || 0;
      } catch {
        last = 0;
      }
    }
    let stopped = false;
    let controller = null;
    let hiddenSince = doc && doc.visibilityState === 'hidden' ? Date.now() : null;
    let wake = null;

    const onVisibility = () => {
      if (doc.visibilityState === 'hidden') hiddenSince = hiddenSince || Date.now();
      else {
        hiddenSince = null;
        if (wake) wake();
      }
    };
    const onChange = () => {
      if (!cloud.connected) stop();
    };
    function stop() {
      if (stopped) return;
      stopped = true;
      if (controller) controller.abort();
      if (wake) wake();
      if (doc) doc.removeEventListener('visibilitychange', onVisibility);
      if (win && win.removeEventListener) win.removeEventListener('pagehide', stop);
      cloud.removeEventListener('change', onChange);
    }
    if (doc) doc.addEventListener('visibilitychange', onVisibility);
    if (win && win.addEventListener) win.addEventListener('pagehide', stop);
    cloud.addEventListener('change', onChange);

    const loop = async () => {
      let backoff = 1000;
      while (!stopped) {
        if (hiddenSince && Date.now() - hiddenSince > HIDDEN_PAUSE_MS) {
          await new Promise((resolve) => (wake = resolve));
          wake = null;
          continue;
        }
        controller = new AbortController();
        let msg;
        try {
          msg = await this.wait({ after: last, types, signal: controller.signal });
          backoff = 1000;
        } catch (err) {
          if (stopped) return;
          if (onError) onError(err);
          if (CHANNEL_STOPS.has(err.code)) return stop();
          await pause(backoff).catch(() => {});
          backoff = Math.min(backoff * 2, 30_000);
          continue;
        }
        if (!msg || stopped) continue;
        try {
          await handler(msg);
        } catch (err) {
          if (onError) onError(err);
        }
        last = msg.id;
        try {
          store.setItem(key, String(last));
        } catch {
          /* storage blocked: resumes from the start next time */
        }
      }
    };
    loop();
    return stop;
  }
}

/**
 * Your company's worker, when the visitor installed it in their cloud (see docs/tenants.md).
 * It runs in their own Cloudflare account, with this site's access to their data.
 */
class CloudWorker {
  constructor(cloud) {
    this._cloud = cloud;
  }

  /**
   * The address that installs your worker package in the visitor's cloud. Send them there (a link or
   * `location.href = ...`); they see who publishes it and what it can do, and choose a schedule.
   * @param {string} manifestUrl the https:// address of your package's manifest (usemycloud.json)
   */
  installUrl(manifestUrl) {
    if (!this._cloud.connected) throw new CloudError('not_connected', 'Connect to your cloud first.');
    let url;
    try {
      url = new URL(manifestUrl);
    } catch {
      throw new CloudError('invalid_manifest_url', 'The manifest address is not a web address.');
    }
    if (url.protocol !== 'https:') throw new CloudError('invalid_manifest_url', 'Worker packages must be on an https:// address.');
    return `${this._cloud.hub}/install?manifest=${encodeURIComponent(url.href)}`;
  }

  /** Your installed worker ({ name, url, version, run }), or null when the visitor hasn't installed it. */
  async info() {
    const me = await this._cloud.me();
    return (me && me.capabilities && me.capabilities.worker) || null;
  }

  /**
   * Runs your worker now with `body` (it sees a request event) and returns what it returned.
   * Throws CloudError 'no_worker' when it isn't installed, or the worker's own error.
   */
  async run(body) {
    const info = await this.info();
    if (!info || !info.run) throw new CloudError('no_worker', 'This site’s worker is not installed in your cloud.');
    let res;
    try {
      res = await this._cloud._fetch(info.run, {
        method: 'POST',
        headers: { Authorization: `Bearer ${this._cloud.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body === undefined ? null : body),
      });
    } catch {
      throw new CloudError('network', 'Could not reach the worker in your cloud. Check your connection and try again.');
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) {
      const err = data.error || {};
      const code = typeof err === 'string' ? err : err.code || `http_${res.status}`;
      throw new CloudError(code, data.message || err.message || code, res.status);
    }
    return data.output;
  }
}

// ---------- the built-in "connect with your phone" dialog ----------
// Shown by connect() when the pop-up is blocked (or on a shared computer). A shadow root
// keeps the page's styles out. The hub sends the QR code as an SVG path, drawn inline here,
// so no QR library is needed and no image has to load.

function canShowDialog(win) {
  try {
    const body = win.document && win.document.body;
    return !!(body && typeof body.attachShadow === 'function');
  } catch {
    return false;
  }
}

const DIALOG_CSS = `
:host{all:initial}
.backdrop{position:fixed;inset:0;z-index:2147483647;display:flex;align-items:center;justify-content:center;background:rgba(8,30,35,.55);padding:16px;box-sizing:border-box;font:15px/1.5 Inter,system-ui,-apple-system,"Segoe UI",sans-serif;color:#0e2a30}
.card{background:#fff;border-radius:6px;box-shadow:0 20px 50px -10px rgba(0,0,0,.4);width:100%;max-width:440px;max-height:100%;overflow:auto;padding:20px 22px;box-sizing:border-box;outline:none}
h2{font-size:1.25rem;margin:0 0 6px;font-weight:700;font-family:"Space Grotesk",Inter,system-ui,sans-serif}
p{margin:6px 0}.muted{color:#4c6267;font-size:.9rem}
.qr{display:flex;gap:14px;align-items:center;flex-wrap:wrap;margin:12px 0}
.qr-slot{width:168px;height:168px;background:#fff;border:1px solid #d6e4e2;border-radius:4px;flex:none;overflow:hidden}
.qr-slot svg,.qr-slot img{display:block;width:100%;height:100%;image-rendering:pixelated}
.qr ol{margin:0;padding-left:1.2em}.num{font-size:1.8rem;font-weight:800;letter-spacing:.05em;vertical-align:middle}
hr{border:0;border-top:1px solid #d6e4e2;margin:14px 0}
form{display:flex;gap:8px;flex-wrap:wrap;margin-top:6px}
input{flex:1;min-width:140px;font:inherit;font-size:1.2rem;letter-spacing:.12em;text-transform:uppercase;padding:8px 10px;border:1px solid #c4d6d4;border-radius:6px;color:inherit;background:#fff}
button{font:inherit;font-weight:650;min-height:40px;padding:8px 16px;border-radius:6px;border:1.5px solid #0d4f5c;background:#fff;color:#0d5f6e;cursor:pointer}
button:disabled{opacity:.5;cursor:default}
button.primary{background:#0d4f5c;border-color:#0d4f5c;color:#fff}
button.link{border:0;background:none;color:#0d5f6e;text-decoration:underline;padding:8px 4px}
.foot{display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-top:14px}
.error{color:#b42318}
[hidden]{display:none!important}
@media (prefers-color-scheme:dark){.card{background:#112c33;color:#e8f4f3}.muted{color:#9fc0c1}hr{border-color:#1d4550}
input,button{background:#0b1f24;border-color:#2b7c8a;color:#e8f4f3}button.primary{background:#2b7c8a;border-color:#2b7c8a;color:#fff}button.link{background:none;color:#7fd3df}.error{color:#f4a29b}}
`;

/**
 * The QR code, drawn inline as SVG from the path the hub sent: nothing to load, so it shows
 * whatever the page's Content-Security-Policy says. Older answers without it: the hub's image.
 */
function qrDrawing(doc, req) {
  if (!req.qr || typeof doc.createElementNS !== 'function') {
    const img = doc.createElement('img');
    img.setAttribute('alt', '');
    img.src = req.qrImage;
    return img;
  }
  const NS = 'http://www.w3.org/2000/svg';
  const svg = doc.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${req.qr.size} ${req.qr.size}`);
  svg.setAttribute('shape-rendering', 'crispEdges');
  svg.setAttribute('aria-hidden', 'true');
  const bg = doc.createElementNS(NS, 'rect');
  bg.setAttribute('width', String(req.qr.size));
  bg.setAttribute('height', String(req.qr.size));
  bg.setAttribute('fill', '#fff');
  const dots = doc.createElementNS(NS, 'path');
  dots.setAttribute('d', req.qr.path);
  dots.setAttribute('fill', '#000');
  svg.append(bg, dots);
  return svg;
}

/** Resolves like connect(), or rejects "cancelled" if the visitor closes it. */
function phoneDialog(cloud, hub, { sharedComputer, access, reason }) {
  const win = cloud._win;
  const doc = win.document;
  const h = (tag, props = {}, ...kids) => {
    const n = doc.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (k === 'class') n.className = v;
      else n.setAttribute(k, v);
    }
    for (const kid of kids) if (kid !== null && kid !== undefined && kid !== false) n.append(kid);
    return n;
  };

  return new Promise((resolve, reject) => {
    const host = h('div', { 'data-usemycloud': 'connect' });
    const root = host.attachShadow({ mode: 'open' });
    try {
      // A constructed style sheet also works under a strict style-src policy.
      const sheet = new win.CSSStyleSheet();
      sheet.replaceSync(DIALOG_CSS);
      root.adoptedStyleSheets = [sheet];
    } catch {
      const style = h('style');
      style.textContent = DIALOG_CSS;
      root.append(style);
    }

    const qrSlot = h('div', { class: 'qr-slot', role: 'img', 'aria-label': 'QR code to scan with your phone' });
    const num = h('span', { class: 'num' }, '…');
    const qrStatus = h('p', { class: 'muted', role: 'status' }, 'Getting a code…');
    const again = h('button', { type: 'button', hidden: '' }, 'New code');
    const qrBox = h(
      'div',
      { class: 'qr' },
      qrSlot,
      h(
        'div',
        {},
        h('ol', {}, h('li', {}, "Point your phone's camera at this code and open the link."), h('li', {}, 'Unlock with your Cloud Key.'), h('li', {}, 'Tap this number: ', num)),
        qrStatus,
        again,
      ),
    );
    const input = h('input', {
      name: 'code',
      autocomplete: 'off',
      autocapitalize: 'characters',
      spellcheck: 'false',
      maxlength: '9',
      placeholder: 'K7Q-M4X',
      'aria-label': 'Code from your cloud',
    });
    const go = h('button', { type: 'submit', class: 'primary' }, 'Connect');
    const codeIntro = h('p', {}, 'No camera? Open your cloud on your phone, tap “Connect a site with a code”, and type the code here:');
    const form = h('form', {}, input, go);
    const codeStatus = h('p', { class: 'muted', role: 'status' });
    const error = h('p', { class: 'error', role: 'alert', hidden: '' });
    const popupBtn = h('button', { type: 'button', class: 'link' }, 'Use the pop-up instead');
    const cancelBtn = h('button', { type: 'button' }, 'Cancel');
    const card = h(
      'div',
      { class: 'card', tabindex: '-1' },
      h('h2', { id: 'umc-title' }, 'Connect with your phone'),
      h(
        'p',
        { class: 'muted' },
        reason === 'blocked' ? 'Your browser blocked the sign-in window, so connect with your phone instead. ' : 'On a shared computer, connect with your phone. ',
        'Your cloud: ',
        h('strong', {}, hub.replace(/^https?:\/\//, '')),
      ),
      qrBox,
      h('hr'),
      codeIntro,
      form,
      codeStatus,
      error,
      h('div', { class: 'foot' }, popupBtn, cancelBtn),
    );
    const backdrop = h('div', { class: 'backdrop', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'umc-title' }, card);
    root.append(backdrop);

    let finished = false;
    let qrCtrl = null; // the QR code request being waited on
    let codeCtrl = null; // the typed code being waited on
    const onKey = (e) => {
      if (e.key === 'Escape') finish(reject, cancelled());
    };
    const finish = (fn, value) => {
      if (finished) return;
      finished = true;
      if (qrCtrl) qrCtrl.abort();
      if (codeCtrl) codeCtrl.abort();
      doc.removeEventListener('keydown', onKey, true);
      host.remove();
      fn(value);
    };
    const showError = (msg) => {
      error.textContent = msg || '';
      error.hidden = !msg;
    };

    const startQr = async () => {
      if (qrCtrl) qrCtrl.abort();
      const mine = (qrCtrl = new AbortController());
      again.hidden = true;
      qrSlot.textContent = '';
      num.textContent = '…';
      qrStatus.className = 'muted';
      qrStatus.textContent = 'Getting a code…';
      let req;
      try {
        req = await cloud.startPhoneConnect(hub, { sharedComputer, access, signal: mine.signal });
      } catch (err) {
        if (finished || mine.signal.aborted) return;
        if (err.code === 'phone_connect_unsupported' || err.code === 'phone_connect_off') {
          // This cloud can't connect with a phone: the pop-up is the way.
          qrBox.hidden = codeIntro.hidden = form.hidden = true;
          popupBtn.className = 'primary';
          showError(err.message);
          return;
        }
        qrStatus.className = 'error';
        qrStatus.textContent = err.message;
        again.hidden = false;
        return;
      }
      if (finished || mine.signal.aborted) return req.cancel();
      qrSlot.append(qrDrawing(doc, req));
      num.textContent = req.check;
      qrStatus.textContent = 'Waiting for your phone…';
      req.done.then(
        (r) => finish(resolve, r),
        (err) => {
          if (finished || err.code === 'cancelled') return;
          qrStatus.className = 'error';
          qrStatus.textContent = err.code === 'expired' ? 'This code has expired.' : err.message;
          again.hidden = false;
        },
      );
    };

    again.addEventListener('click', () => startQr());

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      showError('');
      if (codeCtrl) codeCtrl.abort();
      const mine = (codeCtrl = new AbortController());
      go.disabled = true;
      codeStatus.textContent = 'Checking the code…';
      try {
        const r = await cloud.connectWithCode(hub, input.value, {
          sharedComputer,
          access,
          signal: mine.signal,
          onStatus: () => {
            codeStatus.textContent = 'Now tap Allow on your phone.';
          },
        });
        finish(resolve, r);
      } catch (err) {
        if (finished || err.code === 'cancelled') return;
        codeStatus.textContent = '';
        showError(err.message);
      } finally {
        go.disabled = false;
      }
    });

    popupBtn.addEventListener('click', () => {
      showError('');
      // While the pop-up is open, step aside; come back if it's blocked or closed.
      backdrop.hidden = true;
      cloud.connect(hub, { sharedComputer, access, fallback: false }).then(
        (r) => finish(resolve, r),
        (err) => {
          if (finished) return;
          backdrop.hidden = false;
          showError(err.code === 'popup_blocked' ? 'Your browser blocked the pop-up too. Allow pop-ups for this site, or use your phone.' : err.message);
        },
      );
    });

    cancelBtn.addEventListener('click', () => finish(reject, cancelled()));
    doc.addEventListener('keydown', onKey, true);
    doc.body.append(host);
    card.focus();
    startQr();
  });
}
