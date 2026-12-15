// Each block of a chapter in a preview comes after a hidden comment naming where its markdown is
// (<!--ab-src:<path>:<n>-->, js/edit-blocks.js). This puts each block's key ("path:n") on its element, for
// book-editor.js (editing) and book-ai.js (watching the AI work) to find the blocks by.

export const MARK = /^\s*ab-src:(.+):(\d+(?:\.\d+)*)\s*$/;

/**
 * Every marked block on the page: its key ("path:n") on its element. Under a root of its own (blocks just added),
 * keyFor gives each mark's key.
 */
export function markBlocks(root = document.body, keyFor = (path, id) => `${path}:${id}`) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_COMMENT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const mark = MARK.exec(node.data);
    if (!mark) continue;
    let el = node.nextSibling;
    while (el && el.nodeType !== Node.ELEMENT_NODE) {
      // Text other than whitespace between the mark and an element: the block isn't an element.
      if (el.nodeType === Node.TEXT_NODE && el.data.trim()) el = null;
      else el = el.nextSibling;
    }
    if (!el || el.tagName === "SCRIPT" || el.tagName === "SECTION") continue;
    el.dataset.abKey = keyFor(mark[1], mark[2]);
  }
}
