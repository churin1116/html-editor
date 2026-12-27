import { isAllowedUri } from "@tiptap/extension-link";

// The link around a picture (<a href="…"><img></a>) in the Tiptap view. A link
// there is a mark on text, and a picture is a block of its own, so the link
// was dropped on load and gone from the file after a save. The picture carries
// it instead, and is wrapped in it again when saved (Image in editor.tsx).

export type ImageLink = Record<string, string>;

const KEPT = new Set(["href", "target", "rel", "class", "id", "title", "role"]);

// The attributes of the link around an <img>, in the order written; null
// without one, or when its address is of a kind text links don't keep either
// (javascript:).
export function linkAroundImage(img: HTMLElement): ImageLink | null {
  const a = img.closest("a[href]");
  if (!a || !isAllowedUri(a.getAttribute("href") ?? "", ["file"])) return null;
  const kept = [...a.attributes].filter((attr) => KEPT.has(attr.name));
  return Object.fromEntries(kept.map((attr) => [attr.name, attr.value]));
}

// Marks the <img> shown in the editor with where it leads, for ⌘+click
// (link-open.ts). There is no <a> around it there: the picture stays a block
// to select, resize and drag.
export function showImageLink(img: HTMLImageElement, link: ImageLink | null): void {
  if (!link) return;
  img.dataset.heHref = link.href;
  if (link.target) img.dataset.heTarget = link.target;
  if (!img.title) img.title = `${link.href}\n⌘+クリックで開く`;
}
