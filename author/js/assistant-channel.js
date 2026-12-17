// Builds previews when the author's AI assistant asks, through the Availabooks authoring package
// (author-hub/) installed in the author's own cloud. The package posts "preview.request" on a
// useMyCloud channel; this page builds the branch, as Preview does, and posts "preview.result" (or
// "preview.error") back with the check's results. When the AI calls current_view, the package posts
// "view.request" and this page answers "view.result": the book, branch and tab showing, and in the preview
// the paragraphs on screen and the words selected (and, when asked, the controls on screen). When the AI calls
// use_page, the package posts "page.action" and this page does it (js/page-control.js) and answers "page.result".
// When the package has no GitHub key (or GitHub refused the one it had), it posts "github.key.request" and this page
// answers "github.key" with the key the author saved in their cloud, so they paste it once, here (giveKey below).
//
// Messages come from code in the author's cloud, not from the author, so they are data: a request can build a
// preview, read what this tab shows, or use a control on it as the author would (js/page-control.js).

import { readAction } from "./page-control.js";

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

/** The app's name in a cloud that runs its own build of the package (its home is the source, not CODE). */
export const APP_NAME = "availabooks-author";

/**
 * The names to ask the hub for, in order. A cloud that installed the package from CODE knows it by its package id; a
 * cloud that builds it (the publisher's, whose app lives in GitHub) knows it only by its app name, because the hub
 * matches package ids only for apps installed from CODE. A PR's preview talks only to its own copy.
 * @param {{ hostname: string }} where - location
 */
export function channelNamesFor(where) {
  const id = packageIdFor(where);
  return id === PACKAGE_ID ? [PACKAGE_ID, APP_NAME] : [id];
}
export const REQUEST = "preview.request";
export const RESULT = "preview.result";
export const ERROR = "preview.error";
export const VIEW_REQUEST = "view.request";
export const VIEW_RESULT = "view.result";
export const ACTION = "page.action";
export const ACTION_RESULT = "page.result";
export const KEY_REQUEST = "github.key.request";
export const KEY = "github.key";
const KEY_TTL = 300; // seconds the key waits in the channel for the package to take it
const ACTION_TTL = 60; // seconds: the AI is waiting for it now
const VIEW_TTL = 60; // seconds: what the author is viewing is only worth having now
const MAX_VIEW = 48_000; // characters of a view's message, under the channel's 64 KB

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
 * A view's message body, made to fit a channel message: passages on screen are dropped from the end until it does.
 * @param {string} jobId
 * @param {object} view - what describe() returned
 */
export function viewBody(jobId, view) {
  const body = { jobId, ...view };
  if (body.preview?.visible) body.preview = { ...body.preview, visible: [...body.preview.visible] };
  if (body.controls) body.controls = [...body.controls];
  while (JSON.stringify(body).length > MAX_VIEW && body.controls?.length) {
    body.controls.pop();
    body.controlsCut = true;
  }
  while (JSON.stringify(body).length > MAX_VIEW && body.preview?.visible?.length) body.preview.visible.pop();
  // The page's HTML is cut short rather than dropped: htmlNext says where the AI picks up.
  while (JSON.stringify(body).length > MAX_VIEW && typeof body.html === "string" && body.html.length) {
    const over = JSON.stringify(body).length - MAX_VIEW;
    body.html = body.html.slice(0, Math.max(0, body.html.length - Math.max(over, 500)));
    body.htmlNext = (body.htmlFrom || 0) + body.html.length;
  }
  if (JSON.stringify(body).length > MAX_VIEW) {
    if (body.preview?.selection) body.preview.selection = { ...body.preview.selection, text: body.preview.selection.text.slice(0, 4000) };
    if (body.file?.selection) body.file = { ...body.file, selection: { ...body.file.selection, text: body.file.selection.text.slice(0, 4000) } };
  }
  return body;
}

/**
 * Answers the package's preview requests while this page is open, one build at a time.
 *
 * @param {object} options
 * @param {{ listen: Function, post: Function, installed: Function }} options.channel - cloud.channel(PACKAGE_ID)
 * @param {(repo: string, branch: string, ai?: string) => Promise<object>} options.build - builds and checks a branch (ai:
 *   the name the asking AI gave, unchecked); resolves with
 *   resultBody's outcome, or rejects with an Error whose message the assistant can pass on to the author
 * @param {(text: string, kind?: string) => void} [options.log]
 * @param {string[]} [options.otherTypes] - other messages to listen for on the same channel (the AI's announcements,
 *   js/ai-presence.js). One listener serves all of them: each one resumes from a position kept per channel, so two
 *   listeners would lose each other's place.
 * @param {(msg: object) => void} [options.onOther] - called with each of those, without waiting for a build
 * @param {(ai?: string, ask?: { controls: boolean, html?: boolean, htmlFrom?: number, selector?: string }) => Promise<object> | object} [options.describe] - what
 *   this tab shows now, for the AI's current_view (with the controls on screen, or a part of the page's HTML, when it asks);
 *   without it, view requests go unanswered
 * @param {(ask: { jobId: string, control: string, action: string, text?: string }, ai?: string) => Promise<object>} [options.act] - uses a
 *   control on this tab, for the AI's use_page: resolves with { status, note?, control?, view? }; without it, those go unanswered
 * @param {() => ({ token: string, login: string | null } | null)} [options.giveKey] - the GitHub key the author saved in
 *   their cloud, for the package's own GitHub calls, or null when this tab has none; without it, key requests go unanswered
 * @returns {Promise<(() => void) | null>} stop, or null when the package isn't installed in this cloud
 */
/** The name the asking AI gave in a request, as sent (the page cleans it), or undefined. */
const aiOf = (msg) => (typeof msg.body?.ai === "string" ? msg.body.ai.slice(0, 80) : undefined);

export async function answerPreviewRequests({ channel, build, log = () => {}, otherTypes = [], onOther = () => {}, describe = null, act = null, giveKey = null }) {
  if (!(await channel.installed())) return null;
  let queue = Promise.resolve();

  async function handle(msg) {
    const request = readRequest(msg.body);
    if (!request) {
      await channel.post(ERROR, { jobId: typeof msg.body?.jobId === "string" ? msg.body.jobId.slice(0, 64) : null, error: "That preview request didn't name a book and branch." }, { replyTo: msg.id });
      return;
    }
    const { jobId, repo, branch } = request;
    try {
      const outcome = await build(repo, branch, aiOf(msg));
      await channel.post(RESULT, resultBody(jobId, outcome), { replyTo: msg.id, ttlSeconds: RESULT_TTL });
    } catch (err) {
      log(`Couldn't preview ${repo} ${branch} for your assistant: ${err.message}`, "err");
      await channel.post(ERROR, { jobId, repo, branch, error: String(err.message || err).slice(0, 2000) }, { replyTo: msg.id, ttlSeconds: RESULT_TTL });
    }
  }

  // Answered at once, not after a build: the AI is waiting, and a view takes no time to read.
  async function answerView(msg) {
    const jobId = typeof msg.body?.jobId === "string" && JOB.test(msg.body.jobId) ? msg.body.jobId : null;
    if (!jobId) return;
    try {
      const from = msg.body?.htmlFrom;
      const view = await describe(aiOf(msg), {
        controls: msg.body?.controls === true,
        ...(msg.body?.html === true
          ? {
              html: true,
              htmlFrom: Number.isInteger(from) && from >= 0 ? from : 0,
              ...(typeof msg.body.selector === "string" && msg.body.selector ? { selector: msg.body.selector.slice(0, 200) } : {}),
            }
          : {}),
      });
      await channel.post(VIEW_RESULT, viewBody(jobId, view), { replyTo: msg.id, ttlSeconds: VIEW_TTL });
    } catch (err) {
      log(`Couldn't tell your AI what you're viewing: ${err.message}`, "err");
    }
  }

  // Done at once, like a view: the AI is waiting. A control that needs the author's Allow answers "asked" now.
  async function answerAction(msg) {
    const ask = readAction(msg.body);
    const jobId = typeof msg.body?.jobId === "string" && JOB.test(msg.body.jobId) ? msg.body.jobId : null;
    if (!jobId) return;
    let result;
    try {
      result = ask ? await act(ask, aiOf(msg)) : { status: "refused", note: "That request didn't name a control and an action." };
    } catch (err) {
      log(`Couldn't do what your AI asked on this page: ${err.message}`, "err");
      result = { status: "refused", note: String(err.message || err).slice(0, 400) };
    }
    const body = { jobId, ...result };
    if (body.view) {
      const { jobId: _, ...view } = viewBody(jobId, body.view);
      body.view = view;
    }
    await channel.post(ACTION_RESULT, body, { replyTo: msg.id, ttlSeconds: ACTION_TTL }).catch((err) => log(`Couldn't tell your AI what happened: ${err.message}`, "err"));
  }

  // The package's own GitHub calls need the author's key: only the package asks, and only for the key the author saved.
  async function answerKey(msg) {
    if (msg.from !== "app") return;
    const key = giveKey();
    if (!key?.token) return;
    try {
      await sendKey(channel, key, { replyTo: msg.id });
      log("Gave your GitHub key to the Availabooks author app in your cloud, for your AI's work on your books.", "ok");
    } catch (err) {
      log(`Couldn't give your GitHub key to the Availabooks author app: ${err.message}`, "err");
    }
  }

  // The listener keeps waiting while a build runs, so the package still sees this page as present.
  return channel.listen(
    (msg) => {
      if (msg.type === VIEW_REQUEST) {
        answerView(msg);
        return;
      }
      if (msg.type === ACTION) {
        answerAction(msg);
        return;
      }
      if (msg.type === KEY_REQUEST) {
        answerKey(msg);
        return;
      }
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
    { types: [REQUEST, ...(describe ? [VIEW_REQUEST] : []), ...(act ? [ACTION] : []), ...(giveKey ? [KEY_REQUEST] : []), ...otherTypes] },
  );
}

/**
 * Hands the package the author's GitHub key ("github.key"): when it asks, or when the author saves a new one.
 * @param {{ post: Function }} channel
 * @param {{ token: string, login?: string | null }} key
 */
export function sendKey(channel, { token, login = null }, { replyTo } = {}) {
  return channel.post(KEY, { token, login: login || null }, { ttlSeconds: KEY_TTL, ...(replyTo ? { replyTo } : {}) });
}
