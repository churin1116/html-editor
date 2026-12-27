import { ListItem as TiptapListItem } from "@tiptap/extension-list";
import { Fragment, type Node as ProseMirrorNode, type ResolvedPos, Slice } from "@tiptap/pm/model";
import { Plugin, TextSelection } from "@tiptap/pm/state";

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

// A pasted list arrives with its first item open: that item's text runs on from
// the text at the caret, and the items after it follow as a list. An item that
// starts with a block has no text to run on, only the empty paragraph from
// above. That went into the caret's line and left the picture outside the list,
// or in the item the caret was in. Returns the slice with that item kept whole,
// or null when the paste comes out right as it is.
function keepFirstItem(slice: Slice, $from: ResolvedPos): Slice | null {
  // How deep in the slice the item is: 1 in a list, 0 when the items come bare.
  let depth = 0;
  let item = slice.content.firstChild;
  while (item && !(item.type.name === "listItem" && startsWithEmptyLine(item))) {
    item = item.firstChild;
    depth++;
  }
  if (!item || depth >= slice.openStart) return null;

  // Outside a list, the pasted one goes in closed, after the caret's line.
  if ($from.depth < 2 || $from.node(-1).type.name !== "listItem") {
    return new Slice(slice.content, Math.max(depth - 1, 0), slice.openEnd);
  }
  // In a list that would nest it. An empty item in front runs on from the
  // caret's line instead, and the pasted items follow as items of this list. At
  // the start of a line there is nothing to run on from: the items go in front.
  if ($from.parentOffset === 0 && !$from.parent.type.spec.defining) return null;
  const { listItem, paragraph } = item.type.schema.nodes;
  const lead = Fragment.from(listItem.create(null, paragraph.create()));
  const addLead = (content: Fragment, level: number): Fragment => {
    const first = content.firstChild;
    if (level === 0 || !first) return lead.append(content);
    return content.replaceChild(0, first.copy(addLead(first.content, level - 1)));
  };
  return new Slice(addLead(slice.content, depth), depth + 2, slice.openEnd);
}

const startsWithEmptyLine = (item: ProseMirrorNode) =>
  item.childCount > 1 &&
  item.firstChild?.type.name === "paragraph" &&
  item.firstChild.content.size === 0;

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

  addProseMirrorPlugins() {
    return [
      ...(this.parent?.() ?? []),
      new Plugin({
        props: {
          handlePaste: (view, _event, slice) => {
            const { selection, tr } = view.state;
            if (!(selection instanceof TextSelection)) return false;
            const kept = keepFirstItem(slice, selection.$from);
            if (!kept) return false;
            // As ProseMirror's own paste does.
            tr.replaceSelection(kept).scrollIntoView();
            view.dispatch(tr.setMeta("paste", true).setMeta("uiEvent", "paste"));
            return true;
          },
        },
      }),
    ];
  },
});
