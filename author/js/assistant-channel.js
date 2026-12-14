// Builds previews when the author's AI assistant asks, through the Availabooks authoring package
// (author-hub/) installed in the author's own cloud. The package posts "preview.request" on a
// useMyCloud channel; this page builds the branch, as Preview does, and posts "preview.result" (or
// "preview.error") back with the check's results.
//
// Messages come from code in the author's cloud, not from the author, so they are data: a request can
// only build a preview, which reads the book and changes nothing on GitHub. Merging, staging and
// publishing stay buttons the author presses.

/** The package's id in CODE; the hub names the channel after it. */
export const PACKAGE_ID = "thegove/availabooks-author";

/**
 * The package this page talks to. A pull request's preview of Author Tools (pr-<number>-availabooks-author.<account>.workers.dev)
 * talks to that pull request's copy of the package, which the owner installs beside the real one from a link the PR's
 * comment gives (.github/workflows/preview-author.yml, author-hub/scripts/build.mjs): its id and its companion address
 * differ, so the real package never sees the preview and the preview never sees the real one.
 * @param {{ hostname: string }} where - location
 */
export function packageIdFor(where) {
  const preview = /^pr-(\d+)-availabooks-author\.[a-z0-9-]+\.workers\.dev$/.exec(where?.hostname || "");
  return preview ? `${PACKAGE_ID}-pr-${preview[1]}` : PACKAGE_ID;
}
export const REQUEST = "preview.request";
export const RESULT = "preview.result";
export const ERROR = "preview.error";

const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const BRANCH = /^[A-Za-z0-9._/-]{1,200}$/;
const JOB = /^[A-Za-z0-9-]{1,64}$/;
const MAX_PROBLEMS = 100; // a message is at most 64 KB
const MAX_MESSAGE = 400; // characters of each problem's message
const RESULT_TTL = 3600; // seconds the hub keeps a result, so the package can still collect it

/**
 * The book and branch a request names, or null when it isn't a usable request.
 * @param {unknown} body
 * @returns {{ jobId: string, repo: string, branch: string } | null}
 */
export function readRequest(body) {
  if (!body || typeof body !== "object") return null;
  const { jobId, repo, branch } = body;
  if (typeof jobId !== "string" || !JOB.test(jobId)) return null;
  if (typeof repo !== "string" || !REPO.test(repo)) return null;
  if (typeof branch !== "string" || !BRANCH.test(branch) || branch.includes("..")) return null;
  return { jobId, repo, branch };
}

/**
 * The result message's body: what the build and its check found, kept well under 64 KB.
 * @param {string} jobId
 * @param {{ repo: string, branch: string, commit: string, buildError?: string | null,
 *           report: { errors: number, warnings: number, problems: { severity: string, file: string, line?: number, message: string }[] },
 *           chapterCount?: number, missingClips?: number }} outcome
 */
export function resultBody(jobId, outcome) {
  const problems = outcome.report?.problems || [];
  // Errors first, so a long list keeps the ones that matter.
  const ordered = [...problems.filter((p) => p.severity === "error"), ...problems.filter((p) => p.severity !== "error")];
  return {
    jobId,
    repo: outcome.repo,
    branch: outcome.branch,
    commit: outcome.commit,
    built: !outcome.buildError,
    ...(outcome.buildError ? { buildError: String(outcome.buildError).slice(0, 2000) } : {}),
    ...(Number.isInteger(outcome.chapterCount) ? { chapters: outcome.chapterCount } : {}),
    ...(Number.isInteger(outcome.missingClips) ? { missingClips: outcome.missingClips } : {}),
    errors: outcome.report?.errors || 0,
    warnings: outcome.report?.warnings || 0,
    problems: ordered.slice(0, MAX_PROBLEMS).map((p) => ({
      severity: p.severity,
      file: p.file,
      ...(p.line ? { line: p.line } : {}),
      message: String(p.message).slice(0, MAX_MESSAGE),
    })),
    ...(problems.length > MAX_PROBLEMS ? { problemsShown: MAX_PROBLEMS, problemsTotal: problems.length } : {}),
  };
}

/**
 * Answers the package's preview requests while this page is open, one build at a time.
 *
 * @param {object} options
 * @param {{ listen: Function, post: Function, installed: Function }} options.channel - cloud.channel(PACKAGE_ID)
 * @param {(repo: string, branch: string) => Promise<object>} options.build - builds and checks a branch; resolves with
 *   resultBody's outcome, or rejects with an Error whose message the assistant can pass on to the author
 * @param {(text: string, kind?: string) => void} [options.log]
 * @param {string[]} [options.otherTypes] - other messages to listen for on the same channel (the AI's announcements,
 *   js/ai-presence.js). One listener serves all of them: each one resumes from a position kept per channel, so two
 *   listeners would lose each other's place.
 * @param {(msg: object) => void} [options.onOther] - called with each of those, without waiting for a build
 * @returns {Promise<(() => void) | null>} stop, or null when the package isn't installed in this cloud
 */
export async function answerPreviewRequests({ channel, build, log = () => {}, otherTypes = [], onOther = () => {} }) {
  if (!(await channel.installed())) return null;
  let queue = Promise.resolve();

  async function handle(msg) {
    const request = readRequest(msg.body);
    if (!request) {
      await channel.post(ERROR, { jobId: typeof msg.body?.jobId === "string" ? msg.body.jobId.slice(0, 64) : null, error: "That preview request didn't name a book and branch." }, { replyTo: msg.id });
      return;
    }
    const { jobId, repo, branch } = request;
    log(`Your AI assistant asked for a preview of ${repo} ${branch}.`);
    try {
      const outcome = await build(repo, branch);
      await channel.post(RESULT, resultBody(jobId, outcome), { replyTo: msg.id, ttlSeconds: RESULT_TTL });
    } catch (err) {
      log(`Couldn't preview ${repo} ${branch} for your assistant: ${err.message}`, "err");
      await channel.post(ERROR, { jobId, repo, branch, error: String(err.message || err).slice(0, 2000) }, { replyTo: msg.id, ttlSeconds: RESULT_TTL });
    }
  }

  // The listener keeps waiting while a build runs, so the package still sees this page as present.
  return channel.listen(
    (msg) => {
      if (msg.type !== REQUEST) {
        try {
          onOther(msg);
        } catch (err) {
          log(`Couldn't show what your assistant did: ${err.message}`, "err");
        }
        return;
      }
      queue = queue.then(() => handle(msg)).catch((err) => log(`Couldn't answer your assistant: ${err.message}`, "err"));
    },
    { types: [REQUEST, ...otherTypes] },
  );
}
