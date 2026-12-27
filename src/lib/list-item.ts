import { ListItem as TiptapListItem } from "@tiptap/extension-list";

// Tiptap's list item has to start with a paragraph. Loading an item that
// starts with anything else (<li><img></li>, a heading, a nested list) split
// the list there: an empty item, the block after the list, and the items left
// over in a new list, bulleted even where the old one was numbered. The next
// save wrote that to the file. Such an item gets an empty paragraph in front
// while it is read; saving leaves empty paragraphs out (html-pretty.ts), so
// the file stays as it was.

// What the editor reads as a block, apart from <p>.
const BLOCK =
  "img, h1, h2, h3, h4, h5, h6, ul, ol, dl, table, figure, blockquote, pre, hr, div, aside, section, details, nav[data-toc]";

// Whether the first thing in `parent` is such a block; null when it is empty.
function startsWithBlock(parent: Element): boolean | null {
  for (const node of parent.childNodes) {
    if (node.nodeType === Node.TEXT_NODE && /[^ \t\r\n\f]/.test(node.textContent ?? "")) {
      return false;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) continue;
    const el = node as Element;
    if (el.matches(BLOCK)) return true;
    if (el.matches("p, br")) return false;
    // A link, a <b> or an unknown wrapper: what it holds decides.
    const inside = startsWithBlock(el);
    if (inside !== null) return inside;
  }
  return null;
}

export const ListItem = TiptapListItem.extend({
  parseHTML() {
    return [
      {
        tag: "li",
        contentElement: (li: HTMLElement) => {
          // Only in the detached document HTML is read from, never the page.
          if (!li.ownerDocument.defaultView && startsWithBlock(li)) {
            li.prepend(li.ownerDocument.createElement("p"));
          }
          return li;
        },
      },
    ];
  },
});
