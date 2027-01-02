"use client";

import { DescriptionDetail, DescriptionList, DescriptionTerm } from "@/lib/definition-list";
import { Details, type DetailsDefaultState, Summary } from "@/lib/details-node";
import { promptDialog } from "@/lib/dialogs";
import { applyHtmlAction } from "@/lib/editor-actions";
import { type FindEngine, FindHighlight, createTiptapFindEngine } from "@/lib/find-replace";
import { type ImageLink, linkAroundImage, showImageLink } from "@/lib/image-link";
import { attachImageResizer } from "@/lib/image-resize";
import {
  Abbr,
  Cite,
  Del,
  HtmlMark,
  InlineQuote,
  Ins,
  Kbd,
  Small,
  Sub,
  Sup,
  Underline,
  Var_,
} from "@/lib/inline-marks";
import { type LinkCardMeta, fetchLinkCardMeta, isSingleUrl } from "@/lib/link-card";
import { LinkCard } from "@/lib/link-card-node";
import { followLink, linkHrefToOpen, resolveLinkHref, trackLinkModifier } from "@/lib/link-open";
import { ListItem } from "@/lib/list-item";
import { resolveImageSrc } from "@/lib/local-image";
import { Aside, Div, Figcaption, Figure, ParagraphClass, Span } from "@/lib/passthrough-nodes";
import { Rp, Rt, Ruby } from "@/lib/ruby-nodes";
import { loadScroll, saveScroll } from "@/lib/scroll-memory";
import { Section } from "@/lib/section-node";
import {
  TOOLBAR_SHORTCUTS,
  type TableOp,
  type ToolbarButton,
  attachSelectionToolbar,
  tableButtons,
} from "@/lib/selection-toolbar";
import { attachSpeechMenu } from "@/lib/speech";
import { Speech, SpeechBubble, SpeechName, tiptapSpeechActions } from "@/lib/speech-node";
import { cellAtCaret } from "@/lib/table-dom";
import { Bold, Italic } from "@/lib/tag-preserving-marks";
import { Toc } from "@/lib/toc-node";
import {
  DEFAULT_IMAGE_WIDTH,
  extractImageFilesFromDataTransfer,
  measureImageFile,
  stripImageExtension,
  uploadImage,
} from "@/lib/upload-image";
import { Extension } from "@tiptap/core";
import { Code } from "@tiptap/extension-code";
import { Dropcursor } from "@tiptap/extension-dropcursor";
import { Image } from "@tiptap/extension-image";
import { Link } from "@tiptap/extension-link";
import { Strike } from "@tiptap/extension-strike";
import { Table } from "@tiptap/extension-table";
import { TableCell } from "@tiptap/extension-table-cell";
import { TableHeader } from "@tiptap/extension-table-header";
import { TableRow } from "@tiptap/extension-table-row";
import { NodeSelection, Selection, TextSelection } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { EditorContent, type Editor as TiptapEditor, useEditor } from "@tiptap/react";
import { StarterKit } from "@tiptap/starter-kit";
import { type MutableRefObject, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";

// Replacing a toast.loading() by id keeps whatever options the original had —
// including its `duration: Infinity` — so every such update has to state a
// duration of its own (and a type other than "loading") or the message never
// goes away.
const TOAST_MS = 4000;

export function Editor({
  content,
  onChange,
  editorRef,
  onFindEngine,
  editable = true,
  path,
  previewCss,
  onOpenFile,
}: {
  content: string;
  onChange: (html: string) => void;
  editorRef?: MutableRefObject<TiptapEditor | null>;
  // Told the ⌘F engine for each file opened (lib/find-replace), for the
  // shell's find bar; null once the file is gone. Must be stable.
  onFindEngine?: (engine: FindEngine | null) => void;
  editable?: boolean;
  path?: string;
  previewCss?: string;
  // Following a link to another .html/.md opens it here (link-open.ts).
  onOpenFile?: (path: string) => void;
}) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  // useEditor builds its props once, so the click handler reads these live.
  const pathRef = useRef(path);
  pathRef.current = path;
  const onOpenFileRef = useRef(onOpenFile);
  onOpenFileRef.current = onOpenFile;
  const restoredPathRef = useRef<string | null>(null);

  // 強調 (em / i) の表示切替用に内容の言語を判定する。CJK/かなを含む、または
  // Latin 文字を含まない場合は日本語扱い (傍点表示)。Latin 主体で日本語を
  // 含まないときだけ "other" とし、西洋式の斜体に切り替える。既定 (空・新規
  // ファイル含む) は日本語前提。
  const contentLang = useMemo(() => {
    // タグ名 (<p>, <span> 等) の Latin に惑わされないよう、要素を除いた本文で判定。
    const text = content.replace(/<[^>]*>/g, "");
    const hasCJK = /[぀-ヿ㐀-鿿豈-﫿]/.test(text);
    const hasLatin = /[A-Za-z]/.test(text);
    return hasCJK || !hasLatin ? "ja" : "other";
  }, [content]);
  const [menu, setMenu] = useState<{
    x: number;
    y: number;
    detailsPos: number;
    current: DetailsDefaultState;
  } | null>(null);
  const [cardMenu, setCardMenu] = useState<{
    x: number;
    y: number;
    pos: number;
    url: string;
  } | null>(null);

  const editor = useEditor({
    extensions: [
      // StarterKit's inline code and strike, moved off ⌘E and ⌘⇧S: Chrome
      // hands those to extensions in use here (Claude's side panel, FireShot)
      // before the page sees them. Listed ahead of StarterKit so the marks keep
      // their schema order, which decides how marks nest when saved.
      Code.extend({
        addKeyboardShortcuts() {
          return { "Mod-Shift-e": () => this.editor.commands.toggleCode() };
        },
      }),
      Strike.extend({
        addKeyboardShortcuts() {
          return { "Mod-Shift-x": () => this.editor.commands.toggleStrike() };
        },
      }),
      // Disable StarterKit's Italic and Bold; the tag-preserving variants
      // below replace them so <i>/<em> and <b>/<strong> round-trip without
      // being flattened to <em>/<strong>. Its bundled Link (new in v3) goes
      // too: left in, it ran alongside the configured Link below with its
      // default openOnClick and opened every link on a plain click. Code and
      // Strike are the ones above, ListItem is list-item.ts.
      StarterKit.configure({
        italic: false,
        bold: false,
        link: false,
        code: false,
        strike: false,
        listItem: false,
      }),
      ListItem,
      Italic,
      Bold,
      // Extend Link so anchor attributes used by translator-output content
      // (role="doc-noteref", data-note-id) round-trip cleanly. Configure
      // target=null to suppress Tiptap's default target="_blank" merge,
      // since internal anchors (href="#...") in these files should not gain
      // a target attr they didn't originally have.
      Link.extend({
        addAttributes() {
          return {
            ...this.parent?.(),
            role: {
              default: null,
              parseHTML: (el) => el.getAttribute("role"),
              renderHTML: (attrs) => (attrs.role ? { role: attrs.role } : {}),
            },
            "data-note-id": {
              default: null,
              parseHTML: (el) => el.getAttribute("data-note-id"),
              renderHTML: (attrs) =>
                attrs["data-note-id"] ? { "data-note-id": attrs["data-note-id"] } : {},
            },
          };
        },
      }).configure({
        openOnClick: false,
        // Scripts link local pages by file:// URL (the title materials under
        // ~/Pictures, reports in another repo). Tiptap drops links whose
        // protocol isn't allowed, so without this they lose their link on load
        // and on save. link-open.ts already resolves file: URLs.
        protocols: ["file"],
        // biome-ignore lint/suspicious/noExplicitAny: HTMLAttributes typing rejects null but Tiptap accepts it as "omit this attr".
        HTMLAttributes: { rel: null, target: null, class: null } as any,
      }),
      // Enable ProseMirror's native node DnD + cut/copy/paste move so users
      // can rearrange existing images within the document. The width attribute
      // (px) backs the corner-drag resizer and round-trips as an inline style
      // so saved files render at the chosen size outside the editor too.
      Image.extend({
        draggable: true,
        addAttributes() {
          return {
            ...this.parent?.(),
            width: {
              default: null,
              parseHTML: (el) => {
                const styleWidth = el.style?.width;
                if (styleWidth?.endsWith("px")) {
                  const n = Number.parseInt(styleWidth, 10);
                  if (Number.isFinite(n)) return n;
                }
                const attr = el.getAttribute("width");
                if (attr) {
                  const n = Number.parseInt(attr, 10);
                  if (Number.isFinite(n)) return n;
                }
                return null;
              },
              renderHTML: (attrs) =>
                attrs.width
                  ? { style: `width: ${attrs.width}px; max-width: 100%; height: auto` }
                  : {},
            },
            // The link around the picture (image-link.ts).
            link: { default: null, parseHTML: linkAroundImage, rendered: false },
          };
        },
        renderHTML({ node, HTMLAttributes }) {
          const link: ImageLink | null = node.attrs.link;
          return link ? ["a", link, ["img", HTMLAttributes]] : ["img", HTMLAttributes];
        },
        // The saved file keeps the src as written (a file:// URL or a path
        // relative to the file), which a localhost page can't load; the
        // picture shown here comes through /api/view (local-image.ts).
        addNodeView() {
          return ({ node, HTMLAttributes }) => {
            const dom = document.createElement("img");
            for (const [name, value] of Object.entries(HTMLAttributes)) {
              if (value !== null && value !== undefined && value !== false) {
                dom.setAttribute(name, String(value));
              }
            }
            const shown = resolveImageSrc(String(node.attrs.src ?? ""), pathRef.current ?? "");
            if (shown) dom.setAttribute("src", shown);
            showImageLink(dom, node.attrs.link);
            // Any attribute change (a new width from the resizer) builds a
            // fresh view from the new attributes.
            return { dom, update: (next) => next.sameMarkup(node) };
          };
        },
        // Without this Tiptap skips a picture embedded in the page (a data:
        // URL) on load, and the next save drops it from the file.
      }).configure({ allowBase64: true }),
      // Show a colored insertion line while dragging nodes (or external files)
      // between paragraphs/images so the drop target is visually obvious.
      Dropcursor.configure({ color: "var(--primary)", width: 2 }),
      Table.configure({ resizable: true }),
      TableRow,
      TableHeader,
      TableCell,
      Details,
      Summary,
      Section,
      // Must come before Div: both claim <div>, and the card's parse rule
      // wins on priority, not on order — but keeping it adjacent documents
      // the relationship.
      LinkCard,
      LinkCardOnEnter,
      Toc,
      // Same <div> priority story as LinkCard.
      Speech,
      SpeechName,
      SpeechBubble,
      EditorShortcuts,
      // Paints ⌘F matches (find-bar.tsx); never part of the document.
      FindHighlight,
      Div,
      Aside,
      Figure,
      Figcaption,
      Span,
      Ruby,
      Rt,
      Rp,
      // Tier 1: inline semantic tags with high gutenberg-corpus usage.
      Sup,
      Sub,
      Small,
      Cite,
      HtmlMark,
      // Tier 2: definition lists (dl > dt + dd) for bibliographies,
      // dramatis personae, glossaries.
      DescriptionList,
      DescriptionTerm,
      DescriptionDetail,
      // Tier 4: low-frequency inline tags.
      Ins,
      Del,
      Underline,
      Abbr,
      Var_,
      InlineQuote,
      Kbd,
      ParagraphClass,
    ],
    content,
    editable,
    immediatelyRender: false,
    onUpdate: ({ editor: e }) => {
      onChange(e.getHTML());
    },
    editorProps: {
      attributes: { class: "prose-canvas tiptap" },
      // Native <details> click toggle is suppressed inside contenteditable
      // (ProseMirror consumes the click for caret placement). Reimplement
      // it: a single click on the left ~30 px of a summary (where the arrow
      // sits) toggles the parent details. Clicks anywhere else on the title
      // row fall through and place the caret so the user can edit the text.
      handleClick: (view, pos, event) => {
        // A click follows a text link, ⌘+click a link card or a linked
        // picture (link-open.ts).
        // Handled here, before ProseMirror's own ⌘+click (select the
        // enclosing node) runs. ProseMirror calls this only for a click, not
        // for a drag that selects part of the link text.
        const link = linkHrefToOpen(event);
        if (link) {
          followLink(resolveLinkHref(link, pathRef.current), {
            root: view.dom,
            openFile: onOpenFileRef.current,
          });
          return true;
        }
        if (event.detail > 1) return false;
        const target = event.target as HTMLElement;
        const summaryEl = target.closest?.("summary");
        if (!summaryEl) return false;
        const rect = summaryEl.getBoundingClientRect();
        if (event.clientX - rect.left > 30) return false;
        const $pos = view.state.doc.resolve(pos);
        for (let d = $pos.depth; d >= 0; d--) {
          if ($pos.node(d).type.name === "details") {
            const detailsPos = d === 0 ? 0 : $pos.before(d);
            const detailsNode = view.state.doc.nodeAt(detailsPos);
            if (!detailsNode || detailsNode.type.name !== "details") return false;
            const tr = view.state.tr.setNodeAttribute(detailsPos, "open", !detailsNode.attrs.open);
            view.dispatch(tr);
            return true;
          }
        }
        return false;
      },
      // Double-click on a <figure>'s <img> jumps the caret into the sibling
      // <figcaption> at the end of its text. Single click keeps ProseMirror's
      // default image-selection behaviour. Cheap shortcut for the common case
      // "I dropped an image — now I want to write the caption."
      handleDoubleClick: (view, _pos, event) => {
        const target = event.target as HTMLElement;
        if (target.tagName !== "IMG") return false;
        const figureEl = target.closest("figure");
        if (!figureEl) return false;
        const figcaptionEl = figureEl.querySelector(":scope > figcaption");
        if (!figcaptionEl) return false;
        try {
          const endPos = view.posAtDOM(figcaptionEl, figcaptionEl.childNodes.length);
          const $end = view.state.doc.resolve(endPos);
          const tr = view.state.tr.setSelection(TextSelection.near($end));
          view.dispatch(tr);
          view.focus();
          return true;
        } catch {
          return false;
        }
      },
      handlePaste: (view, event) => {
        const files = extractImageFilesFromDataTransfer(event.clipboardData);
        if (files.length > 0) {
          event.preventDefault();
          uploadAndInsert(view, files);
          return true;
        }
        // A bare URL pasted into an empty paragraph becomes a card; pasted
        // over selected text it links that text (the URL never replaces what
        // was selected). Pasting into the middle of a line stays an ordinary
        // paste — the user is quoting a URL, not filing a link.
        const text = event.clipboardData?.getData("text/plain") ?? "";
        if (!isSingleUrl(text)) return false;
        const { selection, schema } = view.state;
        if (!selection.empty) {
          // Only a text selection can carry a link mark — with a node (an
          // image, a card) selected, the paste replaces it as usual.
          if (!(selection instanceof TextSelection) || !schema.marks.link) return false;
          const { from, to } = selection;
          if (!view.state.doc.textBetween(from, to).trim()) return false;
          event.preventDefault();
          const mark = schema.marks.link.create({ href: text.trim() });
          view.dispatch(view.state.tr.addMark(from, to, mark).scrollIntoView());
          return true;
        }
        const parent = selection.$from.parent;
        if (parent.type.name !== "paragraph" || parent.content.size > 0) return false;
        if (!schema.nodes.linkCard) return false;
        event.preventDefault();
        void insertLinkCardAt(view, text.trim());
        return true;
      },
      handleDrop: (view, event) => {
        const dt = (event as DragEvent).dataTransfer;
        const files = extractImageFilesFromDataTransfer(dt);
        if (files.length === 0) return false;
        event.preventDefault();
        const coords = view.posAtCoords({
          left: (event as DragEvent).clientX,
          top: (event as DragEvent).clientY,
        });
        uploadAndInsert(view, files, coords?.pos);
        return true;
      },
    },
  });

  useEffect(() => {
    if (!editor) return;
    const externalChange = editor.getHTML() !== content;
    const newFile = restoredPathRef.current !== path;
    const caret = editor.state.selection.from;
    if (externalChange) {
      editor.commands.setContent(content, { emitUpdate: false });
    }
    if (externalChange || newFile) placeCaretInText(editor, newFile ? null : caret);
    if (!path) return;
    const el = scrollRef.current;
    if (!el) return;
    // Restore when path changes (file switch / first mount) or when content
    // was replaced externally (e.g., conflict-dialog "Reload from disk").
    // Don't restore during regular typing — restoredPathRef ensures we only
    // restore once per path unless an external change forces a reset.
    if (externalChange || newFile) {
      restoredPathRef.current = path;
      const savedTop = loadScroll(path);
      const id = requestAnimationFrame(() => {
        el.scrollTop = savedTop;
      });
      return () => cancelAnimationFrame(id);
    }
  }, [content, editor, path]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `editor` is intentional — the scroll-container div only mounts after useEditor returns a non-null instance.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !path) return;
    let timer: number | null = null;
    const flush = () => {
      saveScroll(path, el.scrollTop);
      timer = null;
    };
    const onScroll = () => {
      if (timer != null) return;
      timer = window.setTimeout(flush, 200);
    };
    const onPageHide = () => {
      if (timer != null) {
        window.clearTimeout(timer);
        timer = null;
      }
      saveScroll(path, el.scrollTop);
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("pagehide", onPageHide);
    return () => {
      el.removeEventListener("scroll", onScroll);
      window.removeEventListener("pagehide", onPageHide);
      if (timer != null) {
        window.clearTimeout(timer);
        saveScroll(path, el.scrollTop);
      }
    };
    // `editor` is in deps because the scroll-container <div> only mounts once
    // useEditor returns an instance; without it this effect would fire too
    // early (when the component renders null) and never re-run.
  }, [path, editor]);

  useEffect(() => {
    if (!editor) return;
    if (editor.isEditable !== editable) editor.setEditable(editable);
  }, [editable, editor]);

  useEffect(() => {
    if (!editorRef) return;
    editorRef.current = editor;
    return () => {
      editorRef.current = null;
    };
  }, [editor, editorRef]);

  // One engine per file, a frame later than the effect above that puts the
  // file's scroll position back: an open find bar then goes to its match.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `path` is the trigger — the editor instance outlives the file
  useEffect(() => {
    if (!editor || !onFindEngine) return;
    const id = requestAnimationFrame(() => onFindEngine(createTiptapFindEngine(editor)));
    return () => {
      cancelAnimationFrame(id);
      onFindEngine(null);
    };
  }, [editor, path, onFindEngine]);

  // Right-click on a summary opens a small menu that pins the parent
  // <details>'s open/closed default state per-instance. Listen at the
  // document capture phase because ProseMirror consumes contextmenu before
  // it bubbles up to React's onContextMenu handler.
  useEffect(() => {
    if (!editor) return;
    const onContextMenu = (e: MouseEvent) => {
      const target = e.target as HTMLElement;
      const summary = target.closest?.("summary");
      if (!summary) return;
      if (!editor.view.dom.contains(summary)) return;
      const coords = editor.view.posAtCoords({ left: e.clientX, top: e.clientY });
      if (!coords) return;
      const $pos = editor.state.doc.resolve(coords.pos);
      let detailsPos = -1;
      for (let d = $pos.depth; d >= 0; d--) {
        if ($pos.node(d).type.name === "details") {
          detailsPos = d === 0 ? 0 : $pos.before(d);
          break;
        }
      }
      if (detailsPos < 0) return;
      const detailsNode = editor.state.doc.nodeAt(detailsPos);
      if (!detailsNode || detailsNode.type.name !== "details") return;
      e.preventDefault();
      e.stopPropagation();
      setMenu({
        x: e.clientX,
        y: e.clientY,
        detailsPos,
        current: (detailsNode.attrs.defaultState as DetailsDefaultState) ?? "preserve",
      });
    };
    document.addEventListener("contextmenu", onContextMenu, true);
    return () => document.removeEventListener("contextmenu", onContextMenu, true);
  }, [editor]);

  // Right-click on a link card opens its own menu: a card is an atom whose
  // text is rebuilt from its data-* attributes on every save, so its title
  // can't be typed over. Capture phase, like the summary menu above;
  // Shift+right-click keeps the native menu.
  useEffect(() => {
    if (!editor) return;
    const onContextMenu = (e: MouseEvent) => {
      if (e.shiftKey || !editor.isEditable) return;
      const card = (e.target as HTMLElement).closest?.("[data-link-card]");
      if (!card || !editor.view.dom.contains(card)) return;
      const pos = linkCardPos(editor.view, card);
      if (pos === null) return;
      e.preventDefault();
      e.stopPropagation();
      const url = String(editor.state.doc.nodeAt(pos)?.attrs.url ?? "");
      setCardMenu({ x: e.clientX, y: e.clientY, pos, url });
    };
    document.addEventListener("contextmenu", onContextMenu, true);
    return () => document.removeEventListener("contextmenu", onContextMenu, true);
  }, [editor]);

  // Corner-drag resizing for images: click an <img> to show the handle, drag
  // to resize, and persist the final width into the node's width attribute so
  // it serializes into the saved HTML.
  useEffect(() => {
    if (!editor) return;
    return attachImageResizer({
      doc: document,
      // A speech bubble's avatar is sized by the theme, not by hand.
      isTarget: (img) =>
        editor.isEditable && editor.view.dom.contains(img) && !img.closest(".speech-avatar"),
      onResizeEnd: (img, width) => {
        const view = editor.view;
        let pos: number;
        try {
          pos = view.posAtDOM(img, 0);
        } catch {
          return;
        }
        // posAtDOM may resolve to the position before or inside the leaf
        // node depending on the DOM structure; check both.
        let node = view.state.doc.nodeAt(pos);
        let nodePos = pos;
        if (!node || node.type.name !== "image") {
          nodePos = pos - 1;
          node = nodePos >= 0 ? view.state.doc.nodeAt(nodePos) : null;
        }
        if (!node || node.type.name !== "image") return;
        view.dispatch(view.state.tr.setNodeMarkup(nodePos, undefined, { ...node.attrs, width }));
      },
    });
  }, [editor]);

  // Show link cards and linked pictures as clickable while ⌘ is held (styled
  // in globals.css).
  // biome-ignore lint/correctness/useExhaustiveDependencies: `editor` is intentional — the scroll-container div only mounts after useEditor returns a non-null instance.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    return trackLinkModifier(document, (held) => el.toggleAttribute("data-link-mod", held));
  }, [editor]);

  // Floating format toolbar on text selection (mirrors the designMode
  // iframe's toolbar; actions go through the shared applyHtmlAction).
  useEffect(() => {
    if (!editor) return;
    return attachSelectionToolbar({
      doc: document,
      buttons: tiptapToolbarButtons(editor),
      isEligible: (sel) => {
        if (!editor.isEditable) return false;
        const n = sel.anchorNode;
        return Boolean(n && editor.view.dom.contains(n));
      },
      isTargetEligible: (target) => editor.isEditable && editor.view.dom.contains(target),
    });
  }, [editor]);

  // Clicking a speech bubble's avatar opens its menu (icon / side / delete);
  // dropping an image on it uploads a new icon.
  useEffect(() => {
    if (!editor) return;
    return attachSpeechMenu({
      doc: document,
      isTarget: (el) => editor.isEditable && editor.view.dom.contains(el),
      actions: tiptapSpeechActions(editor),
    });
  }, [editor]);

  // Hint that only the left ~30 px (the arrow) is the toggle hot zone:
  // pointer there, text caret everywhere else on the summary.
  useEffect(() => {
    if (!editor) return;
    const root = editor.view.dom;
    const onMove = (e: MouseEvent) => {
      const target = e.target as HTMLElement;
      const summary = target.closest?.("summary");
      if (!summary || !root.contains(summary)) return;
      const rect = summary.getBoundingClientRect();
      summary.style.cursor = e.clientX - rect.left <= 30 ? "pointer" : "text";
    };
    root.addEventListener("mousemove", onMove);
    return () => root.removeEventListener("mousemove", onMove);
  }, [editor]);

  if (!editor) return null;

  return (
    <div
      ref={scrollRef}
      data-content-lang={contentLang}
      className="h-full overflow-y-auto bg-canvas preview-css-scope"
    >
      {previewCss ? (
        // biome-ignore lint/security/noDangerouslySetInnerHtml: previewCss is server-scoped to .preview-css-scope via scopeCss.
        <style dangerouslySetInnerHTML={{ __html: previewCss }} />
      ) : null}
      <EditorContent editor={editor} className="fade-in" />
      {menu && (
        <DetailsDefaultMenu
          x={menu.x}
          y={menu.y}
          current={menu.current}
          onClose={() => setMenu(null)}
          onPick={(mode) => {
            applyDetailsMode(editor, menu.detailsPos, mode);
            setMenu(null);
          }}
        />
      )}
      {cardMenu && (
        <LinkCardMenu
          x={cardMenu.x}
          y={cardMenu.y}
          onClose={() => setCardMenu(null)}
          onRename={() => {
            setCardMenu(null);
            void renameLinkCard(editor, cardMenu.pos, cardMenu.url);
          }}
          onRefresh={() => {
            setCardMenu(null);
            void refreshLinkCard(editor, cardMenu.pos, cardMenu.url);
          }}
        />
      )}
    </div>
  );
}

function LinkCardMenu({
  x,
  y,
  onClose,
  onRename,
  onRefresh,
}: {
  x: number;
  y: number;
  onClose: () => void;
  onRename: () => void;
  onRefresh: () => void;
}) {
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      const t = e.target as HTMLElement;
      if (!t.closest?.("[data-link-card-menu]")) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [onClose]);

  const MENU_W = 200;
  const MENU_H = 96;
  const left = Math.min(x, window.innerWidth - MENU_W - 8);
  const top = Math.min(y, window.innerHeight - MENU_H - 8);
  const itemClass =
    "w-full px-3 py-1.5 text-left text-[12px] text-[var(--text)] hover:bg-[var(--surface-2)] transition-colors";

  return (
    <div
      data-link-card-menu
      role="menu"
      className="fixed z-50 min-w-[180px] py-1.5 rounded-md fade-in"
      style={{
        left,
        top,
        background: "var(--surface)",
        border: "1px solid var(--border-subtle)",
        boxShadow: "0 8px 24px rgba(0,0,0,0.12), 0 2px 6px rgba(0,0,0,0.06)",
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
    >
      <div className="px-3 pt-0.5 pb-1.5 text-[10.5px] tracking-[0.08em] uppercase text-[var(--text-subtle)]">
        リンクカード
      </div>
      <button type="button" role="menuitem" onClick={onRename} className={itemClass}>
        題名を変更…
      </button>
      <button type="button" role="menuitem" onClick={onRefresh} className={itemClass}>
        情報を取り直す
      </button>
    </div>
  );
}

// Where the card node rendered as `el` starts. posAtDOM lands on the node or
// just inside it depending on the DOM, so both are checked (as for images).
function linkCardPos(view: EditorView, el: Element): number | null {
  let pos: number;
  try {
    pos = view.posAtDOM(el, 0);
  } catch {
    return null;
  }
  for (const p of [pos, pos - 1]) {
    if (p >= 0 && view.state.doc.nodeAt(p)?.type.name === "linkCard") return p;
  }
  return null;
}

// The card again after an await: still at `pos` unless the document moved
// under it, else the card with the same URL nearest to where it was.
function findLinkCard(doc: EditorView["state"]["doc"], pos: number, url: string): number | null {
  const at = doc.nodeAt(pos);
  if (at?.type.name === "linkCard" && at.attrs.url === url) return pos;
  let best: number | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  doc.descendants((node, p) => {
    if (node.type.name !== "linkCard") return true;
    if (node.attrs.url === url && Math.abs(p - pos) < bestDistance) {
      best = p;
      bestDistance = Math.abs(p - pos);
    }
    return false;
  });
  return best;
}

// The title is the user's to set: a PDF has none to read, and a page's own
// can be long or unhelpful. Left empty, the card shows its URL again.
async function renameLinkCard(editor: TiptapEditor, pos: number, url: string) {
  const current = editor.state.doc.nodeAt(pos)?.attrs.title as string | null | undefined;
  const value = await promptDialog({
    title: "カードの題名",
    description: "空欄にすると URL を表示します。",
    defaultValue: current ?? "",
    placeholder: url,
    confirmLabel: "変更",
  });
  if (value === null || editor.isDestroyed) return;
  const at = findLinkCard(editor.state.doc, pos, url);
  const node = at === null ? null : editor.state.doc.nodeAt(at);
  if (at === null || !node) return;
  editor.view.dispatch(
    editor.state.tr.setNodeMarkup(at, undefined, { ...node.attrs, title: value.trim() || null }),
  );
}

// Reads the page again — for a card made when its page gave nothing back, or
// whose page has changed since. What the page doesn't give this time keeps
// its current value, so a title set by hand outlives a page that has none.
// The URL stays as it was.
async function refreshLinkCard(editor: TiptapEditor, pos: number, url: string) {
  const toastId = toast.loading("リンク情報を取得中…");
  const meta = await fetchLinkCardMeta(url);
  // Dismissed rather than updated in place (see fetchLinkCardMetaWithToast).
  toast.dismiss(toastId);
  if (editor.isDestroyed) return;
  const at = findLinkCard(editor.state.doc, pos, url);
  const node = at === null ? null : editor.state.doc.nodeAt(at);
  if (at === null || !node) return;
  const attrs = node.attrs;
  editor.view.dispatch(
    editor.state.tr.setNodeMarkup(at, undefined, {
      ...attrs,
      title: meta.title ?? attrs.title,
      description: meta.description ?? attrs.description,
      image: meta.image ?? attrs.image,
      siteName: meta.siteName ?? attrs.siteName,
      favicon: meta.favicon ?? attrs.favicon,
    }),
  );
  if (!meta.title) {
    toast("ページから題名を取れませんでした。「題名を変更」で付けられます", {
      duration: TOAST_MS,
    });
  }
}

function DetailsDefaultMenu({
  x,
  y,
  current,
  onClose,
  onPick,
}: {
  x: number;
  y: number;
  current: DetailsDefaultState;
  onClose: () => void;
  onPick: (mode: DetailsDefaultState) => void;
}) {
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      const t = e.target as HTMLElement;
      if (!t.closest?.("[data-details-default-menu]")) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [onClose]);

  const MENU_W = 220;
  const MENU_H = 124;
  const left = Math.min(x, window.innerWidth - MENU_W - 8);
  const top = Math.min(y, window.innerHeight - MENU_H - 8);

  return (
    <div
      data-details-default-menu
      role="menu"
      className="fixed z-50 min-w-[200px] py-1.5 rounded-md fade-in"
      style={{
        left,
        top,
        background: "var(--surface)",
        border: "1px solid var(--border-subtle)",
        boxShadow: "0 8px 24px rgba(0,0,0,0.12), 0 2px 6px rgba(0,0,0,0.06)",
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
    >
      <div className="px-3 pt-0.5 pb-1.5 text-[10.5px] tracking-[0.08em] uppercase text-[var(--text-subtle)]">
        この details の初期状態
      </div>
      <DetailsMenuItem active={current === "on"} label="開く" onClick={() => onPick("on")} />
      <DetailsMenuItem active={current === "off"} label="閉じる" onClick={() => onPick("off")} />
      <DetailsMenuItem
        active={current === "preserve"}
        label="前回のまま"
        onClick={() => onPick("preserve")}
      />
    </div>
  );
}

function DetailsMenuItem({
  active,
  label,
  onClick,
}: {
  active: boolean;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      onClick={onClick}
      className="w-full flex items-center gap-2 px-3 py-1.5 text-left text-[12px] text-[var(--text)] hover:bg-[var(--surface-2)] transition-colors"
    >
      <span className="inline-flex w-3 justify-center text-[var(--primary)]" aria-hidden="true">
        {active ? "•" : ""}
      </span>
      <span>{label}</span>
    </button>
  );
}

// Apply the chosen mode to a specific <details> node. Updates defaultState
// (which is what gets serialized to data-default-state) and, for on/off,
// flips the live open attribute too so the change is visible immediately.
function applyDetailsMode(editor: TiptapEditor, detailsPos: number, mode: DetailsDefaultState) {
  const node = editor.state.doc.nodeAt(detailsPos);
  if (!node || node.type.name !== "details") return;
  const tr = editor.state.tr.setNodeAttribute(detailsPos, "defaultState", mode);
  if (mode === "on") tr.setNodeAttribute(detailsPos, "open", true);
  if (mode === "off") tr.setNodeAttribute(detailsPos, "open", false);
  editor.view.dispatch(tr);
}

// Selection-toolbar buttons for the Tiptap editor. Same lineup as the
// designMode iframe's toolbar; actions reuse the sidebar's applyHtmlAction
// dispatcher so behaviour stays in sync with the toolbar menu.
function tiptapToolbarButtons(editor: TiptapEditor): ToolbarButton[] {
  return [
    {
      label: "B",
      title: "太字",
      shortcut: TOOLBAR_SHORTCUTS.bold,
      style: "font-weight: 700;",
      action: () => applyHtmlAction(editor, "bold"),
      isActive: () => editor.isActive("bold"),
    },
    {
      label: "I",
      title: "斜体",
      shortcut: TOOLBAR_SHORTCUTS.italic,
      style: "font-style: italic; font-family: Georgia, serif;",
      action: () => applyHtmlAction(editor, "italic"),
      isActive: () => editor.isActive("italic"),
    },
    {
      label: "S",
      title: "取り消し線",
      shortcut: TOOLBAR_SHORTCUTS.strike,
      style: "text-decoration: line-through;",
      action: () => applyHtmlAction(editor, "strike"),
      isActive: () => editor.isActive("strike"),
    },
    {
      label: "<>",
      title: "インラインコード",
      shortcut: TOOLBAR_SHORTCUTS.code,
      style: "font-family: ui-monospace, monospace; font-size: 11px;",
      action: () => applyHtmlAction(editor, "code"),
      isActive: () => editor.isActive("code"),
    },
    { type: "separator" },
    {
      label: "H2",
      title: "見出し2",
      shortcut: TOOLBAR_SHORTCUTS.h2,
      action: () => applyHtmlAction(editor, "h2"),
      isActive: () => editor.isActive("heading", { level: 2 }),
    },
    {
      label: "H3",
      title: "見出し3",
      shortcut: TOOLBAR_SHORTCUTS.h3,
      action: () => applyHtmlAction(editor, "h3"),
      isActive: () => editor.isActive("heading", { level: 3 }),
    },
    { type: "separator" },
    {
      label: "•",
      title: "箇条書きリスト",
      shortcut: TOOLBAR_SHORTCUTS.list,
      action: () => applyHtmlAction(editor, "list"),
      isActive: () => editor.isActive("bulletList"),
    },
    {
      label: "1.",
      title: "番号付きリスト",
      shortcut: TOOLBAR_SHORTCUTS.numList,
      action: () => applyHtmlAction(editor, "numList"),
      isActive: () => editor.isActive("orderedList"),
    },
    {
      label: "❝",
      title: "引用",
      shortcut: TOOLBAR_SHORTCUTS.quote,
      action: () => applyHtmlAction(editor, "quote"),
      isActive: () => editor.isActive("blockquote"),
    },
    { type: "separator" },
    {
      label: "リンク",
      title: "リンクを設定",
      shortcut: TOOLBAR_SHORTCUTS.link,
      action: () => applyHtmlAction(editor, "link"),
      isActive: () => editor.isActive("link"),
    },
    {
      label: "解除",
      title: "装飾を解除",
      action: () => applyHtmlAction(editor, "unlink"),
    },
    { type: "separator", contextOnly: true },
    {
      label: "目次",
      title: "目次を挿入",
      action: () => applyHtmlAction(editor, "toc"),
      contextOnly: true,
    },
    {
      label: "吹き出し",
      title: "吹き出しを挿入",
      action: () => applyHtmlAction(editor, "speech"),
      contextOnly: true,
    },
    ...tableButtons(
      (op) => runTableOp(editor, op),
      // Off the DOM selection: a right-click has moved that already, while
      // the editor's own state catches up a moment later.
      () => {
        const cell = cellAtCaret(document);
        return cell !== null && editor.view.dom.contains(cell);
      },
    ),
  ];
}

// Loading leaves the selection at the end of the document. When the same file
// is loaded again, `at` puts the caret back where it was. In a file just opened
// only a link card or a table of contents at the end matters: it is selected as
// a whole, and typing would replace it, so the caret goes to text instead.
function placeCaretInText(editor: TiptapEditor, at: number | null) {
  const { doc, selection, tr } = editor.state;
  if (at === null && !(selection instanceof NodeSelection)) return;
  const $at = doc.resolve(Math.min(at ?? doc.content.size, doc.content.size));
  const text = Selection.findFrom($at, -1, true) ?? Selection.findFrom($at, 1, true);
  if (text) editor.view.dispatch(tr.setSelection(text));
}

function runTableOp(editor: TiptapEditor, op: TableOp) {
  if (op === "insert") {
    applyHtmlAction(editor, "table");
    return;
  }
  const chain = editor.chain().focus();
  if (op === "addRow") chain.addRowAfter().run();
  else if (op === "addColumn") chain.addColumnAfter().run();
  else if (op === "deleteRow") chain.deleteRow().run();
  else if (op === "deleteColumn") chain.deleteColumn().run();
  else chain.deleteTable().run();
}

async function uploadAndInsert(view: EditorView, files: File[], at?: number) {
  for (const file of files) {
    const toastId = toast.loading(`Uploading ${file.name || "image"}...`);
    try {
      const [url, size] = await Promise.all([uploadImage(file), measureImageFile(file)]);
      const { schema } = view.state;
      const altText = stripImageExtension(file.name);
      // Cap the initial display width; natural width wins for small images so
      // icons aren't blown up. Resizable afterwards via the corner handle.
      const width = size ? Math.min(size.width, DEFAULT_IMAGE_WIDTH) : DEFAULT_IMAGE_WIDTH;
      const imageNode = schema.nodes.image?.create({
        src: url,
        alt: altText || undefined,
        width,
      });
      if (!imageNode) {
        toast.error("Image node type not registered", { id: toastId, duration: TOAST_MS });
        continue;
      }

      // Wrap the image in <figure class="figure"><img><figcaption></figcaption></figure>.
      // The figcaption starts empty by design — if the user types a caption,
      // the figure semantics are kept; if they don't, unwrapEmptyFigures
      // strips the wrapper on save (so dropped decorative images don't leak
      // an empty <figure> into the output). Falls back to a bare <img> if
      // the schema lacks figure (defensive — shouldn't happen now that
      // Figure/Figcaption are in the default extension list).
      const figureType = schema.nodes.figure;
      const figcaptionType = schema.nodes.figcaption;
      let nodeToInsert = imageNode;
      if (figureType && figcaptionType) {
        const figcaption = figcaptionType.create(null);
        nodeToInsert = figureType.create({ class: "figure" }, [imageNode, figcaption]);
      }

      const pos = at ?? view.state.selection.from;
      const tr = view.state.tr.insert(pos, nodeToInsert);
      view.dispatch(tr);
      toast.success("Image uploaded", { id: toastId, duration: TOAST_MS });
    } catch (err) {
      const message = err instanceof Error ? err.message : "Upload failed";
      toast.error(message, { id: toastId, duration: TOAST_MS });
    }
  }
}

// Turns a pasted URL into a card. The node is inserted only after its
// metadata is in hand, so the document never holds a half-built card that a
// save could catch mid-flight — and the paste is one undo step, not two.
// A page that yields nothing still becomes a card showing its URL.
async function insertLinkCardAt(view: EditorView, url: string) {
  const meta = await fetchLinkCardMetaWithToast(url);
  // The fetch takes seconds; the file may have been closed or switched in the
  // meantime, which tears this view down.
  if (view.isDestroyed) return;
  dispatchLinkCard(view, meta, null);
}

// Enter on a line that holds nothing but a URL turns it into a card, the
// typed counterpart of pasting one. The paragraph is left alone while the
// fetch runs (so the text is never lost if it fails) and is looked up again
// afterwards by content, since editing elsewhere may have shifted it.
async function convertParagraphToCard(view: EditorView, hintPos: number, url: string) {
  const meta = await fetchLinkCardMetaWithToast(url);
  if (view.isDestroyed) return;
  const range = findParagraphWithText(view.state.doc, url, hintPos);
  // The line changed while we waited — leave whatever is there now alone.
  if (!range) return;
  dispatchLinkCard(view, meta, range);
}

async function fetchLinkCardMetaWithToast(url: string) {
  const toastId = toast.loading("リンク情報を取得中…");
  const meta = await fetchLinkCardMeta(url);
  // Dismissed and re-raised rather than updated in place: sonner merges an
  // update into the existing toast, so the loading toast's `type: "loading"`
  // (which disables the auto-dismiss timer outright) would survive and the
  // message would sit there with a spinner until clicked.
  toast.dismiss(toastId);
  if (!meta.title) {
    toast("リンク情報を取得できませんでした（URL のみのカードにします）", { duration: TOAST_MS });
  }
  return meta;
}

// Finds the paragraph whose whole text is `text`, preferring the one nearest
// to where it was when the fetch started.
function findParagraphWithText(
  doc: EditorView["state"]["doc"],
  text: string,
  hintPos: number,
): { from: number; to: number } | null {
  let best: { from: number; to: number } | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  doc.descendants((node, pos) => {
    if (node.type.name !== "paragraph") return true;
    if (node.textContent.trim() !== text) return false;
    const distance = Math.abs(pos - hintPos);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = { from: pos, to: pos + node.nodeSize };
    }
    return false;
  });
  return best;
}

// Replaces `range` (or the selection) with the card. A block atom at the very
// end of the document leaves nowhere to put the caret, so a paragraph is
// appended when the card would otherwise be the last node.
function dispatchLinkCard(
  view: EditorView,
  meta: LinkCardMeta,
  range: { from: number; to: number } | null,
) {
  const cardType = view.state.schema.nodes.linkCard;
  if (!cardType) return;
  const card = cardType.create(meta);
  let tr = range
    ? view.state.tr.replaceWith(range.from, range.to, card)
    : view.state.tr.replaceSelectionWith(card);
  const paragraphType = view.state.schema.nodes.paragraph;
  if (paragraphType && tr.doc.lastChild?.type.name === "linkCard") {
    tr = tr.insert(tr.doc.content.size, paragraphType.create());
  }
  view.dispatch(tr.scrollIntoView());
  view.focus();
}

// Pressing Enter on a line that holds nothing but a URL files it as a card —
// the typed counterpart of pasting one, with the same rule (the whole line,
// and only the line, has to be the URL). Enter anywhere else is untouched, so
// a URL written mid-sentence stays text.
const LinkCardOnEnter = Extension.create({
  name: "linkCardOnEnter",
  addKeyboardShortcuts() {
    return {
      Enter: ({ editor }) => {
        const { selection } = editor.state;
        if (!selection.empty) return false;
        const { $from } = selection;
        const parent = $from.parent;
        if (parent.type.name !== "paragraph") return false;
        // Only once the caret has reached the end of the line — Enter in the
        // middle of a URL is still a line break.
        if ($from.parentOffset !== parent.content.size) return false;
        const url = parent.textContent.trim();
        if (!isSingleUrl(url)) return false;
        if (!editor.state.schema.nodes.linkCard) return false;
        void convertParagraphToCard(editor.view, $from.before(), url);
        return true;
      },
    };
  },
});

// The shortcuts the toolbar menu advertises but Tiptap has no binding of its
// own for. Both run the same applyHtmlAction the menu does, so a shortcut and
// its menu entry can never drift apart.
const EditorShortcuts = Extension.create({
  name: "editorShortcuts",
  addKeyboardShortcuts() {
    const run = (id: "link" | "ruby") => () => {
      if (!this.editor.isEditable) return false;
      void applyHtmlAction(this.editor, id);
      return true;
    };
    return {
      // ⌘/Ctrl+K — link dialog for the current selection (see insertLink).
      "Mod-k": run("link"),
      // ⌘/Ctrl+Shift+I — ruby over the selection.
      "Mod-Shift-i": run("ruby"),
    };
  },
});
