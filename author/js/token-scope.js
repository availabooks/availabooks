// Which GitHub accounts a token can work on, worked out from the token's
// prefix and the repositories it can see. No DOM and no network here.
//
// GitHub doesn't report a fine-grained token's resource owner. The list of
// repositories it can push to isn't enough on its own: it also has public
// repositories of other accounts the user can push to. But a fine-grained
// token sees only its own owner's private repositories, so when the private
// ones all share one owner, that's the token's.

/**
 * @param {object} facts
 * @param {string} facts.token
 * @param {string} facts.login - The signed-in user.
 * @param {{ fullName: string, private?: boolean }[]} facts.repos - Repositories the token can push to.
 * @returns {{
 *   kind: "fine-grained" | "classic" | "other",
 *   owner: string | null,
 *   owners: string[],
 * }} owner: the one account a fine-grained token is for, when the repositories
 *   show it; owners: every account it may make books for, the likeliest first.
 */
export function tokenScope({ token, login, repos }) {
  const ownerOf = (repo) => repo.fullName.split("/")[0];
  const seen = [...new Set(repos.map(ownerOf))];
  if (token.startsWith("github_pat_")) {
    const privateOwners = [...new Set(repos.filter((repo) => repo.private).map(ownerOf))];
    const owner = seen.length === 1 ? seen[0] : privateOwners.length === 1 ? privateOwners[0] : null;
    if (owner) return { kind: "fine-grained", owner, owners: [owner] };
    // Can't tell: offer every owner seen (or the user, with none), the one with the most repositories first.
    const count = (name) => repos.filter((repo) => ownerOf(repo) === name).length;
    const owners = seen.length ? [...seen].sort((a, b) => count(b) - count(a) || a.localeCompare(b)) : [login];
    return { kind: "fine-grained", owner: null, owners };
  }
  const kind = token.startsWith("ghp_") ? "classic" : "other";
  return { kind, owner: null, owners: sortOwners(seen.includes(login) ? seen : [login, ...seen], login) };
}

/** The user's own account first, then organizations by name. */
function sortOwners(owners, login) {
  return [...owners].sort((a, b) => (a === login ? -1 : b === login ? 1 : a.localeCompare(b)));
}

/** "a", "a and b", "a, b and c". */
function listNames(names) {
  return names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

/** One sentence on what the token can work on, for the account menu. */
export function scopeSentence(scope, login) {
  if (scope.kind === "fine-grained") {
    if (scope.owner) return scope.owner === login ? "This token works on your own account's books." : `This token works on books owned by ${scope.owner}.`;
    if (scope.owners.length > 1) {
      return `This token can see books from ${listNames(scope.owners)}, but GitHub doesn't say which account it was made for.`;
    }
    return "Couldn't tell which account this token is for: it can't see any of its repositories yet.";
  }
  if (scope.kind === "classic") return "This token works on your own account and the organizations you belong to.";
  return "Your GitHub token, kept in your cloud, works on the accounts GitHub lets it.";
}
