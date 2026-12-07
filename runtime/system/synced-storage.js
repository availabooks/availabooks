// Synced storage: a small key/value store for reader state (skills a reader
// marked as known, font zoom, RECAP results, and whatever comes next).
// Signed-out readers keep it in this browser's localStorage. A reader who
// signed in through the reader store (reader-store.js: their Google Drive via
// Teather, or their own useMyCloud hub) gets the same values mirrored to that
// account copy, so they follow them to other browsers and devices.
//
//     const store = syncedStorage.define("learner-known:js", {
//         initial: () => [],
//         merge: "union",      // "union" | "newest" | "account" | (local, account) => merged
//     })
//     store.get()              // current value, synchronously
//     store.set(value)         // saves here now; queues the account write when signed in
//     store.subscribe(fn)      // fn(value) when the value changes under the page
//     await store.refresh()    // pulls the account copy now (another device may have changed it);
//                              // resolves { value, fromAccount }, rejects when the account can't be reached
//
// Saving status, for save-status.js (every store on the page together):
//     syncedStorage.pending()      // how many keys haven't reached the account yet (0 signed out)
//     syncedStorage.onPending(fn)  // fn({ pending, failed }) when that changes or a save fails
//     await syncedStorage.whenSaved()  // sends them now; true once none is left, false when the account can't be reached
//
// Keys look like "feature" or "feature:scope" (lowercase feature name, then
// letters, digits, "_" or "-").
//
// Each browser keeps two copies:
//   - the anonymous copy under the bare key ("learner-known:js"), always here;
//   - the signed-in copy under "u:<userId>:<key>", a cache of the account.
// On sign-in, whatever the reader did while signed out is merged into the
// account, so their work carries over. On sign-out, the signed-in copy is
// deleted, so a shared lab computer doesn't keep the last student's data, and
// the page goes back to the anonymous copy.
//
// Loaded by template.html after reader-store.js, whose sign-ins it follows.
(function () {
    "use strict"

    const META = "synced-storage:meta"          // per key: { updatedAt, etag?, dirty?, adoptedAt? }
    const LAST_USER = "synced-storage:user"     // last signed-in id, so a reload shows their copy at once
    const KEY_PATTERN = /^[a-z][a-z0-9-]*(:[_a-zA-Z0-9][_a-zA-Z0-9-]*)*$/
    const BATCH_MAX = 25
    const MERGES = ["union", "newest", "account"]
    const READY_TIMEOUT_MS = 8000               // refresh() stops waiting for a remembered sign-in after this

    const stores = new Map()                    // key -> record
    let userId = null                           // whose copy is active, or null for anonymous
    let confirmed = false                       // true once the reader store has said who this is
    let pushTimer = null
    let pushing = null                          // the account write in progress; the next one waits for it
    let lastPushFailed = false                  // the account couldn't be reached on the last try
    const pendingListeners = new Set()
    let pendingScheduled = false
    const pullKeys = new Set()
    let pullScheduled = false

    // ---- browser storage (every access guarded: private windows, blocked storage) ----

    function area(kind) {
        try {
            return kind === "session" ? window.sessionStorage : window.localStorage
        } catch (error) {
            return null
        }
    }

    function readJson(storage, name) {
        try {
            const raw = storage ? storage.getItem(name) : null
            return raw === null ? undefined : JSON.parse(raw)
        } catch (error) {
            return undefined
        }
    }

    function writeJson(storage, name, value) {
        try {
            if (!storage) return
            if (value === undefined) storage.removeItem(name)
            else storage.setItem(name, JSON.stringify(value))
        } catch (error) {
            // full or blocked: the in-memory value still lasts for this page
        }
    }

    function userPrefix(id) {
        return `u:${id}:`
    }

    /** Where a store's active copy lives: the signed-in copy only for local stores. */
    function localName(key, kind, id = userId) {
        return id && kind === "local" ? userPrefix(id) + key : key
    }

    function metaName(id = userId) {
        return id ? userPrefix(id) + META : META
    }

    function readMeta(id = userId) {
        const meta = readJson(area("local"), metaName(id))
        return meta && typeof meta === "object" ? meta : {}
    }

    function updateMeta(key, fields, id = userId) {
        const meta = readMeta(id)
        meta[key] = { ...meta[key], ...fields }
        writeJson(area("local"), metaName(id), meta)
        if ("dirty" in fields) emitPending()
        return meta[key]
    }

    // ---- saving status ----

    /**
     * Keys of the signed-in copy that haven't reached the account yet. A key
     * waiting on a conflict only another book's page can merge isn't counted:
     * this page can't send it, and it stays safe in this browser until then.
     */
    function pendingCount() {
        if (!userId) return 0
        return Object.values(readMeta()).filter(sendable).length
    }

    function sendable(entry) {
        return Boolean(entry && entry.dirty && !entry.waiting)
    }

    /** Tells onPending() listeners, once per tick however many keys changed. */
    function emitPending() {
        if (pendingScheduled || pendingListeners.size === 0) return
        pendingScheduled = true
        queueMicrotask(() => {
            pendingScheduled = false
            const status = { pending: pendingCount(), failed: lastPushFailed }
            for (const listener of pendingListeners) {
                try {
                    listener(status)
                } catch (error) {
                    console.error("synced-storage: pending listener failed", error)
                }
            }
        })
    }

    /** Sends whatever is waiting now. Resolves true once nothing is, false when the account can't be reached. */
    async function whenSaved() {
        clearTimeout(pushTimer)
        pushTimer = null
        // a merge after a conflict needs one more round
        for (let round = 0; round < 3 && pendingCount() > 0; round++) {
            if (!(await push(false))) return false
        }
        return pendingCount() === 0
    }

    // ---- merging ----

    function sameValue(a, b) {
        return JSON.stringify(a) === JSON.stringify(b)
    }

    /**
     * Merges two versions of a value. Each side is { value, updatedAt }, or
     * null when that side has nothing.
     */
    function merge(record, local, account) {
        if (!account) return local ? local.value : record.initial()
        if (!local) return account.value
        const rule = record.merge
        if (typeof rule === "function") return rule(local.value, account.value)
        if (rule === "account") return account.value
        if (rule === "union" && Array.isArray(local.value) && Array.isArray(account.value)) {
            const seen = new Set(account.value.map((item) => JSON.stringify(item)))
            return [...account.value, ...local.value.filter((item) => !seen.has(JSON.stringify(item)))]
        }
        // "newest" (and "union" over values that aren't arrays)
        return (local.updatedAt || "") > (account.updatedAt || "") ? local.value : account.value
    }

    // ---- stores ----

    function valid(record, value) {
        if (value === undefined) return false
        try {
            return record.validate ? Boolean(record.validate(value)) : true
        } catch (error) {
            return false
        }
    }

    function loadValue(record) {
        const stored = readJson(area(record.storage), localName(record.key, record.storage))
        return valid(record, stored) ? stored : record.initial()
    }

    /** True when this store's writes should reach the account copy. */
    function mirrored(record) {
        return userId !== null && record.storage === "local"
    }

    /** Sets the page's value and tells subscribers, when it actually changed. */
    function notify(record, value) {
        if (sameValue(value, record.value)) return
        record.value = value
        for (const listener of record.listeners) {
            try {
                listener(value)
            } catch (error) {
                console.error("synced-storage: subscriber failed", error)
            }
        }
    }

    /** Writes the active copy and its metadata; doesn't touch record.value. */
    function persist(record, value, fields) {
        writeJson(area(record.storage), localName(record.key, record.storage), value)
        if (record.storage === "local") updateMeta(record.key, fields)
    }

    function settle(record) {
        if (record.resolveReady) {
            record.resolveReady(record.value)
            record.resolveReady = null
        }
    }

    function define(key, options = {}) {
        if (stores.has(key)) return stores.get(key).handle
        if (!KEY_PATTERN.test(key) || key.length > 128) {
            throw new Error(`synced-storage: invalid key "${key}"`)
        }
        const mergeRule = options.merge ?? "newest"
        if (typeof mergeRule !== "function" && !MERGES.includes(mergeRule)) {
            throw new Error(`synced-storage: unknown merge "${mergeRule}" for "${key}"`)
        }
        const initial = typeof options.initial === "function" ? options.initial : () => options.initial ?? null

        const record = {
            key,
            initial,
            merge: mergeRule,
            validate: options.validate,
            storage: options.storage === "session" ? "session" : "local",
            debounceMs: options.debounceMs ?? 2000,
            listeners: new Set(),
            value: undefined,
            resolveReady: null,
        }
        record.value = loadValue(record)
        const ready = new Promise((resolve) => { record.resolveReady = resolve })

        record.handle = Object.freeze({
            key,
            ready,
            get: () => record.value,
            set: (value) => set(record, value),
            update: (fn) => set(record, fn(record.value)),
            refresh: () => refresh(record, ready),
            subscribe(listener) {
                record.listeners.add(listener)
                return () => record.listeners.delete(listener)
            },
        })
        stores.set(key, record)

        if (confirmed && mirrored(record)) queuePull(key)
        else if (confirmed || record.storage !== "local") settle(record)
        // otherwise ready waits for setUser()/settle()
        return record.handle
    }

    /**
     * Pulls one store's account copy now, for a page that knows another
     * device may have changed it. Signed out, it rereads this browser's copy.
     * @param {object} record - The store's record.
     * @param {Promise} ready - The store's ready promise.
     * @returns {Promise<{value: *, fromAccount: boolean}>} Rejects when the account copy can't be reached.
     */
    async function refresh(record, ready) {
        if (record.storage !== "local") return { value: record.value, fromAccount: false }
        // ready waits for a remembered sign-in, which may never come back
        let timer
        await Promise.race([ready, new Promise((resolve) => { timer = setTimeout(resolve, READY_TIMEOUT_MS) })])
        clearTimeout(timer)
        if (!confirmed || !mirrored(record)) {
            notify(record, loadValue(record))
            return { value: record.value, fromAccount: false }
        }
        if (!(await pull([record.key], { fresh: true }))) {
            throw new Error("synced-storage: couldn't reach the account copy")
        }
        return { value: record.value, fromAccount: true }
    }

    function set(record, value) {
        if (!valid(record, value)) {
            console.warn(`synced-storage: ignored an invalid value for "${record.key}"`, value)
            return
        }
        record.value = value
        const updatedAt = new Date().toISOString()
        if (mirrored(record)) {
            // dirty even before the reader store confirms the user; push() waits for that
            persist(record, value, { updatedAt, dirty: true, waiting: false })
            schedulePush(record.debounceMs)
        } else {
            persist(record, value, { updatedAt })
        }
    }

    // ---- talking to the reader store ----

    /** fresh: another device may have just changed these keys, so look past any cache. */
    function fetchStates(keys, fresh = false) {
        return window.readerStore.state.getMany(keys, { fresh })
    }

    function postBatch(items) {
        return window.readerStore.state.setMany(items)
    }

    // ---- pulling the account copy (sign-in, page load, stores defined later) ----

    function queuePull(key) {
        pullKeys.add(key)
        if (pullScheduled) return
        pullScheduled = true
        // one request for every store defined in the same tick
        queueMicrotask(() => {
            pullScheduled = false
            const keys = [...pullKeys]
            pullKeys.clear()
            for (let i = 0; i < keys.length; i += BATCH_MAX) pull(keys.slice(i, i + BATCH_MAX))
        })
    }

    /** Returns true when it reached the account copy. */
    async function pull(keys, { fresh = false } = {}) {
        const forUser = userId
        let items = null
        try {
            items = await fetchStates(keys, fresh)
        } catch (error) {
            console.warn("synced-storage: couldn't load the account copy; using this browser's", error)
        }
        let needsPush = false
        for (const key of keys) {
            const record = stores.get(key)
            if (!record) continue
            if (items && userId === forUser) {
                needsPush = adopt(record, items[key] || null) || needsPush
            }
            settle(record)
        }
        if (needsPush) schedulePush(0)
        return Boolean(items) && userId === forUser
    }

    /**
     * Folds this browser's versions into the account's for one store and
     * makes the result the page's value. Returns true when it differs from
     * the account and needs pushing.
     */
    function adopt(record, account) {
        const meta = readMeta()[record.key] || {}
        const now = new Date().toISOString()

        // edits made while signed in that haven't reached the account yet
        let merged = account
        if (meta.dirty) {
            const pending = { value: record.value, updatedAt: meta.updatedAt }
            merged = { value: merge(record, pending, account), updatedAt: meta.updatedAt || now }
        }

        // work done while signed out that this account hasn't taken in yet
        let adoptedAt = meta.adoptedAt || ""
        const anonymous = readMeta(null)[record.key]
        if (anonymous && anonymous.updatedAt > adoptedAt) {
            const anonValue = readJson(area("local"), record.key)
            if (valid(record, anonValue)) {
                const signedOut = { value: anonValue, updatedAt: anonymous.updatedAt }
                merged = { value: merge(record, signedOut, merged), updatedAt: now }
            }
            adoptedAt = now
        }

        let value = merged ? merged.value : record.initial()
        if (!valid(record, value)) value = record.initial()
        const dirty = merged !== account && !sameValue(value, account ? account.value : undefined)

        persist(record, value, {
            updatedAt: dirty ? merged.updatedAt : (account ? account.updatedAt : now),
            etag: account ? account.etag : null,
            dirty,
            adoptedAt,
            waiting: false,
        })
        notify(record, value)
        return dirty
    }

    // ---- pushing local changes ----

    function schedulePush(delay) {
        clearTimeout(pushTimer)
        pushTimer = setTimeout(() => {
            pushTimer = null
            push(false)
        }, delay)
    }

    /**
     * Sends every dirty key of the signed-in copy, including keys whose store
     * isn't on this page (a change made in another book). A conflict on one of
     * those waits for a page that defines it, since only that page can merge.
     * One write at a time: a push asked for while another is out runs after
     * it, so the same etag is never sent twice. The keepalive push as the
     * page goes away doesn't wait. Resolves false when the account couldn't
     * be reached.
     */
    function push(keepalive, retry = true) {
        if (keepalive) return send(true, retry)
        const run = (pushing || Promise.resolve()).then(() => send(false, retry))
        const settled = run.finally(() => {
            if (pushing === settled) pushing = null
        })
        pushing = settled
        return settled
    }

    async function send(keepalive, retry) {
        if (!confirmed || !userId) return true
        const forUser = userId
        const meta = readMeta(forUser)
        for (const [key, entry] of Object.entries(meta)) {
            // nothing kept here to send (storage cleared under it): nothing to wait for
            if (sendable(entry) && readJson(area("local"), localName(key, "local", forUser)) === undefined) {
                updateMeta(key, { dirty: false }, forUser)
            }
        }
        const items = Object.entries(readMeta(forUser))
            .filter(([, entry]) => sendable(entry))
            .map(([key, entry]) => ({
                key,
                value: readJson(area("local"), localName(key, "local", forUser)),
                updatedAt: entry.updatedAt,
                ifMatch: entry.etag ?? null,
            }))
            .filter((item) => item.value !== undefined)

        let retryNeeded = false
        for (let i = 0; i < items.length; i += BATCH_MAX) {
            const chunk = items.slice(i, i + BATCH_MAX)
            let results
            try {
                results = await postBatch(chunk)
            } catch (error) {
                if (!keepalive) {
                    console.warn("synced-storage: couldn't save to the account; will retry", error)
                    lastPushFailed = true
                    emitPending()
                }
                return false
            }
            if (userId !== forUser) return true
            for (const result of results) {
                const sent = chunk.find((item) => item.key === result.key)
                if (sent) retryNeeded = handleResult(result, sent) || retryNeeded
            }
        }
        if (lastPushFailed && !keepalive) {
            lastPushFailed = false
            emitPending()
        }
        if (retryNeeded && retry && !keepalive) push(false, false)
        return true
    }

    /** Applies one batch result. Returns true when a merged value needs resending. */
    function handleResult(result, sent) {
        if (result.ok) {
            // edited again while the request was out: stays dirty for the next push
            const entry = readMeta()[result.key] || {}
            updateMeta(result.key, { etag: result.etag ?? null, dirty: entry.updatedAt !== sent.updatedAt })
            return false
        }
        if (result.conflict) {
            const record = stores.get(result.key)
            if (!record) {
                updateMeta(result.key, { waiting: true })
                return false
            }
            const current = result.current
            const value = merge(record, { value: sent.value, updatedAt: sent.updatedAt }, current)
            const dirty = !sameValue(value, current ? current.value : undefined)
            persist(record, value, {
                updatedAt: dirty ? new Date().toISOString() : current.updatedAt,
                etag: current ? current.etag : null,
                dirty,
            })
            notify(record, value)
            return dirty
        }
        // a value the account refuses (too large, say) won't succeed on a retry
        console.warn(`synced-storage: the account refused "${result.key}": ${result.error}`)
        updateMeta(result.key, { dirty: false })
        return false
    }

    function flushOnLeave() {
        if (!pushTimer) return
        clearTimeout(pushTimer)
        pushTimer = null
        push(true)
    }

    // ---- who is reading ----

    function removeUserCopy(id) {
        const storage = area("local")
        if (!storage) return
        const prefix = userPrefix(id)
        try {
            const doomed = []
            for (let i = 0; i < storage.length; i++) {
                const name = storage.key(i)
                if (name && name.startsWith(prefix)) doomed.push(name)
            }
            for (const name of doomed) storage.removeItem(name)
        } catch (error) {
            // blocked storage: nothing was kept to remove
        }
    }

    /** Tells the store who is reading: the reader store's user, or null when signed out. */
    function setUser(user) {
        const next = user && user.id ? String(user.id) : null
        const previous = userId
        const firstAnswer = !confirmed
        confirmed = true

        try {
            if (next) window.localStorage.setItem(LAST_USER, next)
            else window.localStorage.removeItem(LAST_USER)
        } catch (error) {
            // blocked storage
        }

        if (previous !== next) {
            // signed out, or a different account: drop the old copy from this browser
            if (previous) removeUserCopy(previous)
            userId = next
            for (const record of stores.values()) notify(record, loadValue(record))
        }

        for (const record of stores.values()) {
            if (mirrored(record) && (previous !== next || firstAnswer)) queuePull(record.key)
            else settle(record)
        }
        lastPushFailed = false
        emitPending()
        // edits from an earlier page that never reached the account go now
        if (next && pendingCount() > 0) schedulePush(0)
    }

    /** No reader store on this page: keep this browser's copy. */
    function settleAll() {
        confirmed = true
        for (const record of stores.values()) settle(record)
    }

    // A reload while signed in shows the account copy right away; setUser()
    // confirms (or clears) it once the reader store is back.
    try {
        userId = window.localStorage.getItem(LAST_USER) || null
    } catch (error) {
        userId = null
    }

    // another tab changed a value this page shows
    window.addEventListener("storage", (event) => {
        if (!event.key) return
        for (const record of stores.values()) {
            if (record.storage === "local" && event.key === localName(record.key, "local")) {
                notify(record, loadValue(record))
            }
        }
    })

    document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "hidden") flushOnLeave()
    })
    window.addEventListener("pagehide", flushOnLeave)

    const readerStore = window.readerStore
    if (readerStore) {
        readerStore.onAuthChange(setUser)
        readerStore.ready.then(() => setUser(readerStore.user), settleAll)
        // another device changed a key in the reader's account
        readerStore.state.onChange(({ key, item }) => {
            const record = stores.get(key)
            if (record && confirmed && mirrored(record) && adopt(record, item)) schedulePush(record.debounceMs)
        })
    } else {
        settleAll()
    }

    window.syncedStorage = Object.freeze({
        define,
        flush: () => push(false),
        pending: pendingCount,
        whenSaved,
        onPending(fn) {
            pendingListeners.add(fn)
            return () => pendingListeners.delete(fn)
        },
    })
})()
