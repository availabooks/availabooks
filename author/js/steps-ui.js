// The page's numbered steps: each a <details class="step" data-step="name">.
// A step can be disabled (greyed out, won't open) until it makes sense, such as
// Chapters before a book is chosen. Which of the remembered steps the author
// leaves open is kept in localStorage and restored on the next visit.
//
// onOpen(name) runs whenever a step opens, by a click or from code.

/**
 * @param {{ storageKey: string, remembered: string[], onOpen: (name: string) => void }} options
 */
export function createSteps({ storageKey, remembered, onOpen }) {
  const steps = new Map([...document.querySelectorAll("details.step")].map((el) => [el.dataset.step, el]));
  // Steps the author just clicked: only their toggles are remembered, not the page's own opening and closing.
  const clicked = new Set();

  const saved = () => {
    try {
      const names = JSON.parse(localStorage.getItem(storageKey) || "null");
      return Array.isArray(names) ? names : null;
    } catch {
      return null;
    }
  };

  /** Records the open steps; a disabled step (closed only because it can't open yet) keeps what it had. */
  function save() {
    const before = saved() ?? [];
    const open = remembered.filter((name) => {
      const el = steps.get(name);
      return el?.classList.contains("disabled") ? before.includes(name) : el?.open;
    });
    localStorage.setItem(storageKey, JSON.stringify(open));
  }

  for (const [name, el] of steps) {
    const summary = el.querySelector(":scope > summary");
    summary.addEventListener("click", (event) => {
      if (el.classList.contains("disabled")) {
        event.preventDefault();
        return;
      }
      clicked.add(name);
    });
    el.addEventListener("toggle", () => {
      if (clicked.delete(name) && remembered.includes(name)) save();
      if (el.open) onOpen(name);
    });
  }

  function get(name) {
    const el = steps.get(name);
    if (!el) throw new Error(`No step "${name}".`);
    return el;
  }

  return {
    isOpen: (name) => get(name).open,

    /** Opens a step (if it's enabled); with scroll, brings it (or an element in it) into view. */
    open(name, { scroll = false, to = null } = {}) {
      const el = get(name);
      if (el.classList.contains("disabled")) return;
      el.open = true;
      if (scroll) requestAnimationFrame(() => (to || el).scrollIntoView({ behavior: "smooth", block: "start" }));
    },

    close(name) {
      get(name).open = false;
    },

    /** Enables or disables steps; a disabled step closes. */
    enable(names, on = true) {
      for (const name of names) {
        const el = get(name);
        el.classList.toggle("disabled", !on);
        el.setAttribute("aria-disabled", String(!on));
        if (!on) el.open = false;
      }
    },

    /** The short text after a step's title. */
    summary(name, text, kind = "") {
      const sum = get(name).querySelector(".step-sum");
      sum.textContent = text || "";
      sum.className = `step-sum${kind ? ` ${kind}` : ""}`;
    },

    /** Opens the remembered steps that were open last time, or these when there's no record. */
    restore(fallback) {
      for (const name of saved() ?? fallback) if (remembered.includes(name)) this.open(name);
    },
  };
}
