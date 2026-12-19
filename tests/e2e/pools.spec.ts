import { test, expect } from "@playwright/test";
import type { Page } from "@playwright/test";
import path from "node:path";
import fs from "node:fs/promises";
async function settings(page: Page) {
  await page.getByRole("button", { name: "Обмен", exact: true }).click();
}
async function close(page: Page) {
  await page.getByRole("button", { name: "Закрыть окно", exact: true }).click();
}
async function add(
  page: Page,
  kind: "Теги" | "Продукты",
  name: string,
  unit?: string,
) {
  await settings(page);
  await page.getByRole("button", { name: new RegExp(`^${kind} ·`) }).click();
  const dialog = page.getByRole("dialog");
  await dialog
    .getByRole("button", { name: "Добавить в пул", exact: true })
    .click();
  await dialog
    .getByRole("textbox", { name: "Название в пуле", exact: true })
    .fill(name);
  if (unit)
    await dialog
      .getByRole("textbox", {
        name: "Единица по умолчанию · необязательно",
        exact: true,
      })
      .fill(unit);
  await dialog
    .getByRole("button", { name: "Добавить в пул", exact: true })
    .click();
  await expect(
    dialog.locator(".pool-row").filter({ hasText: name }),
  ).toBeVisible();
  await close(page);
}
async function state(page: Page) {
  return page.evaluate(async () => {
    const open = indexedDB.open("multichef-v1");
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    try {
      return await new Promise<any>((resolve, reject) => {
        const r = db.transaction("state").objectStore("state").get("root");
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      });
    } finally {
      db.close();
    }
  });
}
test("shared pool pickers support keyboard suggestions, multiple tags and default units while retaining free names", async ({
  page,
  browserName,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await add(page, "Продукты", "Мука", "г");
  await add(page, "Теги", "Ужин");
  await add(page, "Теги", "Быстро");
  await page
    .getByRole("button", { name: "Рецепты", exact: true })
    .first()
    .click();
  await page.getByRole("button", { name: "Новый рецепт", exact: true }).click();
  await page
    .getByRole("textbox", { name: "Название рецепта", exact: true })
    .fill("Пирог из пула");
  await page
    .getByRole("button", { name: "Добавить", exact: true })
    .first()
    .click();
  const ingredient = page.getByRole("combobox", {
    name: "Ингредиент 1",
    exact: true,
  });
  await ingredient.fill("му");
  await expect(page.getByRole("option", { name: /Мука/ })).toBeVisible();
  await ingredient.press("ArrowDown");
  await ingredient.press("Enter");
  await expect(ingredient).toHaveValue("Мука");
  await page
    .getByRole("textbox", { name: "Количество 1", exact: true })
    .fill("250");
  await ingredient.focus();
  await expect(
    page.getByRole("textbox", { name: "Количество 1", exact: true }),
  ).toHaveValue("250 г");
  await page
    .getByRole("textbox", { name: "Теги · через запятую", exact: true })
    .fill("Домашнее");
  await page
    .getByRole("button", { name: "Весь пул тегов", exact: true })
    .click();
  await page.getByRole("checkbox", { name: "Ужин", exact: true }).check();
  await page.getByRole("checkbox", { name: "Быстро", exact: true }).check();
  await page.getByRole("button", { name: "Готово", exact: true }).click();
  await page
    .getByRole("button", { name: "Сохранить рецепт", exact: true })
    .first()
    .click();
  await expect(
    page.getByRole("heading", { name: "Пирог из пула", exact: true }),
  ).toBeVisible();
  let s = await state(page);
  expect(s.library.recipes[0].tags.sort()).toEqual([
    "Быстро",
    "Домашнее",
    "Ужин",
  ]);
  expect(s.library.tagPool).toHaveLength(2);
  expect(s.library.recipes[0].ingredients[0].quantity).toEqual({
    kind: "number",
    value: "250",
    unit: "г",
  });
  await page
    .getByRole("button", { name: "Покупки", exact: true })
    .first()
    .click();
  await page
    .getByRole("button", {
      name: "Весь пул продуктов: Название покупки",
      exact: true,
    })
    .click();
  await page
    .getByRole("textbox", { name: "Поиск в пуле продуктов", exact: true })
    .fill("МУ");
  await page.getByRole("button", { name: /^Мука/ }).click();
  await page
    .getByRole("textbox", { name: "Количество покупки", exact: true })
    .fill("2 кг");
  await page.getByRole("button", { name: "Добавить", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Отметить Мука", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("combobox", { name: "Название покупки", exact: true })
    .fill("Свободный продукт");
  await page
    .getByRole("textbox", { name: "Количество покупки", exact: true })
    .fill("по вкусу");
  await page.getByRole("button", { name: "Добавить", exact: true }).click();
  await expect(
    page.getByRole("button", {
      name: "Отметить Свободный продукт",
      exact: true,
    }),
  ).toBeVisible();
  s = await state(page);
  expect(s.library.productPool).toHaveLength(1);
  expect(
    s.library.shopping.find((e: any) => e.name === "Мука").quantity.unit,
  ).toBe("кг");
  await page
    .getByRole("combobox", { name: "Название покупки", exact: true })
    .fill("Свободный продукт");
  await page
    .getByRole("button", {
      name: "Добавить в пул продуктов: Название покупки",
      exact: true,
    })
    .click();
  await page
    .getByRole("textbox", { name: "Название в пуле", exact: true })
    .press("Enter");
  expect((await state(page)).library.shopping).toHaveLength(2);
  await page
    .getByRole("button", { name: "Добавить в пул", exact: true })
    .click();
  await expect(
    page.locator(".pool-row").filter({ hasText: "Свободный продукт" }),
  ).toBeVisible();
  await close(page);
  expect((await state(page)).library.productPool).toHaveLength(2);
  await page.setViewportSize({ width: 320, height: 700 });
  await expect
    .poll(() =>
      page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    )
    .toBe(true);
  await fs.mkdir("reports", { recursive: true });
  await page.screenshot({
    path: `reports/pools-shopping-${browserName}.png`,
    fullPage: true,
  });
});
test("pool edits and removal preserve recipe and purchase snapshots, show useful errors and remain offline", async ({
  page,
  context,
}) => {
  await page.goto("/");
  await add(page, "Продукты", "Молоко", "мл");
  await add(page, "Продукты", "Соль", "г");
  await page
    .getByRole("button", { name: "Покупки", exact: true })
    .first()
    .click();
  await page
    .getByRole("combobox", { name: "Название покупки", exact: true })
    .fill("Молоко");
  await page
    .getByRole("textbox", { name: "Количество покупки", exact: true })
    .fill("200");
  await page.getByRole("button", { name: "Добавить", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Отметить Молоко", exact: true }),
  ).toBeVisible();
  const before = (await state(page)).library.shopping;
  await settings(page);
  await page.getByRole("button", { name: /^Продукты ·/ }).click();
  await page
    .getByRole("button", { name: "Изменить Молоко", exact: true })
    .click();
  await page
    .getByRole("textbox", { name: "Название в пуле", exact: true })
    .fill(" соль ");
  await page
    .getByRole("button", { name: "Сохранить элемент", exact: true })
    .click();
  await expect(page.getByRole("alert")).toContainText("уже есть");
  await page
    .getByRole("textbox", { name: "Название в пуле", exact: true })
    .fill("Молоко цельное");
  await page
    .getByRole("textbox", {
      name: "Единица по умолчанию · необязательно",
      exact: true,
    })
    .fill("л");
  await page
    .getByRole("button", { name: "Сохранить элемент", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Изменить Молоко цельное", exact: true }),
  ).toBeVisible();
  expect((await state(page)).library.shopping).toEqual(before);
  page.once("dialog", (d) => d.accept());
  await page
    .getByRole("button", { name: "Удалить из пула Соль", exact: true })
    .click();
  await expect(page.locator(".pool-row")).toHaveCount(1);
  await close(page);
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await context.setOffline(true);
  await page.reload();
  await settings(page);
  await expect(
    page.getByRole("button", { name: /^Продукты · 1$/ }),
  ).toBeVisible();
  await page.getByRole("button", { name: /^Продукты ·/ }).click();
  await expect(page.locator(".pool-row")).toContainText("Молоко цельное");
  await close(page);
  expect((await state(page)).library.shopping).toEqual(before);
});
test("import leaves pools empty and explicit library preview can be cancelled or confirmed without duplicates", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await page.goto("/");
  await page
    .locator('input[type=file][accept=".json,application/json"]')
    .setInputFiles(path.resolve("fixtures/03-batch.json"));
  await page
    .getByRole("button", { name: "Применить пакет", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const before = await state(page);
  expect(before.library.productPool).toBeUndefined();
  expect(before.library.tagPool).toBeUndefined();
  await settings(page);
  await page
    .getByRole("button", { name: "Заполнить из библиотеки", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toContainText("Продукты");
  await page.getByRole("button", { name: "Отмена", exact: true }).click();
  expect((await state(page)).library.productPool).toBeUndefined();
  await page
    .getByRole("button", { name: "Заполнить из библиотеки", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Добавить в пулы", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const after = await state(page);
  expect(after.library.productPool.length).toBeGreaterThan(0);
  expect(after.library.tagPool.length).toBeGreaterThan(0);
  expect(after.library.recipes).toEqual(before.library.recipes);
  await page
    .getByRole("button", { name: "Заполнить из библиотеки", exact: true })
    .click();
  await expect(
    page.getByRole("button", {
      name: "Добавить в пулы",
      exact: true,
    }),
  ).toBeDisabled();
  await expect
    .poll(() =>
      page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    )
    .toBe(true);
  await close(page);
  await page
    .getByRole("button", { name: "Покупки", exact: true })
    .first()
    .click();
  await add(page, "Продукты", "Клавиатура один");
  await add(page, "Продукты", "Клавиатура два");
  await page
    .getByRole("button", { name: "Покупки", exact: true })
    .first()
    .click();
  const input = page.getByRole("combobox", {
    name: "Название покупки",
    exact: true,
  });
  await input.fill("Клавиатура");
  expect(await page.getByRole("option").count()).toBeGreaterThan(1);
  await input.press("ArrowUp");
  await expect(page.getByRole("option").last()).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await input.press("ArrowDown");
  await expect(page.getByRole("option").first()).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await input.press("Escape");
  await expect(input).toHaveAttribute("aria-expanded", "false");
});
