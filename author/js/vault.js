// Keeps an author's GitHub token in their own UseMyCloud hub, so they paste
// it once and it follows them to any browser or computer. The value is
// encrypted in the browser (AES-256-GCM, with a key the hub hands to this
// site when it connects); the hub stores only ciphertext. Authors sign in with
// their hub; the token is pasted once, after the hub connects.
//
// Note: UseMyCloud ties access to this page's origin, https://author.availabooks.org,
// which nothing else is served from.
//
// With { channels: true }, connect() also asks for the "channel" scope, so the authoring package in
// the same cloud can ask this page to build previews (js/assistant-channel.js). Hubs before 0.27.0
// refuse a scope they don't know, so a connection asks for it only when the hub is known to have channels:
// hubHasChannels asks a hub's /version before signing in (js/channel-hubs.js), and supportsChannels asks
// a connected hub, so the page can offer to connect again with them.
//
// With { websites: true }, connect() also asks for the "websites" scope, so Publish can put the book on a
// website in the author's own cloud (js/publish.js). Hubs that don't know the scope refuse it, so it is asked
// for only when the author presses Publish's "Let Author Tools publish", once supportsWebsites() says the hub
// has it. Connecting again keeps every scope the hub already granted, so allowing one doesn't drop another.

import { UseMyCloud, normalizeHubUrl } from "./vendor/usemycloud.js";

const COLLECTION = "author-tools";
const KEY = "github-token";
/** When the author's AI last reached this page through the authoring package: { at, ai }. */
const CONTACT_KEY = "ai-contact";
/** The author's answers to the offers of the Availabooks author app (js/app-offer.js): { notNow, later }. */
const APP_OFFER_KEY = "app-offer";
/** A book's website in the author's cloud, by repository: "book-site.<owner>~<name>" = { name, url, commit, builtAt, slug, listed, siteCommit }. */
const BOOK_SITE_PREFIX = "book-site.";
/** A draft preview (js/draft-preview.js), by repository and branch: "draft-preview.<owner>~<name>~<branch>" = { name, url, branch, commit, savedAt, sharedAt }. */
const DRAFT_PREVIEW_PREFIX = "draft-preview.";

/** The key part for a repository: GitHub names use only letters, digits, "-", "_" and ".", so "~" can't clash. */
export const bookKey = (repo) => String(repo || "").replace("/", "~");

/** A draft preview's key: the branch's characters a key can't hold ("/" in older branches) become "_". */
export const draftPreviewKey = (repo, branch) => `${DRAFT_PREVIEW_PREFIX}${bookKey(repo)}~${String(branch || "").replace(/[^A-Za-z0-9._-]/g, "_")}`;

/** A picture the author chose for one of their AIs, by its name: "ai-picture.<pictureKey(name)>" = { ai, image, savedAt }. */
const PICTURE_PREFIX = "ai-picture.";

/** The key part for an AI's name: lowercase letters, digits and dashes, so "Claude" and "claude " share one picture. */
export function pictureKey(name) {
  return String(name || "")
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
}

const MESSAGES = {
  popup_blocked: "Your browser blocked the sign-in window. Allow pop-ups for this page and try again.",
  cancelled: "The cloud's sign-in window was closed before connecting.",
  denied: "You chose not to connect this page to your cloud.",
  hub_not_found: "Couldn't find a cloud with that name. Check it and try again.",
  invalid_hub: "Type your cloud's name, such as alice, or its address.",
  locked: "Connect to your cloud again to unlock the saved token.",
  decrypt_failed: "The token in your cloud couldn't be unlocked. Paste your token again to replace it.",
  encryption_unavailable: "Your cloud can't encrypt data yet, so the token wasn't saved there. Ask its owner to update it.",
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
 * The part of a hub's address that is the author's own: "alice" for https://cloud-hub.alice.workers.dev, the host
 * name for any other address, and "" for nothing or an address that can't be read.
 * @param {string} address - a hub address or a cloud name, as typed
 */
export function hubName(address) {
  if (!address) return "";
  let host;
  try {
    host = new URL(normalizeHubUrl(address)).hostname;
  } catch {
    return "";
  }
  return /^cloud-hub\.([^.]+)\.workers\.dev$/.exec(host)?.[1] || host;
}

/**
 * @param {object} [cloud] - A UseMyCloud instance (tests pass a stand-in).
 * @param {{ fetchImpl?: typeof fetch }} [options]
 */
export function createVault(cloud = new UseMyCloud({ scopes: ["data"], encrypt: true }), { fetchImpl = (...args) => fetch(...args) } = {}) {
  const store = () => cloud.db.collection(COLLECTION);

  return {
    get connected() {
      return cloud.connected;
    },
    get lastHub() {
      return cloud.lastHub || "";
    },
    /** The connected hub's own name ("alice"), for the header; "" when not connected. */
    get hubName() {
      return cloud.connected ? hubName(cloud.hub || cloud.lastHub) : "";
    },
    /**
     * The address an AI adds as a connector: the connected cloud's, or the one remembered from the last connection,
     * followed by /mcp. "" when this browser knows no cloud yet.
     */
    get mcpUrl() {
      let hub = cloud.hub || "";
      if (!hub && cloud.lastHub) {
        try {
          hub = normalizeHubUrl(cloud.lastHub);
        } catch (err) {
          console.warn(`Couldn't read the remembered cloud address "${cloud.lastHub}": ${err.message}`);
        }
      }
      return hub ? `${hub.replace(/\/+$/, "")}/mcp` : "";
    },
    /** Whether this connection lets the page publish websites in the cloud. */
    get canPublishWebsites() {
      return cloud.connected && (cloud.grantedScopes || []).includes("websites");
    },

    /** Whether this connection lets the page answer apps in the cloud (connected after channels came in). */
    get canUseChannels() {
      return cloud.connected && (cloud.grantedScopes || []).includes("channel");
    },

    /** A channel to an app in the author's cloud, by its package id. */
    channel(app) {
      return cloud.channel(app);
    },

    /** The connected cloud's install screen for a CODE package (its update screen when it's installed). */
    installUrl(code) {
      return cloud.installUrl(code);
    },

    /** @returns {Promise<{ notNow?: boolean, later?: string } | null>} */
    async loadAppOffer() {
      const value = await store().get(APP_OFFER_KEY);
      if (!value || typeof value !== "object") return null;
      return { notNow: value.notNow === true, ...(typeof value.later === "string" ? { later: value.later } : {}) };
    },

    async saveAppOffer({ notNow = false, later } = {}) {
      await store().put(APP_OFFER_KEY, { notNow: Boolean(notNow), ...(typeof later === "string" ? { later } : {}) });
    },

    /**
     * Opens the hub's sign-in pop-up. Call it straight from a click handler.
     * @param {string} [hub]
     * @param {{ channels?: boolean }} [options] - also ask for the "channel" scope (hub 0.27.0 or later)
     */
    connect(hub, { channels = false, websites = false } = {}) {
      const keep = cloud.connected ? cloud.grantedScopes || [] : [];
      const wanted = new Set(["data", ...keep, ...(channels ? ["channel"] : []), ...(websites ? ["websites"] : [])]);
      cloud.scopes = [...wanted];
      return cloud.connect(hub || undefined);
    },

    /**
     * Whether the connected hub can publish websites for this page: "ready" (allowed), "allow" (the hub has
     * websites; connect again with them), "update" (the hub is too old), "hosting" (app hosting or the File
     * Vault is off; reason says which), or "unknown" (the hub couldn't be asked).
     * @returns {Promise<{ state: "ready" | "allow" | "update" | "hosting" | "unknown", reason?: string, quota?: number, used?: number }>}
     */
    async websiteSupport() {
      if (!cloud.connected) return { state: "unknown" };
      if ((cloud.grantedScopes || []).includes("websites")) {
        try {
          const site = (await cloud.me())?.capabilities?.websites;
          if (site && !site.available) {
            return site.reason === "not_supported" ? { state: "unsupported", reason: site.reason } : { state: "hosting", reason: site.reason || "hosting_not_connected" };
          }
          return { state: "ready", ...(site ? { storage: site.storage, maxFileBytes: site.maxFileBytes, quota: site.quota, used: site.used } : {}) };
        } catch (err) {
          console.warn(`Couldn't ask your cloud about websites: ${err.message}`);
          return { state: "ready" };
        }
      }
      // Before the scope is granted, the hub's /version says whether it has websites at all: true, false (a
      // cloud useMyCloud runs, which can't), or missing (too old).
      try {
        const response = await fetchImpl(`${String(cloud.hub).replace(/\/+$/, "")}/version`, { cache: "no-store" });
        if (!response.ok) return { state: "unknown" };
        const websites = (await response.json())?.features?.websites;
        return websites === true ? { state: "allow" } : websites === false ? { state: "unsupported" } : { state: "update" };
      } catch {
        return { state: "unknown" };
      }
    },

    /**
     * What the cloud takes in a website now (capabilities.websites in /api/v1/me): { storage: "r2" | "d1",
     * maxFileBytes, maxFiles, quota, used }, or null when it can't be read (the upload then says what's wrong).
     */
    async websiteLimits() {
      try {
        return (await cloud.me())?.capabilities?.websites || null;
      } catch {
        return null;
      }
    },

    /** Publishes a website in the author's cloud (SDK cloud.websites.publish). */
    publishWebsite(name, files, options) {
      return cloud.websites.publish(name, files, options);
    },

    /** The book's website in the author's cloud, as last published from Author Tools, or null. */
    async loadBookSite(repo) {
      const value = await store().get(BOOK_SITE_PREFIX + bookKey(repo));
      return value && typeof value.name === "string" && typeof value.url === "string" ? value : null;
    },

    async saveBookSite(repo, record) {
      await store().put(BOOK_SITE_PREFIX + bookKey(repo), record);
    },

    /** Deletes a website this page made in the author's cloud (SDK cloud.websites.delete). */
    deleteWebsite(name) {
      return cloud.websites.delete(name);
    },

    /** A branch's draft preview, as last shared from Author Tools, or null. */
    async loadDraftPreview(repo, branch) {
      const value = await store().get(draftPreviewKey(repo, branch));
      return value && typeof value.name === "string" && typeof value.url === "string" ? value : null;
    },

    async saveDraftPreview(repo, branch, record) {
      await store().put(draftPreviewKey(repo, branch), record);
    },

    /** Forgets a branch's draft preview; nothing saved is not an error. */
    async clearDraftPreview(repo, branch) {
      try {
        await store().delete(draftPreviewKey(repo, branch));
      } catch (err) {
        if (err?.code !== "not_found") throw err;
      }
    },

    /** Whether the connected hub has channels (0.27.0 or later). */
    async supportsChannels() {
      const me = await cloud.me();
      return Boolean(me?.features?.channel);
    },

    /**
     * Whether a hub has channels, before connecting to it: its /version's features.channel. null when it couldn't
     * be asked.
     * @param {string} origin - the hub's origin, such as https://cloud-hub.alice.workers.dev
     * @returns {Promise<boolean | null>}
     */
    async hubHasChannels(origin) {
      try {
        const response = await fetchImpl(`${String(origin).replace(/\/+$/, "")}/version`, { cache: "no-store" });
        if (!response.ok) return null;
        return (await response.json())?.features?.channel === true;
      } catch {
        return null;
      }
    },

    /** @returns {Promise<{ token: string, login: string | null, savedAt: string | null } | null>} */
    async loadToken() {
      const value = await store().get(KEY);
      if (!value || typeof value.token !== "string" || !value.token) return null;
      return { token: value.token, login: value.login || null, savedAt: value.savedAt || null };
    },

    async saveToken(token, login) {
      await store().put(KEY, { token, login: login || null, savedAt: new Date().toISOString() });
    },

    /** @returns {Promise<{ at: string, ai: string | null } | null>} */
    async loadAiContact() {
      const value = await store().get(CONTACT_KEY);
      if (!value || typeof value.at !== "string" || !Number.isFinite(Date.parse(value.at))) return null;
      return { at: value.at, ai: typeof value.ai === "string" ? value.ai : null };
    },

    async saveAiContact({ at, ai }) {
      await store().put(CONTACT_KEY, { at, ai: ai || null });
    },

    /** The pictures the author chose for their AIs: { [pictureKey]: { ai, image } }. */
    async loadAiPictures() {
      const out = {};
      for (const { key, value } of await store().all({ prefix: PICTURE_PREFIX })) {
        if (value && typeof value.image === "string" && value.image.startsWith("data:image/")) {
          out[key.slice(PICTURE_PREFIX.length)] = { ai: typeof value.ai === "string" ? value.ai : "", image: value.image };
        }
      }
      return out;
    },

    /** Saves the picture for an AI (a small data: URL, see js/picture.js); image null deletes it. */
    async saveAiPicture(ai, image) {
      const key = pictureKey(ai);
      if (!key) throw new Error("Your AI hasn't given its name yet, so a picture can't be kept for it.");
      if (!image) {
        try {
          await store().delete(PICTURE_PREFIX + key);
        } catch (err) {
          if (err?.code !== "not_found") throw err;
        }
        return;
      }
      await store().put(PICTURE_PREFIX + key, { ai, image, savedAt: new Date().toISOString() });
    },

    /** Deletes the saved token; nothing saved is not an error. */
    async forgetToken() {
      try {
        await store().delete(KEY);
      } catch (err) {
        if (err?.code !== "not_found") throw err;
      }
    },

    /** Disconnects this browser from the hub (the token stays saved there). */
    disconnect() {
      return cloud.disconnect();
    },

    onChange(fn) {
      cloud.addEventListener("change", fn);
    },
  };
}
