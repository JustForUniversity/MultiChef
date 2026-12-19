import { test, expect } from "@playwright/test";
import type { Page } from "@playwright/test";
import fs from "node:fs/promises";
import path from "node:path";
async function importRecipes(page: Page, file = "03-batch.json") {
  await page.goto("/");
  await page
    .locator('input[type=file][accept=".json,application/json"]')
    .setInputFiles(path.resolve("fixtures", file));
  await expect(
    page.getByRole("dialog", { name: "Предпросмотр импорта" }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Применить пакет", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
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
test("mobile recipe list keeps selection and filters, remembers the layout and opens offline", async ({
  page,
  context,
  browserName,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await importRecipes(page);
  await page
    .getByRole("checkbox", { name: "Выбрать Гуляш с овощами", exact: true })
    .check();
  await page.getByRole("textbox", { name: "Поиск рецептов" }).fill("Гуляш");
  await page.getByRole("button", { name: "Список", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Список", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".recipe-list .recipe-card")).toHaveCount(1);
  await expect(
    page.getByRole("textbox", { name: "Поиск рецептов" }),
  ).toHaveValue("Гуляш");
  await expect(
    page.getByRole("checkbox", {
      name: "Выбрать Гуляш с овощами",
      exact: true,
    }),
  ).toBeChecked();
  await expect(
    page.getByRole("button", { name: "Экспорт (1)", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Плитки", exact: true }).click();
  await expect(page.locator(".recipe-list")).toHaveCount(0);
  await expect(
    page.getByRole("checkbox", {
      name: "Выбрать Гуляш с овощами",
      exact: true,
    }),
  ).toBeChecked();
  await page.getByRole("button", { name: "Список", exact: true }).click();
  await page
    .getByRole("button", { name: "Очистить поиск", exact: true })
    .click();
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await expect(page.locator(".recipe-list .recipe-card")).toHaveCount(2);
  await context.setOffline(true);
  await page.reload();
  await expect(page.locator(".recipe-list .recipe-card")).toHaveCount(2);
  await page
    .getByRole("button", { name: "Открыть Гуляш с овощами", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Гуляш с овощами", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Все рецепты", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Список", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await fs.mkdir("reports", { recursive: true });
  await page.screenshot({
    path: `reports/usability-list-${browserName}.png`,
    fullPage: true,
  });
  await page.setViewportSize({ width: 320, height: 740 });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});
test("recipe sections and ingredient/action groups collapse independently, persist and leave cooking intact", async ({
  page,
  browserName,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await importRecipes(page, "02-full.json");
  const open = () =>
    page
      .getByRole("button", { name: "Открыть Гуляш с овощами", exact: true })
      .click();
  await open();
  const ingredients = page.locator(".ingredients-panel");
  const instructions = page.locator(".instructions");
  const ingredientToggle = ingredients.getByRole("button", {
    name: "Ингредиенты",
    exact: true,
  });
  const instructionToggle = instructions
    .locator(":scope > .section-heading")
    .getByRole("button", { name: "Приготовление", exact: true });
  await ingredients
    .getByRole("button", { name: "Основа", exact: true })
    .first()
    .click();
  await expect(
    page.getByRole("button", { name: "В покупки: Говядина", exact: true }),
  ).toBeHidden();
  await expect(
    page.getByRole("button", { name: "В покупки: Лук", exact: true }),
  ).toBeVisible();
  await ingredientToggle.click();
  await expect(ingredientToggle).toHaveAttribute("aria-expanded", "false");
  await expect(
    page.getByRole("button", { name: "В покупки: Лук", exact: true }),
  ).toBeHidden();
  await instructions
    .getByRole("button", { name: "Подача", exact: true })
    .click();
  await expect(page.locator(".read-step").nth(3)).toBeHidden();
  await expect(page.locator(".read-step").first()).toBeVisible();
  await expect(page.locator(".read-step .step-number").nth(2)).toHaveText("3");
  await instructionToggle.click();
  await expect(page.locator(".read-step").first()).toBeHidden();
  await instructionToggle.click();
  await expect(page.locator(".read-step").nth(3)).toBeHidden();
  await page.getByRole("button", { name: "Описание", exact: true }).click();
  await page.getByRole("button", { name: "Источники", exact: true }).click();
  await page.getByText("Фотографии · 1", { exact: true }).click();
  await page.getByText("Предыдущий опыт", { exact: false }).first().click();
  await expect(page.getByRole("textbox", { name: "Новый опыт" })).toBeVisible();
  await page.reload();
  await open();
  await expect(ingredientToggle).toHaveAttribute("aria-expanded", "false");
  await expect(
    page.getByRole("button", { name: "Описание", exact: true }),
  ).toHaveAttribute("aria-expanded", "false");
  await expect(
    page.getByRole("button", { name: "Источники", exact: true }),
  ).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByRole("textbox", { name: "Новый опыт" })).toBeVisible();
  await expect(page.locator(".photo-gallery img")).toBeVisible();
  await ingredientToggle.click();
  await expect(
    ingredients.getByRole("button", { name: "Основа", exact: true }).first(),
  ).toHaveAttribute("aria-expanded", "false");
  await expect(
    page.getByRole("button", { name: "В покупки: Лук", exact: true }),
  ).toBeVisible();
  await ingredients
    .getByRole("button", { name: "Основа", exact: true })
    .first()
    .click();
  await expect(
    page.getByRole("button", { name: "В покупки: Говядина", exact: true }),
  ).toBeVisible();
  await page.screenshot({
    path: `reports/usability-sections-${browserName}.png`,
    fullPage: true,
  });
  await page
    .getByRole("button", { name: "Начать готовить", exact: true })
    .click();
  await expect(page.locator(".cook-step")).toHaveCount(4);
  await page
    .getByRole("button", { name: "Ингредиенты и фото", exact: true })
    .click();
  await expect(
    page.getByRole("dialog").getByText("Говядина", { exact: false }),
  ).toBeVisible();
});
test("bulk shopping completes every contribution, survives reload, cancels clearing and clears both pending and done entries", async ({
  page,
  browserName,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await importRecipes(page);
  await page
    .getByRole("button", { name: "Открыть Гуляш с овощами", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Все в покупки", exact: true })
    .click();
  await page
    .getByRole("button", { name: "В покупки: Говядина", exact: true })
    .click();
  await page.getByRole("button", { name: "Покупки", exact: true }).click();
  await page.getByRole("combobox", { name: "Название покупки" }).fill("Молоко");
  await page.getByRole("button", { name: "Добавить", exact: true }).click();
  await expect
    .poll(async () => (await state(page)).library.shopping.length)
    .toBe(5);
  const original = (await state(page)).library.shopping;
  await expect(page.getByText("1000 г", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Всё куплено", exact: true }).click();
  await expect
    .poll(
      async () =>
        (await state(page)).library.shopping.filter((e: any) => e.done).length,
    )
    .toBe(5);
  expect((await state(page)).library.shopping).toEqual(
    original.map((e: any) => ({ ...e, done: true })),
  );
  await expect(
    page.getByRole("button", { name: "Всё куплено", exact: true }),
  ).toBeDisabled();
  await page.reload();
  await page.getByRole("button", { name: "Покупки", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Вернуть Говядина", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Вернуть Говядина", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Отметить Говядина", exact: true }),
  ).toBeVisible();
  const mixed = (await state(page)).library.shopping;
  page.once("dialog", (dialog) => dialog.dismiss());
  await page
    .getByRole("button", { name: "Очистить список", exact: true })
    .click();
  expect((await state(page)).library.shopping).toEqual(mixed);
  await page.screenshot({
    path: `reports/usability-shopping-${browserName}.png`,
    fullPage: true,
  });
  page.once("dialog", (dialog) => dialog.accept());
  await page
    .getByRole("button", { name: "Очистить список", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Список пока пуст", exact: true }),
  ).toBeVisible();
  const cleared = await state(page);
  expect(cleared.library.shopping).toEqual([]);
  expect(cleared.library.recipes).toHaveLength(2);
  expect(
    original.every((entry: any) =>
      Object.values(cleared.replica.revisions).some(
        (r: any) => r.object === `shopping:${entry.id}` && r.value === null,
      ),
    ),
  ).toBe(true);
  await expect(
    page.getByRole("button", { name: "Очистить список", exact: true }),
  ).toBeDisabled();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});

test("exchange is an icon in the top right, absent from bottom navigation, and respects the editor navigation guard", async ({
  page,
  browserName,
}) => {
  await page.setViewportSize({ width: 320, height: 740 });
  await importRecipes(page);
  const gear = page
    .locator(".topbar")
    .getByRole("button", { name: "Обмен", exact: true });
  await expect(page.locator(".bottom-nav button")).toHaveCount(3);
  await expect(
    page
      .locator(".bottom-nav")
      .getByRole("button", { name: "Обмен", exact: true }),
  ).toHaveCount(0);
  expect((await gear.textContent())?.trim()).toBe("");
  const box = await gear.boundingBox();
  expect(box!.x + box!.width).toBeLessThanOrEqual(320);
  expect(box!.x).toBeGreaterThan(250);
  await gear.click();
  await expect(
    page.getByRole("heading", { name: "Хранение и обмен", exact: true }),
  ).toBeVisible();
  await expect(gear).toHaveAttribute("aria-current", "page");
  await page.getByRole("button", { name: "Покупки", exact: true }).click();
  await expect(gear).toBeVisible();
  await page.getByRole("button", { name: "Готовка", exact: true }).click();
  await expect(gear).toBeVisible();
  await page.getByRole("button", { name: "Рецепты", exact: true }).click();
  // A connected provider's long status must not push the gear off a narrow screen.
  await page.evaluate(async () => {
    const open = indexedDB.open("multichef-v1");
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction("state", "readwrite"),
        store = tx.objectStore("state"),
        get = store.get("root");
      get.onsuccess = () => {
        const root = get.result;
        root.cloud = {
          provider: "drive",
          accountId: "synthetic-account",
          folderId: "synthetic-folder",
          libraryId: root.library.id,
          ready: true,
          seen: {},
          status: "Ожидает синхронизации",
        };
        store.put(root);
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  });
  await page.reload();
  await expect(page.locator(".top-status")).toContainText(
    "ожидает Google Drive",
  );
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.screenshot({
    path: `reports/usability-topbar-${browserName}.png`,
  });
  await page.getByRole("button", { name: "Новый рецепт", exact: true }).click();
  await page
    .getByRole("textbox", { name: "Название рецепта", exact: true })
    .fill("Несохранённый рецепт");
  page.once("dialog", (dialog) => dialog.dismiss());
  await gear.click();
  await expect(
    page.getByRole("textbox", { name: "Название рецепта", exact: true }),
  ).toHaveValue("Несохранённый рецепт");
});

test("exchange trash clears with confirmation, stays empty offline, and allows later deletions to be restored", async ({
  page,
  context,
  browserName,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await importRecipes(page);
  await page
    .getByRole("button", { name: "Открыть Гуляш с овощами", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Все в покупки", exact: true })
    .click();
  page.once("dialog", (dialog) => dialog.accept());
  await page
    .getByRole("button", { name: "Удалить рецепт", exact: true })
    .click();
  await page.getByRole("button", { name: "Покупки", exact: true }).click();
  page.once("dialog", (dialog) => dialog.accept());
  await page
    .getByRole("button", { name: "Очистить список", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Список пока пуст", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Обмен", exact: true }).click();
  const bin = page.getByTestId("trash"),
    clear = bin.getByRole("button", { name: "Очистить корзину", exact: true });
  await expect(bin.locator(".copy-row")).toHaveCount(4);
  page.once("dialog", (dialog) => dialog.dismiss());
  await clear.click();
  await expect(bin.locator(".copy-row")).toHaveCount(4);
  await page.screenshot({
    path: `reports/usability-trash-${browserName}.png`,
    fullPage: true,
  });
  page.once("dialog", (dialog) => dialog.accept());
  await clear.click();
  await expect(bin.getByText("Корзина пуста.", { exact: true })).toBeVisible();
  await expect(clear).toBeDisabled();
  await expect(
    bin.getByRole("button", { name: "Восстановить объект", exact: true }),
  ).toHaveCount(0);
  await page.evaluate(() => navigator.serviceWorker.ready);
  await context.setOffline(true);
  await page.reload();
  await page.getByRole("button", { name: "Обмен", exact: true }).click();
  await expect(bin.getByText("Корзина пуста.", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Покупки", exact: true }).click();
  await page
    .getByRole("combobox", { name: "Название покупки" })
    .fill("Новый продукт");
  await page.getByRole("button", { name: "Добавить", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Отметить Новый продукт", exact: true }),
  ).toBeVisible();
  page.once("dialog", (dialog) => dialog.accept());
  await page
    .getByRole("button", { name: "Очистить список", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Список пока пуст", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Обмен", exact: true }).click();
  await expect(bin.locator(".copy-row")).toHaveCount(1);
  await expect(bin).toContainText("Новый продукт");
  await bin
    .getByRole("button", { name: "Восстановить объект", exact: true })
    .click();
  await expect(bin.getByText("Корзина пуста.", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Покупки", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Отметить Новый продукт", exact: true }),
  ).toBeVisible();
  expect((await state(page)).library.recipes).toHaveLength(1);
});

test("compact library tools and a square floating create button work while scrolling a long mobile collection", async ({
  page,
  browserName,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await importRecipes(page);
  const top = await page.locator(".topbar").boundingBox();
  expect(top!.height).toBe(58);
  const transfer = page.getByRole("group", {
    name: "Импорт и экспорт",
    exact: true,
  });
  for (const name of ["Импорт", "Экспорт"]) {
    const button = transfer.getByRole("button", { name, exact: true });
    const box = await button.boundingBox();
    expect(box!.width).toBeLessThanOrEqual(44);
    expect(box!.height).toBeLessThanOrEqual(44);
    expect((await button.textContent())?.trim()).toBe("");
  }
  await page
    .getByRole("checkbox", { name: "Выбрать Гуляш с овощами", exact: true })
    .check();
  await transfer
    .getByRole("button", { name: "Экспорт (1)", exact: true })
    .click();
  await expect(
    page.getByRole("dialog", { name: "Экспорт рецептов", exact: true }),
  ).toContainText("Выбрано рецептов: 1");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Отмена", exact: true })
    .click();
  const chooserPromise = page.waitForEvent("filechooser");
  await transfer.getByRole("button", { name: "Импорт", exact: true }).click();
  const chooser = await chooserPromise;
  await chooser.setFiles({
    name: "many-recipes.json",
    mimeType: "application/json",
    buffer: Buffer.from(
      JSON.stringify({
        kind: "recipe-exchange",
        schemaVersion: 1,
        packageId: crypto.randomUUID(),
        operations: Array.from({ length: 32 }, (_, i) => ({
          op: "create",
          recipeId: crypto.randomUUID(),
          fields: {
            title: `Рецепт для прокрутки ${i + 1}`,
            tags: [`Длинный тег ${i + 1}`],
          },
        })),
      }),
    ),
  });
  await expect(
    page.getByRole("dialog", { name: "Предпросмотр импорта", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Применить пакет", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.getByRole("button", { name: "Список", exact: true }).click();
  await expect(page.locator(".recipe-list .recipe-card")).toHaveCount(34);
  expect(
    (await page.locator(".recipe-card").first().boundingBox())!.y,
  ).toBeLessThan(300);
  await page.screenshot({
    path: `reports/usability-compact-library-${browserName}.png`,
  });
  expect(
    await page
      .locator(".filters")
      .evaluate((el) => el.scrollWidth > el.clientWidth),
  ).toBe(true);
  const fab = page.getByRole("button", { name: "Новый рецепт", exact: true });
  expect((await fab.textContent())?.trim()).toBe("");
  const before = await fab.boundingBox();
  await page.evaluate(() =>
    window.scrollTo(0, document.documentElement.scrollHeight),
  );
  expect(await page.evaluate(() => scrollY)).toBeGreaterThan(1000);
  const after = await fab.boundingBox();
  expect(Math.abs(after!.y - before!.y)).toBeLessThan(2);
  expect(after!.width).toBe(after!.height);
  expect(after!.x).toBeLessThan(25);
  const navigation = await page.locator(".bottom-nav").boundingBox();
  expect(after!.y + after!.height).toBeLessThan(navigation!.y - 8);
  const last = await page.locator(".recipe-card").last().boundingBox();
  expect(last!.y + last!.height).toBeLessThan(after!.y);
  await page.setViewportSize({ width: 320, height: 740 });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  // A shopping notification must not cover the floating create button.
  await page
    .getByRole("button", { name: "Открыть Гуляш с овощами", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Все в покупки", exact: true })
    .click();
  await expect(page.locator(".toast")).toBeVisible();
  await page.getByRole("button", { name: "Все рецепты", exact: true }).click();
  const toast = await page.locator(".toast").boundingBox(),
    button = await fab.boundingBox();
  expect(toast!.y + toast!.height).toBeLessThanOrEqual(button!.y);
  await page.evaluate(() =>
    window.scrollTo(0, document.documentElement.scrollHeight),
  );
  await fab.click();
  await expect(
    page.getByRole("textbox", { name: "Название рецепта", exact: true }),
  ).toBeVisible();
  await expect(page.locator(".new-recipe-floating")).toHaveCount(0);
  expect((await page.locator(".topbar").boundingBox())!.height).toBe(58);
});
