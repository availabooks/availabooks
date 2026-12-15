// The author's UseMyCloud hub, which is where their GitHub token lives. The token never reaches this
// page. The Availabooks authoring app in the author's cloud holds it (its GITHUB_TOKEN setting,
// author-hub/code.json) and makes the GitHub calls for the page: githubFetch() hands each request to
// the app, which adds the token, sends it to api.github.com and returns GitHub's answer. Code running
// in this page, including anything that goes wrong in it, therefore has no token to leak.
//
// Note: UseMyCloud ties access to this page's origin, https://author.availabooks.org,
// which nothing else is served from.
//
// With { channels: true }, connect() also asks for the "channel" scope, so the authoring package in
// the same cloud can ask this page to build previews (js/assistant-channel.js). Hubs before 0.27.0
// refuse a scope they don't know, so the first connection asks only for "data"; once connected, the
// page asks the hub whether it has channels (supportsChannels) and offers to connect again with them.

import { UseMyCloud } from "./vendor/usemycloud.js";


// ASSUMPTION (useMyCloud's side isn't built yet; confirm it when it is): the hub passes the signed-in
// owner's requests to the app's own routes under this prefix, and answers 404 with code "not_found"
// / "not_installed" when the app isn't in the cloud. These two paths are the only place the page
// depends on that: GET <base>/github/status -> { tokenSet: boolean }, and POST <base>/github, the
// proxy (author-hub/server/index.js).
const appBase = (appId) => `/api/v1/apps/${encodeURIComponent(appId)}`;

const MESSAGES = {
  popup_blocked: "Your browser blocked the sign-in window. Allow pop-ups for this page and try again.",
  cancelled: "The cloud's sign-in window was closed before connecting.",
  denied: "You chose not to connect this page to your cloud.",
  hub_not_found: "Couldn't find a cloud with that name. Check it and try again.",
  invalid_hub: "Type your cloud's name, such as alice, or its address.",
  not_connected: "This page isn't connected to your cloud.",
  network: "Couldn't reach your cloud. Check your connection and try again.",
};

/** A plain message for a UseMyCloud error. */
export function vaultMessage(err) {
  if (err?.code === "hub_old_address" && err.message) return err.message;
  if (err?.status === 401) return "Your cloud no longer accepts this page. Connect it again.";
  return MESSAGES[err?.code] || err?.message || "Something went wrong with your cloud.";
}

/**
 * @param {string} appId - The authoring app's id in CODE (assistant-channel.js packageIdFor: a PR's preview uses that PR's copy).
 * @param {object} [cloud] - A UseMyCloud instance (tests pass a stand-in).
 */
export function createVault(appId, cloud = new UseMyCloud({ scopes: ["data"], encrypt: true })) {
  const APP_BASE = appBase(appId);
  const store = () => cloud.db.collection(COLLECTION);

  return {
    get connected() {
      return cloud.connected;
    },
    get lastHub() {
      return cloud.lastHub || "";
    },
    /** Whether this connection lets the page answer apps in the cloud (connected after channels came in). */
    get canUseChannels() {
      return cloud.connected && (cloud.grantedScopes || []).includes("channel");
    },

    /** A channel to an app in the author's cloud, by its package id. */
    channel(app) {
      return cloud.channel(app);
    },

    /**
     * Opens the hub's sign-in pop-up. Call it straight from a click handler.
     * @param {string} [hub]
     * @param {{ channels?: boolean }} [options] - also ask for the "channel" scope (hub 0.27.0 or later)
     */
    connect(hub, { channels = false } = {}) {
      cloud.scopes = channels ? ["data", "channel"] : ["data"];
      return cloud.connect(hub || undefined);
    },

    /** Whether the connected hub has channels (0.27.0 or later). */
    async supportsChannels() {
      const me = await cloud.me();
      return Boolean(me?.features?.channel);
    },

    /**
     * Whether the authoring app in the connected cloud has a GitHub token.
     * @returns {Promise<"ok" | "not_set" | "no_app">} no_app: the app isn't installed in this cloud
     */
    async githubStatus() {
      let answer;
      try {
        answer = await cloud.request(`${APP_BASE}/github/status`);
      } catch (err) {
        if (err?.status === 404 || err?.code === "not_installed") return "no_app";
        throw err;
      }
      return answer?.tokenSet ? "ok" : "not_set";
    },

    /**
     * A fetch for api.github.com that goes through the authoring app, which adds the token. Pass it to
     * createGitHub. Resolves with a Response like GitHub's own (status, body); rejects only when the
     * cloud can't be reached.
     */
    async githubFetch(url, { method = "GET", headers = {}, body } = {}) {
      const keep = {};
      for (const [name, value] of Object.entries(headers)) {
        if (["accept", "content-type", "x-github-api-version"].includes(name.toLowerCase())) keep[name] = value;
      }
      const reply = await cloud.request(`${APP_BASE}/github`, { method: "POST", json: { method, url: String(url), headers: keep, body: body ?? null } });
      const bytes = reply.body ? Uint8Array.from(atob(reply.body), (c) => c.charCodeAt(0)) : null;
      const noBody = !bytes?.length || [101, 204, 205, 304].includes(reply.status);
      return new Response(noBody ? null : bytes, { status: reply.status, headers: reply.contentType ? { "Content-Type": reply.contentType } : {} });
    },

    /** Disconnects this browser from the hub (the token stays in your cloud). */
    disconnect() {
      return cloud.disconnect();
    },

    onChange(fn) {
      cloud.addEventListener("change", fn);
    },
  };
}
