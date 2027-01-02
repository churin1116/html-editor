import { StateEffect, StateField } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView } from "@codemirror/view";
import { type FindEngine, type FindState, findPattern } from "./find-replace";

// The ⌘F engine for Markdown files: the same bar as over an HTML document
// (find-bar.tsx), searching the source text. The current match is also the
// editor's selection, so whatever live preview (md-prose.ts) draws over it —
// a table, an image, a link's URL — gives way to its source.

type Match = { from: number; to: number };
type Found = { marks: DecorationSet; current: Match | null };

const matchMark = Decoration.mark({ class: "find-match" });
const currentMark = Decoration.mark({ class: "find-match find-match-current" });
const setFound = StateEffect.define<{ matches: Match[]; current: number }>();

export const mdFound = StateField.define<Found>({
  create: () => ({ marks: Decoration.none, current: null }),
  update(found, tr) {
    for (const e of tr.effects) {
      if (!e.is(setFound)) continue;
      const { matches, current } = e.value;
      return {
        marks: Decoration.set(
          matches.map((m, i) => (i === current ? currentMark : matchMark).range(m.from, m.to)),
        ),
        current: matches[current] ?? null,
      };
    }
    if (!tr.docChanged) return found;
    // Edits in between carry the marks along until the engine finds again.
    const { current } = found;
    return {
      marks: found.marks.map(tr.changes),
      current: current && {
        from: tr.changes.mapPos(current.from),
        to: tr.changes.mapPos(current.to),
      },
    };
  },
  provide: (f) => EditorView.decorations.from(f, (found) => found.marks),
});

// Who to tell about edits, by view: react-codemirror reconfigures the editor
// when its props change, which would drop a listener added to the state.
const editListeners = new WeakMap<EditorView, Set<() => void>>();

export const mdFind = [
  mdFound,
  EditorView.updateListener.of((update) => {
    if (!update.docChanged) return;
    for (const callback of editListeners.get(update.view) ?? []) callback();
  }),
];

export function createMdFindEngine(view: EditorView): FindEngine {
  let query = "";
  let caseSensitive = false;
  let matches: Match[] = [];
  let current = -1;
  // The document the matches were found in.
  let searched = view.state.doc;

  const state = (): FindState => ({ count: matches.length, current });
  // Shows the matches; with `reveal`, also selects the current one and
  // scrolls it to the middle of the view — selects it unless the text has the
  // focus, where it would be typed over.
  const show = (reveal: boolean) => {
    const m = matches[current];
    const found = setFound.of({ matches, current });
    if (reveal && m) {
      view.dispatch({
        selection: view.hasFocus ? undefined : { anchor: m.from, head: m.to },
        effects: [found, EditorView.scrollIntoView(m.from, { y: "center" })],
      });
    } else {
      view.dispatch({ effects: found });
    }
  };
  // Finds again; the current match becomes the first one at or after `near`.
  const recompute = (near: number) => {
    searched = view.state.doc;
    matches = query
      ? [...searched.toString().matchAll(findPattern(query, caseSensitive))].map((m) => ({
          from: m.index,
          to: m.index + m[0].length,
        }))
      : [];
    const at = matches.findIndex((m) => m.from >= near);
    current = matches.length === 0 ? -1 : at === -1 ? 0 : at;
  };
  const here = () => matches[current]?.from ?? view.state.selection.main.from;

  return {
    search(q, cs) {
      query = q;
      caseSensitive = cs;
      recompute(view.state.selection.main.from);
      show(current >= 0);
      return state();
    },
    step(dir) {
      // Positions from before an edit may lie outside the document now.
      if (view.state.doc !== searched) recompute(here());
      if (matches.length > 0) {
        current = (current + dir + matches.length) % matches.length;
        show(true);
      }
      return state();
    },
    replace(text) {
      recompute(here());
      const m = matches[current];
      if (m) {
        // Not a typing event, so each replacement is its own undo step.
        view.dispatch({
          changes: { from: m.from, to: m.to, insert: text },
          userEvent: "input.replace",
        });
        recompute(m.from + text.length);
      }
      show(current >= 0);
      return state();
    },
    replaceAll(text) {
      recompute(0);
      const count = matches.length;
      if (count === 0) return 0;
      view.dispatch({
        changes: matches.map((m) => ({ from: m.from, to: m.to, insert: text })),
        userEvent: "input.replace.all",
      });
      recompute(0);
      show(false);
      return count;
    },
    refresh() {
      recompute(here());
      show(false);
      return state();
    },
    clear() {
      query = "";
      matches = [];
      current = -1;
      show(false);
    },
    onChange(callback) {
      const callbacks = editListeners.get(view) ?? new Set();
      editListeners.set(view, callbacks.add(callback));
      return () => {
        callbacks.delete(callback);
      };
    },
    selectedText() {
      const { from, to } = view.state.selection.main;
      const text = view.state.sliceDoc(from, to);
      return text.includes("\n") ? "" : text;
    },
    focus() {
      view.focus();
    },
  };
}
