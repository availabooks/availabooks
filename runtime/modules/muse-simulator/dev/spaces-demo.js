// Dev-only setup: shows Spaces working end to end. Not part of the shipped catalog.
// A page (hosted by link), a Space that stores information (inline), an in-place
// edit, a publish with approval, and a delete. The dev page registers it for the picker.
import { defineSetup } from "/muse-simulator/src/engine.js"

export const SPACES_DEMO_ID = "spaces-demo"

// A Space that stores information: it saves through window.muse, so it keeps its list
// even when the phone redraws.
const packing = (title) => `<!doctype html><html><head><meta charset="utf-8"><title>Packing</title></head>
<body style="font-family:system-ui;margin:0;padding:16px">
<h1 style="font-size:20px;margin:0 0 10px">${title}</h1>
<ul id="l" style="padding-left:20px;line-height:1.8"></ul>
<form id="f"><input name="item" placeholder="Add an item" style="padding:8px;border:1px solid #ccc;border-radius:8px"> <button>Add</button></form>
<script>
  var items = []
  function draw() { l.innerHTML = ""; items.forEach(function (x) { var li = document.createElement("li"); li.textContent = x; l.append(li) }) }
  muse.get("items").then(function (v) { items = v || ["Sunscreen", "Rain jackets"]; draw() })
  f.onsubmit = function (e) { e.preventDefault(); if (!f.item.value) return; items.push(f.item.value); f.item.value = ""; draw(); muse.set("items", items) }
</script></body></html>`

export function defineSpacesDemo() {
    defineSetup(SPACES_DEMO_ID, {
        title: "Spaces demo (dev)",
        checklist: ["Ask for a space", "Open it from chat", "Add something and fix it", "Publish the page", "Delete a space"],
        intro: "Hi! Tell me what to build.",
        steps: [
            { user: "Plan our lake weekend as a space",
              muse: [
                  "Here is a first version: a trip page, plus a packing list that remembers what you add.",
                  { card: { type: "space", id: "trip", title: "Family trip", body: "Page · hosted, shows the plan" } },
              ],
              apply: { addLibrary: [
                  { id: "trip", icon: "🧩", title: "Family trip", src: new URL("apps/trip.html", import.meta.url).href },
              ][0] } },
            { space: "trip", muse: "That is a page: it shows things and keeps nothing. Now open the Library." },
            { tab: "library", muse: "Both are here, and the trip is in your sidebar too.",
              apply: { addLibrary: { id: "packing", icon: "🎒", title: "Packing list", kind: "stores", html: packing("Packing list") } } },
            { space: "packing", muse: "Add an item, go back, and open it again. This kind stores information, so it is still there.",
              apply: { updateSpace: { id: "packing", html: packing("Packing list for the lake") } } },
            { share: "packing", muse: "Now share it. Notice there is no public link for a Space that stores information." },
            { space: "trip", muse: "Pages are different. Open the trip and share it." },
            { share: "trip" },
            { publish: "trip", muse: "Published, and it needs your approval every time. The link is a snapshot; after a fix you publish again." },
            { delete: "trip", muse: "Deleted for good: the Space, its hosting, and its public link." },
        ],
        outro: "That is the whole Space cycle.",
    })
}
