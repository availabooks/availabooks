// Placeholders shown while a screen waits for its data: faint shapes, roughly
// where the real content will go, that glow gently until it arrives
// (css/app.css, "Loading placeholders"). Every screen uses these rather than
// a spinner or "Loading…", so the page keeps its shape as content fills in.
//
// Placeholders are hidden from screen readers; say what's loading in a
// role="status" element instead.

/** A placeholder block; className sizes it (such as "ghost-line", "ghost-chip"). */
export function ghost(className = "ghost-line", { width } = {}) {
  const el = document.createElement("span");
  el.className = `ghost ${className}`;
  el.setAttribute("aria-hidden", "true");
  if (width) el.style.width = width;
  return el;
}

/** A few lines of placeholder text, the last one shorter, like a paragraph. */
export function ghostLines(count = 3) {
  const box = document.createElement("span");
  box.className = "ghost-lines";
  box.setAttribute("aria-hidden", "true");
  for (let i = 0; i < count; i++) box.appendChild(ghost("ghost-line", { width: i === count - 1 ? "60%" : "100%" }));
  return box;
}

/** A placeholder book card for the shelf: a cover, a status chip and a line. */
export function ghostBookCard() {
  const li = document.createElement("li");
  li.className = "ghost-card";
  li.setAttribute("aria-hidden", "true");
  const body = document.createElement("span");
  body.className = "card-body";
  body.append(ghost("ghost-chip"), ghost("ghost-line", { width: "85%" }));
  li.append(ghost("ghost-cover"), body);
  return li;
}
