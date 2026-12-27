// The caret of the rendered view (html-source.tsx), kept through what takes it
// away: a dialog of the app, and loading the document again. The new document
// has new nodes, so the place is remembered as the number of characters before
// it.

const SKIPPED = "script, style, noscript, template, textarea, [data-he-ui]";

// The text a caret can be in. Whitespace between blocks is left out: typing
// there would put bare text outside any paragraph.
function textNodes(doc: Document): Text[] {
  const nodes: Text[] = [];
  if (!doc.body) return nodes;
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node as Text;
    if (text.data.trim() && !text.parentElement?.closest(SKIPPED)) nodes.push(text);
  }
  return nodes;
}

// Characters before the caret; null when there is no caret.
export function caretOffset(doc: Document): number | null {
  const sel = doc.getSelection();
  if (!sel || sel.rangeCount === 0) return null;
  const range = sel.getRangeAt(0);
  let count = 0;
  for (const node of textNodes(doc)) {
    if (node === range.startContainer) return count + range.startOffset;
    if (range.comparePoint(node, 0) >= 0) break;
    count += node.data.length;
  }
  return count;
}

// Puts the caret after that many characters, or at the end of a shorter
// document. Not in text that isn't showing (a closed <details>, another tab),
// where typing would go unseen.
export function placeCaretAt(doc: Document, offset: number): void {
  const nodes = textNodes(doc);
  let left = offset;
  const at = nodes.find((node) => {
    if (left <= node.data.length) return true;
    left -= node.data.length;
    return false;
  });
  const node = at ?? nodes.at(-1);
  if (!node?.parentElement?.checkVisibility()) return;
  doc.getSelection()?.collapse(node, at ? left : node.data.length);
}

// Hands typing back to the document. Focus alone isn't enough: Chrome goes on
// sending keys to the selection made last, on the button that closed the
// dialog, until this document's own is set again.
export function resumeTyping(doc: Document): void {
  doc.defaultView?.focus();
  const sel = doc.getSelection();
  if (!sel || sel.rangeCount === 0) return;
  const range = sel.getRangeAt(0).cloneRange();
  sel.removeAllRanges();
  sel.addRange(range);
}
