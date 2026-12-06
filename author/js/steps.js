// A list of a process's steps: each shows a spinner while it runs and a
// check mark (or ✗, or !) once it's settled. Used by New book, Build preview
// and Publish.
//
// Processes report through progress(text, { detail }): plain text starts a
// new step (the one before is then done); a detail, such as "12 of 40
// files", shows under the step that is running instead.

/**
 * @param {HTMLElement} list - A <ul class="steps">; its old steps are cleared.
 */
export function stepList(list) {
  list.innerHTML = "";
  list.hidden = false;
  let current = null;

  function add(text) {
    const li = document.createElement("li");
    const icon = document.createElement("span");
    icon.className = "step-icon spinner";
    icon.setAttribute("aria-label", "working");
    const label = document.createElement("span");
    label.textContent = text.replace(/…$/, "");
    const note = document.createElement("div");
    note.className = "step-note";
    note.hidden = true;
    li.append(icon, label, note);
    list.appendChild(li);
    const settle = (kind, mark, text = "") => {
      icon.className = `step-icon ${kind}`;
      icon.textContent = mark;
      icon.setAttribute("aria-label", kind);
      note.textContent = text;
      note.hidden = !text;
    };
    return {
      detail(text) {
        note.textContent = text;
        note.hidden = !text;
      },
      done: () => settle("ok", "✓"),
      warn: (text) => settle("warn", "!", text),
      fail: (text) => settle("err", "✗", text),
    };
  }

  return {
    /** Starts a step, or with { detail: true } updates the running one. */
    progress(text, { detail = false } = {}) {
      if (detail && current) {
        current.detail(text);
        return;
      }
      current?.done();
      current = add(text);
    },
    /** The running step is done. */
    done() {
      current?.done();
      current = null;
    },
    /** The running step finished, but with something to know. */
    warn(text) {
      if (!current) {
        current = add(text);
        text = "";
      }
      current.warn(text);
      current = null;
    },
    /** The running step failed (or, with none running, a failed line). */
    fail(text) {
      if (!current) {
        current = add(text);
        text = "";
      }
      current.fail(text);
      current = null;
    },
  };
}
