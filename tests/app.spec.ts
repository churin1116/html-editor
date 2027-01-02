import { copyFileSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { type Locator, type Page, expect, test } from "@playwright/test";

const DOCS = path.join(__dirname, ".work/docs");
const FRAME = 'iframe[title="editable document"]';

// Opens the test's own copy of a fixture and returns the path of that copy.
async function open(page: Page, fixture: string): Promise<string> {
  const file = path.join(DOCS, `${test.info().testId}.html`);
  copyFileSync(path.join(__dirname, "fixtures", `${fixture}.html`), file);
  await page.context().addCookies([
    {
      name: "lastSelectedPath",
      value: encodeURIComponent(file),
      url: test.info().project.use.baseURL,
    },
  ]);
  await page.goto("/");
  return file;
}

// The rendered view of a hand-written page.
async function openPage(page: Page, fixture = "page") {
  const file = await open(page, fixture);
  const doc = page.frameLocator(FRAME);
  await expect
    .poll(() => doc.locator("html").evaluate((el) => el.ownerDocument.designMode))
    .toBe("on");
  return { file, doc };
}

const button = (root: { locator: Page["locator"] }, label: string): Locator =>
  root.locator("[data-he-ui] button", { hasText: new RegExp(`^${label}$`) });

const rowsOf = (table: Locator) =>
  table.evaluate((el) =>
    Array.from((el as HTMLTableElement).rows, (row) =>
      Array.from(row.cells, (cell) => cell.textContent).join("|"),
    ),
  );

// Shows that a save went through. Not a letter: the pictures in the fixtures are
// base64, which has them all.
const TYPED = "済";

const bodyOf = (file: string) => readFileSync(file, "utf8").split("<body")[1];
// Without the line breaks around </body>, which a save may add to.
const mainOf = (file: string) => bodyOf(file).split("</main>")[0];

test.describe("tables in a hand-written page", () => {
  test("insert, fill in with Tab, save, and take it all back", async ({ page }) => {
    const { file, doc } = await openPage(page);
    const main = doc.locator("main");
    const before = await main.innerHTML();

    await doc.locator("#p1").click({ button: "right", position: { x: 60, y: 10 } });
    await expect(button(doc, "行＋")).toBeHidden();
    await button(doc, "テーブル").click();
    await expect(button(doc, "行＋")).toBeVisible();
    await expect(button(doc, "テーブル")).toBeHidden();
    await expect(doc.locator("#p1")).toHaveText("最初の段落です。ここに文章があります。");

    for (const text of ["A", "B", "C", "1", "2", "3", "4", "5", "6", "new"]) {
      await page.keyboard.type(text);
      if (text !== "new") await page.keyboard.press("Tab");
    }
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.type("!");
    const table = doc.locator("#p1 + table.table");
    expect(await rowsOf(table)).toEqual(["A|B|C", "1|2|3", "4|5|6!", "new||"]);

    await page.keyboard.press("Meta+s");
    await expect.poll(() => bodyOf(file)).toContain("<th>A</th>");
    expect(bodyOf(file)).not.toMatch(/data-he-ui|contenteditable|display: none/);

    for (let i = 0; i < 40; i++) await page.keyboard.press("Meta+z");
    await expect.poll(() => main.innerHTML()).toBe(before);
  });

  // The draft was once taken while the neighbours were marked hidden and not
  // editable, and those marks went into the file. Saved from outside the page:
  // ⌘S inside it takes a fresh draft first.
  for (const how of ["Tab", "行＋"]) {
    test(`a row added with ${how} is all that changes in the file`, async ({ page }) => {
      const { file, doc } = await openPage(page);
      const cell = doc.locator("#t1 td").last();
      if (how === "Tab") {
        await cell.click();
        await page.keyboard.press("Tab");
      } else {
        await cell.click({ button: "right" });
        await button(doc, how).click();
      }
      await expect(doc.locator("#t1 tr")).toHaveCount(4);
      const before = mainOf(file);
      await page.locator("aside header").click({ position: { x: 100, y: 20 } });
      await page.keyboard.press("Meta+s");
      await expect.poll(() => mainOf(file)).not.toBe(before);
      const added = '<tr><td class="k"><br></td><td class="num"><br></td></tr>';
      expect(mainOf(file)).toBe(before.replace("60</td></tr>", `60</td></tr>${added}`));
    });
  }

  test("text in a fold can still be edited after a table changed", async ({ page }) => {
    const { doc } = await openPage(page);
    await doc.locator("#t1 td").first().click({ button: "right" });
    await button(doc, "行＋").click();
    await page.keyboard.press("Escape");

    const text = doc.locator("#in-fold");
    await text.click();
    await page.keyboard.press("End");
    await page.keyboard.type("追記");
    await expect(text).toHaveText("中の文章です。追記");

    await text.click({ button: "right" });
    await button(doc, "テーブル").click();
    await expect(doc.locator("#in-fold + table")).toHaveCount(1);
    await page.keyboard.press("Escape");
    await page.keyboard.press("Meta+z");
    await expect(doc.locator("#fold table")).toHaveCount(0);
  });

  test("the toolbar stays put and fits a narrow window", async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 400 });
    const { doc } = await openPage(page);
    await doc.locator("#t1 td").first().click({ button: "right" });
    const scrollTop = () => doc.locator("html").evaluate((el) => el.scrollTop);
    const top = await scrollTop();
    for (let rows = 4; rows <= 6; rows++) {
      await button(doc, "行＋").click();
      await expect(doc.locator("#t1 tr")).toHaveCount(rows);
    }
    expect(await scrollTop()).toBe(top);
    const bar = await doc.locator("[data-he-ui]").first().boundingBox();
    const frame = await page.locator(FRAME).boundingBox();
    if (!bar || !frame) throw new Error("no toolbar or no frame");
    expect(bar.x).toBeGreaterThanOrEqual(frame.x);
    expect(bar.x + bar.width).toBeLessThanOrEqual(frame.x + frame.width);
  });

  test("a page without the theme gets a table with visible lines", async ({ page }) => {
    const { file, doc } = await openPage(page, "plain");
    await doc.locator("#p1").click({ button: "right" });
    await expect(button(doc, "目次")).toHaveCount(0);
    await button(doc, "テーブル").click();
    await page.keyboard.type("x");
    await expect(doc.locator("td").first()).toHaveCSS("border-top-width", "1px");
    await page.keyboard.press("Meta+s");
    await expect.poll(() => bodyOf(file)).toContain("<th>x</th>");
  });
});

test("tables in the WYSIWYG view", async ({ page }) => {
  const file = await open(page, "managed");
  const editor = page.locator(".tiptap");
  const sizes = async () => (await rowsOf(editor.locator("table"))).map((r) => r.split("|").length);

  await editor
    .locator("p")
    .first()
    .click({ button: "right", position: { x: 50, y: 10 } });
  await expect(button(page, "行＋")).toBeHidden();
  await button(page, "テーブル").click();
  await expect(editor.locator("p").first()).toHaveText("一つ目の段落です。文章が続きます。");
  await page.keyboard.type("見出し");
  await expect(editor.locator("th").first()).toHaveText("見出し");

  await editor.locator("td").first().click({ button: "right" });
  await expect(button(page, "テーブル")).toBeHidden();
  await button(page, "行＋").click();
  await button(page, "列＋").click();
  await expect.poll(sizes).toEqual([4, 4, 4, 4]);
  await button(page, "行−").click();
  await button(page, "列−").click();
  await expect.poll(sizes).toEqual([3, 3, 3]);
  await page.keyboard.press("Meta+s");
  await expect.poll(() => bodyOf(file)).toContain("<table");
  await editor.locator("td").first().click({ button: "right" });
  await button(page, "表を削除").click();
  await expect(editor.locator("table")).toHaveCount(0);
});

// Loading leaves the selection at the end, and a card there was selected as a
// whole: typing without a click first took its place.
test.describe("a file that ends with a link card keeps it", () => {
  test("when the keyboard enters the text", async ({ page }) => {
    await open(page, "card");
    const editor = page.locator(".tiptap");
    await expect(editor.locator(".link-card")).toHaveCount(1);
    // What Tab does, without passing every button of the sidebar. Latin text,
    // because only that is typed key by key here.
    await editor.focus();
    await page.keyboard.type("more");
    await expect(editor.locator(".link-card + p")).toHaveText("more");
  });

  test("after a reload from disk", async ({ page }) => {
    const file = await open(page, "card");
    const editor = page.locator(".tiptap");
    await editor.locator("p").first().click();
    await page.keyboard.type("！");
    writeFileSync(file, readFileSync(file, "utf8").replace("前の段落", "外で直した段落"));
    await page.keyboard.press("Meta+s");
    await page.getByRole("button", { name: "Reload from disk" }).click();
    await expect(editor.locator("p").first()).toHaveText("外で直した段落です。");
    await expect(editor).toBeFocused();
    await page.keyboard.type("more");
    await expect(editor.locator(".link-card")).toHaveCount(1);
  });
});

// Another program changed the file while it was being edited. Whichever way out
// of the dialog, typing goes on where it was.
test.describe("typing goes on after a save conflict", () => {
  const views = {
    "the editor's own page": { fixture: "managed", line: "一つ目の段落" },
    "a hand-written page": { fixture: "plain", line: "テーマの無いページ" },
  };
  for (const [view, { fixture, line }] of Object.entries(views)) {
    for (const choice of ["Cancel", "Reload from disk", "Overwrite"]) {
      test(`${view}: ${choice}`, async ({ page }) => {
        const file = await open(page, fixture);
        const root = fixture === "plain" ? page.frameLocator(FRAME) : page.locator(".tiptap");
        const paragraph = root.locator("p", { hasText: line });
        await paragraph.click();
        await page.keyboard.press("End");
        await page.keyboard.type("A");
        const before = readFileSync(file, "utf8");
        writeFileSync(file, before.replace(line, `外 ${line}`));
        await page.keyboard.press("Meta+s");
        await page.getByRole("button", { name: choice }).click();
        await expect(page.getByRole("dialog")).toBeHidden();
        if (choice === "Reload from disk") await expect(paragraph).toContainText("外 ");
        // The rendered page loads again after the dialog is gone.
        await expect
          .poll(async () => {
            await page.keyboard.type("Q");
            return paragraph.textContent();
          })
          .toContain("Q");
      });
    }
  }
});

test("a picture embedded in the page survives opening and saving", async ({ page }) => {
  const file = await open(page, "embedded");
  const src = readFileSync(file, "utf8").match(/src="(data:[^"]+)"/)?.[1] ?? "";
  const editor = page.locator(".tiptap");
  const picture = editor.locator('img[alt="赤い点"]');
  await expect(picture).toHaveAttribute("src", src);
  await expect.poll(() => picture.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBe(1);
  await editor.locator("p").first().click();
  await page.keyboard.type(TYPED);
  await page.keyboard.press("Meta+s");
  await expect.poll(() => readFileSync(file, "utf8")).toContain(TYPED);
  expect(readFileSync(file, "utf8")).toContain(`src="${src}"`);
});

test("a linked picture keeps its link, and ⌘+click follows it", async ({ page, context }) => {
  await context.route("https://*.example/**", (route) => route.fulfill({ body: "opened" }));
  const file = await open(page, "linked");
  const editor = page.locator(".tiptap");
  await editor.locator("p").first().click();
  await page.keyboard.type(TYPED);
  await page.keyboard.press("Meta+s");
  await expect.poll(() => readFileSync(file, "utf8")).toContain(TYPED);
  const saved = readFileSync(file, "utf8").replace(/data:[^"]+/g, "");
  expect(saved).toContain(
    '<a href="https://a.example/" target="_blank" rel="noopener"><img src="" alt="単独" style="width: 120px; max-width: 100%; height: auto;"/></a>',
  );
  expect(saved).toContain('<a href="https://b.example/"><img src="" alt="図"/></a>');
  expect(saved).not.toContain("javascript:");
  expect(saved.match(/<a /g)).toHaveLength(2);
  expect(saved).not.toContain("data-he-");

  // A plain click selects the picture; nothing opens.
  const picture = editor.locator('img[alt="単独"]');
  await picture.click();
  await expect(picture).toHaveClass(/ProseMirror-selectednode/);
  expect(context.pages()).toHaveLength(1);
  const opened = context.waitForEvent("page");
  await picture.click({ modifiers: ["Meta"] });
  expect((await opened).url()).toBe("https://a.example/");
});

test("list items that start with a picture or another block stay in their list", async ({
  page,
}) => {
  const file = await open(page, "lists");
  const list = () =>
    (readFileSync(file, "utf8").match(/<ol>.*<\/ol>/s)?.[0] ?? "").replace(/\n/g, "");
  const before = list();
  const editor = page.locator(".tiptap");
  await expect(editor.locator("> ol > li")).toHaveCount(7);
  // Saved, opened again and saved again: the second round is where an item
  // that came out right the first time used to fall apart.
  for (const typed of [TYPED, `${TYPED}${TYPED}`]) {
    await editor.locator("> p").first().click();
    await page.keyboard.type(TYPED);
    await page.keyboard.press("Meta+s");
    await expect.poll(() => bodyOf(file)).toContain(typed);
    expect(list()).toBe(before);
    await page.reload();
    await expect(editor.locator("> ol > li")).toHaveCount(7);
  }
});

test("a pasted list that starts with a picture keeps it in its first item", async ({ page }) => {
  const file = await open(page, "lists");
  const editor = page.locator(".tiptap");
  const dot = readFileSync(file, "utf8").match(/<img[^>]*>/)?.[0] ?? "";
  // The caret goes to the end of the line, where the first item of a text list
  // runs on from the text.
  const pasteAfter = async (line: Locator, html: string) => {
    await line.click();
    await page.keyboard.press("End");
    await editor.evaluate((el, data) => {
      const clipboardData = new DataTransfer();
      clipboardData.setData("text/html", data);
      clipboardData.setData("text/plain", "一");
      el.dispatchEvent(
        new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
      );
    }, html);
  };
  const first = editor.locator("> p").first();
  const lists = editor.locator("> ul, > ol");
  const last = editor.locator("> ol > li").last();
  const items = editor.locator("> ol > li");
  await expect(items).toHaveCount(7);

  await pasteAfter(first, `<ul><li>${dot}</li><li>いち</li></ul>`);
  await expect(lists).toHaveCount(2);
  await expect(editor.locator("> p + ul > li")).toHaveCount(2);
  await expect(editor.locator("> p + ul > li").first().locator("img")).toHaveCount(1);
  await page.keyboard.press("Meta+z");
  await expect(lists).toHaveCount(1);
  await page.keyboard.press("Meta+Shift+z");

  // In a list the pasted items join it, and the caret's own item keeps its text.
  await pasteAfter(last, `<ul><li>${dot}</li><li>に</li></ul>`);
  await expect(items).toHaveCount(9);
  await expect(items.nth(6)).toHaveText("文字");
  await expect(items.nth(6).locator("img")).toHaveCount(0);

  // An item with text still runs on from the line, as it did.
  const after = editor.locator("> p", { hasText: "後の段落です。" });
  await pasteAfter(after, "<ul><li>さん</li><li>し</li></ul>");
  await expect(after).toHaveText("後の段落です。さん");

  await page.keyboard.press("Meta+s");
  await expect.poll(() => bodyOf(file)).toContain("さん");
  const saved = bodyOf(file)
    .replaceAll(/<img[^>]*>/g, "●")
    .replace(/\n/g, "");
  expect(saved).toContain("<p>前の段落です。</p><ul><li>●</li><li><p>いち</p></li></ul><ol>");
  expect(saved).toContain(
    "<li><p>文字</p></li><li>●</li><li><p>に</p></li></ol><p>後の段落です。さん</p>",
  );
});

test.describe("sidebar popovers", () => {
  const POPOVERS: Record<string, (page: Page) => Promise<Locator>> = {
    workspaces: async (page) => {
      await page.getByTitle("ワークスペースを切り替え").click();
      return page.locator('aside [role="menu"]');
    },
    actions: async (page) => {
      await page.getByLabel("操作一覧を表示").click();
      return page.locator('aside [role="menu"]');
    },
    settings: async (page) => {
      await page.getByLabel("設定を開く").click();
      return page.locator('aside [role="menu"]');
    },
    search: async (page) => {
      await page.locator("[data-sidebar-search]").fill("html");
      return page.getByRole("listbox");
    },
  };

  test.beforeAll(() => {
    // Search lists its hits only when there are two or more.
    for (const name of ["a", "b"]) {
      copyFileSync(path.join(__dirname, "fixtures/plain.html"), path.join(DOCS, `${name}.html`));
    }
  });

  for (const [name, show] of Object.entries(POPOVERS)) {
    test(`${name}: no border, inside the sidebar, closed by a click in the page`, async ({
      page,
    }) => {
      const { doc } = await openPage(page);
      const popover = await show(page);
      await expect(popover).toBeVisible();
      await expect(popover).toHaveCSS("border-top-width", "0px");
      const box = await popover.boundingBox();
      const sidebar = await page.locator("aside").boundingBox();
      if (!box || !sidebar) throw new Error("no popover or no sidebar");
      expect(box.x).toBeGreaterThanOrEqual(sidebar.x);
      expect(box.x + box.width).toBeLessThanOrEqual(sidebar.x + sidebar.width);
      await doc.locator("#p1").click();
      await expect(popover).toBeHidden();
    });
  }

  test("the action list says where a hand-written page keeps its actions", async ({ page }) => {
    await openPage(page);
    await expect(await POPOVERS.actions(page)).toContainText("本文を右クリック");
  });
});

test.describe("the ⌘F bar beside the Chameleon extension's theme picker", () => {
  for (const width of [1400, 700]) {
    test(`× can be clicked in a ${width}px window`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await openPage(page);
      // Stands in for the extension: same corner, size and stacking.
      await page.evaluate(() => {
        document.documentElement.setAttribute("data-cm-rail-pos", "tr");
        const rail = document.createElement("div");
        rail.id = "rail";
        rail.style.cssText =
          "position:fixed;top:16px;right:16px;width:57px;height:34px;z-index:2147483600";
        document.body.append(rail);
      });
      await page.keyboard.press("ControlOrMeta+f");
      const bar = page.getByRole("region", { name: "検索と置換" });
      await expect(bar).toBeVisible();
      const box = await bar.boundingBox();
      const rail = await page.locator("#rail").boundingBox();
      const main = await page.locator("main").first().boundingBox();
      if (!box || !rail || !main) throw new Error("no bar, no picker or no document pane");
      expect(box.x + box.width).toBeLessThanOrEqual(rail.x);
      expect(box.x).toBeGreaterThanOrEqual(main.x);
      await bar.getByRole("button", { name: "閉じる" }).click();
      await expect(bar).toBeHidden();
    });
  }
});
