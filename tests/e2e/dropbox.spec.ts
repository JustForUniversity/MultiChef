import { test, expect } from "@playwright/test";
import type { Page, BrowserContext } from "@playwright/test";
import { png } from "../helpers";
async function intercept(context: BrowserContext, session: string) {
  for (const pattern of [
    "https://api.dropboxapi.com/**",
    "https://content.dropboxapi.com/**",
    "https://www.dropbox.com/oauth2/authorize?**",
  ])
    await context.route(pattern, (route) => {
      const u = new URL(route.request().url());
      return route.continue({
        url: `https://127.0.0.1:4177/sessions/${session}/dropbox${u.pathname}${u.search}`,
      });
    });
}
async function settings(page: Page) {
  await page.getByRole("button", { name: "Обмен", exact: true }).click();
}
async function login(page: Page) {
  await settings(page);
  await page
    .getByRole("textbox", { name: "App key Dropbox" })
    .fill("testDropboxApp");
  await page
    .getByRole("button", { name: "Войти в Dropbox", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Найти библиотеки Dropbox", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Найти библиотеки Dropbox", exact: true })
    .click();
  await expect(page.locator(".main")).toHaveAttribute("aria-busy", "false");
  await expect(page.getByRole("alert")).toHaveCount(0);
}
async function sync(page: Page) {
  await settings(page);
  await page
    .getByRole("button", {
      name: "Синхронизировать Dropbox сейчас",
      exact: true,
    })
    .click();
  await expect(page.locator(".main")).toHaveAttribute("aria-busy", "false");
  await expect(page.getByRole("alert")).toHaveCount(0);
}
test("Dropbox PKCE redirect, shared app folder, binary transfer and offline conflict resolution on two devices", async ({
  browser,
}) => {
  test.setTimeout(90000);
  const session = crypto.randomUUID(),
    a = await browser.newContext({
      serviceWorkers: "block",
      ignoreHTTPSErrors: true,
      viewport: { width: 390, height: 844 },
    }),
    b = await browser.newContext({
      serviceWorkers: "block",
      ignoreHTTPSErrors: true,
      viewport: { width: 390, height: 844 },
    });
  try {
    await intercept(a, session);
    await intercept(b, session);
    const pa = await a.newPage(),
      pb = await b.newPage();
    await pa.goto("/");
    await pb.goto("/");
    await pa.getByRole("button", { name: "Новый рецепт", exact: true }).click();
    await pa
      .getByRole("textbox", { name: "Название рецепта", exact: true })
      .fill("Суп Dropbox");
    await pa
      .locator('input[type=file][accept="image/png,image/jpeg,image/webp"]')
      .setInputFiles({
        name: "test.png",
        mimeType: "image/png",
        buffer: Buffer.from(png, "base64"),
      });
    await expect(pa.locator(".editor img")).toHaveJSProperty("naturalWidth", 2);
    await pa
      .getByRole("button", { name: "Сохранить рецепт", exact: true })
      .first()
      .click();
    await login(pa);
    pa.once("dialog", (d) => d.accept());
    await pa
      .getByRole("button", { name: "Создать библиотеку Dropbox", exact: true })
      .click();
    await expect(pa.getByTestId("dropbox-panel")).toContainText(
      "Сверка завершена",
    );
    await login(pb);
    await pb
      .getByRole("button", {
        name: "Подключить выбранную библиотеку Dropbox",
        exact: true,
      })
      .click();
    await expect(pb.getByTestId("dropbox-panel")).toContainText(
      "Сверка завершена",
    );
    for (const [context, page, title] of [
      [a, pa, "Версия Android"],
      [b, pb, "Версия iPhone"],
    ] as const) {
      await context.setOffline(true);
      await page
        .getByRole("button", { name: "Рецепты", exact: true })
        .first()
        .click();
      await expect(page.getByAltText("Фото блюда")).toHaveJSProperty(
        "naturalWidth",
        2,
      );
      await page
        .getByRole("button", { name: "Открыть Суп Dropbox", exact: true })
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
    }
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
    await expect(pa.getByRole("dialog")).toContainText("Версия Android");
    await expect(pa.getByRole("dialog")).toContainText("Версия iPhone");
    await pa
      .getByRole("button", { name: "Выбрать вариант 2", exact: true })
      .click();
    await sync(pa);
    await sync(pb);
    await expect(pb.getByTestId("object-conflicts")).toHaveCount(0);
    expect(
      await pb.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
  } finally {
    await a.close();
    await b.close();
  }
});
