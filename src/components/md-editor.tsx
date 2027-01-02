"use client";

import { type ActionId, applyMdAction, insertMdLink } from "@/lib/editor-actions";
import type { FindEngine } from "@/lib/find-replace";
import { isSingleUrl } from "@/lib/link-card";
import { createMdFindEngine, mdFind } from "@/lib/md-find";
import { mdFilePath, mdProse } from "@/lib/md-prose";
import { PROSE_FONT } from "@/lib/prose-css";
import { loadScroll, saveScroll } from "@/lib/scroll-memory";
import { extractImageFilesFromDataTransfer, uploadImage } from "@/lib/upload-image";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { Prec } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import CodeMirror from "@uiw/react-codemirror";
import { type MutableRefObject, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";

// key → toolbar action, so a shortcut and its menu entry can't drift apart.
// ⌘K is the one that isn't a plain applyMdAction: it prompts for the URL.
const MD_SHORTCUTS: { key: string; run: (view: EditorView) => boolean }[] = [
  // Claimed so CodeMirror's own search panel stays shut: the app's find bar
  // opens instead (editor-shell.tsx, where the key arrives next). The panel,
  // with its regexp and whole-word options, is still there on ⌘G.
  { key: "Mod-f", run: () => true },
  {
    key: "Mod-k",
    run: (view) => {
      void insertMdLink(view);
      return true;
    },
  },
  ...(
    [
      ["Mod-b", "bold"],
      ["Mod-i", "italic"],
      ["Mod-Shift-i", "ruby"],
    ] as const
  ).map(([key, id]: readonly [string, ActionId]) => ({
    key,
    run: (view: EditorView) => {
      applyMdAction(view, id);
      return true;
    },
  })),
];

export function MdEditor({
  content,
  onChange,
  viewRef,
  onFindEngine,
  path,
}: {
  content: string;
  onChange: (md: string) => void;
  viewRef?: MutableRefObject<EditorView | null>;
  // Told the ⌘F engine for each file opened (lib/md-find), for the shell's
  // find bar; null once the file is gone. Must be stable.
  onFindEngine?: (engine: FindEngine | null) => void;
  path?: string;
}) {
  const [view, setView] = useState<EditorView | null>(null);
  const restoredPathRef = useRef<string | null>(null);

  useEffect(() => {
    return () => {
      if (viewRef) viewRef.current = null;
    };
  }, [viewRef]);

  // Restore on file switch / initial mount / external content replacement.
  useEffect(() => {
    if (!view || !path) return;
    const el = view.scrollDOM;
    const externalChange = view.state.doc.toString() !== content;
    if (externalChange || restoredPathRef.current !== path) {
      restoredPathRef.current = path;
      const savedTop = loadScroll(path);
      const id = requestAnimationFrame(() => {
        el.scrollTop = savedTop;
      });
      return () => cancelAnimationFrame(id);
    }
  }, [view, path, content]);

  // One engine per file, a frame later than the scroll position put back
  // above: an open find bar then goes to its match.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `path` is the trigger — the view outlives the file
  useEffect(() => {
    if (!view || !onFindEngine) return;
    const id = requestAnimationFrame(() => onFindEngine(createMdFindEngine(view)));
    return () => {
      cancelAnimationFrame(id);
      onFindEngine(null);
    };
  }, [view, path, onFindEngine]);

  // Save on scroll (throttled) + flush on page hide.
  useEffect(() => {
    if (!view || !path) return;
    const el = view.scrollDOM;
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
  }, [view, path]);

  // Relative image paths resolve against this file's folder. A new path gives
  // new extensions, which react-codemirror reconfigures in — the same way
  // every reconfigure it does carries the current path, never a stale one.
  const filePath = path ?? "";
  const extensions = useMemo(
    () => [
      // markdownLanguage = GFM (tables, strikethrough, task lists) — the
      // default base is CommonMark only.
      markdown({ base: markdownLanguage }),
      mdProse,
      mdFind,
      mdFilePath.of(filePath),
      EditorView.lineWrapping,
      // The shortcuts the toolbar menu advertises for Markdown mode. CodeMirror
      // binds none of them itself (only history/search come from basicSetup),
      // so without this the hints in the menu were decoration. Prec.high keeps
      // them ahead of anything the default keymaps might claim.
      Prec.high(keymap.of(MD_SHORTCUTS)),
      EditorView.domEventHandlers({
        paste: (event, view) => {
          const files = extractImageFilesFromDataTransfer(event.clipboardData);
          if (files.length > 0) {
            event.preventDefault();
            void uploadAndInsertMd(view, files);
            return true;
          }
          // A URL pasted over selected text links that text instead of
          // replacing it. Anywhere else it's an ordinary paste.
          const text = event.clipboardData?.getData("text/plain") ?? "";
          if (!isSingleUrl(text)) return false;
          const { from, to } = view.state.selection.main;
          if (from === to) return false;
          if (!view.state.sliceDoc(from, to).trim()) return false;
          event.preventDefault();
          void insertMdLink(view, text);
          return true;
        },
        drop: (event, view) => {
          const files = extractImageFilesFromDataTransfer(event.dataTransfer);
          if (files.length === 0) return false;
          event.preventDefault();
          const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
          void uploadAndInsertMd(view, files, pos ?? undefined);
          return true;
        },
      }),
      EditorView.theme(
        {
          "&": {
            height: "100%",
            backgroundColor: "var(--canvas)",
            color: "var(--text)",
            // 16px so the rem-based heading sizes shared with prose-css.ts
            // land at the same visual size as the saved HTML.
            fontSize: "16px",
          },
          // Same measure and typography as .prose-canvas (Chameleon theme.css) so
          // editing .md reads like the rendered Chameleon page. The measure
          // lives on .cm-content (not .cm-scroller) so the scroller stays
          // full-width and its scrollbar sits at the window edge.
          ".cm-scroller": {
            fontFamily: PROSE_FONT,
            lineHeight: "1.8",
          },
          ".cm-content": {
            caretColor: "var(--primary)",
            maxWidth: "760px",
            margin: "0 auto",
            padding: "2.5rem 1.5rem 6rem",
          },
          ".cm-cursor, .cm-dropCursor": {
            borderLeftColor: "var(--primary)",
          },
          "&.cm-focused": {
            outline: "none",
          },
          "&.cm-focused .cm-selectionBackground, ::selection": {
            backgroundColor: "color-mix(in srgb, var(--primary) 22%, transparent)",
          },
          ".cm-selectionBackground": {
            backgroundColor: "color-mix(in srgb, var(--primary) 18%, transparent)",
          },
          ".cm-line": { padding: "0 4px" },
          ".cm-gutters": { display: "none" },
          ".cm-activeLine": { backgroundColor: "transparent" },
          ".cm-activeLineGutter": { backgroundColor: "transparent" },
        },
        { dark: false },
      ),
    ],
    [filePath],
  );

  return (
    <div className="h-full overflow-hidden bg-canvas">
      <CodeMirror
        value={content}
        onChange={onChange}
        extensions={extensions}
        // The wrapper div react-codemirror renders has no height of its own;
        // without h-full the editor's height:100% resolves to auto and the
        // scroller grows to full content height (scrolling dies).
        className="h-full"
        height="100%"
        basicSetup={{
          lineNumbers: false,
          foldGutter: false,
          highlightActiveLine: false,
          highlightActiveLineGutter: false,
          indentOnInput: false,
        }}
        theme="none"
        onCreateEditor={(v) => {
          if (viewRef) viewRef.current = v;
          setView(v);
        }}
      />
    </div>
  );
}

async function uploadAndInsertMd(view: EditorView, files: File[], at?: number) {
  for (const file of files) {
    const toastId = toast.loading(`Uploading ${file.name || "image"}...`);
    try {
      const url = await uploadImage(file);
      const alt = (file.name || "image").replace(/[\[\]]/g, "");
      const markdownText = `![${alt}](${url})`;
      const pos = at ?? view.state.selection.main.head;
      view.dispatch({
        changes: { from: pos, to: pos, insert: markdownText },
        selection: { anchor: pos + markdownText.length },
      });
      toast.success("Image uploaded", { id: toastId });
    } catch (err) {
      const message = err instanceof Error ? err.message : "Upload failed";
      toast.error(message, { id: toastId });
    }
  }
}
