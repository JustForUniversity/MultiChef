import { test, expect, chromium, firefox, webkit } from "@playwright/test";
import type { Page } from "@playwright/test";
import fs from "node:fs/promises";
import path from "node:path";
import { execFileSync } from "node:child_process";
async function importFile(page: Page, file = "03-batch.json") {
  await page
    .locator('input[type=file][accept=".json,application/json"]')
    .setInputFiles(path.resolve("fixtures", file));
  await expect(
    page.getByRole("dialog", { name: "Предпросмотр импорта" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Применить пакет" }).click();
  await expect(page.getByRole("dialog")).not.toBeVisible();
}
async function snapshot(page: Page) {
  return page.evaluate(async () => {
    const request = indexedDB.open("multichef-v1");
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      return await new Promise<any>((resolve, reject) => {
        const get = database
          .transaction("state")
          .objectStore("state")
          .get("root");
        get.onsuccess = () => resolve(get.result);
        get.onerror = () => reject(get.error);
      });
    } finally {
      database.close();
    }
  });
}
test.beforeAll(async ({ browser, browserName }) => {
  await fs.mkdir("reports", { recursive: true });
  await fs.writeFile(
    "reports/environment-" + browserName + ".json",
    JSON.stringify(
      {
        engine: browserName,
        version: browser.version(),
        node: process.version,
        platform: process.platform,
        arch: process.arch,
        syntheticData: true,
      },
      null,
      2,
    ) + "\n",
  );
});
test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: "Мои рецепты" }),
  ).toBeVisible();
});
test("minimal recipe, reload, enrich, shopping and independent cooking snapshot", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.getByRole("button", { name: "Новый рецепт", exact: true }).click();
  await page
    .getByRole("textbox", { name: "Название рецепта", exact: true })
    .fill("Овсянка утром");
  await page.getByRole("button", { name: "Шаг", exact: true }).click();
  await page
    .getByRole("textbox", { name: "Шаг 1", exact: true })
    .fill("Сварить овсянку");
  await page
    .getByRole("button", { name: "Сохранить рецепт", exact: true })
    .first()
    .click();
  await expect(
    page.getByRole("heading", { name: "Овсянка утром", exact: true }),
  ).toBeVisible();
  await page.reload();
  await page.getByRole("button", { name: "Открыть Овсянка утром" }).click();
  await page.getByRole("button", { name: "Начать готовить" }).click();
  await page
    .getByRole("button", { name: "Отметить шаг 1", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Сбросить шаг 1", exact: true }),
  ).toBeVisible();
  expect(Object.values((await snapshot(page)).cooking.states)).toEqual([
    { status: "done" },
  ]);
  await page.getByRole("button", { name: "Открыть актуальный рецепт" }).click();
  await page
    .getByRole("button", { name: "Редактировать", exact: true })
    .click();
  await page
    .getByRole("textbox", { name: "Шаг 1", exact: true })
    .fill("Новая инструкция");
  await page
    .getByRole("button", { name: "Сохранить рецепт", exact: true })
    .first()
    .click();
  // A second launch must preserve the already active snapshot.
  if ((await snapshot(page)).cooking) {
    const id = (await snapshot(page)).cooking.id;
    await page.getByRole("button", { name: "Начать готовить" }).click();
    await expect(page.getByRole("alert")).toContainText(
      "Уже есть сохранённая готовка",
    );
    expect((await snapshot(page)).cooking.id).toBe(id);
  }
  await page.getByRole("button", { name: /Продолжить приготовление/ }).click();
  await expect(
    page.getByText("Сварить овсянку", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Сбросить шаг 1", exact: true }),
  ).toBeVisible();
  expect(errors).toEqual([]);
});
test("full image fixture, conservative shopping, timers, safe import repeat and backup restore", async ({
  page,
}) => {
  await importFile(page);
  await page.getByRole("button", { name: "Открыть Гуляш с овощами" }).click();
  await page
    .locator("details")
    .filter({ hasText: "Фотографии ·" })
    .locator("summary")
    .click();
  await expect(page.getByRole("img", { name: "Фото блюда" })).toBeVisible();
  await page.getByRole("button", { name: "Все в покупки" }).click();
  await page.getByRole("button", { name: "В покупки: Говядина" }).click();
  await page
    .locator(".sidebar")
    .getByRole("button", { name: /Покупки/ })
    .click();
  await expect(page.getByText("1000 г", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Отметить Говядина" }).click();
  await expect(
    page.getByRole("button", { name: "Вернуть Говядина" }),
  ).toBeVisible();
  expect(
    (await snapshot(page)).library.shopping
      .filter((x: any) => x.name === "Говядина")
      .every((x: any) => x.done),
  ).toBe(true);
  await page
    .locator(".sidebar")
    .getByRole("button", { name: "Рецепты", exact: true })
    .click();
  await page.getByRole("button", { name: "Открыть Гуляш с овощами" }).click();
  await page.getByRole("button", { name: "В покупки: Говядина" }).click();
  await expect
    .poll(async () => (await snapshot(page)).library.shopping.length)
    .toBe(5);
  const purchases = (await snapshot(page)).library.shopping;
  expect(
    purchases.filter((e: any) => e.name === "Говядина" && e.done),
  ).toHaveLength(2);
  expect(
    purchases.filter((e: any) => e.name === "Говядина" && !e.done),
  ).toHaveLength(1);
  await page
    .getByRole("button", { name: "Редактировать", exact: true })
    .click();
  await page.getByRole("button", { name: /^Изменить ингредиент 1:/ }).click();
  await page
    .getByRole("combobox", { name: "Ингредиент 1", exact: true })
    .fill("Телятина");
  await page
    .getByRole("textbox", { name: "Количество 1", exact: true })
    .fill("1 кг");
  await page
    .getByRole("button", { name: "Сохранить рецепт", exact: true })
    .first()
    .click();
  await expect(
    page.getByRole("heading", { name: "Гуляш с овощами", exact: true }),
  ).toBeVisible();
  expect((await snapshot(page)).library.shopping).toEqual(purchases);
  await expect(
    page
      .locator(".toast")
      .getByRole("button", { name: "Отменить", exact: true }),
  ).toHaveCount(0);
  expect(
    (await snapshot(page)).library.recipes.find(
      (r: any) => r.title === "Гуляш с овощами",
    ).ingredients[0].quantity,
  ).toEqual({ kind: "number", value: "1", unit: "кг" });
  await page.getByRole("button", { name: "Начать готовить" }).click();
  await page
    .getByRole("button", { name: "Отметить шаг 1", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Отметить шаг 4", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Отметить шаг 3", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Сбросить шаг 3", exact: true }),
  ).toBeVisible();
  await page.waitForTimeout(5500);
  await page.reload();
  await page.getByRole("button", { name: /Продолжить приготовление/ }).click();
  await expect(
    page.getByRole("button", { name: "Сбросить шаг 1", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Сбросить таймер шаг 4", exact: true }),
  ).toBeVisible();
  await page
    .locator(".sidebar")
    .getByRole("button", { name: "Хранение и обмен" })
    .click();
  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "Скачать ZIP", exact: true }).click();
  const backup = await downloadPromise;
  const file = test.info().outputPath("backup.zip");
  await backup.saveAs(file);
  await page
    .locator('input[type=file][accept=".zip,application/zip"]')
    .setInputFiles(file);
  await expect(
    page.getByRole("dialog", { name: "Восстановление библиотеки" }),
  ).toBeVisible();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Восстановить", exact: true })
    .click();
  await expect(page.getByRole("alert")).toContainText("готовку");
  await page.getByRole("button", { name: "Закрыть окно" }).click();
  await page
    .locator(".sidebar")
    .getByRole("button", { name: "Готовка", exact: true })
    .click();
  page.once("dialog", (d) => d.accept());
  await page
    .getByRole("button", { name: "Отменить приготовление", exact: true })
    .click();
  await importFile(page);
  await page
    .locator('input[type=file][accept=".zip,application/zip"]')
    .setInputFiles(file);
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Восстановить", exact: true })
    .click();
  await expect(page.getByRole("dialog")).not.toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Мои рецепты" }),
  ).toBeVisible();
  expect((await snapshot(page)).library.recipes).toHaveLength(2);
});
test("invalid packages and stale preview never change committed data", async ({
  page,
}) => {
  await importFile(page);
  const before = (await snapshot(page)).library;
  await page
    .locator('input[type=file][accept=".json,application/json"]')
    .setInputFiles(path.resolve("fixtures/invalid-cycle.json"));
  await expect(page.getByRole("alert")).toContainText("Цикл");
  expect((await snapshot(page)).library).toEqual(before);
  const p = JSON.parse(
    await fs.readFile("fixtures/01-title-only.json", "utf8"),
  );
  p.packageId = "11111111-1111-4111-8111-111111111111";
  p.operations[0].recipeId = "22222222-2222-4222-8222-222222222222";
  await page
    .locator('input[type=file][accept=".json,application/json"]')
    .setInputFiles({
      name: "new.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(p)),
    });
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.evaluate(async () => {
    const req = indexedDB.open("multichef-v1");
    const database = await new Promise<IDBDatabase>((resolve) => {
      req.onsuccess = () => resolve(req.result);
    });
    await new Promise<void>((resolve) => {
      const t = database.transaction("state", "readwrite");
      const s = t.objectStore("state");
      const g = s.get("root");
      g.onsuccess = () => {
        const root = g.result;
        root.version++;
        root.library.shopping.push({
          id: crypto.randomUUID(),
          name: "Независимая покупка",
          done: false,
        });
        s.put(root);
      };
      t.oncomplete = () => resolve();
    });
    database.close();
  });
  await page.getByRole("button", { name: "Применить пакет" }).click();
  await expect(page.getByRole("alert")).toContainText("изменились");
  expect((await snapshot(page)).library.recipes).toHaveLength(2);
});
test("production shell opens offline, recovers draft, and fits mobile viewport", async ({
  page,
  context,
}) => {
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await page.getByRole("button", { name: "Новый рецепт", exact: true }).click();
  await page
    .getByRole("textbox", { name: "Название рецепта", exact: true })
    .fill("Черновик без сети");
  await page.waitForTimeout(300);
  page.once("dialog", (d) => d.accept());
  await page.reload();
  await context.setOffline(true);
  // Stored cloud credentials must never gate offline startup or trigger a redirect.
  await page.evaluate(async () => {
    const open = indexedDB.open("multichef-credentials-v1", 1);
    open.onupgradeneeded = () =>
      open.result.createObjectStore("credentials", { keyPath: "id" });
    const credentials = await new Promise<IDBDatabase>((resolve, reject) => {
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    await new Promise<void>((resolve, reject) => {
      const tx = credentials.transaction("credentials", "readwrite");
      tx.objectStore("credentials").put({
        id: "dropbox",
        session: "offline-test",
        appKey: "syntheticKey",
        refreshToken: "synthetic-offline-refresh",
      });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    credentials.close();
    const main = indexedDB.open("multichef-v1");
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      main.onsuccess = () => resolve(main.result);
      main.onerror = () => reject(main.error);
    });
    await new Promise<void>((resolve, reject) => {
      const tx = database.transaction("state", "readwrite"),
        store = tx.objectStore("state"),
        get = store.get("root");
      get.onsuccess = () => {
        const root = get.result;
        root.cloud = {
          provider: "dropbox",
          accountId: "offline-test",
          folderId: "dbx-" + crypto.randomUUID(),
          libraryId: root.library.id,
          ready: true,
          seen: {},
          status: "Сверка завершена",
        };
        store.put(root);
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    database.close();
  });
  await page.reload();
  await page.getByRole("button", { name: "Новый рецепт", exact: true }).click();
  await expect(
    page.getByRole("textbox", { name: "Название рецепта", exact: true }),
  ).toHaveValue("Черновик без сети");
  await page
    .getByRole("button", { name: "Сохранить рецепт", exact: true })
    .first()
    .click();
  await expect(
    page.getByRole("heading", { name: "Черновик без сети" }),
  ).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator(".bottom-nav")).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.screenshot({ path: "reports/mobile.png", fullPage: true });
});
test("quota failure keeps prior state and visible draft", async ({ page }) => {
  await page
    .locator(".sidebar")
    .getByRole("button", { name: "Хранение и обмен" })
    .click();
  await page.evaluate(() => {
    Object.defineProperty(navigator.storage, "persist", {
      value: async () => false,
    });
  });
  await page
    .getByRole("button", { name: "Запросить устойчивое хранение" })
    .click();
  await expect(
    page.getByText(/Браузер не предоставил устойчивый режим/),
  ).toBeVisible();
  await page
    .locator(".sidebar")
    .getByRole("button", { name: "Рецепты", exact: true })
    .click();
  await page.getByRole("button", { name: "Новый рецепт", exact: true }).click();
  await page
    .getByRole("textbox", { name: "Название рецепта", exact: true })
    .fill("Не потерять текст");
  const before = (await snapshot(page)).library;
  await page.evaluate(() => {
    const old = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (
      ...args: Parameters<IDBObjectStore["put"]>
    ) {
      if (this.name === "state") {
        IDBObjectStore.prototype.put = old;
        throw new DOMException("Недостаточно места", "QuotaExceededError");
      }
      return old.apply(this, args);
    };
  });
  await page
    .getByRole("button", { name: "Сохранить рецепт", exact: true })
    .first()
    .click();
  await expect(page.getByRole("alert")).toBeVisible();
  expect((await snapshot(page)).library).toEqual(before);
  await expect(
    page.getByRole("textbox", { name: "Название рецепта", exact: true }),
  ).toHaveValue("Не потерять текст");
});
test("two isolated clients exchange through local HTTP transport and resolve a conflict", async ({
  page,
  browser,
}) => {
  await importFile(page, "01-title-only.json");
  const contextB = await browser.newContext();
  const b = await contextB.newPage();
  await b.goto("/");
  await expect(b.getByRole("heading", { name: "Мои рецепты" })).toBeVisible();
  const namespace = "e2e-" + crypto.randomUUID();
  const storage = async (p: Page) => {
    await p
      .locator(".sidebar")
      .getByRole("button", { name: "Хранение и обмен" })
      .click();
    const summary = p.getByText(
      "Локальный тестовый транспорт · синтетические данные",
      { exact: true },
    );
    if (
      !(await p
        .getByRole("textbox", { name: "Имя тестовой библиотеки" })
        .isVisible())
    )
      await summary.click();
  };
  const connect = async (p: Page) => {
    await storage(p);
    await p
      .getByRole("textbox", { name: "Имя тестовой библиотеки" })
      .fill(namespace);
    await p.getByRole("button", { name: "Подключить", exact: true }).click();
    await expect(
      p.getByRole("button", { name: "Сверить сейчас" }),
    ).toBeEnabled();
  };
  const sync = async (p: Page) => {
    await p.getByRole("button", { name: "Сверить сейчас" }).click();
    await expect(
      p.getByRole("button", { name: "Сверить сейчас" }),
    ).toBeEnabled();
    await expect(
      p.getByText("Подтверждено на момент сверки · " + namespace, {
        exact: true,
      }),
    ).toBeVisible();
  };
  const rename = async (p: Page, title: string) => {
    await p
      .locator(".sidebar")
      .getByRole("button", { name: "Рецепты", exact: true })
      .click();
    await p.locator(".card-open").click();
    await p.getByRole("button", { name: "Редактировать", exact: true }).click();
    await p
      .getByRole("textbox", { name: "Название рецепта", exact: true })
      .fill(title);
    await p
      .getByRole("button", { name: "Сохранить рецепт", exact: true })
      .first()
      .click();
    await expect(
      p.getByRole("heading", { name: title, exact: true }),
    ).toBeVisible();
    await storage(p);
  };
  await connect(page);
  await sync(page);
  await connect(b);
  await sync(b);
  expect((await snapshot(b)).library.recipes[0].title).toBe("Идея завтрака");
  await rename(b, "Завтрак на втором");
  await sync(b);
  await sync(page);
  expect((await snapshot(page)).library.recipes[0].title).toBe(
    "Завтрак на втором",
  );
  await rename(page, "Правка A");
  await rename(b, "Правка B");
  await sync(page);
  await b.getByRole("button", { name: "Сверить сейчас" }).click();
  await expect(
    b.getByRole("heading", { name: "Конфликтующие копии" }),
  ).toBeVisible();
  b.once("dialog", (d) => d.accept());
  await b.getByRole("button", { name: "Выбрать", exact: true }).first().click();
  await expect(
    b.getByRole("heading", { name: "Конфликтующие копии" }),
  ).not.toBeVisible();
  await sync(page);
  expect((await snapshot(page)).library.recipes[0].title).toBe("Правка B");
  expect((await snapshot(b)).archives.length).toBeGreaterThanOrEqual(2);
  await contextB.close();
});
test("group editing preserves contents and allows supported dependency editing", async ({
  page,
}) => {
  await importFile(page, "02-full.json");
  await page.getByRole("button", { name: "Открыть Гуляш с овощами" }).click();
  await page
    .getByRole("button", { name: "Редактировать", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Удалить группу", exact: true })
    .first()
    .click();
  await page
    .getByRole("button", { name: "Сохранить содержимое", exact: true })
    .click();
  await page
    .getByRole("button", { name: /Таймер, группа и зависимости/ })
    .nth(1)
    .click();
  await expect(
    page.getByRole("combobox", { name: "Событие зависимости" }),
  ).toHaveValue("start");
  await page
    .getByRole("button", { name: "Сохранить рецепт", exact: true })
    .first()
    .click();
  await expect(
    page.getByRole("heading", { name: "Гуляш с овощами", exact: true }),
  ).toBeVisible();
  const r = (await snapshot(page)).library.recipes[0];
  expect(r.ingredients).toHaveLength(3);
  expect(r.ingredientGroups).toHaveLength(1);
  expect(r.ingredients[0].groupId).toBeUndefined();
  expect(r.actions[1].dependencies[0].event).toBe("start");
  await page
    .locator(".sidebar")
    .getByRole("button", { name: "Рецепты", exact: true })
    .click();
  await page.screenshot({
    path: "reports/library-desktop.png",
    fullPage: true,
  });
});
test("real file export, standalone generator, preview, import, replay and stale conflict", async ({
  page,
}) => {
  await importFile(page, "02-full.json");
  await page.getByRole("button", { name: "Открыть Гуляш с овощами" }).click();
  const before = (await snapshot(page)).library.recipes[0];
  await page
    .getByRole("button", { name: "Экспорт рецепта", exact: true })
    .click();
  const pending = page.waitForEvent("download");
  await page.getByRole("button", { name: "Скачать JSON" }).click();
  const downloaded = await pending;
  const original = test.info().outputPath("original.json"),
    changed = test.info().outputPath("changed.json");
  await downloaded.saveAs(original);
  execFileSync(
    process.execPath,
    ["scripts/example-generator.mjs", original, changed],
    { cwd: process.cwd() },
  );
  await page
    .locator('input[type=file][accept=".json,application/json"]')
    .setInputFiles(changed);
  await expect(
    page.getByRole("dialog", { name: "Предпросмотр импорта" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Применить пакет" }).click();
  await expect(page.getByRole("dialog")).not.toBeVisible();
  const after = (await snapshot(page)).library.recipes[0];
  expect(after.actions[0].text).toContain("Уточнение из внешнего файла");
  expect(after.photos).toEqual(before.photos);
  expect(after.notes).toEqual(before.notes);
  await page
    .locator('input[type=file][accept=".json,application/json"]')
    .setInputFiles(changed);
  await expect(
    page.getByText("Пакет уже принят", { exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Применить пакет" }).click();
  await expect(page.getByRole("dialog")).not.toBeVisible();
  const stale = JSON.parse(await fs.readFile(changed, "utf8"));
  stale.packageId = crypto.randomUUID();
  await page
    .locator('input[type=file][accept=".json,application/json"]')
    .setInputFiles({
      name: "stale.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(stale)),
    });
  await expect(
    page.getByRole("dialog", { name: "Конфликт импорта" }),
  ).toBeVisible();
  expect((await snapshot(page)).library.recipes[0]).toEqual(after);
  await fs.mkdir("reports/exchange", { recursive: true });
  await fs.copyFile(original, "reports/exchange/exported-from-app.json");
  await fs.copyFile(
    changed,
    "reports/exchange/reference-generator-update.json",
  );
});
test("deleted recipe retains a cooking photo and can explicitly be restored with a new ID", async ({
  page,
}) => {
  await importFile(page, "02-full.json");
  const before = (await snapshot(page)).library.recipes[0];
  await page.getByRole("button", { name: "Открыть Гуляш с овощами" }).click();
  await page.getByRole("button", { name: "Начать готовить" }).click();
  await page.getByRole("button", { name: "Открыть актуальный рецепт" }).click();
  page.once("dialog", (d) => d.accept());
  await page
    .getByRole("button", { name: "Удалить рецепт", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Мои рецепты" }),
  ).toBeVisible();
  await page.getByRole("button", { name: /Продолжить приготовление/ }).click();
  await page
    .getByRole("button", { name: "Ингредиенты и фото", exact: true })
    .click();
  await expect(page.getByRole("img", { name: "Фото блюда" })).toBeVisible();
  await page.getByRole("button", { name: "Закрыть окно" }).click();
  page.once("dialog", (d) => d.accept());
  await page
    .getByRole("button", { name: "Завершить готовку", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Восстановить рецепт как новый" })
    .click();
  await expect
    .poll(async () => (await snapshot(page)).library.recipes.length)
    .toBe(1);
  const restored = (await snapshot(page)).library.recipes[0];
  expect(restored.id).not.toBe(before.id);
  expect(restored.photos).toEqual(before.photos);
});
test("search and normalized tag filters keep the library usable", async ({
  page,
}) => {
  await importFile(page);
  await page.getByRole("textbox", { name: "Поиск рецептов" }).fill("идея");
  await expect(page.locator(".recipe-card")).toHaveCount(1);
  await expect(
    page.getByRole("button", { name: "Открыть Идея завтрака" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Очистить поиск" }).click();
  await page.getByRole("button", { name: "Ужин", exact: true }).click();
  await expect(page.locator(".recipe-card")).toHaveCount(1);
  await expect(
    page.getByRole("button", { name: "Открыть Гуляш с овощами" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Все рецепты", exact: true }).click();
  await expect(page.locator(".recipe-card")).toHaveCount(2);
  await page
    .getByRole("textbox", { name: "Поиск рецептов" })
    .fill("такого рецепта нет");
  await expect(
    page.getByRole("heading", { name: "Рецептов пока не нашлось" }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Сбросить поиск", exact: true })
    .click();
  await expect(page.locator(".recipe-card")).toHaveCount(2);
  const failed = await page.context().newPage();
  await failed.addInitScript(() => {
    let calls = 0;
    Object.defineProperty(window, "__idbReadFaultCalls", { get: () => calls });
    Object.defineProperty(IDBFactory.prototype, "open", {
      configurable: true,
      writable: true,
      value: () => {
        calls++;
        throw new DOMException("Ошибка чтения", "UnknownError");
      },
    });
  });
  await failed.goto("/");
  await expect(
    failed.getByRole("heading", { name: "Данные требуют внимания" }),
  ).toBeVisible();
  expect(
    await failed.evaluate(
      () =>
        (window as unknown as { __idbReadFaultCalls: number })
          .__idbReadFaultCalls,
    ),
  ).toBeGreaterThan(0);
  const other = await page.context().newPage();
  await other.goto("/");
  await expect(
    other.getByRole("heading", { name: "Мои рецепты" }),
  ).toBeVisible();
  expect((await snapshot(other)).library.recipes).toHaveLength(2);
  await other.close();
  await failed.close();
});
test("closing the browser process retains the session and opens the shell offline", async ({
  browserName,
}) => {
  const relativeProfile = path.join(
    ".tmp/profiles",
    browserName + "-" + crypto.randomUUID(),
  );
  const profile = path.resolve(relativeProfile);
  // The WPE argument parser rejects Cyrillic CLI paths. /proc/self/cwd
  // names the same project directory without creating anything outside it.
  const browserProfile =
    browserName === "webkit" && process.platform === "linux"
      ? "/proc/self/cwd/" + relativeProfile
      : profile;
  const engine = { chromium, firefox, webkit }[browserName];
  const launch = {
    headless: true,
    ...(browserName === "chromium"
      ? {
          executablePath: process.env.PW_CHROMIUM || "/usr/bin/chromium",
          args: ["--no-sandbox"],
        }
      : {}),
  };
  let context = await engine.launchPersistentContext(browserProfile, launch);
  try {
    let p = await context.newPage();
    await p.goto("http://127.0.0.1:4173");
    await expect(p.getByRole("heading", { name: "Мои рецепты" })).toBeVisible();
    await p.evaluate(() => navigator.serviceWorker.ready);
    await importFile(p, "02-full.json");
    await p.getByRole("button", { name: "Открыть Гуляш с овощами" }).click();
    await p.getByRole("button", { name: "Начать готовить" }).click();
    await p
      .getByRole("button", { name: "Отметить шаг 1", exact: true })
      .click();
    await expect(
      p.getByRole("button", { name: "Сбросить таймер шаг 1", exact: true }),
    ).toBeVisible();
    await context.close();
    await new Promise((resolve) => setTimeout(resolve, 5500));
    context = await engine.launchPersistentContext(browserProfile, {
      ...launch,
      offline: true,
    });
    p = await context.newPage();
    await p.goto("http://127.0.0.1:4173");
    await p.getByRole("button", { name: /Продолжить приготовление/ }).click();
    await expect(
      p.getByRole("button", { name: "Сбросить шаг 1", exact: true }),
    ).toBeVisible();
    expect((await snapshot(p)).cooking.recipe.title).toBe("Гуляш с овощами");
  } finally {
    await context.close();
    await fs.rm(profile, { recursive: true, force: true });
  }
});
test("a waiting shell update respects editor/cooking and an aborted schema upgrade preserves data", async ({
  page,
}) => {
  await page.goto("http://127.0.0.1:4175");
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await importFile(page, "02-full.json");
  await page.getByRole("button", { name: "Открыть Гуляш с овощами" }).click();
  await page
    .getByRole("button", { name: "Редактировать", exact: true })
    .click();
  await page
    .getByRole("textbox", { name: "Название рецепта", exact: true })
    .fill("После обновления");
  await page.evaluate(async () => {
    await fetch("/__test/update", { method: "POST" });
    await (await navigator.serviceWorker.getRegistration())?.update();
  });
  await expect(
    page.getByRole("button", { name: "Обновить", exact: true }),
  ).toBeDisabled();
  await page
    .getByRole("button", { name: "Сохранить рецепт", exact: true })
    .first()
    .click();
  await expect(
    page.getByRole("button", { name: "Обновить", exact: true }),
  ).toBeEnabled();
  await page.getByRole("button", { name: "Начать готовить" }).click();
  await expect(
    page.getByRole("button", { name: "Обновить", exact: true }),
  ).toBeDisabled();
  page.once("dialog", (d) => d.accept());
  await page
    .getByRole("button", { name: "Отменить приготовление", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Обновить", exact: true }),
  ).toBeEnabled();
  const reload = page.waitForEvent("load");
  await page.getByRole("button", { name: "Обновить", exact: true }).click();
  await reload;
  await expect(
    page.getByRole("heading", { name: "Мои рецепты" }),
  ).toBeVisible();
  expect((await snapshot(page)).library.recipes[0].title).toBe(
    "После обновления",
  );
  const result = await page.evaluate(async () => {
    const version = await new Promise<number>((resolve) => {
      const r = indexedDB.open("multichef-v1");
      r.onsuccess = () => {
        const version = r.result.version;
        r.result.close();
        resolve(version);
      };
    });
    return new Promise<string>((resolve) => {
      let upgraded = false;
      const req = indexedDB.open("multichef-v1", version + 1);
      req.onupgradeneeded = () => {
        upgraded = true;
        req.transaction!.objectStore("state").clear();
        req.transaction!.abort();
      };
      req.onerror = () =>
        resolve(upgraded ? "aborted" : "failed-before-upgrade");
      req.onsuccess = () => {
        req.result.close();
        resolve("unexpected");
      };
    });
  });
  expect(result).toBe("aborted");
  await expect(
    page.getByRole("heading", { name: "Данные требуют внимания" }),
  ).toBeVisible();
  await page.reload();
  await expect(
    page.getByRole("heading", { name: "Мои рецепты" }),
  ).toBeVisible();
  expect((await snapshot(page)).library.recipes[0].title).toBe(
    "После обновления",
  );
});
test("long instructions preserve reading position around ingredients and allow skipped steps", async ({
  page,
}) => {
  await importFile(page, "02-full.json");
  await page.getByRole("button", { name: "Открыть Гуляш с овощами" }).click();
  await page
    .getByRole("button", { name: "Редактировать", exact: true })
    .click();
  await page.getByText("Вставить инструкцию текстом", { exact: true }).click();
  await page
    .getByRole("textbox", { name: "Текст инструкции" })
    .fill(
      Array.from(
        { length: 30 },
        (_, i) =>
          `Дополнительный шаг ${i + 1}: прочитать длинную инструкцию и выполнить действие по своему плану.`,
      ).join("\n"),
    );
  await page
    .getByRole("button", { name: "Добавить строки", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Сохранить рецепт", exact: true })
    .first()
    .click();
  await page.getByRole("button", { name: "Начать готовить" }).click();
  await expect(page.locator(".cook-step")).toHaveCount(34);
  await page.locator(".cook-step").nth(20).scrollIntoViewIfNeeded();
  const position = await page.evaluate(() => scrollY);
  expect(position).toBeGreaterThan(500);
  await page
    .getByRole("button", { name: "Ингредиенты и фото", exact: true })
    .click();
  await expect(
    page.getByRole("dialog", { name: "Ингредиенты и фотографии" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Закрыть окно" }).click();
  await expect
    .poll(async () => Math.abs((await page.evaluate(() => scrollY)) - position))
    .toBeLessThan(3);
  page.once("dialog", (d) => d.accept());
  await page
    .getByRole("button", { name: "Завершить готовку", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Приятного аппетита!" }),
  ).toBeVisible();
});
test("early completion finishes one timer while the other keeps running", async ({
  page,
}) => {
  await importFile(page, "02-full.json");
  await page.getByRole("button", { name: "Открыть Гуляш с овощами" }).click();
  await page.getByRole("button", { name: "Начать готовить" }).click();
  await page
    .getByRole("button", { name: "Отметить шаг 1", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Отметить шаг 4", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Завершить досрочно", exact: true })
    .first()
    .click();
  await expect(
    page.getByRole("button", { name: "Сбросить шаг 1", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Сбросить таймер шаг 4", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Завершить досрочно", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Сбросить шаг 4", exact: true }),
  ).toBeVisible();
  const states = Object.values((await snapshot(page)).cooking.states) as {
    status: string;
  }[];
  expect(states.filter((s) => s.status === "done")).toHaveLength(2);
});
test("quantity typing and pasted instructions survive an abrupt editor closure", async ({
  page,
}) => {
  await page.getByRole("button", { name: "Новый рецепт", exact: true }).click();
  await page
    .getByRole("textbox", { name: "Название рецепта", exact: true })
    .fill("Черновик с количеством");
  await page.getByRole("button", { name: "Добавить", exact: true }).click();
  await page
    .getByRole("combobox", { name: "Ингредиент 1", exact: true })
    .fill("Мука");
  await page
    .getByRole("textbox", { name: "Количество 1", exact: true })
    .fill("1,50 кг");
  const draftQuantity = () =>
    page.evaluate(async () => {
      const r = indexedDB.open("multichef-v1");
      const d = await new Promise<IDBDatabase>((resolve) => {
        r.onsuccess = () => resolve(r.result);
      });
      try {
        return await new Promise((resolve) => {
          const q = d.transaction("drafts").objectStore("drafts").get("new");
          q.onsuccess = () =>
            resolve(q.result?.recipe.ingredients[0]?.quantity);
        });
      } finally {
        d.close();
      }
    });
  await expect
    .poll(draftQuantity)
    .toEqual({ kind: "number", value: "1.5", unit: "кг" });
  const context = page.context();
  await page.close();
  const resumed = await context.newPage();
  await resumed.goto("/");
  await resumed
    .getByRole("button", { name: "Новый рецепт", exact: true })
    .click();
  await expect(
    resumed.getByRole("textbox", { name: "Количество 1", exact: true }),
  ).toHaveValue("1,50 кг");
  await resumed
    .getByText("Вставить инструкцию текстом", { exact: true })
    .click();
  await resumed
    .getByRole("textbox", { name: "Текст инструкции" })
    .fill("Смешать ингредиенты\nВыпечь");
  await expect(
    resumed.getByText("Черновик сохранён на этом устройстве.", { exact: true }),
  ).toBeVisible();
  await resumed.close();
  const again = await context.newPage();
  await again.goto("/");
  await again
    .getByRole("button", { name: "Новый рецепт", exact: true })
    .click();
  await expect(
    again.getByRole("textbox", { name: "Текст инструкции" }),
  ).toHaveValue("Смешать ингредиенты\nВыпечь");
  await again
    .getByRole("button", { name: "Сохранить рецепт", exact: true })
    .first()
    .click();
  await expect(
    again.getByRole("heading", { name: "Черновик с количеством", exact: true }),
  ).toBeVisible();
  const recipe = (await snapshot(again)).library.recipes[0];
  expect(recipe.actions.map((a: any) => a.text)).toEqual([
    "Смешать ингредиенты",
    "Выпечь",
  ]);
  expect(recipe.ingredients[0].quantity).toEqual({
    kind: "number",
    value: "1.5",
    unit: "кг",
  });
  await again.close();
});
test("large shopping totals remain readable on a narrow screen", async ({
  page,
}) => {
  await page
    .locator(".sidebar")
    .getByRole("button", { name: /Покупки/ })
    .click();
  const value = "9".repeat(40);
  for (let i = 0; i < 2; i++) {
    await page.getByRole("combobox", { name: "Название покупки" }).fill("Мука");
    await page
      .getByRole("textbox", { name: "Количество покупки" })
      .fill(value + " г");
    await page.getByRole("button", { name: "Добавить", exact: true }).click();
    await expect
      .poll(async () => (await snapshot(page)).library.shopping.length)
      .toBe(i + 1);
  }
  await expect(
    page.getByText((BigInt(value) * 2n).toString() + " г", { exact: true }),
  ).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});

async function editorStorage(page: Page) {
  return page.evaluate(async () => {
    const open = indexedDB.open("multichef-v1");
    const d = await new Promise<IDBDatabase>((resolve) => {
      open.onsuccess = () => resolve(open.result);
    });
    try {
      const tx = d.transaction(["drafts", "blobs"]);
      const all = (name: string) =>
        new Promise<any[]>((resolve) => {
          const q = tx.objectStore(name).getAll();
          q.onsuccess = () => resolve(q.result);
        });
      const [drafts, blobs] = await Promise.all([all("drafts"), all("blobs")]);
      return {
        drafts,
        blobs: blobs.map((b) => ({
          hash: b.hash,
          mime: b.mime,
          size: b.bytes.byteLength,
        })),
      };
    } finally {
      d.close();
    }
  });
}
test("draft photographs stay separate from text and remain in the rescue export", async ({
  page,
}) => {
  await page.getByRole("button", { name: "Новый рецепт", exact: true }).click();
  await page
    .getByRole("textbox", { name: "Название рецепта", exact: true })
    .fill("Черновик с фото");
  await page
    .locator('input[type=file][accept="image/png,image/jpeg,image/webp"]')
    .setInputFiles(path.resolve("public/icon-512.png"));
  await expect(page.getByRole("img", { name: "Фото блюда" })).toBeVisible();
  await expect
    .poll(async () => (await editorStorage(page)).drafts[0]?.blobs)
    .toEqual([]);
  await page
    .getByRole("textbox", { name: "Короткое описание · необязательно" })
    .fill("Добавил описание после загрузки фотографии");
  await expect(
    page.getByText("Черновик сохранён на этом устройстве.", { exact: true }),
  ).toBeVisible();
  let stored = await editorStorage(page);
  expect(stored.blobs).toHaveLength(1);
  expect(stored.drafts[0].blobs).toEqual([]);
  expect(stored.drafts[0].recipe.description).toBe(
    "Добавил описание после загрузки фотографии",
  );
  const pending = page.waitForEvent("download");
  await page
    .getByRole("button", { name: "Скачать черновик", exact: true })
    .click();
  const file = await pending;
  const destination = test.info().outputPath("draft-with-photo.json");
  await file.saveAs(destination);
  const payload = JSON.parse(await fs.readFile(destination, "utf8"));
  expect(payload.kind).toBe("recipe-draft");
  expect(payload.draft.blobs[0].dataBase64).toBe(
    (await fs.readFile("public/icon-512.png")).toString("base64"),
  );
  await page
    .getByRole("button", { name: "Сохранить рецепт", exact: true })
    .first()
    .click();
  await expect(
    page.getByRole("heading", { name: "Черновик с фото", exact: true }),
  ).toBeVisible();
  stored = await editorStorage(page);
  expect(stored.drafts).toHaveLength(0);
  expect(stored.blobs).toHaveLength(1);
  expect((await snapshot(page)).library.recipes[0].photos[0].hash).toBe(
    stored.blobs[0].hash,
  );
});

test("upgrading the old storage preserves the library and its unfinished recipe", async ({
  page,
  browser,
}) => {
  await importFile(page, "01-title-only.json");
  const original = await snapshot(page);
  const legacy = await browser.newContext();
  const p = await legacy.newPage();
  try {
    await p.route("**/legacy-seed", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: "<!doctype html><title>Legacy storage fixture</title>",
      }),
    );
    await p.goto("http://127.0.0.1:4173/legacy-seed");
    await p.evaluate(async (root) => {
      const request = indexedDB.open("multichef-v1", 10);
      request.onupgradeneeded = () => {
        request.result.createObjectStore("state", { keyPath: "id" });
        request.result.createObjectStore("blobs", { keyPath: "hash" });
        request.result.createObjectStore("drafts", { keyPath: "key" });
      };
      const d = await new Promise<IDBDatabase>((resolve) => {
        request.onsuccess = () => resolve(request.result);
      });
      await new Promise<void>((resolve, reject) => {
        const tx = d.transaction(["state", "drafts"], "readwrite");
        tx.objectStore("state").put(root);
        tx.objectStore("drafts").put({
          key: "new",
          recipe: {
            id: crypto.randomUUID(),
            revision: "",
            title: "Черновик старой версии",
            ingredients: [],
            actions: [{ id: crypto.randomUUID(), text: "Уточнить инструкцию" }],
            ingredientGroups: [],
            actionGroups: [],
            tags: [],
            notes: [],
            photos: [],
            sources: [],
          },
          blobs: [],
        });
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error);
      });
      d.close();
    }, original);
    await p.goto("http://127.0.0.1:4173");
    await expect(
      p.getByRole("button", { name: "Открыть Идея завтрака" }),
    ).toBeVisible();
    expect((await snapshot(p)).library).toEqual(original.library);
    const storageVersion = await p.evaluate(
      () =>
        new Promise<number>((resolve, reject) => {
          const request = indexedDB.open("multichef-v1");
          request.onerror = () => reject(request.error);
          request.onsuccess = () => {
            const version = request.result.version;
            request.result.close();
            resolve(version);
          };
        }),
    );
    expect(storageVersion).toBe(50);
    await p.getByRole("button", { name: "Новый рецепт", exact: true }).click();
    await expect(
      p.getByRole("textbox", { name: "Название рецепта", exact: true }),
    ).toHaveValue("Черновик старой версии");
    await p
      .getByRole("button", { name: "Сохранить рецепт", exact: true })
      .first()
      .click();
    await expect(
      p.getByRole("heading", { name: "Черновик старой версии", exact: true }),
    ).toBeVisible();
    const current = await snapshot(p);
    expect(current.library.recipes).toHaveLength(2);
    expect(
      current.library.recipes.find(
        (r: any) => r.id === original.library.recipes[0].id,
      ),
    ).toEqual(original.library.recipes[0]);
  } finally {
    await legacy.close();
  }
});
