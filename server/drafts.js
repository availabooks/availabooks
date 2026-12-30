// Copied from availabooks/availabooks author/js/drafts.js by author-hub/scripts/build.mjs. Edit it there.

// Drafts and the manuscript: how many authors write one book without seeing git.
//
// Each author of a book has one draft, the branch draft-<their GitHub login>, where they and their AI write. The
// manuscript (the `manuscript` branch, the book's default) is the unified book: only drafts reach it, by "Add my
// changes to the manuscript", and only the manuscript is staged and published. Any branch can be previewed.
//
// - Bringing the manuscript into a draft (syncDraft) merges file by file: a file only one side changed takes that
//   side; a file both changed is a conflict, settled per file with "mine" or "theirs" (a file the author or AI wrote
//   by hand to combine both is "mine"). No conflict markers ever reach a file.
// - Adding a draft to the manuscript (addToManuscript) brings the manuscript into the draft first, so the manuscript
//   then only moves forward to the draft's head: afterwards the draft and the manuscript are the same, and the draft
//   carries on from there. A book can ask for review instead, which opens a pull request for the owner to approve.
// - A draft's commits are its saved versions. Restoring one (restoreVersion) makes a new commit with that version's
//   files, so a restore can be undone too. Nothing is ever force-pushed.
// - Each publish tags the manuscript commit it was built from (edition-YYYY-MM-DD), so editions are named checkpoints.
//
// Shared by Author Tools and the authoring package (author-hub/, which copies this file in): everything goes through
// the GitHub client from js/github.js, so it runs in a browser or a Worker.

import { MANUSCRIPT_BRANCH } from "./github.js";

export const DRAFT_PREFIX = "draft-";
export const EDITION_PREFIX = "edition-";
const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const TRIES = 3; // a branch that moves while we work is read again, this many times

/** A friendly error a page or an AI can act on. */
export class DraftError extends Error {
  constructor(message, details = {}) {
    super(message);
    Object.assign(this, details);
  }
}

/** The draft of the author with this GitHub login: draft-<login>, in lower case (logins ignore case). */
export function draftBranchFor(login) {
  if (typeof login !== "string" || !LOGIN.test(login)) throw new DraftError(`"${login}" isn't a GitHub login.`);
  return DRAFT_PREFIX + login.toLowerCase();
}

/** Whose draft a branch is (the login, lower case), or null when it isn't a draft. */
export function draftOwner(branch) {
  if (typeof branch !== "string" || !branch.startsWith(DRAFT_PREFIX)) return null;
  const login = branch.slice(DRAFT_PREFIX.length);
  return LOGIN.test(login) ? login.toLowerCase() : null;
}

export const isDraftBranch = (branch) => draftOwner(branch) !== null;

/**
 * Whether a branch is another author's draft, which only they add to the manuscript. A draft-<something> branch
 * isn't always someone's: an AI may name one after its subject (draft-muse-mail-network). So one whose new commits
 * were all written by the signed-in author is theirs to add, whatever it's called.
 * @param {string} branch
 * @param {string | null | undefined} me - The signed-in login.
 * @param {string[] | null} [authors] - Who wrote the branch's new commits (gh.compare); null when that isn't known.
 */
export function isCoauthorsDraft(branch, me, authors = null) {
  const owner = draftOwner(branch);
  if (!owner) return false;
  const login = me?.toLowerCase();
  if (!login) return true;
  return owner !== login && !(authors?.length && authors.every((a) => a === login));
}

/**
 * What the site calls a branch: "Manuscript", "Your draft", "Alice's draft", "Draft “new-intro”" for another draft
 * the signed-in author wrote, or the branch's own name for an older branch that isn't anyone's draft.
 * @param {string} branch
 * @param {{ me?: string, names?: Record<string, string>, authors?: string[] | null }} [who] - me: the signed-in
 *   login; names: login -> name; authors: who wrote the branch's new commits (isCoauthorsDraft).
 */
export function branchLabel(branch, { me, names = {}, authors = null } = {}) {
  if (branch === MANUSCRIPT_BRANCH) return "Manuscript";
  const owner = draftOwner(branch);
  if (!owner) return branch;
  if (me && owner === me.toLowerCase()) return "Your draft";
  // With nothing new in it, there's no telling whose it was: its name only.
  if (authors?.length === 0) return `Draft “${branch.slice(DRAFT_PREFIX.length)}”`;
  if (me && !isCoauthorsDraft(branch, me, authors)) return `Draft “${branch.slice(DRAFT_PREFIX.length)}”`;
  const name = Object.entries(names).find(([login]) => login.toLowerCase() === owner)?.[1] || owner;
  return `${name}’s draft`;
}

/**
 * How to combine two versions of a book's files that grew apart from `base`: file by file, a file only one side
 * changed takes that side, a file both changed alike is kept, and a file both changed differently is a conflict
 * unless `choices` settles it. Pure, so it can be tested and shown before anything is written.
 * @param {{ base: Files, ours: Files, theirs: Files }} trees - path -> { sha, mode } (deleted files are absent).
 * @param {Record<string, "mine" | "theirs">} [choices] - per conflicting path: keep ours, or take theirs.
 * @returns {{ files: Files, changes: Record<string, { sha: string, mode: string } | null>, fromTheirs: string[], conflicts: string[] }}
 *   files: the combined files; changes: what differs from ours (null to delete); fromTheirs: paths taken from
 *   theirs; conflicts: paths both changed that `choices` doesn't settle.
 * @typedef {Record<string, { sha: string, mode?: string }>} Files
 */
export function combineFiles({ base, ours, theirs }, choices = {}) {
  const same = (a, b) => (!a && !b) || (a && b && a.sha === b.sha && (a.mode || "100644") === (b.mode || "100644"));
  const files = {};
  const changes = {};
  const fromTheirs = [];
  const conflicts = [];
  const paths = new Set([...Object.keys(base), ...Object.keys(ours), ...Object.keys(theirs)]);
  for (const path of [...paths].sort()) {
    const b = base[path];
    const o = ours[path];
    const t = theirs[path];
    let pick;
    if (same(o, t) || same(t, b)) pick = o;
    else if (same(o, b)) pick = t;
    else if (choices[path] === "theirs") pick = t;
    else if (choices[path] === "mine") pick = o;
    else {
      conflicts.push(path);
      pick = o;
    }
    if (pick) files[path] = { sha: pick.sha, mode: pick.mode || "100644" };
    if (!same(pick, o)) {
      changes[path] = pick ? { sha: pick.sha, mode: pick.mode || "100644" } : null;
      fromTheirs.push(path);
    }
  }
  return { files, changes, fromTheirs, conflicts };
}

/**
 * The author's draft, made from the manuscript when they don't have one yet.
 * @returns {Promise<{ branch: string, commit: string, created: boolean }>}
 */
export async function ensureDraft(gh, repo, login) {
  const branch = draftBranchFor(login);
  const head = await gh.headSha(repo, branch);
  if (head) return { branch, commit: head, created: false };
  const manuscript = await gh.headSha(repo, MANUSCRIPT_BRANCH);
  if (!manuscript) throw new DraftError(`${repo} has no ${MANUSCRIPT_BRANCH} branch, so there's nothing to start a draft from.`);
  await gh.setBranch(repo, branch, manuscript);
  return { branch, commit: manuscript, created: true };
}

/**
 * How a draft stands against the manuscript, without changing anything.
 * @returns {Promise<{ draft: string, ahead: number, behind: number, changed: string[], incoming: string[], conflicts: string[] }>}
 *   ahead: the draft's commits the manuscript doesn't have; behind: the manuscript's commits the draft doesn't have;
 *   changed: files the draft changed; incoming: files the manuscript would bring in; conflicts: files both changed.
 */
export async function draftStatus(gh, repo, branch) {
  const plan = await planSync(gh, repo, branch, {});
  return {
    draft: branch,
    ahead: plan.ahead,
    behind: plan.behind,
    changed: plan.changed,
    incoming: plan.combined?.fromTheirs || plan.incoming || [],
    conflicts: plan.combined?.conflicts || [],
  };
}

/** What bringing the manuscript into a draft would do, read from GitHub. */
async function planSync(gh, repo, branch, choices) {
  const [head, manuscript] = await Promise.all([gh.headSha(repo, branch), gh.headSha(repo, MANUSCRIPT_BRANCH)]);
  if (!head) throw new DraftError(`${repo} has no branch ${branch}.`);
  if (!manuscript) throw new DraftError(`${repo} has no ${MANUSCRIPT_BRANCH} branch.`);
  if (head === manuscript) return { head, manuscript, ahead: 0, behind: 0, changed: [], kind: "same" };
  // base = draft, head = manuscript: "ahead" means the manuscript has commits the draft doesn't.
  const cmp = await gh.compare(repo, branch, MANUSCRIPT_BRANCH);
  const behind = cmp.aheadBy;
  const ahead = cmp.behindBy;
  if (behind === 0) {
    const mine = await gh.compare(repo, MANUSCRIPT_BRANCH, branch);
    return { head, manuscript, ahead, behind, changed: mine.files, kind: "ahead" };
  }
  if (ahead === 0) return { head, manuscript, ahead, behind, changed: [], incoming: cmp.files, kind: "behind" };
  const [base, ours, theirs] = await Promise.all([gh.treeFiles(repo, cmp.mergeBase), gh.treeFiles(repo, head), gh.treeFiles(repo, manuscript)]);
  const combined = combineFiles({ base: base.files, ours: ours.files, theirs: theirs.files }, choices);
  const changed = Object.keys({ ...base.files, ...ours.files }).filter((p) => (base.files[p]?.sha || null) !== (ours.files[p]?.sha || null));
  return { head, manuscript, ahead, behind, changed: changed.sort(), kind: "diverged", combined, oursTree: ours.treeSha };
}

/**
 * Brings the manuscript's new writing into a draft. Files only the manuscript changed come in; files both changed
 * need a choice each ("mine" keeps the draft's, "theirs" takes the manuscript's). With conflicts left, nothing is
 * written and they're returned.
 * @param {{ choices?: Record<string, "mine" | "theirs">, label?: string }} [options] - label names the draft in the commit.
 * @returns {Promise<{ status: "up-to-date" | "updated" | "conflict", commit?: string, files?: string[], conflicts?: string[] }>}
 */
export async function syncDraft(gh, repo, branch, { choices = {}, label = branch } = {}) {
  if (branch === MANUSCRIPT_BRANCH) throw new DraftError("The manuscript is what drafts are brought up to date with, not a draft.");
  for (let attempt = 1; ; attempt++) {
    const plan = await planSync(gh, repo, branch, choices);
    if (plan.kind === "same" || plan.kind === "ahead") return { status: "up-to-date" };
    let commit;
    let files;
    if (plan.kind === "behind") {
      commit = plan.manuscript; // nothing of the draft's own: it simply moves up to the manuscript
      files = plan.incoming;
    } else {
      const { changes, fromTheirs, conflicts } = plan.combined;
      if (conflicts.length) return { status: "conflict", conflicts };
      const tree = await gh.createTree(repo, plan.oursTree, changes);
      commit = await gh.createCommit(repo, {
        message: `Bring the manuscript into ${label} (Author Tools)`,
        tree,
        parents: [plan.head, plan.manuscript],
      });
      files = fromTheirs;
    }
    if (await gh.moveBranch(repo, branch, commit)) return { status: "updated", commit, files };
    if (attempt >= TRIES) throw new DraftError(`${branch} kept changing while it was being brought up to date. Try again in a moment.`);
  }
}

/**
 * Adds a draft's writing to the manuscript: brings the manuscript into the draft (stopping at conflicts), then moves
 * the manuscript up to the draft. With review, opens (or finds) a pull request instead, for the book's owner to
 * approve on GitHub.
 * @param {{ review?: boolean, choices?: Record<string, "mine" | "theirs">, label?: string, title?: string, previewUrl?: string }} [options]
 *   previewUrl: the draft's draft preview (js/draft-preview.js), linked in a review's pull request.
 * @returns {Promise<{ status: "nothing-new" | "added" | "review" | "conflict", commit?: string, files?: string[],
 *   conflicts?: string[], pull?: { number: number, url: string, created: boolean } }>}
 */
export async function addToManuscript(gh, repo, branch, { review = false, choices = {}, label = branch, title, previewUrl } = {}) {
  if (branch === MANUSCRIPT_BRANCH) throw new DraftError("That's the manuscript already.");
  for (let attempt = 1; ; attempt++) {
    const synced = await syncDraft(gh, repo, branch, { choices, label });
    if (synced.status === "conflict") return synced;
    const [head, manuscript] = await Promise.all([gh.headSha(repo, branch), gh.headSha(repo, MANUSCRIPT_BRANCH)]);
    if (head === manuscript) return { status: "nothing-new" };
    const { files } = await gh.compare(repo, MANUSCRIPT_BRANCH, branch);
    if (review) {
      const pull = await gh.openPull(repo, {
        head: branch,
        base: MANUSCRIPT_BRANCH,
        title: title || `Add ${label} to the manuscript`,
        body:
          "Opened by Author Tools. Merging it adds this draft's writing to the manuscript." +
          (previewUrl ? `\n\nRead the draft as readers will see it: ${previewUrl}` : ""),
      });
      return { status: "review", pull, files };
    }
    if (await gh.moveBranch(repo, MANUSCRIPT_BRANCH, head)) return { status: "added", commit: head, files };
    if (attempt >= TRIES) throw new DraftError("The manuscript kept changing while this draft was being added. Try again in a moment.");
  }
}

/**
 * A branch's saved versions, newest first.
 * @returns {Promise<{ sha: string, message: string, date: string | null, author: string | null, merge: boolean }[]>}
 */
export async function versions(gh, repo, branch, count = 30) {
  const commits = await gh.listCommits(repo, branch, count);
  return commits.map(({ sha, message, date, author, parents }) => ({ sha, message, date, author, merge: parents.length > 1 }));
}

/**
 * Makes a draft hold a saved version's files again, as a new commit on top (so the restore can be undone too).
 * The manuscript is never restored directly: restore a draft, then add it to the manuscript.
 * @returns {Promise<{ status: "restored" | "unchanged", commit?: string }>}
 */
export async function restoreVersion(gh, repo, branch, sha, { label = branch } = {}) {
  if (branch === MANUSCRIPT_BRANCH) {
    throw new DraftError("The manuscript changes only by adding a draft to it. Restore the version in a draft, then add that draft to the manuscript.");
  }
  if (typeof sha !== "string" || !/^[0-9a-f]{7,40}$/.test(sha)) throw new DraftError(`"${sha}" isn't a version's id.`);
  for (let attempt = 1; ; attempt++) {
    const head = await gh.headSha(repo, branch);
    if (!head) throw new DraftError(`${repo} has no branch ${branch}.`);
    const [old, now] = await Promise.all([gh.commit(repo, sha), gh.commit(repo, head)]);
    if (old.tree.sha === now.tree.sha) return { status: "unchanged" };
    const when = old.committer?.date || old.author?.date;
    const commit = await gh.createCommit(repo, {
      message: `Restore ${label} to the version of ${when ? when.slice(0, 10) : sha.slice(0, 7)} (${sha.slice(0, 7)})`,
      tree: old.tree.sha,
      parents: [head],
    });
    if (await gh.moveBranch(repo, branch, commit)) return { status: "restored", commit };
    if (attempt >= TRIES) throw new DraftError(`${branch} kept changing during the restore. Try again in a moment.`);
  }
}

/** The tag name for an edition published on `date`: edition-YYYY-MM-DD, then -2, -3… when the day has one. */
export function editionName(date, taken = []) {
  const day = `${EDITION_PREFIX}${new Date(date).toISOString().slice(0, 10)}`;
  const names = new Set(taken);
  if (!names.has(day)) return day;
  for (let n = 2; ; n++) if (!names.has(`${day}-${n}`)) return `${day}-${n}`;
}

/**
 * Tags the manuscript commit a published build came from as an edition. An edition already tagged at that commit
 * is returned as it is.
 * @returns {Promise<{ name: string, created: boolean }>}
 */
export async function tagEdition(gh, repo, commit, date = new Date()) {
  for (let attempt = 1; ; attempt++) {
    const tags = await gh.tagsStartingWith(repo, EDITION_PREFIX);
    const already = tags.find((tag) => tag.sha === commit);
    if (already) return { name: already.name, created: false };
    const name = editionName(date, tags.map((tag) => tag.name));
    if (await gh.createTag(repo, name, commit)) return { name, created: true };
    if (attempt >= TRIES) throw new DraftError("Couldn't name this edition: another was being tagged at the same time.");
  }
}
