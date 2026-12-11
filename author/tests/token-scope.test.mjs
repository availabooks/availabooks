// Tests js/token-scope.js: which accounts a token works on.
//   node --test tests/

import test from "node:test";
import assert from "node:assert/strict";
import { scopeSentence, tokenScope } from "../js/token-scope.js";

const repos = (...names) => names.map((fullName) => ({ fullName }));

test("a fine-grained token is for the one owner of the repositories it sees", () => {
  const scope = tokenScope({ token: "github_pat_x", login: "eli", repos: repos("availabooks/sql", "availabooks/js") });
  assert.deepEqual(scope, { kind: "fine-grained", owner: "availabooks", owners: ["availabooks"] });
  assert.equal(scopeSentence(scope, "eli"), "This token works on books owned by availabooks.");
});

test("a fine-grained token for the user's own account", () => {
  const scope = tokenScope({ token: "github_pat_x", login: "eli", repos: repos("eli/notes") });
  assert.equal(scope.owner, "eli");
  assert.equal(scopeSentence(scope, "eli"), "This token works on your own account's books.");
});

test("a fine-grained token that sees no repositories yet falls back to the user", () => {
  const scope = tokenScope({ token: "github_pat_x", login: "eli", repos: [] });
  assert.equal(scope.owner, null);
  assert.deepEqual(scope.owners, ["eli"]);
  assert.match(scopeSentence(scope, "eli"), /Couldn't tell/);
});

test("a classic token offers the user first, then each organization", () => {
  const scope = tokenScope({ token: "ghp_x", login: "eli", repos: repos("zeta/a", "availabooks/sql", "eli/notes") });
  assert.deepEqual(scope, { kind: "classic", owner: null, owners: ["eli", "availabooks", "zeta"] });
  assert.deepEqual(tokenScope({ token: "ghp_x", login: "eli", repos: repos("availabooks/sql") }).owners, ["eli", "availabooks"]);
});

test("a fine-grained token that also sees other accounts' public repositories is for the owner of its private ones", () => {
  const seen = [
    { fullName: "availabooks/sql", private: false },
    { fullName: "availabooks/js", private: true },
    { fullName: "eli/notes", private: false },
  ];
  const scope = tokenScope({ token: "github_pat_x", login: "eli", repos: seen });
  assert.deepEqual(scope, { kind: "fine-grained", owner: "availabooks", owners: ["availabooks"] });
});

test("a fine-grained token with only public repositories from several owners says it can't tell", () => {
  const seen = [
    { fullName: "eli/notes", private: false },
    { fullName: "availabooks/sql", private: false },
    { fullName: "availabooks/js", private: false },
  ];
  const scope = tokenScope({ token: "github_pat_x", login: "eli", repos: seen });
  assert.deepEqual(scope, { kind: "fine-grained", owner: null, owners: ["availabooks", "eli"] });
  assert.equal(
    scopeSentence(scope, "eli"),
    "This token can see books from availabooks and eli, but GitHub doesn't say which account it was made for.",
  );
});
