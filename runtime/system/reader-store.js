// Reader store: where a reader's own data lives. AvailaBooks runs no server
// and keeps no reader data; each reader picks one of two places, and every
// feature that saves reader data goes through this file:
//   - "teather":    their Google Drive, through Teather
//                   (https://teather.technologylearningcompany.com/integrate.md)
//   - "usemycloud": their own Cloudflare hub, through the useMyCloud SDK
//                   (https://usemycloud.org/sdk/v0/usemycloud.js), which also
//                   runs AI on the reader's own allowance.
// Signed out, nothing is loaded and nothing leaves the browser: features keep
// their data in localStorage (synced-storage.js does that for state).
//
//     readerStore.provider              "teather" | "usemycloud" | null
//     readerStore.user                  { id, provider, label, email?, picture?, hub? } or null; hub is a
//                                               useMyCloud reader's cloud address (its dashboard)
//     readerStore.ready                 resolves once a remembered provider is back (at once when none)
//     readerStore.onAuthChange(fn)      fn(user or null); returns an unsubscribe function
//     readerStore.prepare(provider)     loads a provider's script ahead of a click (open the menu → prepare)
//     readerStore.signIn(provider, {hub})   from a click: opens the provider's pop-up
//     readerStore.signIn("usemycloud", {setupInto})   sets up a new cloud in a frame inside the element
//                                               setupInto (useMyCloud's setup, fitted to AvailaBooks), and
//                                               connects to it; rejects "setup_cancelled" if the element
//                                               leaves the page first
//     readerStore.signOut()
//     readerStore.lastHub               the useMyCloud hub this browser used last, to pre-fill a form
//
//     readerStore.state.getMany(keys, {fresh})  → { key: { value, updatedAt, etag } } (missing keys left out)
//     readerStore.state.setMany(items)          items [{ key, value, updatedAt, ifMatch }]
//                                               → [{ key, ok, etag } | { key, conflict, current } | { key, error }]
//     readerStore.state.onChange(fn)            fn({ key, item }) when another device changed a key;
//                                               item is { value, updatedAt, etag } or null (removed)
//
//     readerStore.files.get(path)               → { data, version } or null; data is the parsed JSON
//     readerStore.files.put(path, data, {ifMatch})  → { version }. ifMatch: a version, null = only if new,
//                                               undefined = always. A newer copy elsewhere throws code "conflict".
//     readerStore.files.list(dir)               → { files: [{ path, version, updatedAt }], folders: [names] }
//     readerStore.files.remove(path)
//
//     readerStore.locked                        files locked (encrypted) in the browser, or null where the reader's
//                                               storage can't lock (Teather, signed out):
//       .open                                   whether this browser has the key
//       .canStart                               whether to offer locking to a reader who has nothing locked: not on a
//                                               shared computer, nor with an SDK that can sign them out when they unlock
//       .unlock()                               from a click: opens the cloud's pop-up, which hands over the key
//       .files.get/put/remove                   as files, but locked before saving; code "locked" without the key,
//                                               "decrypt_failed" for a file another key locked
//       .files.all(prefix)                      → [{ path, version, size }] of every file whose path starts with
//                                               prefix, locked or not. Needs no key
//     Everything else (state, files) stays unlocked.
//
//     readerStore.ai                            { chat(messages, {maxTokens}) → reply text } for useMyCloud
//                                               readers who allowed AI; null otherwise
//
//     readerStore.writes                        account writes (state.setMany, files.put/remove) still out
//     readerStore.onWrites(fn)                  fn(writes) when one starts or ends
//     readerStore.whenWritten()                 resolves once no write is out
//
// State keys look like "feature" or "feature:scope" (see synced-storage.js).
// Paths are up to five "/"-separated names of letters, digits, ".", "_" and "-".
// Errors carry a `code`: "conflict", "signed_out", "not_found", or the provider's own.
(function () {
    "use strict"

    const PROVIDER_KEY = "reader-store:provider"
    const PROVIDERS = ["teather", "usemycloud"]
    const TEATHER_SRC = "https://teather.technologylearningcompany.com/v1/teather.js"
    const TEATHER_ITEM = "teather:i:"                 // teather.js's documented local copy: { value, updatedAt (ms) }
    const USEMYCLOUD_SRC = "https://usemycloud.org/sdk/v0/usemycloud.js"
    const USEMYCLOUD_HUB = "usemycloud:hub"           // the SDK's lastHub
    // Setup inside the page: AvailaBooks' ink on its buttons, and no app hosting (readers don't need it), so
    // Cloudflare asks for fewer permissions. SDKs before these options ignore them.
    const USEMYCLOUD_SETUP = { accent: "#1b2a4a", appHosting: false }
    const STATE_COLLECTION = "state"
    const POLL_MS = 5 * 60 * 1000                     // useMyCloud has no change events: look every few minutes
    const FOCUS_PULL_MS = 60 * 1000                   // and on focus, at most once a minute
    const SCRIPT_TIMEOUT_MS = 15000

    const authListeners = new Set()
    const changeListeners = new Set()
    const adapters = {}                               // provider -> adapter promise, once loading
    let active = null                                 // the signed-in provider's adapter
    let user = null
    let writes = 0                                    // account writes still out
    const writeListeners = new Set()
    let writesIdle = []                               // whenWritten() resolvers

    // ---- small helpers ----

    function storage() {
        try {
            return window.localStorage
        } catch (error) {
            return null
        }
    }

    function remembered() {
        try {
            const name = storage() && storage().getItem(PROVIDER_KEY)
            return PROVIDERS.includes(name) ? name : null
        } catch (error) {
            return null
        }
    }

    function remember(name) {
        try {
            const s = storage()
            if (!s) return
            if (name) s.setItem(PROVIDER_KEY, name)
            else s.removeItem(PROVIDER_KEY)
        } catch (error) {
            // blocked storage: signed in for this page only
        }
    }

    function fail(code, message, cause) {
        const error = new Error(message)
        error.code = code
        if (cause) error.cause = cause
        return error
    }

    function emit(listeners, value) {
        for (const listener of listeners) {
            try {
                listener(value)
            } catch (error) {
                console.error("reader-store: listener failed", error)
            }
        }
    }

    function isoTime(value) {
        const time = typeof value === "number" ? new Date(value) : new Date(String(value || ""))
        return isNaN(time) ? new Date(0).toISOString() : time.toISOString()
    }

    function splitPath(path) {
        const parts = String(path).split("/")
        return { dir: parts.slice(0, -1).join("/"), name: parts[parts.length - 1] }
    }

    function loadScript(src) {
        return new Promise((resolve, reject) => {
            const script = document.createElement("script")
            script.src = src
            script.async = true
            const timer = setTimeout(() => reject(fail("network", `Couldn't load ${src}`)), SCRIPT_TIMEOUT_MS)
            script.onload = () => {
                clearTimeout(timer)
                resolve()
            }
            script.onerror = () => {
                clearTimeout(timer)
                reject(fail("network", `Couldn't load ${src}`))
            }
            ;(document.head || document.documentElement).appendChild(script)
        })
    }

    // ---- Teather (Google Drive) ----

    async function teatherAdapter() {
        if (!window.Teather) await loadScript(TEATHER_SRC)
        const T = window.Teather
        T.init()

        function readItem(key) {
            try {
                const item = JSON.parse(storage().getItem(TEATHER_ITEM + key))
                return item && item.value !== null && item.value !== undefined ? item : null
            } catch (error) {
                return null
            }
        }

        function asItem(item) {
            return item ? { value: item.value, updatedAt: isoTime(item.updatedAt), etag: null } : null
        }

        function fileError(error) {
            if (error && error.code === "precondition_failed") return fail("conflict", "This file changed on another device.", error)
            if (error && error.code === "signed_out") return fail("signed_out", "Sign in to save your work.", error)
            return error
        }

        // teather.js before files.listDir (December 2026) can't list a folder or say a file's version:
        // folders read as empty, and files are read and saved without the version check.
        const canList = () => typeof T.files.listDir === "function"

        async function listDir(dir) {
            if (!canList()) return { files: [], folders: [] }
            try {
                return await T.files.listDir(dir)
            } catch (error) {
                if (error && error.code === "not_found") return { files: [], folders: [] }
                throw fileError(error)
            }
        }

        return {
            name: "teather",
            user() {
                const u = T.isSignedIn() ? T.user() : null
                if (!u) return null
                return {
                    id: `teather:${String(u.email).toLowerCase()}`,
                    provider: "teather",
                    label: u.name || u.email,
                    email: u.email,
                    picture: T.pictureUrl(64),
                }
            },
            ready: () => T.ready(),
            watchAuth: (fn) => T.onAuthChange(() => fn()),
            signIn: () => T.signIn(),
            signOut: () => T.signOut(),
            ai: () => null,
            state: {
                // Teather keeps its own local copy, synced on load, on focus and when online.
                async getMany(keys, { fresh = false } = {}) {
                    await T.ready()
                    if (fresh) await T.sync()
                    const items = {}
                    for (const key of keys) {
                        const item = asItem(readItem(key))
                        if (item) items[key] = item
                    }
                    return items
                },
                // Newest copy wins in Teather, so there are no conflicts to report.
                async setMany(items) {
                    return items.map(({ key, value }) => {
                        T.set(key, value)
                        return { key, ok: true, etag: null }
                    })
                },
                watch(fn) {
                    return T.onChange((event) => {
                        if (event.source !== "remote") return
                        fn({ key: event.key, item: asItem(readItem(event.key)) })
                    })
                },
            },
            files: {
                async get(path) {
                    let version
                    if (canList()) {
                        const { dir, name } = splitPath(path)
                        const file = (await listDir(dir)).files.find((f) => f.name === name)
                        if (!file) return null
                        version = file.version
                    }
                    try {
                        const blob = await T.files.get(path)
                        return { data: JSON.parse(await blob.text()), version }
                    } catch (error) {
                        if (error && error.code === "not_found") return null
                        throw fileError(error)
                    }
                },
                async put(path, data, { ifMatch } = {}) {
                    try {
                        const file = await T.files.put(path, JSON.stringify(data), {
                            contentType: "application/json",
                            ifMatch: ifMatch || undefined,
                            ifNoneMatch: ifMatch === null ? "*" : undefined,
                        })
                        return { version: file.version }
                    } catch (error) {
                        throw fileError(error)
                    }
                },
                async list(dir) {
                    const listing = await listDir(dir)
                    const prefix = dir ? `${dir}/` : ""
                    return {
                        files: listing.files.map((f) => ({ path: prefix + f.name, version: f.version, updatedAt: isoTime(f.modifiedTime) })),
                        folders: listing.folders,
                    }
                },
                async remove(path) {
                    try {
                        await T.files.remove(path)
                    } catch (error) {
                        if (!error || error.code !== "not_found") throw fileError(error)
                    }
                },
            },
        }
    }

    // ---- useMyCloud (the reader's own hub) ----

    /** State keys use ":"; collection keys allow A-Z a-z 0-9 . _ ~ -, and state keys never use "~". */
    const toDocKey = (key) => key.replace(/:/g, "~")
    const fromDocKey = (docKey) => docKey.replace(/~/g, ":")

    /** "https://cloud-hub.alice.workers.dev" → "alice" */
    function hubLabel(hub) {
        try {
            const host = new URL(hub).hostname
            const match = /^(?:cloud-hub|usemycloud-hub)\.([^.]+)\.workers\.dev$/.exec(host)
            return match ? match[1] : host
        } catch (error) {
            return String(hub)
        }
    }

    async function usemycloudAdapter() {
        const UseMyCloud = window.UseMyCloud || (await import(USEMYCLOUD_SRC)).UseMyCloud
        const scopes = ["data", "files", "ai"]
        const authFns = new Set()
        const connection = () => {
            const made = new UseMyCloud({ scopes })
            made.addEventListener("change", () => authFns.forEach((fn) => fn()))
            return made
        }
        let cloud = connection()
        // The same connection with the reader's key, once this browser has it. The SDK locks everything a client with
        // `encrypt` saves and calls one without its key disconnected, so state and unlocked files keep using `cloud`.
        let keyed = null
        let keyedFor = null
        function withKey() {
            if (!cloud.connected) return null
            if (!keyed || keyedFor !== cloud.token) {
                keyed = new UseMyCloud({ scopes, encrypt: true, notices: false })
                keyedFor = cloud.token
            }
            return keyed.encrypted && keyed.hub === cloud.hub ? keyed : null
        }
        function needKey() {
            const client = withKey()
            if (client) return client
            throw cloud.connected ? fail("locked", "Unlock your cloud to use this.") : fail("signed_out", "Connect your cloud to save your work.")
        }
        const collection = () => cloud.db.collection(STATE_COLLECTION)
        const seen = new Map()      // key -> etag last read or written, to spot other devices' changes
        let polled = 0
        let watchers = 0

        function cloudError(error) {
            if (error && (error.code === "precondition_failed" || error.status === 412)) {
                return fail("conflict", "This file changed on another device.", error)
            }
            if (error && (error.code === "not_connected" || error.code === "token_revoked" || error.status === 401)) {
                return fail("signed_out", "Connect your cloud to save your work.", error)
            }
            return error
        }

        /** Every state document: one request for most readers. */
        async function readAll() {
            let docs
            try {
                docs = await collection().all()
            } catch (error) {
                throw cloudError(error)
            }
            const items = {}
            for (const doc of docs) {
                const stored = doc.value
                const shaped = stored && typeof stored === "object" && "value" in stored && "rev" in stored
                items[fromDocKey(doc.key)] = shaped
                    ? { value: stored.value, updatedAt: isoTime(stored.updatedAt), etag: String(stored.rev) }
                    : { value: stored, updatedAt: isoTime(doc.updatedAt), etag: isoTime(doc.updatedAt) }
            }
            polled = Date.now()
            return items
        }

        let poll = null
        async function pollChanges(fn) {
            if (!cloud.connected || poll) return poll
            poll = (async () => {
                try {
                    const items = await readAll()
                    for (const [key, item] of Object.entries(items)) {
                        if (seen.has(key) && seen.get(key) !== item.etag) fn({ key, item })
                        seen.set(key, item.etag)
                    }
                    for (const key of [...seen.keys()]) {
                        if (!(key in items) && seen.get(key) !== null) {
                            seen.set(key, null)
                            fn({ key, item: null })
                        }
                    }
                } catch (error) {
                    // offline or signed out: the next look tries again
                } finally {
                    poll = null
                }
            })()
            return poll
        }

        function newRev() {
            return cloud.db.newKey()
        }

        return {
            name: "usemycloud",
            user() {
                if (!cloud.connected) return null
                return { id: `usemycloud:${cloud.hub}`, provider: "usemycloud", label: hubLabel(cloud.hub), picture: null, hub: cloud.hub }
            },
            ready: () => Promise.resolve(),
            watchAuth(fn) {
                authFns.add(fn)
                return () => authFns.delete(fn)
            },
            signIn: ({ hub, setupInto } = {}) => setupInto
                ? cloud.setUp({ into: setupInto, ...USEMYCLOUD_SETUP })
                : cloud.connect(hub || undefined),
            signOut() {
                keyed = null
                return cloud.disconnect()
            },
            ai() {
                if (!cloud.connected || !cloud.grantedScopes.includes("ai")) return null
                return Object.freeze({ chat: (messages, options = {}) => cloud.ai.chat(messages, options) })
            },
            state: {
                async getMany(keys) {
                    const all = await readAll()
                    const items = {}
                    for (const key of keys) {
                        if (all[key]) items[key] = all[key]
                        seen.set(key, all[key] ? all[key].etag : null)
                    }
                    return items
                },
                // The hub has no conditional writes for values, so each document carries a revision:
                // a write whose ifMatch isn't the current revision comes back as a conflict.
                async setMany(items) {
                    const current = await readAll()
                    const results = []
                    for (const item of items) {
                        const now = current[item.key] || null
                        if ((now ? now.etag : null) !== (item.ifMatch ?? null)) {
                            results.push({ key: item.key, conflict: true, current: now })
                            continue
                        }
                        const rev = newRev()
                        const updatedAt = item.updatedAt || new Date().toISOString()
                        try {
                            await collection().put(toDocKey(item.key), { value: item.value, updatedAt, rev })
                        } catch (error) {
                            const reason = cloudError(error)
                            // a value the hub refuses (too large, say) won't succeed on a retry; anything else will
                            if (reason !== error || !(error && error.status >= 400 && error.status < 500)) throw reason
                            results.push({ key: item.key, error: error.code || "refused" })
                            continue
                        }
                        seen.set(item.key, rev)
                        results.push({ key: item.key, ok: true, etag: rev })
                    }
                    return results
                },
                watch(fn) {
                    watchers += 1
                    const look = () => {
                        if (document.visibilityState !== "hidden") pollChanges(fn)
                    }
                    const onFocus = () => {
                        if (Date.now() - polled > FOCUS_PULL_MS) look()
                    }
                    const timer = setInterval(look, POLL_MS)
                    window.addEventListener("focus", onFocus)
                    return () => {
                        watchers -= 1
                        clearInterval(timer)
                        window.removeEventListener("focus", onFocus)
                    }
                },
            },
            files: filesOf(() => cloud),
            locked: {
                get open() {
                    return withKey() !== null
                },
                // The SDK that brought `offers` is the first whose other tabs follow a new connection. Before it, a tab
                // left with the replaced token deleted the new one.
                get canStart() {
                    return Boolean(cloud.connected && !cloud.sharedComputer && cloud.offers)
                },
                // connect() opens its pop-up at once, or the browser would block it
                unlock() {
                    const client = new UseMyCloud({ scopes, encrypt: true, notices: false })
                    return client.connect(cloud.hub).then(() => {
                        // connecting again replaced this browser's token: carry on with the new one
                        cloud = connection()
                        keyed = client
                        keyedFor = cloud.token
                        authFns.forEach((fn) => fn())
                    })
                },
                files: {
                    ...filesOf(needKey),
                    async all(prefix) {
                        try {
                            return (await everyFile(cloud, prefix)).map((f) => ({ path: f.path, version: f.etag, size: f.size }))
                        } catch (error) {
                            throw cloudError(error)
                        }
                    },
                },
            },
        }

        async function everyFile(client, prefix) {
            const files = []
            let cursor
            do {
                const page = await client.files.list({ prefix, cursor })
                files.push(...(page.files || []))
                cursor = page.cursor
            } while (cursor)
            return files
        }

        /** The files interface over the client `use()` gives, which may throw. */
        function filesOf(use) {
            return {
                async get(path) {
                    try {
                        const client = use()
                        // the version first: a newer file read with it only makes the next put retry
                        const listing = await client.files.list({ prefix: path })
                        const file = (listing.files || []).find((f) => f.path === path)
                        if (!file) return null
                        const blob = await client.files.download(path)
                        return { data: JSON.parse(await blob.text()), version: file.etag }
                    } catch (error) {
                        if (error && (error.code === "not_found" || error.status === 404)) return null
                        throw cloudError(error)
                    }
                },
                async put(path, data, { ifMatch } = {}) {
                    try {
                        const file = await use().files.upload(path, JSON.stringify(data), {
                            contentType: "application/json",
                            ifMatch: ifMatch || undefined,
                            ifNoneMatch: ifMatch === null ? "*" : undefined,
                        })
                        return { version: file.etag }
                    } catch (error) {
                        throw cloudError(error)
                    }
                },
                async list(dir) {
                    const prefix = dir ? `${dir}/` : ""
                    const files = []
                    const folders = new Set()
                    try {
                        for (const f of await everyFile(use(), prefix)) {
                            const rest = f.path.slice(prefix.length)
                            if (rest.includes("/")) folders.add(rest.split("/")[0])
                            else files.push({ path: f.path, version: f.etag, updatedAt: isoTime(f.uploaded) })
                        }
                    } catch (error) {
                        throw cloudError(error)
                    }
                    return { files, folders: [...folders].sort() }
                },
                async remove(path) {
                    try {
                        await use().files.delete(path)
                    } catch (error) {
                        if (!error || (error.code !== "not_found" && error.status !== 404)) throw cloudError(error)
                    }
                },
            }
        }
    }

    // ---- choosing a provider ----

    const FACTORIES = { teather: teatherAdapter, usemycloud: usemycloudAdapter }
    let unwatchState = null

    function load(name) {
        if (!FACTORIES[name]) return Promise.reject(fail("unknown_provider", `Unknown provider "${name}"`))
        if (!adapters[name]) {
            adapters[name] = FACTORIES[name]().catch((error) => {
                delete adapters[name]      // let a later click try again
                throw error
            })
            adapters[name].then((adapter) => adapter.watchAuth(() => refreshUser(adapter)), () => {})
        }
        return adapters[name]
    }

    function sameUser(a, b) {
        return JSON.stringify(a) === JSON.stringify(b)
    }

    /** The adapter's sign-in changed (here, in another tab, or the hub removed access). */
    function refreshUser(adapter) {
        if (active && active !== adapter) return
        const next = adapter.user()
        if (next) activate(adapter)
        else if (active === adapter) deactivate()
    }

    function activate(adapter) {
        const next = adapter.user()
        const changed = active !== adapter || !sameUser(user, next)
        if (active !== adapter) {
            if (unwatchState) unwatchState()
            unwatchState = adapter.state.watch((change) => emit(changeListeners, change))
        }
        active = adapter
        user = next
        remember(adapter.name)
        if (changed) emit(authListeners, user)
    }

    function deactivate() {
        if (unwatchState) unwatchState()
        unwatchState = null
        const had = active !== null
        active = null
        user = null
        remember(null)
        if (had) emit(authListeners, null)
    }

    function requireActive() {
        if (!active) throw fail("signed_out", "Sign in to save your work.")
        return active
    }

    async function signIn(name, options = {}) {
        if (!PROVIDERS.includes(name)) throw fail("unknown_provider", `Unknown provider "${name}"`)
        const adapter = await load(name)
        // one place at a time: leaving the other keeps its data there
        if (active && active !== adapter) await signOut()
        await adapter.signIn(options)
        if (!adapter.user()) throw fail("cancelled", "Sign-in didn't finish.")
        activate(adapter)
        return user
    }

    async function signOut() {
        const adapter = active
        deactivate()
        if (adapter) await adapter.signOut()
    }

    // a remembered provider comes back on load; with none, nothing is fetched
    const ready = (async () => {
        const name = remembered()
        if (!name) return null
        try {
            const adapter = await load(name)
            await adapter.ready().catch(() => {})
            if (adapter.user()) activate(adapter)
            else remember(null)
        } catch (error) {
            console.warn(`reader-store: couldn't load ${name}; using this browser's copy`, error)
        }
        return user
    })()

    // ---- writes still out (save-status.js shows them) ----

    function emitWrites() {
        for (const listener of writeListeners) {
            try {
                listener(writes)
            } catch (error) {
                console.error("reader-store: writes listener failed", error)
            }
        }
        if (writes === 0) {
            const resolvers = writesIdle
            writesIdle = []
            resolvers.forEach((resolve) => resolve())
        }
    }

    /** Counts one account write while it's out. */
    async function tracked(write) {
        writes++
        emitWrites()
        try {
            return await write()
        } finally {
            writes--
            emitWrites()
        }
    }

    window.readerStore = Object.freeze({
        get provider() {
            return active ? active.name : null
        },
        get user() {
            return user
        },
        get ai() {
            return active ? active.ai() : null
        },
        get lastHub() {
            try {
                return (storage() && storage().getItem(USEMYCLOUD_HUB)) || null
            } catch (error) {
                return null
            }
        },
        ready,
        onAuthChange(fn) {
            authListeners.add(fn)
            return () => authListeners.delete(fn)
        },
        prepare: (name) => load(name).then(() => {}),
        signIn,
        signOut,
        state: Object.freeze({
            getMany: async (keys, options) => requireActive().state.getMany(keys, options || {}),
            setMany: (items) => tracked(async () => requireActive().state.setMany(items)),
            onChange(fn) {
                changeListeners.add(fn)
                return () => changeListeners.delete(fn)
            },
        }),
        files: Object.freeze({
            get: async (path) => requireActive().files.get(path),
            put: (path, data, options) => tracked(async () => requireActive().files.put(path, data, options || {})),
            list: async (dir) => requireActive().files.list(dir || ""),
            remove: (path) => tracked(async () => requireActive().files.remove(path)),
        }),
        get locked() {
            const locked = active && active.locked
            if (!locked) return null
            return {
                get open() {
                    return locked.open
                },
                get canStart() {
                    return locked.canStart
                },
                unlock: () => locked.unlock(),
                files: {
                    get: (path) => locked.files.get(path),
                    put: (path, data, options) => tracked(() => locked.files.put(path, data, options || {})),
                    remove: (path) => tracked(() => locked.files.remove(path)),
                    all: (prefix) => locked.files.all(prefix),
                },
            }
        },
        get writes() {
            return writes
        },
        onWrites(fn) {
            writeListeners.add(fn)
            return () => writeListeners.delete(fn)
        },
        whenWritten: () => (writes === 0 ? Promise.resolve() : new Promise((resolve) => writesIdle.push(resolve))),
    })
})()
