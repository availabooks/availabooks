// Which GitHub accounts a token can work on, worked out from the token's
// prefix and the repositories it can see. GitHub doesn't report a
// fine-grained token's resource owner directly, but such a token only sees
// that owner's repositories. No DOM and no network here.

/**
 * @param {object} facts
 * @param {string} facts.token
 * @param {string} facts.login - The signed-in user.
 * @param {{ fullName: string }[]} facts.repos - Repositories the token can push to.
 * @returns {{
 *   kind: "fine-grained" | "classic" | "other",
 *   owner: string | null,
 *   owners: string[],
 * }} owner: the one account a fine-grained token is for, when the repositories
 *   show it; owners: every account it may make books for, the likeliest first.
 */
export function tokenScope({ token, login, repos }) {
  const seen = [...new Set(repos.map((repo) => repo.fullName.split("/")[0]))];
  if (token.startsWith("github_pat_")) {
    const owner = seen.length === 1 ? seen[0] : null;
    // A token with no repositories yet can still be for the user's own account; with several (not expected), offer them all.
    return { kind: "fine-grained", owner, owners: owner ? [owner] : seen.length ? sortOwners(seen, login) : [login] };
  }
  const kind = token.startsWith("ghp_") ? "classic" : "other";
  return { kind, owner: null, owners: sortOwners(seen.includes(login) ? seen : [login, ...seen], login) };
}

/** The user's own account first, then organizations by name. */
function sortOwners(owners, login) {
  return [...owners].sort((a, b) => (a === login ? -1 : b === login ? 1 : a.localeCompare(b)));
}

/** One sentence on what the token can work on, for the account menu. */
export function scopeSentence(scope, login) {
  if (scope.kind === "fine-grained") {
    if (!scope.owner) return "Couldn't tell which account this token is for: it can't see any of its repositories yet.";
    return scope.owner === login ? "This token works on your own account's books." : `This token works on books owned by ${scope.owner}.`;
  }
  if (scope.kind === "classic") return "This token works on your own account and the organizations you belong to.";
  return "This token works on the accounts GitHub lets it.";
}
