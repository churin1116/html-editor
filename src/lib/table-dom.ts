// Tables for plain DOM documents — html-editor's designMode view of
// hand-written files, where there is no TipTap schema (the TipTap view has
// its own table commands; the toolbar buttons are shared, selection-toolbar.ts).
//
// Every change goes through the editing engine (insertHTML), so ⌘Z takes it
// back — deleting a column would otherwise lose its text for good. A change
// to an existing table is made on a copy, which then replaces the table as
// one step (swap).

import type { TableOp } from "@/lib/selection-toolbar";

const LIST = "ul, ol, dl";
const LINE = "p, h1, h2, h3, h4, h5, h6, pre";
const BLOCK = `${LINE}, blockquote, figure, details, hr`;
// Blocks rebuilt from their data on save: nothing goes inside.
const UNIT = "[data-toc], [data-link-card]";

// Which cell covers each [row][column]. A merged cell appears in every
// position it covers; rowspans stop at the end of their section.
function gridOf(table: HTMLTableElement): HTMLTableCellElement[][] {
  const rows = Array.from(table.rows);
  const grid: HTMLTableCellElement[][] = rows.map(() => []);
  rows.forEach((row, r) => {
    let c = 0;
    for (const cell of row.cells) {
      while (grid[r][c]) c++;
      const height = cell.rowSpan || rows.length; // rowspan="0": to the end
      for (let i = r; i < r + height && rows[i]?.parentElement === row.parentElement; i++) {
        for (let j = 0; j < cell.colSpan; j++) grid[i][c + j] = cell;
      }
      c += cell.colSpan;
    }
  });
  return grid;
}

// The table cell the caret is in, if any.
export function cellAtCaret(doc: Document): HTMLTableCellElement | null {
  const node = doc.getSelection()?.anchorNode;
  const el = node?.nodeType === Node.ELEMENT_NODE ? (node as Element) : node?.parentElement;
  return el?.closest<HTMLTableCellElement>("td, th") ?? null;
}

function select(doc: Document, setUp: (range: Range) => void) {
  const range = doc.createRange();
  setUp(range);
  const sel = doc.getSelection();
  sel?.removeAllRanges();
  sel?.addRange(range);
}

function placeCaret(doc: Document, cell: Element) {
  select(doc, (range) => {
    range.selectNodeContents(cell);
    range.collapse(!cell.textContent?.trim());
  });
}

// Set an attribute on each element; returns what puts the old values back.
function setForNow(els: (Element | null)[], name: string, value: string): () => void {
  const old = els.flatMap((el) => (el ? [{ el, was: el.getAttribute(name) }] : []));
  for (const { el } of old) el.setAttribute(name, value);
  return () => {
    for (const { el, was } of old) {
      if (was === null) el.removeAttribute(name);
      else el.setAttribute(name, was);
    }
  };
}

function followingSiblings(el: Element): Element[] {
  const all = Array.from(el.parentElement?.children ?? []);
  return all.slice(all.indexOf(el) + 1);
}

// Once the selected block is gone, Chrome looks for the nearest place text
// could go and inserts there — inside the list or the table that comes next,
// say. Keeping it out of the neighbours leaves the block's own place. None of
// these works for every neighbour, so swap() tries them in turn.
const KEEP_IN_PLACE: ((el: Element) => () => void)[] = [
  (el) => setForNow([el.previousElementSibling, el.nextElementSibling], "contenteditable", "false"),
  () => () => {},
  (el) => {
    const undoBefore = setForNow([el.previousElementSibling], "contenteditable", "false");
    const undoAfter = setForNow(followingSiblings(el), "style", "display: none !important");
    return () => {
      undoBefore();
      undoAfter();
    };
  },
];

// Blocks swap() has replaced: ⌘Z brings them back selected (settleAfterUndo).
const swappedOut = new WeakSet<Node>();

// Replace `old` with `next` as one undo step, and return `next` as it now
// stands in the document. The outcome is checked against a plain DOM
// replacement; if no way through the editing engine gives exactly that (loose
// text right beside the block), the DOM replacement it is, without undo.
function swap(doc: Document, old: Element, next: Element): Element {
  const parent = old.parentElement;
  if (!parent) return old;
  const siblings = Array.from(parent.children);
  const index = siblings.indexOf(old);
  const win = doc.defaultView;
  const scroll = { left: win?.scrollX ?? 0, top: win?.scrollY ?? 0 };

  const before = doc.body.innerHTML;
  old.replaceWith(next);
  const wanted = doc.body.innerHTML;
  next.replaceWith(old);

  let result = next;
  swappedOut.add(old);
  const done = KEEP_IN_PLACE.some((keepInPlace) => {
    const restore = keepInPlace(old);
    select(doc, (range) => range.selectNode(old));
    doc.execCommand("insertHTML", false, next.outerHTML);
    restore();
    result = parent.children[index] ?? next;
    // Chrome tidies inline styles in what it inserts; keep them as written.
    // Only in what it inserted: a miss leaves a neighbour in this place.
    const isNew = !siblings.includes(result) && result.tagName === next.tagName;
    if (isNew && result.innerHTML !== next.innerHTML) {
      result.replaceChildren(...next.cloneNode(true).childNodes);
    }
    const now = doc.body.innerHTML;
    if (now !== wanted && now !== before) doc.execCommand("undo");
    return now === wanted;
  });
  if (!done) {
    old.replaceWith(next);
    result = next;
  }
  win?.scrollTo({ ...scroll, behavior: "instant" });
  return result;
}

// After ⌘Z of a swap the whole block is left selected, where typing would
// replace it. Put a caret there instead.
export function settleAfterUndo(doc: Document): void {
  const sel = doc.getSelection();
  if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return;
  // With loose text before the block, the selection starts at the text's end.
  const { startContainer: at, startOffset } = sel.getRangeAt(0);
  const isTextEnd = at.nodeType === Node.TEXT_NODE && startOffset === at.nodeValue?.length;
  const block = isTextEnd ? at.nextSibling : at.childNodes[startOffset];
  if (!block || !swappedOut.has(block)) return;
  const first = (block as Element).querySelector("td, th") ?? (block as Element);
  select(doc, (range) => range.setStart(first, 0));
}

// A 3×3 table, header row included. On a Chameleon page the theme draws it:
// by itself inside .prose-canvas, through .table elsewhere. Another page may
// have no table styles at all, so there the lines come from attributes that
// any CSS overrides.
function newTable(doc: Document, near: Element | null): HTMLTableElement {
  const table = doc.createElement("table");
  if (!doc.querySelector('meta[name="chameleon"]')) {
    table.setAttribute("border", "1");
    table.setAttribute("cellpadding", "6");
    table.setAttribute("style", "border-collapse: collapse; width: 100%;");
  } else if (!near?.closest(".prose-canvas")) {
    table.className = "table";
  }
  const row = (tag: string) => `<tr>${`<${tag}><br></${tag}>`.repeat(3)}</tr>`;
  table.innerHTML = `<thead>${row("th")}</thead><tbody>${row("td")}${row("td")}</tbody>`;
  return table;
}

// Insert a table beside the block holding the caret, never splitting it: an
// empty paragraph is replaced, a list item puts it after the whole list,
// anything else goes right after the block.
function insertTable(doc: Document) {
  const sel = doc.getSelection();
  const at = sel && sel.rangeCount > 0 ? sel.getRangeAt(0) : null;
  const node = at?.startContainer ?? null;
  const isText = node?.nodeType === Node.TEXT_NODE;
  const el = isText ? (node?.parentElement ?? null) : (node as Element | null);
  let block =
    el?.closest(UNIT) ??
    (el?.closest("li, dt, dd") ? el.closest(LIST) : el?.closest(BLOCK)) ??
    null;
  // Text straight in a <div>: that box is the block.
  const bare = !block && isText;
  if (bare) {
    block = el;
    while (block && doc.defaultView?.getComputedStyle(block).display.startsWith("inline")) {
      block = block.parentElement;
    }
    if (block === doc.body) block = null;
  }

  let table: Element = newTable(doc, el);
  if (!block) {
    if (isText) (node as Text).after(table);
    else if (at) at.insertNode(table);
    else doc.body.appendChild(table);
  } else if (block.matches("p") && !block.textContent?.trim() && !block.querySelector("img")) {
    table = swap(doc, block, table);
  } else {
    table = insertAfter(doc, block, table, bare || block.matches(LINE));
  }
  const first = table.querySelector("td, th");
  if (first) placeCaret(doc, first);
  table.scrollIntoView({ block: "nearest" });
}

// Put `table` right after `block`: from the end of its text when it is a line
// of text, from behind it otherwise. Where Chrome would take the latter into
// the block or the one after it, the table goes in without undo.
function insertAfter(doc: Document, block: Element, table: Element, isLine: boolean): Element {
  const before = doc.body.innerHTML;
  block.after(table);
  const wanted = doc.body.innerHTML;
  table.remove();
  select(doc, (range) => {
    if (isLine) range.selectNodeContents(block);
    else range.setStartAfter(block);
    range.collapse(!isLine);
  });
  doc.execCommand("insertHTML", false, table.outerHTML);
  const now = doc.body.innerHTML;
  if (now === wanted) return block.nextElementSibling ?? table;
  if (now !== before) doc.execCommand("undo");
  block.after(table);
  return table;
}

// An empty cell that looks like `cell`.
function blankLike(table: HTMLTableElement, cell: HTMLTableCellElement | undefined) {
  const blank = (cell?.cloneNode(false) ??
    table.ownerDocument.createElement("td")) as HTMLTableCellElement;
  for (const name of ["id", "headers", "colspan", "rowspan"]) blank.removeAttribute(name);
  blank.appendChild(table.ownerDocument.createElement("br"));
  return blank;
}

function changeSpan(cell: HTMLTableCellElement, name: "colSpan" | "rowSpan", by: 1 | -1) {
  cell[name] += by;
  if (cell[name] === 1) cell.removeAttribute(name);
}

// Put `cell` into `row` ahead of the first cell that starts right of `col`.
function insertAtColumn(
  row: HTMLTableRowElement,
  covering: HTMLTableCellElement[],
  cell: HTMLTableCellElement,
  col: number,
) {
  const next = Array.from(row.cells).find((c) => covering.indexOf(c) > col);
  row.insertBefore(cell, next ?? null);
}

// <col> elements, when there is exactly one per column.
function colsOf(table: HTMLTableElement, width: number): Element[] {
  const cols = Array.from(table.querySelectorAll(":scope > colgroup > col"));
  return cols.length === width ? cols : [];
}

// A row under the caret's (under all of a merged cell). From the header it
// goes to the top of the body, and looks like the body row below it.
function addRow(table: HTMLTableElement, row: number, col: number) {
  const grid = gridOf(table);
  const { rows } = table;
  let last = row;
  while (grid[last + 1]?.[col] === grid[row][col]) last++;
  const section = rows[last].parentElement;
  const inHead = section?.tagName === "THEAD";
  while (inHead && rows[last + 1]?.parentElement === section) last++;
  const isHeader = inHead || (last === 0 && grid[0].every((c) => c.tagName === "TH"));
  const model = isHeader ? grid[last + 1] : grid[last];

  const added = table.ownerDocument.createElement("tr");
  grid[last].forEach((cell, c) => {
    if (grid[last + 1]?.[c] !== cell) added.appendChild(blankLike(table, model?.[c]));
    else if (grid[last][c - 1] !== cell) changeSpan(cell, "rowSpan", 1);
  });
  if (inHead) (table.tBodies[0] ?? table.createTBody()).prepend(added);
  else rows[last].after(added);
}

// A column to the right of the caret's. Classes stay behind: on a cell they
// say what its own column holds (.num, .k).
function addColumn(table: HTMLTableElement, row: number, col: number) {
  const grid = gridOf(table);
  let last = col;
  while (grid[row][last + 1] === grid[row][col]) last++;
  const widened = new Set<HTMLTableCellElement>();
  const col0 = colsOf(table, grid[row].length)[last];
  grid.forEach((covering, r) => {
    const cell = covering[last];
    if (!cell) return;
    if (covering[last + 1] !== cell) {
      const blank = blankLike(table, cell);
      blank.removeAttribute("class");
      insertAtColumn(table.rows[r], covering, blank, last);
    } else if (!widened.has(cell)) {
      widened.add(cell);
      changeSpan(cell, "colSpan", 1);
    }
  });
  col0?.after(col0.cloneNode());
}

function deleteRow(table: HTMLTableElement, row: number) {
  const grid = gridOf(table);
  const tr = table.rows[row];
  const below = table.rows[row + 1];
  for (const cell of new Set(grid[row])) {
    const continues = grid[row + 1]?.includes(cell);
    if (cell.parentElement === tr && !continues) continue; // goes with the row
    if (cell.parentElement === tr) {
      insertAtColumn(below, grid[row + 1], cell, grid[row].indexOf(cell));
    }
    if (cell.rowSpan > 1) changeSpan(cell, "rowSpan", -1);
  }
  const section = tr.parentElement;
  tr.remove();
  if (section !== table && !section?.querySelector("tr")) section?.remove();
}

function deleteColumn(table: HTMLTableElement, row: number, col: number) {
  const grid = gridOf(table);
  colsOf(table, grid[row].length)[col]?.remove();
  for (const cell of new Set(grid.map((covering) => covering[col]))) {
    if (!cell) continue;
    if (cell.colSpan > 1) changeSpan(cell, "colSpan", -1);
    else cell.remove();
  }
}

const EDITS = { addRow, addColumn, deleteRow, deleteColumn };

// Run a toolbar operation on the table around the caret, which stays in its
// cell (or the nearest one left). Deleting the last row or column, like
// deleting the table, leaves an empty line.
export function runDomTableOp(doc: Document, op: TableOp): void {
  if (op === "insert") {
    insertTable(doc);
    return;
  }
  const cell = cellAtCaret(doc);
  const table = cell?.closest("table");
  if (!cell || !table) return;
  const grid = gridOf(table);
  const row = grid.findIndex((covering) => covering.includes(cell));
  const col = grid[row].indexOf(cell);

  const next = table.cloneNode(true) as HTMLTableElement;
  if (op !== "deleteTable") EDITS[op](next, row, col);
  if (op === "deleteTable" || !next.querySelector("td, th")) {
    const line = doc.createElement("p");
    line.appendChild(doc.createElement("br"));
    placeCaret(doc, swap(doc, table, line));
    return;
  }
  const after = gridOf(swap(doc, table, next) as HTMLTableElement);
  const covering = after[Math.min(row, after.length - 1)];
  const at = covering[Math.min(col, covering.length - 1)];
  if (at) placeCaret(doc, at);
}

// Tab / Shift+Tab move between cells, and Tab in the last one adds a row, as
// in the TipTap view. Returns true when the caret was in a table. `onEdit` runs
// once the new row is in: the input event Chrome fires on the way comes while
// swap() has the neighbours marked, and a draft taken then would keep the marks.
export function handleTableTab(doc: Document, back: boolean, onEdit: () => void): boolean {
  const cell = cellAtCaret(doc);
  const table = cell?.closest("table");
  if (!cell || !table) return false;
  const cells = Array.from(table.rows).flatMap((row) => Array.from(row.cells));
  const to = cells[cells.indexOf(cell) + (back ? -1 : 1)];
  if (to) {
    placeCaret(doc, to);
  } else if (!back) {
    runDomTableOp(doc, "addRow");
    const rows = cellAtCaret(doc)?.closest("table")?.rows;
    const first = rows?.[rows.length - 1].cells[0];
    if (first) placeCaret(doc, first);
    onEdit();
  }
  return true;
}
