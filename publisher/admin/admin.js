// admin.availabooks.org: an AvailaBooks admin signs in with their own useMyCloud cloud and authorizes
// books for availabooks.org. The Worker behind it (../src/index.js) checks every call with the admin's
// cloud, so this page decides nothing itself.

import { UseMyCloud } from "./usemycloud.js";
import { createAdminApi, messageFor, slugFor } from "./admin-api.js";

const $ = (id) => document.getElementById(id);
// The connection only proves who the admin is: the page keeps nothing in their cloud.
const cloud = new UseMyCloud({ scopes: ["data"] });
const api = createAdminApi({ cloud });

function show(section) {
  for (const id of ["sign-in", "refused", "books"]) $(id).hidden = id !== section;
  $("who").hidden = !cloud.connected;
  $("who-hub").textContent = cloud.connected ? new URL(cloud.hub).hostname : "";
}

function say(text, error = false) {
  $("status").textContent = text || "";
  $("status").classList.toggle("error", !!error);
}

const short = (sha) => (sha ? sha.slice(0, 7) : "");
const day = (iso) => (iso ? new Date(iso).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" }) : "");

function cell(...children) {
  const td = document.createElement("td");
  for (const child of children) if (child) td.append(child);
  return td;
}

function link(text, href) {
  const a = document.createElement("a");
  a.href = href;
  a.textContent = text;
  a.target = "_blank";
  a.rel = "noopener";
  return a;
}

function small(text) {
  const el = document.createElement("small");
  el.textContent = text;
  return el;
}

function row(book) {
  const tr = document.createElement("tr");
  const authorized =
    book.source === "catalog" ? small("In site/catalog.json") : small(`By ${new URL(book.by).hostname}, ${day(book.at)}`);
  let online;
  if (book.live && book.approved?.commit && book.approved.commit !== book.live) online = small(`${short(book.live)} live; ${short(book.approved.commit)} on its way`);
  else if (book.live) online = Object.assign(link(`Live (${short(book.live)})`, `https://availabooks.org/${book.slug}/`), { className: "ok" });
  else if (book.approved?.commit) online = small(`${short(book.approved.commit)} on its way`);
  else online = small("Not published yet");
  const actions = cell();
  if (book.source === "admin") {
    const off = document.createElement("button");
    off.type = "button";
    off.className = "danger";
    off.textContent = "Take off";
    off.onclick = () => takeOff(book, off);
    actions.append(off);
  }
  tr.append(
    cell(document.createTextNode(book.slug)),
    cell(link(book.repository, `https://github.com/${book.repository}`)),
    cell(authorized),
    cell(online),
    actions,
  );
  return tr;
}

/** Shows the books. keepMessage: leave what the page just said (after authorizing or taking a book off). */
async function load({ keepMessage = false } = {}) {
  if (!cloud.connected) {
    show("sign-in");
    return;
  }
  if (!keepMessage) say("Loading…");
  try {
    const { books } = await api.books();
    $("book-rows").replaceChildren(...books.map(row));
    show("books");
    if (!keepMessage) say("");
  } catch (err) {
    refused(err);
  }
}

function refused(err) {
  if (err.status === "not-admin") {
    $("refused-text").textContent = `${new URL(cloud.hub).hostname} isn't one of AvailaBooks' admins. Admins' clouds are listed in publisher/wrangler.jsonc (ADMIN_HUBS) in availabooks/availabooks.`;
    show("refused");
    say("");
    return;
  }
  if (err.status === "not-connected" || err.status === "sign-in") {
    cloud.disconnect();
    show("sign-in");
  }
  say(messageFor(err), true);
}

async function takeOff(book, button) {
  if (!confirm(`Take ${book.slug} off availabooks.org? Readers lose it at the next deploy, and its author can't publish it there until you authorize it again.`)) return;
  button.disabled = true;
  try {
    const answer = await api.takeOff(book.repository);
    say(answer.status === "deploying" ? `${book.slug} is coming off availabooks.org; the deploy has started.` : `${book.slug} is no longer authorized. It comes off at the next deploy.`);
    await load({ keepMessage: true });
  } catch (err) {
    button.disabled = false;
    say(messageFor(err), true);
  }
}

$("sign-in-form").onsubmit = async (event) => {
  event.preventDefault();
  say("");
  try {
    await cloud.connect($("hub-name").value.trim());
    await load();
  } catch (err) {
    say(err?.message || "Your cloud didn't let this page in.", true);
  }
};

$("sign-out").onclick = async () => {
  await cloud.disconnect();
  say("Signed out.");
  show("sign-in");
};

$("repo").oninput = () => {
  if (!$("slug").dataset.typed) $("slug").value = slugFor($("repo").value.trim());
};
$("slug").oninput = () => {
  $("slug").dataset.typed = $("slug").value ? "1" : "";
};

$("authorize").onsubmit = async (event) => {
  event.preventDefault();
  const repository = $("repo").value.trim().replace(/^https:\/\/github\.com\//, "").replace(/\.git$|\/$/g, "");
  const slug = $("slug").value.trim();
  $("authorize-go").disabled = true;
  try {
    const { book } = await api.authorize(repository, slug);
    say(`Authorized: ${book.repository} at availabooks.org/${book.slug}/. Its author can publish it there from Author Tools now.`);
    $("repo").value = "";
    $("slug").value = "";
    delete $("slug").dataset.typed;
    await load({ keepMessage: true });
  } catch (err) {
    say(messageFor(err), true);
  } finally {
    $("authorize-go").disabled = false;
  }
};

$("deploy").onclick = async () => {
  $("deploy").disabled = true;
  try {
    const { status } = await api.deploy();
    say(status === "deploying" ? "The availabooks.org deploy has started; it deploys only what changed." : "GitHub didn't start the deploy. Try again in a minute.", status !== "deploying");
  } catch (err) {
    say(messageFor(err), true);
  } finally {
    $("deploy").disabled = false;
  }
};

load();
