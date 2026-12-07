# Storing reader state

Book pages keep small bits of per-reader state: the skills a reader marked as known, their font zoom, and whatever comes next. Store these with `window.syncedStorage` (`dev/synced-storage.js`), not `localStorage` directly.

- **Free readers:** values stay in this browser's `localStorage`.
- **Signed-in readers with the `sync` entitlement:** the same values are also saved to their account, so they follow the login to other browsers and devices. Where the account copy lives depends on the account:
  - **Free (Google) accounts:** in the reader's own Teather folder (`state.json` in their Google Drive). Book pages on availabooks.org addresses reach it through a hidden iframe, `https://app.availabooks.org/teather-bridge`, which is already signed in to Teather. Values kept in the app before are moved over the first time and then removed from the app.
  - **AvailaBooks accounts, and pages where the bridge can't be used** (a book outside availabooks.org, or Teather signed in as someone else): in the Pro app at `/api/state`, which stores `users/{id}/state/{key}.json` in R2.

A new feature needs no server change. Define a store and use it.

## Using it

```js
const store = window.syncedStorage.define("bookmarks:js", {
    initial: () => [],        // value when nothing is stored
    merge: "union",           // how two versions combine (below)
    validate: Array.isArray,  // optional: invalid values are refused, and bad stored data falls back to initial()
})

store.get()                   // current value, synchronously
store.set([...store.get(), "ch3"])
store.update((marks) => marks.filter((m) => m !== "ch3"))
store.subscribe((marks) => redraw(marks))   // the value changed under the page (see below)
await store.ready             // resolves once the account copy has loaded (at once for free readers)
```

`subscribe` fires when the value changes from outside the page:
- the account copy loads after sign-in,
- the reader signs out,
- another tab changes the value.

It does not fire for the page's own `set()` calls.

`synced-storage.js` loads before `system.js` and every chapter module, so any of them can call `define` right away.

## Keys

A key is `feature` or `feature:scope`.

- **Feature name:** lowercase letters, digits and `-`, starting with a letter.
- **Scope parts:** letters, digits, `_` and `-`.
- **Length:** at most 128 characters.

Examples:
- `learner-known:js` (one value per book),
- `book-settings` (one value for every book).

`define` throws on anything else. `app/src/r2/paths.ts` `isValidStateKey` applies the same rule on the server.

## Choosing a merge rule

A merge happens when two versions of a value meet:
- when a reader signs in, the work they did while signed out is folded into the account;
- when two devices edit the same key before seeing each other's change.

| `merge` | Result | Use for |
|---|---|---|
| `"union"` | Every item in either array (the account's order first). | Sets where losing an entry is worse than keeping one, such as checked skills. |
| `"newest"` (default) | The version saved most recently. | Settings, such as font zoom. |
| `"account"` | The account's version whenever it has one. | Values the reader shouldn't override from a new browser. |
| `(local, account) => value` | Whatever the function returns. | Anything else. |

With `union`, unchecking an item on one device can come back if another device still has it. Use a custom merge if removals must stick.

## Limits and options

- **Size:** a stored value must be 64 KB or less (serialized). The server refuses anything larger; the value stays in this browser only.
- **Key count:** each user can hold up to 500 keys.
- **`storage: "session"`:** keeps the value in `sessionStorage` for this tab only. Session stores never sync.
- **`debounceMs`** (default 2000): how long after the last `set()` the account write goes out. Pending writes are also sent when the page is hidden or closed.

## Sign-in and sign-out

Each browser keeps two copies of every value:
- **anonymous**, under the bare key;
- **signed-in**, under `u:<userId>:<key>`.

On sign-out, the signed-in copy is deleted from the browser, so a shared lab computer doesn't keep the last student's data, and the page goes back to the anonymous copy. `system.js` tells the store who is reading by calling `syncedStorage.setUser()` whenever `/api/auth/me` answers.

Who gets `sync` is decided in one place, `app/src/users/entitlements.ts` `hasEntitlement`. Today that's every signed-in user; billing will plug in there.
