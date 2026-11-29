import { type ChameleonTheme, GENERATED_THEME } from "./chameleon-live";
import { formatForSave } from "./html-pretty";

const CONTENT_OPEN = '<article id="content" class="prose-canvas" data-html-editor="1">';
const CONTENT_CLOSE = "</article>";

// Page classes this editor writes into every saved file, after the baked theme.
// The <head> of a managed file is regenerated on save, so a page's own <style>
// would be lost; classes that documents rely on live here instead. The editor
// view mirrors these rules in globals.css (.tiptap.prose-canvas) — change both.
//   p.own-voice  質問箱の台本で、本人が書く欄（薄い青・枠なしのカード）。空欄も、
//                書いたあとも残す（6_llm_cbt_i/docs/notes/question_box/voice_guide.md §4）
//   .ai-only     人には見せず、Claude と動画編集ツールだけが読む行（質問箱の【字幕】。
//                2026-11-21）。中がそれだけの引用（blockquote）も隠す
export const PAGE_CLASSES_CSS = `
p.own-voice {
  background: color-mix(in srgb, var(--info) 8%, var(--canvas));
  border: 0;
  border-radius: var(--radius-md, 8px);
  padding: 0.75em 1em;
}
p.own-voice:empty { min-height: 3em; }
[data-theme="dark"] p.own-voice { background: color-mix(in srgb, var(--info) 16%, var(--canvas)); }
p.note:has(+ p.own-voice) { margin-bottom: 0.3em; }
p.own-voice:has(+ p.own-voice) { margin-bottom: 0; padding-bottom: 0.3em; border-bottom-left-radius: 0; border-bottom-right-radius: 0; }
p.own-voice + p.own-voice { margin-top: 0; padding-top: 0.3em; border-top-left-radius: 0; border-top-right-radius: 0; }
p.decided-title {
  background: var(--surface-2);
  border: 0;
  border-radius: var(--radius-md, 8px);
  padding: 0.6em 1em;
}
.ai-only { display: none !important; }
blockquote:not(:has(> :not(.ai-only))) { display: none !important; }
`;

// The Chameleon theme is baked (inlined) into every saved file rather than
// referenced from the hosted copy: files render offline / via file:// and
// never restyle themselves when the hosted theme moves. The meta tag carries
// the update policy (content, e.g. "^1") and the exact baked version
// (data-baked) so `pnpm rebake` can upgrade files semver-style later.
// Files saved by older editor versions carried an external <link>/<script>;
// their <head> is regenerated on every save, so they migrate automatically.
//
// `theme` defaults to the last-synced generated module; the save API passes
// a live-read theme instead when auto-update mode is on (see chameleon-live).
export function wrapContent(
  innerHtml: string,
  title: string,
  theme: ChameleonTheme = GENERATED_THEME,
): string {
  const safeTitle = escapeHtml(title);
  const formattedInner = formatForSave(innerHtml).replace(/\n$/, "");
  return `<!doctype html>
<html lang="ja" data-theme="light">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="chameleon" content="${theme.contract}" data-baked="${theme.version}">
<title>${safeTitle}</title>
<style data-chameleon-theme>${theme.css}</style>
<script data-chameleon-theme>${theme.js}</script>
<style data-html-editor-classes>${PAGE_CLASSES_CSS}</style>
</head>
<body class="bg-canvas">
${CONTENT_OPEN}
${formattedInner}
${CONTENT_CLOSE}
</body>
</html>
`;
}

export function unwrapContent(fullHtml: string): { content: string; title: string } {
  const titleMatch = fullHtml.match(/<title>([\s\S]*?)<\/title>/i);
  const title = titleMatch ? unescapeHtml(titleMatch[1].trim()) : "";

  // Tolerant match for any attribute order; covers files written by older
  // versions of this template (no .prose-canvas class) as well as new ones.
  const openMatch = fullHtml.match(
    /<article\b[^>]*\bid=["']content["'][^>]*\bdata-html-editor=["']1["'][^>]*>/i,
  );
  if (!openMatch || openMatch.index === undefined) {
    return { content: fullHtml, title };
  }
  const contentStart = openMatch.index + openMatch[0].length;
  const endIdx = fullHtml.lastIndexOf(CONTENT_CLOSE);
  if (endIdx === -1 || endIdx < contentStart) {
    return { content: fullHtml, title };
  }
  return { content: fullHtml.slice(contentStart, endIdx).trim(), title };
}

export function isManagedHtml(fullHtml: string): boolean {
  return fullHtml.includes('data-html-editor="1"');
}

export type HtmlShape = "managed" | "fragment" | "full-document";

// Classify an on-disk HTML file. Files this editor created or has previously
// rewrapped carry `data-html-editor="1"` and round-trip cleanly. Files
// without that marker but with doctype / <html> / <head> / <body> are
// hand-authored full documents — Tiptap would silently drop those wrappers
// on parse, so we treat them as read-only. Everything else is a fragment.
export function classifyHtml(raw: string): HtmlShape {
  if (isManagedHtml(raw)) return "managed";
  if (/<!doctype\s+html/i.test(raw)) return "full-document";
  if (/<html[\s>]/i.test(raw)) return "full-document";
  if (/<head[\s>]/i.test(raw)) return "full-document";
  if (/<body[\s>]/i.test(raw)) return "full-document";
  return "fragment";
}

export type FullDocumentSplit = {
  prefix: string;
  bodyContent: string;
  suffix: string;
};

// Split a full HTML document into the head/wrap that must be preserved and
// the body interior that Tiptap is allowed to edit. The split is exact —
// joinFullDocument(split(raw)) === raw whenever this returns non-null.
//
// Returns null when <body> or </body> can't be located, in which case the
// caller should fall back to read-only behavior. Boundary whitespace right
// inside <body>...</body> (e.g. the blank line that translator-output files
// keep between <body> and the first <div>) is absorbed into prefix/suffix so
// it round-trips byte-identically without flowing through Tiptap.
export function splitFullDocument(raw: string): FullDocumentSplit | null {
  const openMatch = raw.match(/<body\b[^>]*>/i);
  if (!openMatch || openMatch.index === undefined) return null;
  const bodyOpenEnd = openMatch.index + openMatch[0].length;
  const closeIdx = raw.toLowerCase().lastIndexOf("</body>");
  if (closeIdx < bodyOpenEnd) return null;
  let contentStart = bodyOpenEnd;
  while (contentStart < closeIdx && /\s/.test(raw[contentStart])) contentStart++;
  let contentEnd = closeIdx;
  while (contentEnd > contentStart && /\s/.test(raw[contentEnd - 1])) contentEnd--;
  return {
    prefix: raw.slice(0, contentStart),
    bodyContent: raw.slice(contentStart, contentEnd),
    suffix: raw.slice(contentEnd),
  };
}

export function joinFullDocument(split: FullDocumentSplit, newBody: string): string {
  return split.prefix + newBody + split.suffix;
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function unescapeHtml(s: string): string {
  return s
    .replace(/&quot;/g, '"')
    .replace(/&gt;/g, ">")
    .replace(/&lt;/g, "<")
    .replace(/&amp;/g, "&");
}
