// Tests js/drafts.js against a stand-in GitHub client that keeps real commit history (parents, trees, refs), so
// merge bases, fast-forwards and races behave as on GitHub.
//   node --test tests/

import test from "node:test";
import assert from "node:assert/strict";
import {
  addToManuscript,
  branchLabel,
  combineFiles,
  draftBranchFor,
  draftOwner,
  draftStatus,
  editionName,
  ensureDraft,
  isCoauthorsDraft,
  restoreVersion,
  syncDraft,
  tagEdition,
  versions,
} from "../js/drafts.js";

/** A repository's history: blobs are their text, trees are path -> blob, commits have parents. */
export function fakeRepo() {
  let n = 0;
  const id = (kind) => (kind === "tree" ? "e" : "c") + (++n).toString(16).padStart(39, "0");
  const trees = new Map(); // sha -> { path: { sha, mode } }
  const commits = new Map(); // sha -> { tree, parents, message, date }
  const refs = new Map(); // heads/x or tags/x -> sha
  const pulls = [];
  const hooks = { beforeMove: null };
  let clock = Date.parse("2026-12-01T00:00:00Z");

  const blob = (text) => `b-${text}`;
  function makeTree(files) {
    const sha = id("tree");
    trees.set(sha, structuredClone(files));
    return sha;
  }
  function makeCommit(files, parents, message = "save") {
    const sha = id("commit");
    clock += 60_000;
    commits.set(sha, { tree: makeTree(files), parents, message, date: new Date(clock).toISOString() });
    return sha;
  }
  const filesOf = (commit) => trees.get(commits.get(commit).tree);
  function ancestors(sha) {
    const seen = new Set();
    const stack = [sha];
    while (stack.length) {
      const next = stack.pop();
      if (seen.has(next)) continue;
      seen.add(next);
      stack.push(...commits.get(next).parents);
    }
    return seen;
  }
  /** Saves files on a branch as one commit (text: put; null: delete). */
  function save(branch, change, message) {
    const head = refs.get(`heads/${branch}`);
    const files = head ? structuredClone(filesOf(head)) : {};
    for (const [path, text] of Object.entries(change)) {
      if (text === null) delete files[path];
      else files[path] = { sha: blob(text), mode: "100644" };
    }
    const sha = makeCommit(files, head ? [head] : [], message);
    refs.set(`heads/${branch}`, sha);
    return sha;
  }
  const textOf = (branch, path) => filesOf(refs.get(`heads/${branch}`))[path]?.sha.replace(/^b-/, "") ?? null;

  const gh = {
    async headSha(_repo, branch) {
      return refs.get(`heads/${branch}`) || null;
    },
    async setBranch(_repo, branch, sha) {
      refs.set(`heads/${branch}`, sha);
    },
    async commit(_repo, sha) {
      const c = commits.get(sha);
      return { sha, tree: { sha: c.tree }, parents: c.parents.map((p) => ({ sha: p })), committer: { date: c.date } };
    },
    async treeFiles(_repo, sha) {
      return { commitSha: sha, treeSha: commits.get(sha).tree, files: structuredClone(filesOf(sha)) };
    },
    async compare(_repo, base, head) {
      const b = refs.get(`heads/${base}`) || base;
      const h = refs.get(`heads/${head}`) || head;
      const fromBase = ancestors(b);
      const fromHead = ancestors(h);
      const onlyHead = [...fromHead].filter((c) => !fromBase.has(c));
      const onlyBase = [...fromBase].filter((c) => !fromHead.has(c));
      // the merge base: a common ancestor none of whose descendants are common
      const common = [...fromHead].filter((c) => fromBase.has(c));
      const mergeBase = common.find((c) => !common.some((d) => d !== c && ancestors(d).has(c)));
      const before = filesOf(mergeBase);
      const after = filesOf(h);
      const files = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((p) => before[p]?.sha !== after[p]?.sha).sort();
      const status = onlyHead.length && onlyBase.length ? "diverged" : onlyHead.length ? "ahead" : onlyBase.length ? "behind" : "identical";
      return { status, aheadBy: onlyHead.length, behindBy: onlyBase.length, mergeBase, files };
    },
    async createTree(_repo, baseTree, changes) {
      const files = structuredClone(trees.get(baseTree));
      for (const [path, entry] of Object.entries(changes)) {
        if (entry) files[path] = { sha: entry.sha, mode: entry.mode };
        else delete files[path];
      }
      return makeTree(files);
    },
    async createCommit(_repo, { message, tree, parents }) {
      const sha = id("commit");
      clock += 60_000;
      commits.set(sha, { tree, parents, message, date: new Date(clock).toISOString() });
      return sha;
    },
    async moveBranch(_repo, branch, sha) {
      if (hooks.beforeMove) {
        const hook = hooks.beforeMove;
        hooks.beforeMove = null;
        hook();
      }
      const current = refs.get(`heads/${branch}`);
      if (!ancestors(sha).has(current)) return false; // not a fast-forward: someone moved it first
      refs.set(`heads/${branch}`, sha);
      return true;
    },
    async listCommits(_repo, branch, count) {
      const out = [];
      let sha = refs.get(`heads/${branch}`);
      while (sha && out.length < count) {
        const c = commits.get(sha);
        out.push({ sha, message: c.message, date: c.date, author: "alice", parents: c.parents });
        sha = c.parents[0];
      }
      return out;
    },
    async createTag(_repo, name, sha) {
      if (refs.has(`tags/${name}`)) return false;
      refs.set(`tags/${name}`, sha);
      return true;
    },
    async tagsStartingWith(_repo, prefix) {
      return [...refs].filter(([k]) => k.startsWith(`tags/${prefix}`)).map(([k, sha]) => ({ name: k.slice(5), sha }));
    },
    async openPull(_repo, { head, base, title, body }) {
      const open = pulls.find((p) => p.head === head && p.base === base);
      if (open) return { number: open.number, url: open.url, created: false };
      const pull = { number: pulls.length + 1, head, base, title, body, url: `https://github.com/alice/book/pull/${pulls.length + 1}` };
      pulls.push(pull);
      return { number: pull.number, url: pull.url, created: true };
    },
  };
  return { gh, refs, commits, pulls, hooks, save, textOf, filesOf };
}

function book() {
  const repo = fakeRepo();
  repo.save("manuscript", { "config.json": "{}", "chapters/01.md": "# One", "chapters/02.md": "# Two" }, "Start");
  return repo;
}

test("each author's draft is draft-<login>, and the site names branches in words", () => {
  assert.equal(draftBranchFor("Alice-B"), "draft-alice-b");
  assert.throws(() => draftBranchFor("no spaces"), /isn't a GitHub login/);
  assert.throws(() => draftBranchFor("-x"), /isn't a GitHub login/);
  assert.equal(draftOwner("draft-alice"), "alice");
  assert.equal(draftOwner("draft/chapter-3"), null);
  assert.equal(draftOwner("manuscript"), null);
  assert.equal(branchLabel("manuscript"), "Manuscript");
  assert.equal(branchLabel("draft-alice", { me: "Alice" }), "Your draft");
  assert.equal(branchLabel("draft-bob", { me: "alice", names: { Bob: "Bob Smith" } }), "Bob Smith’s draft");
  assert.equal(branchLabel("draft-bob", { me: "alice" }), "bob’s draft");
  assert.equal(branchLabel("claude/fix-typos"), "claude/fix-typos");
});

test("combineFiles takes each side's changes and lists files both changed", () => {
  const f = (sha) => ({ sha, mode: "100644" });
  const base = { a: f("a0"), b: f("b0"), c: f("c0"), d: f("d0"), gone: f("g0") };
  const ours = { a: f("a1"), b: f("b0"), c: f("c1"), d: f("d1"), gone: f("g0"), mine: f("m") };
  const theirs = { a: f("a0"), b: f("b2"), c: f("c2"), d: f("d1"), theirs: f("t") };
  const plain = combineFiles({ base, ours, theirs });
  assert.deepEqual(plain.conflicts, ["c"]);
  assert.deepEqual(plain.fromTheirs.sort(), ["b", "gone", "theirs"]);
  assert.equal(plain.changes.gone, null);
  assert.deepEqual(Object.keys(plain.files).sort(), ["a", "b", "c", "d", "mine", "theirs"]);
  assert.equal(plain.files.c.sha, "c1", "a conflict keeps ours until settled");
  const settled = combineFiles({ base, ours, theirs }, { c: "theirs" });
  assert.deepEqual(settled.conflicts, []);
  assert.equal(settled.files.c.sha, "c2");
  assert.deepEqual(combineFiles({ base, ours, theirs }, { c: "mine" }).conflicts, []);
});

test("ensureDraft makes the author's draft from the manuscript once", async () => {
  const { gh, refs } = book();
  const made = await ensureDraft(gh, "alice/book", "Alice");
  assert.deepEqual(made, { branch: "draft-alice", commit: refs.get("heads/manuscript"), created: true });
  assert.equal((await ensureDraft(gh, "alice/book", "alice")).created, false);
  const empty = fakeRepo();
  await assert.rejects(ensureDraft(empty.gh, "alice/book", "alice"), /no manuscript branch/);
});

test("adding a draft moves the manuscript up to it, and the draft matches the manuscript afterwards", async () => {
  const { gh, refs, save, textOf } = book();
  await ensureDraft(gh, "alice/book", "alice");
  assert.deepEqual(await addToManuscript(gh, "alice/book", "draft-alice"), { status: "nothing-new" });
  save("draft-alice", { "chapters/01.md": "# One, better" });
  const status = await draftStatus(gh, "alice/book", "draft-alice");
  assert.deepEqual([status.ahead, status.behind, status.changed], [1, 0, ["chapters/01.md"]]);
  const added = await addToManuscript(gh, "alice/book", "draft-alice");
  assert.equal(added.status, "added");
  assert.deepEqual(added.files, ["chapters/01.md"]);
  assert.equal(textOf("manuscript", "chapters/01.md"), "# One, better");
  assert.equal(refs.get("heads/manuscript"), refs.get("heads/draft-alice"));
});

test("two authors: the second draft brings in the first one's work, then adds its own", async () => {
  const { gh, refs, save, textOf, commits } = book();
  await ensureDraft(gh, "alice/book", "alice");
  await ensureDraft(gh, "alice/book", "bob");
  save("draft-alice", { "chapters/01.md": "# One (Alice)" });
  save("draft-bob", { "chapters/02.md": "# Two (Bob)", "chapters/03.md": "# Three" });
  await addToManuscript(gh, "alice/book", "draft-alice");

  const status = await draftStatus(gh, "alice/book", "draft-bob");
  assert.deepEqual([status.ahead, status.behind, status.incoming, status.conflicts], [1, 1, ["chapters/01.md"], []]);
  const added = await addToManuscript(gh, "alice/book", "draft-bob", { label: "Bob’s draft" });
  assert.equal(added.status, "added");
  for (const [path, text] of [["chapters/01.md", "# One (Alice)"], ["chapters/02.md", "# Two (Bob)"], ["chapters/03.md", "# Three"]]) {
    assert.equal(textOf("manuscript", path), text);
  }
  const merge = commits.get(refs.get("heads/manuscript"));
  assert.equal(merge.parents.length, 2, "the draft's history shows the manuscript coming in");
  assert.match(merge.message, /Bring the manuscript into Bob’s draft/);

  // Alice's draft is behind now: bringing the manuscript in just moves it up.
  const synced = await syncDraft(gh, "alice/book", "draft-alice");
  assert.equal(synced.status, "updated");
  assert.equal(refs.get("heads/draft-alice"), refs.get("heads/manuscript"));
  assert.deepEqual(await syncDraft(gh, "alice/book", "draft-alice"), { status: "up-to-date" });
});

test("a chapter both authors changed stops until each conflict is settled, and nothing is written meanwhile", async () => {
  const { gh, refs, save, textOf } = book();
  await ensureDraft(gh, "alice/book", "alice");
  await ensureDraft(gh, "alice/book", "bob");
  save("draft-alice", { "chapters/01.md": "# One (Alice)" });
  save("draft-bob", { "chapters/01.md": "# One (Bob)", "chapters/02.md": "# Two (Bob)" });
  await addToManuscript(gh, "alice/book", "draft-alice");

  const bobBefore = refs.get("heads/draft-bob");
  const manuscriptBefore = refs.get("heads/manuscript");
  assert.deepEqual(await addToManuscript(gh, "alice/book", "draft-bob"), { status: "conflict", conflicts: ["chapters/01.md"] });
  assert.equal(refs.get("heads/draft-bob"), bobBefore);
  assert.equal(refs.get("heads/manuscript"), manuscriptBefore);
  assert.deepEqual((await draftStatus(gh, "alice/book", "draft-bob")).conflicts, ["chapters/01.md"]);

  // Bob takes Alice's opening.
  const taken = await addToManuscript(gh, "alice/book", "draft-bob", { choices: { "chapters/01.md": "theirs" } });
  assert.equal(taken.status, "added");
  assert.equal(textOf("manuscript", "chapters/01.md"), "# One (Alice)");
  assert.equal(textOf("manuscript", "chapters/02.md"), "# Two (Bob)");
});

test("a conflict combined by hand in the draft is kept with mine", async () => {
  const { gh, save, textOf } = book();
  await ensureDraft(gh, "alice/book", "alice");
  await ensureDraft(gh, "alice/book", "bob");
  save("draft-alice", { "chapters/01.md": "# One (Alice)" });
  await addToManuscript(gh, "alice/book", "draft-alice");
  save("draft-bob", { "chapters/01.md": "# One (Bob)" });
  save("draft-bob", { "chapters/01.md": "# One (Alice and Bob)" }, "Combine both openings");
  const synced = await syncDraft(gh, "alice/book", "draft-bob", { choices: { "chapters/01.md": "mine" } });
  assert.equal(synced.status, "updated");
  assert.equal(textOf("draft-bob", "chapters/01.md"), "# One (Alice and Bob)");
});

test("a deleted chapter comes in with the manuscript", async () => {
  const { gh, save, textOf } = book();
  await ensureDraft(gh, "alice/book", "alice");
  await ensureDraft(gh, "alice/book", "bob");
  save("draft-alice", { "chapters/02.md": null });
  await addToManuscript(gh, "alice/book", "draft-alice");
  save("draft-bob", { "chapters/01.md": "# One (Bob)" });
  const synced = await syncDraft(gh, "alice/book", "draft-bob");
  assert.deepEqual(synced.files, ["chapters/02.md"]);
  assert.equal(textOf("draft-bob", "chapters/02.md"), null);
  assert.equal(textOf("draft-bob", "chapters/01.md"), "# One (Bob)");
});

test("if the manuscript moves while a draft is added, the draft is brought up to date again", async () => {
  const { gh, hooks, save, textOf } = book();
  await ensureDraft(gh, "alice/book", "alice");
  await ensureDraft(gh, "alice/book", "bob");
  save("draft-alice", { "chapters/01.md": "# One (Alice)" });
  save("draft-bob", { "chapters/02.md": "# Two (Bob)" });
  let raced = false;
  hooks.beforeMove = () => {
    // Bob adds his draft just as Alice's goes in.
    raced = true;
    save("manuscript", { "chapters/02.md": "# Two (Bob)" });
  };
  const added = await addToManuscript(gh, "alice/book", "draft-alice");
  assert.ok(raced);
  assert.equal(added.status, "added");
  assert.equal(textOf("manuscript", "chapters/01.md"), "# One (Alice)");
  assert.equal(textOf("manuscript", "chapters/02.md"), "# Two (Bob)");
});

test("a book that asks for review opens one pull request per draft instead of adding", async () => {
  const { gh, refs, pulls, save } = book();
  await ensureDraft(gh, "alice/book", "bob");
  save("draft-bob", { "chapters/02.md": "# Two (Bob)" });
  const manuscript = refs.get("heads/manuscript");
  const previewUrl = "https://site-book-draft-bob.bob.workers.dev/";
  const first = await addToManuscript(gh, "alice/book", "draft-bob", { review: true, label: "Bob’s draft", previewUrl });
  assert.equal(first.status, "review");
  assert.equal(first.pull.created, true);
  assert.equal(pulls[0].title, "Add Bob’s draft to the manuscript");
  assert.ok(pulls[0].body.includes(previewUrl), "the draft preview is linked for the reviewer");
  assert.equal(refs.get("heads/manuscript"), manuscript, "the manuscript waits for the owner");
  const again = await addToManuscript(gh, "alice/book", "draft-bob", { review: true });
  assert.equal(again.pull.created, false);
  assert.equal(pulls.length, 1);
});

test("restoring a version adds a commit with its files, and can itself be undone", async () => {
  const { gh, refs, save, textOf } = book();
  await ensureDraft(gh, "alice/book", "alice");
  const first = save("draft-alice", { "chapters/01.md": "# One, v1" }, "v1");
  save("draft-alice", { "chapters/01.md": "# One, v2", "chapters/04.md": "# Four" }, "v2");
  const list = await versions(gh, "alice/book", "draft-alice");
  assert.deepEqual(list.slice(0, 2).map((v) => v.message), ["v2", "v1"]);

  const restored = await restoreVersion(gh, "alice/book", "draft-alice", first, { label: "your draft" });
  assert.equal(restored.status, "restored");
  assert.equal(textOf("draft-alice", "chapters/01.md"), "# One, v1");
  assert.equal(textOf("draft-alice", "chapters/04.md"), null);
  const [latest, previous] = await versions(gh, "alice/book", "draft-alice");
  assert.match(latest.message, /^Restore your draft to the version of 2026-12-01/);
  assert.equal(previous.message, "v2", "nothing was lost: v2 is still in the history");
  assert.deepEqual(await restoreVersion(gh, "alice/book", "draft-alice", first), { status: "unchanged" });

  await assert.rejects(restoreVersion(gh, "alice/book", "manuscript", first), /changes only by adding a draft/);
  await assert.rejects(restoreVersion(gh, "alice/book", "draft-alice", "not-a-sha"), /isn't a version's id/);
  assert.ok(refs.get("heads/draft-alice"));
});

test("each publish tags its manuscript commit as an edition, once", async () => {
  assert.equal(editionName("2026-12-16T15:00:00Z"), "edition-2026-12-16");
  assert.equal(editionName("2026-12-16T15:00:00Z", ["edition-2026-12-16", "edition-2026-12-16-2"]), "edition-2026-12-16-3");
  const { gh, refs, save } = book();
  const first = refs.get("heads/manuscript");
  assert.deepEqual(await tagEdition(gh, "alice/book", first, new Date("2026-12-16T10:00:00Z")), { name: "edition-2026-12-16", created: true });
  assert.deepEqual(await tagEdition(gh, "alice/book", first, new Date("2026-12-16T11:00:00Z")), { name: "edition-2026-12-16", created: false });
  const second = save("manuscript", { "chapters/01.md": "# One, fixed" });
  assert.deepEqual(await tagEdition(gh, "alice/book", second, new Date("2026-12-16T12:00:00Z")), { name: "edition-2026-12-16-2", created: true });
  assert.equal(refs.get("tags/edition-2026-12-16-2"), second);
});

test("a draft- branch the author wrote is theirs, even when it's named after its subject", () => {
  const branch = "draft-muse-mail-network";
  assert.equal(isCoauthorsDraft(branch, "Alice", ["alice"]), false);
  assert.equal(branchLabel(branch, { me: "Alice", authors: ["alice"] }), "Draft “muse-mail-network”");
  for (const authors of [["bob"], ["alice", "bob"], [], null]) assert.equal(isCoauthorsDraft(branch, "alice", authors), true, JSON.stringify(authors));
  assert.equal(branchLabel(branch, { me: "alice", authors: [] }), "Draft “muse-mail-network”", "nothing new in it: not called a person's");
  assert.equal(isCoauthorsDraft("draft-alice", "Alice", ["bob"]), false, "your own draft, whoever wrote in it");
  assert.equal(isCoauthorsDraft("claude/ch-3", "alice"), false);
});

test("adding a draft: one the author wrote goes in, a co-author's is refused", async () => {
  const { createDraftFlow } = await import("../js/views/drafts.js");
  const heads = { manuscript: "m1", "draft-topic": "t1" };
  let authors = ["alice"];
  const gh = {
    headSha: async (_r, b) => heads[b],
    compare: async (_r, base) => (base === "manuscript" ? { aheadBy: 1, behindBy: 0, files: ["a.md"], authors } : { aheadBy: 0, behindBy: 1, files: [] }),
    moveBranch: async (_r, b, sha) => ((heads[b] = sha), true),
  };
  const flow = createDraftFlow({ gh: () => gh, log: () => {}, login: () => "Alice", repo: () => "a/book" });
  authors = ["bob"];
  await assert.rejects(flow.add("a/book", "draft-topic"), /only they can add it/);
  assert.equal(heads.manuscript, "m1");
  authors = ["alice"];
  assert.equal((await flow.add("a/book", "draft-topic")).status, "added");
  assert.equal(heads.manuscript, "t1");
  assert.equal(flow.named("draft-topic"), "the draft “topic”");
});
