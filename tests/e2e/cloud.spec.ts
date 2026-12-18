import { test, expect } from "@playwright/test";
import type { BrowserContext, Page } from "@playwright/test";
import fs from "node:fs/promises";
import { png } from "../helpers";
function fakeDrive() {
  const session = crypto.randomUUID();
  return async (context: BrowserContext) => {
    await context.route("https://accounts.google.com/gsi/client", (route) =>
      route.fulfill({
        contentType: "application/javascript",
        body: `window.google={accounts:{oauth2:{initTokenClient(config){return {requestAccessToken(){config.callback({access_token:'synthetic-token',expires_in:3600,scope:'https://www.googleapis.com/auth/drive.file'})}}}}}};`,
      }),
    );
    await context.route("https://www.googleapis.com/**", (route) => {
      const url = new URL(route.request().url());
      // Continue the native request body: WebKit cannot expose Blob bodies through postDataBuffer.
      return route.continue({
        url: `https://127.0.0.1:4177/sessions/${session}${url.pathname}${url.search}`,
      });
    });
  };
}
async function settings(page: Page) {
  await page.getByRole("button", { name: "Обмен", exact: true }).click();
}
async function login(page: Page) {
  await settings(page);
  await page
    .getByRole("combobox", { name: "Облачное хранилище" })
    .selectOption("drive");
  await page
    .getByRole("textbox", { name: "OAuth Client ID Google" })
    .fill("synthetic.apps.googleusercontent.com");
  await page
    .getByRole("button", { name: "Подготовить подключение", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Войти в Google", exact: true }),
  ).toBeEnabled();
  await page
    .getByRole("button", { name: "Войти в Google", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Найти библиотеки", exact: true }),
  ).toBeVisible();
}
async function create(page: Page, title: string, photo = false) {
  await page
    .getByRole("button", { name: "Рецепты", exact: true })
    .first()
    .click();
  await page.getByRole("button", { name: "Новый рецепт", exact: true }).click();
  await page
    .getByRole("textbox", { name: "Название рецепта", exact: true })
    .fill(title);
  if (photo) {
    await page
      .locator('input[type=file][accept="image/png,image/jpeg,image/webp"]')
      .setInputFiles({
        name: "synthetic.png",
        mimeType: "image/png",
        buffer: Buffer.from(png, "base64"),
      });
    await expect(page.locator(".editor img")).toHaveJSProperty(
      "naturalWidth",
      2,
    );
  }
  await page.getByRole("button", { name: "Шаг", exact: true }).click();
  await page
    .getByRole("textbox", { name: "Шаг 1", exact: true })
    .fill("Приготовить");
  await page
    .getByRole("button", { name: "Сохранить рецепт", exact: true })
    .first()
    .click();
  await expect(
    page.getByRole("heading", { name: title, exact: true }),
  ).toBeVisible();
}
async function edit(page: Page, oldTitle: string, title: string) {
  await page
    .getByRole("button", { name: "Рецепты", exact: true })
    .first()
    .click();
  await page
    .getByRole("button", { name: `Открыть ${oldTitle}`, exact: true })
    .click();
  await page
    .getByRole("button", { name: "Редактировать", exact: true })
    .click();
  await page
    .getByRole("textbox", { name: "Название рецепта", exact: true })
    .fill(title);
  await page
    .getByRole("button", { name: "Сохранить рецепт", exact: true })
    .first()
    .click();
  await expect(
    page.getByRole("heading", { name: title, exact: true }),
  ).toBeVisible();
}
async function sync(page: Page) {
  await settings(page);
  await page
    .getByRole("button", { name: "Синхронизировать сейчас", exact: true })
    .click();
  await expect(page.locator(".main")).toHaveAttribute("aria-busy", "false");
  await expect(page.getByRole("alert")).toHaveCount(0);
}
test("Drive REST/GIS simulation: two phones merge offline edits, compare per-object conflicts and restore trash", async ({
  browser,
  browserName,
}) => {
  test.setTimeout(90000);
  // WebKit cannot route requests forwarded by a service worker. The offline shell is tested separately.
  const a = await browser.newContext({
      viewport: { width: 390, height: 844 },
      serviceWorkers: "block",
      ignoreHTTPSErrors: true,
    }),
    b = await browser.newContext({
      viewport: { width: 390, height: 844 },
      serviceWorkers: "block",
      ignoreHTTPSErrors: true,
    });
  const install = fakeDrive();
  await install(a);
  await install(b);
  try {
    const pa = await a.newPage(),
      pb = await b.newPage();
    await pa.goto("/");
    await pb.goto("/");
    await create(pa, "Общий суп", true);
    await create(pa, "Общий салат");
    await login(pa);
    pa.once("dialog", (dialog) => dialog.accept());
    await pa
      .getByRole("button", { name: "Создать новую библиотеку", exact: true })
      .click();
    await expect(pa.getByTestId("google-drive-panel")).toContainText(
      "Сверка завершена",
    );
    await login(pb);
    await pb
      .getByRole("button", {
        name: "Подключить выбранную библиотеку",
        exact: true,
      })
      .click();
    await expect(pb.getByTestId("google-drive-panel")).toContainText(
      "Сверка завершена",
    );
    await pb
      .getByRole("button", { name: "Рецепты", exact: true })
      .first()
      .click();
    await expect(pb.getByAltText("Фото блюда")).toHaveJSProperty(
      "naturalWidth",
      2,
    );
    await a.setOffline(true);
    await b.setOffline(true);
    await edit(pa, "Общий суп", "Суп с Android");
    await edit(pb, "Общий салат", "Салат с iPhone");
    await a.setOffline(false);
    await b.setOffline(false);
    await sync(pa);
    await sync(pb);
    await sync(pa);
    await pa
      .getByRole("button", { name: "Рецепты", exact: true })
      .first()
      .click();
    await expect(
      pa.getByRole("button", { name: "Открыть Салат с iPhone", exact: true }),
    ).toBeVisible();
    await expect(
      pa.getByRole("button", { name: "Открыть Суп с Android", exact: true }),
    ).toBeVisible();
    await a.setOffline(true);
    await b.setOffline(true);
    await edit(pa, "Суп с Android", "Суп A");
    await edit(pb, "Суп с Android", "Суп B");
    await a.setOffline(false);
    await b.setOffline(false);
    await sync(pa);
    await sync(pb);
    await sync(pa);
    await expect(pa.getByTestId("object-conflicts")).toContainText(
      "Конфликты объектов · 1",
    );
    await pa
      .getByRole("button", { name: "Сравнить версии", exact: true })
      .click();
    await expect(pa.getByRole("dialog")).toContainText("Суп A");
    await expect(pa.getByRole("dialog")).toContainText("Суп B");
    await fs.mkdir("reports", { recursive: true });
    await pa.screenshot({
      path: `reports/conflict-mobile-0.2.0-${browserName}.png`,
      fullPage: false,
    });
    await pa
      .getByRole("button", { name: "Выбрать вариант 2", exact: true })
      .click();
    await expect(pa.getByTestId("object-conflicts")).toHaveCount(0);
    await sync(pa);
    await sync(pb);
    await pa
      .getByRole("button", { name: "Рецепты", exact: true })
      .first()
      .click();
    await pa
      .getByRole("button", { name: "Открыть Салат с iPhone", exact: true })
      .click();
    pa.once("dialog", (dialog) => dialog.accept());
    await pa
      .getByRole("button", { name: "Удалить рецепт", exact: true })
      .click();
    await sync(pa);
    await sync(pb);
    await expect(pb.getByTestId("trash")).toContainText("Салат с iPhone");
    await pb
      .getByRole("button", { name: "Восстановить объект", exact: true })
      .click();
    await sync(pb);
    await sync(pa);
    await expect(pa.getByTestId("trash")).toContainText("Корзина · 0");
    expect(
      await pa.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
  } finally {
    await a.close();
    await b.close();
  }
});
