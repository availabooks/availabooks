// The app's page: shows whether a GitHub token is set, when the assistant last reached Author Tools, and what its tools
// have changed.

const LABELS = {
  create_branch: "Made a branch", // before 0.7.0
  draft_status: "Started the draft",
  sync_draft: "Brought in the manuscript",
  restore_version: "Restored a version",
  write_file: "Wrote a file",
  delete_file: "Deleted a file",
};
const $ = (id) => document.getElementById(id);

function cell(text, href) {
  const td = document.createElement("td");
  if (href) {
    const a = document.createElement("a");
    a.href = href;
    a.textContent = text;
    td.append(a);
  } else {
    td.textContent = text || "";
  }
  return td;
}

async function show() {
  const response = await fetch("/api/activity");
  if (!response.ok) return;
  const { activity, tokenSet, contact } = await response.json();
  $("status").hidden = tokenSet;
  if (contact?.at) {
    const when = new Date(contact.at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
    $("contact").textContent = `Your assistant last reached your open Author Tools tab on ${when}.`;
  }
  $("token-missing").hidden = tokenSet;
  if (!activity.length) return;
  const body = $("activity").querySelector("tbody");
  for (const item of activity) {
    const tr = document.createElement("tr");
    const when = new Date(item.at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
    const github = `https://github.com/${item.repo}`;
    tr.append(
      cell(when),
      cell(LABELS[item.tool] || item.tool),
      cell(item.repo, github),
      cell(item.branch, `${github}/tree/${encodeURIComponent(item.branch)}`),
      cell(item.path || ""),
    );
    body.append(tr);
  }
  $("activity").hidden = false;
  $("activity-empty").hidden = true;
}

show().catch((err) => console.error(err));
