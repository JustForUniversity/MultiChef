import { test, expect } from "@playwright/test";
import type { Page } from "@playwright/test";
import fs from "node:fs/promises";
async function state(page: Page) {
  return page.evaluate(async () => {
    const request = indexedDB.open("multichef-v1");
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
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
async function importRecipe(page: Page, long = false) {
  const data = JSON.parse(await fs.readFile("fixtures/02-full.json", "utf8"));
  if (long) {
    const fields = data.operations[0].fields;
    for (let index = 0; index < 9; index++)
      fields.ingredients.push({
        id: crypto.randomUUID(),
        name:
          index === 0
            ? "Очень длинное название продукта для проверки переноса на узком экране"
            : "Продукт " + index,
        detail:
          "Подробное уточнение для продукта, которое раскрывается отдельно",
        quantity:
          index === 1
            ? { kind: "number", value: "9".repeat(40), unit: "мл" }
            : { kind: "text", text: "по вкусу" },
      });
  }
  await page.goto("/");
  await page
    .locator('input[type=file][accept=".json,application/json"]')
    .setInputFiles({
      name: "ingredients.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(data)),
    });
  await page
    .getByRole("button", { name: "Применить пакет", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page
    .getByRole("button", { name: "Открыть Гуляш с овощами", exact: true })
    .click();
}
test("compact ingredient rows keep separate shopping actions, expandable notes and a 40x32px target on narrow screens and offline", async ({
  page,
  context,
  browserName,
}) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await importRecipe(page, true);
  const panel = page.locator(".ingredients-panel"),
    rows = panel.locator(".ingredient-row"),
    first = rows.first();
  await expect(rows).toHaveCount(12);
  await expect(first.getByText("без кости", { exact: true })).toBeHidden();
  const add = first.getByRole("button", {
    name: "В покупки: Говядина",
    exact: true,
  });
  const box = (await add.boundingBox())!;
  expect(box.width).toBeGreaterThanOrEqual(40);
  expect(box.height).toBeGreaterThanOrEqual(32);
  expect((await first.boundingBox())!.height).toBeLessThanOrEqual(34);
  const firstRow = await first.boundingBox(),
    secondRow = await rows.nth(1).boundingBox();
  expect(secondRow!.y - firstRow!.y - firstRow!.height).toBeLessThanOrEqual(32);
  const ungroupedFirst = await rows.nth(5).boundingBox(),
    ungroupedNext = await rows.nth(6).boundingBox();
  expect(
    Math.abs(ungroupedNext!.y - ungroupedFirst!.y - ungroupedFirst!.height),
  ).toBeLessThanOrEqual(1);

  const note = first.locator("summary");
  await note.focus();
  await note.press("Enter");
  await expect(first.getByText("без кости", { exact: true })).toBeVisible();
  await add.click();
  await expect
    .poll(async () => (await state(page)).library.shopping.length)
    .toBe(1);
  await expect(first.getByText("без кости", { exact: true })).toBeVisible();
  await note.click();
  await add.click();
  await expect
    .poll(async () => (await state(page)).library.shopping.length)
    .toBe(2);
  await expect(first.getByText("без кости", { exact: true })).toBeHidden();
  const before = (await state(page)).library.recipes;
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 750 });
    await expect
      .poll(() =>
        page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      )
      .toBe(true);
    await expect(rows.nth(4).locator(".ingredient-quantity")).toContainText(
      "9".repeat(40),
    );
  }
  await rows.nth(3).locator("summary").click();
  await expect(rows.nth(3).locator(".ingredient-note")).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    )
    .toBe(true);
  await page
    .getByRole("button", { name: "Все в покупки", exact: true })
    .click();
  await expect
    .poll(async () => (await state(page)).library.shopping.length)
    .toBe(14);
  expect((await state(page)).library.recipes).toEqual(before);
  await fs.mkdir("reports", { recursive: true });
  await panel.screenshot({
    path: `reports/ingredients-read-${browserName}.png`,
  });
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await context.setOffline(true);
  await page.reload();
  await page
    .getByRole("button", { name: "Открыть Гуляш с овощами", exact: true })
    .click();
  await expect(rows).toHaveCount(12);
  await add.click();
  await expect
    .poll(async () => (await state(page)).library.shopping.length)
    .toBe(15);
});
test("ingredient editor opens one row, preserves exact quantities and snapshots, and keeps pool, group, reorder and delete actions under More", async ({
  page,
  browserName,
}) => {
  await page.setViewportSize({ width: 320, height: 750 });
  await importRecipe(page);
  await page
    .getByRole("button", { name: "В покупки: Говядина", exact: true })
    .click();
  await expect
    .poll(async () => (await state(page)).library.shopping.length)
    .toBe(1);
  const original = await state(page),
    recipe = original.library.recipes[0];
  await page
    .getByRole("button", { name: "Редактировать", exact: true })
    .click();
  await expect(page.locator(".ingredient-edit-body")).toHaveCount(0);
  await expect(page.locator(".ingredient-editor-toggle")).toHaveCount(3);
  expect(
    (await page.locator(".ingredient-edit").first().boundingBox())!.height,
  ).toBeLessThanOrEqual(34);
  await page.getByRole("button", { name: /^Изменить ингредиент 1:/ }).click();
  await expect(
    page.getByRole("textbox", { name: "Уточнение 1", exact: true }),
  ).toHaveCount(0);
  await page
    .getByRole("combobox", { name: "Ингредиент 1", exact: true })
    .fill("Телятина");
  await page
    .getByRole("textbox", { name: "Количество 1", exact: true })
    .fill("1,50 кг");
  await page
    .getByLabel("Дополнительные поля ингредиента 1", { exact: true })
    .click();
  await page
    .getByRole("textbox", { name: "Уточнение 1", exact: true })
    .fill("Нарезать кубиками");
  await page
    .getByRole("combobox", { name: "Группа ингредиента 1", exact: true })
    .selectOption(recipe.ingredientGroups[1].id);
  await page
    .getByRole("button", {
      name: "Добавить в пул продуктов: Ингредиент 1",
      exact: true,
    })
    .click();
  await page
    .getByRole("textbox", {
      name: "Единица по умолчанию · необязательно",
      exact: true,
    })
    .fill("г");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Добавить в пул", exact: true })
    .click();
  await page.getByRole("button", { name: /^Телятина/ }).click();
  await expect(
    page.getByRole("textbox", { name: "Количество 1", exact: true }),
  ).toHaveValue("1,50 кг");
  await page.getByRole("button", { name: /^Изменить ингредиент 2:/ }).click();
  await expect(page.locator(".ingredient-edit-body")).toHaveCount(1);
  await expect(
    page.getByRole("combobox", { name: "Ингредиент 1", exact: true }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: /^Изменить ингредиент 1:/ }).click();
  await expect(
    page.getByRole("textbox", { name: "Количество 1", exact: true }),
  ).toHaveValue("1,50 кг");
  await page
    .getByLabel("Дополнительные поля ингредиента 1", { exact: true })
    .click();
  await page
    .getByRole("button", { name: "Ингредиент ниже", exact: true })
    .click();
  await expect(
    page.getByRole("combobox", { name: "Ингредиент 2", exact: true }),
  ).toHaveValue("Телятина");
  await page
    .getByRole("button", { name: "Добавить", exact: true })
    .first()
    .click();
  await expect(
    page.getByRole("combobox", { name: "Ингредиент 4", exact: true }),
  ).toBeFocused();
  await page
    .getByRole("combobox", { name: "Ингредиент 4", exact: true })
    .fill("Пробный продукт");
  await page
    .getByLabel("Дополнительные поля ингредиента 4", { exact: true })
    .click();
  await page
    .getByRole("button", { name: "Удалить ингредиент 4", exact: true })
    .click();
  await expect(page.locator(".ingredient-editor-toggle")).toHaveCount(3);
  await expect(
    page.getByRole("button", { name: /^Изменить ингредиент 3:/ }),
  ).toBeFocused();
  await page.getByRole("button", { name: /^Изменить ингредиент 2:/ }).click();
  await expect(
    page.getByRole("textbox", { name: "Количество 2", exact: true }),
  ).toHaveValue("1,50 кг");
  await expect
    .poll(() =>
      page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    )
    .toBe(true);
  await page
    .locator(".ingredient-edit.is-open")
    .screenshot({ path: `reports/ingredients-editor-${browserName}.png` });
  await expect(
    page.getByText("Черновик сохранён на этом устройстве.", { exact: true }),
  ).toBeVisible();
  page.once("dialog", (d) => d.accept());
  await page.reload();
  await page
    .getByRole("button", { name: "Открыть Гуляш с овощами", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Редактировать", exact: true })
    .click();
  await page.getByRole("button", { name: /^Изменить ингредиент 2:/ }).click();
  await expect(
    page.getByRole("textbox", { name: "Количество 2", exact: true }),
  ).toHaveValue("1,50 кг");
  await page
    .getByRole("button", { name: "Сохранить рецепт", exact: true })
    .first()
    .click();
  await expect(
    page.getByRole("heading", { name: "Гуляш с овощами", exact: true }),
  ).toBeVisible();
  const saved = await state(page),
    r = saved.library.recipes[0];
  expect(saved.library.shopping).toEqual(original.library.shopping);
  expect(r.ingredients.map((i: any) => i.id)).toEqual([
    recipe.ingredients[1].id,
    recipe.ingredients[0].id,
    recipe.ingredients[2].id,
  ]);
  expect(r.ingredients[1]).toMatchObject({
    name: "Телятина",
    detail: "Нарезать кубиками",
    groupId: recipe.ingredientGroups[1].id,
    quantity: { kind: "number", value: "1.5", unit: "кг" },
  });
  expect(r.actions).toEqual(recipe.actions);
  expect(r.photos).toEqual(recipe.photos);
});
