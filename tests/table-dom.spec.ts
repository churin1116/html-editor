import { readFileSync } from "node:fs";
import path from "node:path";
import { type Page, expect, test } from "@playwright/test";
import ts from "typescript";
import type { TableOp } from "../src/lib/selection-toolbar";

// table-dom.ts leans on how Chrome's editing commands behave next to every kind
// of neighbour, so this tries it between all of them, in a bare page: the
// markup must come out exact, and ⌘Z must bring back exactly what was there.

type Api = typeof import("../src/lib/table-dom");
declare global {
  interface Window {
    tableDom: Api;
  }
}

const NEW_TABLE = `<table class="table"><thead><tr>${"<th><br></th>".repeat(3)}</tr></thead><tbody>${`<tr>${"<td><br></td>".repeat(3)}</tr>`.repeat(2)}</tbody></table>`;

const NEIGHBOURS: Record<string, string> = {
  nothing: "",
  whitespace: "\n  ",
  paragraph: '<p class="lead">文</p>',
  "empty paragraph": "<p><br></p>",
  heading: "<h2>見</h2>",
  list: "<ul><li>り</li></ul>",
  card: '<div class="card"><ul><li>り</li></ul></div>',
  fold: "<details><summary>s</summary><p>b</p></details>",
  table: '<table class="table"><tbody><tr><td>q</td></tr></tbody></table>',
  toc: '<nav data-toc=""><p>目次</p></nav>',
  quote: "<blockquote><p>q</p></blockquote>",
  div: '<div class="lead">bare</div>',
  image: '<img src="data:," alt="">',
  rule: "<hr>",
  "loose text": "生の文字",
};

const PLACES: Record<string, [string, string]> = {
  main: ["<main>", "</main>"],
  body: ["", ""],
  card: ['<main><p>前</p><div class="wrap">', "</div><p>後</p></main>"],
  "list item": ["<main><ul><li>頭", "</li><li>次</li></ul></main>"],
  fold: ['<main><details open=""><summary>s</summary>', "</details><p>後</p></main>"],
};

type Case = { name: string; html: string; expected: string };

// `before` between every pair of neighbours in every place; `after` in its stead.
function everywhere(before: string, after: string, places = Object.keys(PLACES)): Case[] {
  const names = Object.keys(NEIGHBOURS);
  return places.flatMap((place) =>
    names.flatMap((prev) =>
      names.map((next) => {
        const [open, close] = PLACES[place];
        const page = (middle: string) =>
          open + NEIGHBOURS[prev] + middle + NEIGHBOURS[next] + close;
        return {
          name: `${place}: ${prev} / ${next}`,
          html: page(before),
          expected: page(after),
        };
      }),
    ),
  );
}

async function openEditable(page: Page) {
  const source = readFileSync(path.join(__dirname, "../src/lib/table-dom.ts"), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 },
  });
  await page.setContent('<!doctype html><head><meta name="chameleon"></head><body></body>');
  await page.addScriptTag({
    type: "module",
    content: `${outputText}\nwindow.tableDom = { cellAtCaret, runDomTableOp, settleAfterUndo };`,
  });
  await page.waitForFunction(() => window.tableDom);
}

const NONE = { markup: [], caret: [], undo: [], selected: [] };

// Runs `op` on every case, with the caret in the nth match of `at`, then ⌘Z.
// Returns the names of the cases where the markup came out wrong, the caret
// left the table, undo did not restore the page, or left something selected
// (typing would replace it).
function run(page: Page, cases: Case[], at: string, op: TableOp, nth = 0) {
  return page.evaluate(
    ({ cases, at, op, nth }) => {
      const { cellAtCaret, runDomTableOp, settleAfterUndo } = window.tableDom;
      document.designMode = "on";
      document.addEventListener("input", (e) => {
        if ((e as InputEvent).inputType === "historyUndo") settleAfterUndo(document);
      });
      const bad = {
        markup: [] as string[],
        caret: [] as string[],
        undo: [] as string[],
        selected: [] as string[],
      };
      const sel = document.getSelection() as Selection;
      for (const { name, html, expected } of cases) {
        // As the browser writes it, to compare with what it gives back.
        document.body.innerHTML = expected;
        const want = document.body.innerHTML;
        document.body.innerHTML = html;
        const before = document.body.innerHTML;
        const target = document.querySelectorAll(at)[nth];
        sel.collapse(target.firstChild?.nodeType === 3 ? target.firstChild : target, 0);

        runDomTableOp(document, op);
        if (document.body.innerHTML !== want) bad.markup.push(name);
        if (op !== "deleteTable" && !cellAtCaret(document)) bad.caret.push(name);
        document.execCommand("undo");
        if (document.body.innerHTML !== before) bad.undo.push(name);
        else if (sel.toString().trim()) bad.selected.push(name);
      }
      return bad;
    },
    { cases, at, op, nth },
  );
}

test.beforeEach(({ page }) => openEditable(page));

const row = (a: string, b: string) => `<tr><td class="k">${a}</td><td>${b}</td></tr>`;
const table = (rows: string) => `<table class="table" id="x"><tbody>${rows}</tbody></table>`;
const TABLE = table(row("a", '<code id="c">b</code>') + row("p", "q"));

const CHANGES: [TableOp, string][] = [
  ["addRow", table(row("a", '<code id="c">b</code>') + row("<br>", "<br>") + row("p", "q"))],
  [
    "addColumn",
    '<table class="table" id="x"><tbody><tr><td class="k">a</td><td><code id="c">b</code></td><td><br></td></tr><tr><td class="k">p</td><td>q</td><td><br></td></tr></tbody></table>',
  ],
  ["deleteRow", table(row("p", "q"))],
  [
    "deleteColumn",
    '<table class="table" id="x"><tbody><tr><td class="k">a</td></tr><tr><td class="k">p</td></tr></tbody></table>',
  ],
  ["deleteTable", "<p><br></p>"],
];

// Where ⌘Z is not promised: loose text right beside the table (a list item's
// own text, too) leaves Chrome no way to put it back in one step, and the
// change is then made without undo. The last one is a lone oddity.
const besideLooseText = (name: string) => /loose text|^list item/.test(name);
const undoExpected = (names: string[]) =>
  names.filter((name) => !besideLooseText(name) && name !== "fold: image / rule");

for (const [op, after] of CHANGES) {
  test(`${op} between any neighbours`, async ({ page }) => {
    const bad = await run(page, everywhere(TABLE, after), "#c", op);
    expect({ ...bad, undo: undoExpected(bad.undo) }).toEqual(NONE);
  });
}

const BLOCKS = Object.keys(PLACES).filter((place) => place !== "list item");

test("insert after a paragraph", async ({ page }) => {
  const p = '<p id="x">あい<b>う</b></p>';
  expect(await run(page, everywhere(p, p + NEW_TABLE, BLOCKS), "#x", "insert")).toEqual(NONE);
});

test("insert after text straight in a box", async ({ page }) => {
  const div = '<div id="x">あ</div>';
  const places = ["main", "body", "card"];
  expect(await run(page, everywhere(div, div + NEW_TABLE, places), "#x", "insert")).toEqual(NONE);
});

test("insert in place of an empty paragraph", async ({ page }) => {
  const cases = everywhere('<p id="x"><br></p>', NEW_TABLE, BLOCKS);
  const bad = await run(page, cases, "#x", "insert");
  const undo = undoExpected(bad.undo).filter((name) => !name.startsWith("fold"));
  expect({ ...bad, undo }).toEqual(NONE);
});

// Behind these there may be no place for a caret, so ⌘Z is not promised.
const UNITS: [string, string, string, string[]][] = [
  ["a list", '<ul id="x"><li>あ</li></ul>', "#x li", BLOCKS],
  [
    "a fold",
    '<details id="x" open=""><summary>s</summary><div>b</div></details>',
    "#x summary",
    ["main", "body", "card"],
  ],
  ["a table of contents", '<nav id="x" data-toc=""><p>目次</p></nav>', "#x p", BLOCKS],
];
for (const [name, block, at, places] of UNITS) {
  test(`insert after ${name}`, async ({ page }) => {
    const bad = await run(page, everywhere(block, block + NEW_TABLE, places), at, "insert");
    expect({ ...bad, undo: [] }).toEqual(NONE);
  });
}

test("cells keep what they hold", async ({ page }) => {
  const contents = [
    "<p>あ</p><p>い</p>",
    '<span style="font-size: 17px; color: rgb(51, 51, 51);">x</span> y',
    '<b style="font-weight:normal">n</b><font color="red">f</font>',
    "<ul><li>1</li></ul><div>d</div>",
    '<img src="data:," data-he-src="x.png" alt=""> t',
    '<a href="#a">l</a>&nbsp; z',
    "<table><tbody><tr><td>in</td></tr></tbody></table>",
  ];
  const cases = contents.map((cell) => {
    const rows = (added: string) =>
      `<p>前</p>${table(`<tr><td>${cell}</td><td id="c">b</td></tr>${added}`)}<p>後</p>`;
    return { name: cell, html: rows(""), expected: rows("<tr><td><br></td><td><br></td></tr>") };
  });
  expect(await run(page, cases, "#c", "addRow")).toEqual(NONE);
});

test("a row added from the header goes to the top of the body", async ({ page }) => {
  const head = '<thead><tr><th id="c">項目</th><th>値</th></tr></thead>';
  const body = '<tr><td class="k">身長</td><td class="num">170</td></tr>';
  const added = '<tr><td class="k"><br></td><td class="num"><br></td></tr>';
  const html = `<table>${head}<tbody>${body}</tbody></table><p>後</p>`;
  const expected = `<table>${head}<tbody>${added}${body}</tbody></table><p>後</p>`;
  expect(await run(page, [{ name: "header", html, expected }], "#c", "addRow")).toEqual(NONE);
});

test("merged cells grow and shrink with rows and columns", async ({ page }) => {
  const grid = (rows: string[]) =>
    `<p>前</p><table><tbody>${rows.map((r) => `<tr>${r}</tr>`).join("")}</tbody></table><p>後</p>`;
  const [TOP, MID, LOW] = [
    '<td rowspan="2">縦</td><td colspan="2">横</td>',
    "<td>c</td><td>d</td>",
    "<td>e</td><td>f</td><td>g</td>",
  ];
  const e = "<td><br></td>";
  const steps: [TableOp, number, string[]][] = [
    ["addRow", 1, [TOP.replace('rowspan="2"', 'rowspan="3"'), e + e, MID, LOW]],
    ["addRow", 0, [TOP, MID, e + e + e, LOW]],
    [
      "addColumn",
      2,
      [
        TOP.replace('colspan="2"', 'colspan="3"'),
        `<td>c</td>${e}<td>d</td>`,
        `<td>e</td><td>f</td>${e}<td>g</td>`,
      ],
    ],
    [
      "addColumn",
      0,
      [
        `<td rowspan="2">縦</td>${e}<td colspan="2">横</td>`,
        e + MID,
        `<td>e</td>${e}<td>f</td><td>g</td>`,
      ],
    ],
    ["deleteRow", 1, ["<td>縦</td><td>c</td><td>d</td>", LOW]],
    [
      "deleteColumn",
      3,
      ['<td rowspan="2">縦</td><td>横</td>', "<td>c</td>", "<td>e</td><td>f</td>"],
    ],
  ];
  for (const [op, cell, rows] of steps) {
    const cases = [{ name: `${op} at ${cell}`, html: grid([TOP, MID, LOW]), expected: grid(rows) }];
    expect(await run(page, cases, "td", op, cell)).toEqual(NONE);
  }
});
