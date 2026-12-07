// Git blobs this browser has downloaded, kept in IndexedDB by their sha. A
// blob's sha names its content, so a cached blob never goes stale: opening a
// book again downloads only the files that changed since.

const DB_NAME = "availabooks-author-tools-blobs";
const STORE = "blobs";
// Past this many blobs, the least recently used are dropped.
const MAX_BLOBS = 4000;

let dbPromise = null;

function db() {
  dbPromise ??= new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      const store = request.result.createObjectStore(STORE, { keyPath: "sha" });
      store.createIndex("usedAt", "usedAt");
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return dbPromise;
}

/** Runs fn in a transaction; resolves with its request's result (undefined when none). */
function run(mode, fn) {
  return db().then(
    (database) =>
      new Promise((resolve, reject) => {
        const tx = database.transaction(STORE, mode);
        const request = fn(tx.objectStore(STORE));
        // Not `request.result ?? request`: a miss's result is undefined, not the request.
        tx.oncomplete = () => resolve(request instanceof IDBRequest ? request.result : undefined);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error("IndexedDB transaction aborted"));
      }),
  );
}

/** @returns {Promise<Uint8Array | null>} */
async function get(sha) {
  try {
    const entry = await run("readonly", (store) => store.get(sha));
    return entry ? new Uint8Array(entry.bytes) : null;
  } catch {
    return null; // private browsing and the like: just download
  }
}

async function put(sha, bytes) {
  try {
    const copy = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    await run("readwrite", (store) => store.put({ sha, bytes: copy, usedAt: Date.now() }));
  } catch {
    // Out of space or unavailable: the cache is only a speed-up.
  }
}

let pruning = null;
/** Drops the least recently used blobs past MAX_BLOBS. */
function prune() {
  pruning ??= run("readwrite", (store) => {
    const count = store.count();
    count.onsuccess = () => {
      let extra = count.result - MAX_BLOBS;
      if (extra <= 0) return;
      store.index("usedAt").openCursor().onsuccess = (event) => {
        const cursor = event.target.result;
        if (!cursor || extra-- <= 0) return;
        cursor.delete();
        cursor.continue();
      };
    };
  })
    .catch(() => {})
    .finally(() => {
      pruning = null;
    });
  return pruning;
}

/**
 * A blob's bytes, from the cache or else downloaded (and then cached).
 * @param {(sha: string) => Promise<Uint8Array>} download
 */
export async function cachedBlob(sha, download) {
  const hit = await get(sha);
  if (hit) return hit;
  const bytes = await download(sha);
  await put(sha, bytes);
  prune();
  return bytes;
}

/**
 * Many blobs, a few downloads at a time.
 * @param {string[]} shas
 * @param {(sha: string) => Promise<Uint8Array>} download
 * @param {(done: number, total: number) => void} [progress]
 * @returns {Promise<Map<string, Uint8Array>>}
 */
export async function cachedBlobs(shas, download, progress = () => {}) {
  const unique = [...new Set(shas)];
  const out = new Map();
  let next = 0;
  async function worker() {
    while (next < unique.length) {
      const sha = unique[next++];
      out.set(sha, await cachedBlob(sha, download));
      progress(out.size, unique.length);
    }
  }
  await Promise.all(Array.from({ length: Math.min(8, unique.length) }, worker));
  return out;
}
