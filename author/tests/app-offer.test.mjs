// Tests js/app-offer.js: what the page offers when the author signs in.
//   node --test tests/

import test from "node:test";
import assert from "node:assert/strict";
import { INSTALL_CODE, appStatus, offerFor } from "../js/app-offer.js";
import { PACKAGE_ID } from "../js/assistant-channel.js";

const status = (over = {}) => ({ installed: true, paired: true, version: "0.8.1", update: null, ...over });

test("a cloud without the app is offered it, unless the author said not now", () => {
  assert.deepEqual(offerFor({ status: status({ installed: false, paired: false, version: null }), prefs: {}, canInstall: true }), { kind: "install" });
  assert.equal(offerFor({ status: status({ installed: false, paired: false }), prefs: { notNow: true }, canInstall: true }), null);
});

test("a newer version is offered until the author says later to that version", () => {
  const newer = status({ update: { version: "0.9.0" } });
  assert.deepEqual(offerFor({ status: newer, prefs: {}, canInstall: true }), { kind: "update", version: "0.9.0", have: "0.8.1" });
  assert.equal(offerFor({ status: newer, prefs: { later: "0.9.0" }, canInstall: true }), null);
  // "Later" was for 0.9.0: 0.9.1 is offered again, and "not now" (to installing) doesn't hide updates.
  assert.deepEqual(offerFor({ status: status({ update: { version: "0.9.1" } }), prefs: { later: "0.9.0", notNow: true }, canInstall: true }), {
    kind: "update",
    version: "0.9.1",
    have: "0.8.1",
  });
});

test("nothing is offered when it's current, when the owner built it, from a PR's preview, or when the cloud can't say", () => {
  assert.equal(offerFor({ status: status(), prefs: {}, canInstall: true }), null);
  assert.equal(offerFor({ status: status({ version: null, update: { version: "0.9.0" } }), prefs: {}, canInstall: true }), null);
  assert.equal(offerFor({ status: status({ installed: false, paired: false }), prefs: {}, canInstall: false }), null);
  assert.equal(offerFor({ status: null, prefs: {}, canInstall: true }), null);
  // An older cloud says only installed and paired: no update to offer.
  assert.equal(offerFor({ status: { installed: true, paired: true, version: null, update: null }, prefs: {}, canInstall: true }), null);
});

test("the cloud is asked by package id first, then by the owner's app name, with check passed on", async () => {
  const asked = [];
  const answers = { [PACKAGE_ID]: status({ installed: false, paired: false }), "availabooks-author": status({ version: null }) };
  const channelFor = (name) => ({
    async status(options) {
      asked.push([name, options]);
      return answers[name];
    },
  });
  const found = await appStatus(channelFor, [PACKAGE_ID, "availabooks-author"], { check: true });
  assert.equal(found.name, "availabooks-author");
  assert.deepEqual(asked, [
    [PACKAGE_ID, { check: true }],
    ["availabooks-author", { check: true }],
  ]);
  const none = await appStatus(() => ({ status: async () => status({ installed: false, paired: false }) }), [PACKAGE_ID]);
  assert.equal(none.status.installed, false);
});

test("the install code is the package's", () => {
  assert.equal(INSTALL_CODE, `code@${PACKAGE_ID}`);
});
