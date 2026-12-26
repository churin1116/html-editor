// Pictures on disk, shown inside the editor. A saved file points at its
// images the way it reads them when opened on its own: a file:// URL, or a
// path relative to the file's folder. The editor runs on localhost, and a
// browser will not load a file:// image into an http page, nor resolve a
// relative path against the file's folder — so both would show as broken.
// They are shown through /api/view instead (read-only, limited to the allowed
// roots), while the saved file keeps the src exactly as written.
// Used by the Markdown view (md-prose.ts), the Tiptap view (editor.tsx) and
// the rendered full-document view (html-source.tsx).

// The URL an <img> should load for a src written in the file, or null when it
// can't be shown (an unknown protocol). Web and data: URLs load as they are.
// Segment-wise encoding of the base keeps a "#" or "?" in a folder name part
// of the path (as in link-open.ts).
export function resolveImageSrc(raw: string, filePath: string): string | null {
  const href = raw.trim().replace(/^<(.*)>$/, "$1");
  if (!href) return null;
  const base = filePath
    ? `file://${filePath.split("/").map(encodeURIComponent).join("/")}`
    : undefined;
  let url: URL;
  try {
    url = new URL(href, base);
  } catch {
    return null;
  }
  if (url.protocol === "http:" || url.protocol === "https:" || url.protocol === "data:") {
    return url.href;
  }
  if (url.protocol === "file:") return `/api/view${url.pathname}`;
  return null;
}

// The src as written in the file, kept while the live <img> shows the
// /api/view URL. Removed again before the page is saved.
export const LOCAL_SRC_ATTR = "data-he-src";

// Point every on-disk <img> in a live document at /api/view, remembering the
// written src. Web, data: and blob: images are left alone.
export function showLocalImages(root: ParentNode, filePath: string): void {
  for (const img of root.querySelectorAll<HTMLImageElement>("img[src]")) {
    if (img.hasAttribute(LOCAL_SRC_ATTR)) continue;
    const raw = img.getAttribute("src") ?? "";
    if (/^(https?|data|blob):/i.test(raw.trim())) continue;
    const shown = resolveImageSrc(raw, filePath);
    if (!shown || shown === raw) continue;
    img.setAttribute(LOCAL_SRC_ATTR, raw);
    img.setAttribute("src", shown);
  }
}

// Undo showLocalImages on a copy that is about to be saved. An <img> whose
// src was changed since (no longer an /api/view URL) keeps its new src.
export function restoreLocalImageSrcs(root: ParentNode): void {
  for (const img of root.querySelectorAll<HTMLImageElement>(`img[${LOCAL_SRC_ATTR}]`)) {
    const raw = img.getAttribute(LOCAL_SRC_ATTR) ?? "";
    if ((img.getAttribute("src") ?? "").startsWith("/api/view/")) img.setAttribute("src", raw);
    img.removeAttribute(LOCAL_SRC_ATTR);
  }
}
