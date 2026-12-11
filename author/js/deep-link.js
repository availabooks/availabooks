// Links into Author Tools that open one book on one branch, such as the link the authoring
// package's preview tool gives an AI assistant to hand the author:
//
//   https://author.availabooks.org/?repo=owner/book&branch=chapter-3&step=preview&build=1
//
// repo and branch choose the book and branch; step opens one step; build=1 starts a preview
// build once the branch is open. The page reads the link once and takes it out of the address bar.
// It opens nothing the token can't already reach, and building a preview changes nothing on GitHub.

export const LINK_STEPS = ["configure", "chapters", "preview", "publish", "audio"];
const LINK_PARAMS = ["repo", "branch", "step", "build"];
const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const BRANCH = /^[A-Za-z0-9._/-]{1,200}$/;

/**
 * The book, branch and step a link names, or null when it names no valid book.
 * @param {string} search - location.search
 * @returns {{ repo: string, branch: string | null, step: string | null, build: boolean } | null}
 */
export function readDeepLink(search) {
  const params = new URLSearchParams(search);
  const repo = params.get("repo") || "";
  if (!REPO.test(repo)) return null;
  const branch = params.get("branch") || "";
  const step = params.get("step") || "";
  const okBranch = BRANCH.test(branch) && !branch.includes("..");
  return {
    repo,
    branch: okBranch ? branch : null,
    step: LINK_STEPS.includes(step) ? step : null,
    build: params.get("build") === "1" && okBranch,
  };
}

/** The address without the link's parameters (others are kept). */
export function withoutDeepLink(href) {
  const url = new URL(href);
  for (const name of LINK_PARAMS) url.searchParams.delete(name);
  return url.pathname + (url.search === "?" ? "" : url.search) + url.hash;
}
