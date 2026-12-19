import { test, expect } from "@playwright/test";
import type { Page, BrowserContext } from "@playwright/test";
import fs from "node:fs/promises";
import { unzipSync } from "fflate";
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
    let authorizations = 0,
      refreshes = 0;
    a.on("request", (request) => {
      const url = new URL(request.url());
      if (
        url.hostname === "www.dropbox.com" &&
        url.pathname === "/oauth2/authorize"
      )
        authorizations++;
      if (
        url.pathname === "/oauth2/token" &&
        new URLSearchParams(request.postData() || "").get("grant_type") ===
          "refresh_token"
      )
        refreshes++;
    });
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
    await settings(pa);
    await pa.getByRole("button", { name: /^Продукты ·/ }).click();
    await pa
      .getByRole("button", { name: "Добавить в пул", exact: true })
      .click();
    await pa
      .getByRole("textbox", { name: "Название в пуле", exact: true })
      .fill("Мука Dropbox");
    await pa
      .getByRole("textbox", {
        name: "Единица по умолчанию · необязательно",
        exact: true,
      })
      .fill("г");
    await pa
      .getByRole("button", { name: "Добавить в пул", exact: true })
      .click();
    await expect(
      pa.getByRole("button", { name: "Изменить Мука Dropbox", exact: true }),
    ).toBeVisible();
    await pa.getByRole("button", { name: "Закрыть окно", exact: true }).click();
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
    await expect(
      pb.getByRole("button", { name: /^Продукты · 1$/ }),
    ).toBeVisible();
    await pb.getByRole("button", { name: /^Продукты ·/ }).click();
    await expect(pb.locator(".pool-row")).toContainText("Мука Dropbox");
    await expect(pb.locator(".pool-row")).toContainText("г");
    await pb.getByRole("button", { name: "Закрыть окно", exact: true }).click();
    // A real page reload clears module memory. Only the separate credential DB survives.
    await pa.reload();
    await settings(pa);
    await expect.poll(() => refreshes).toBe(1);
    await expect(
      pa.getByRole("button", {
        name: "Синхронизировать Dropbox сейчас",
        exact: true,
      }),
    ).toBeVisible();
    expect(authorizations).toBe(1);
    await pb.reload();
    await settings(pb);
    await expect(
      pb.getByRole("button", {
        name: "Синхронизировать Dropbox сейчас",
        exact: true,
      }),
    ).toBeVisible();
    await pa
      .getByRole("button", { name: "Рецепты", exact: true })
      .first()
      .click();
    await pa.getByRole("button", { name: "Новый рецепт", exact: true }).click();
    await pa
      .getByRole("textbox", { name: "Название рецепта", exact: true })
      .fill("Автоматическая публикация");
    await pa
      .getByRole("button", { name: "Сохранить рецепт", exact: true })
      .first()
      .click();
    await expect(
      pa.getByRole("heading", {
        name: "Автоматическая публикация",
        exact: true,
      }),
    ).toBeVisible();
    await expect
      .poll(
        async () =>
          pa.evaluate(async () => {
            const open = indexedDB.open("multichef-v1");
            const db = await new Promise<IDBDatabase>((resolve, reject) => {
              open.onsuccess = () => resolve(open.result);
              open.onerror = () => reject(open.error);
            });
            try {
              const state = await new Promise<any>((resolve, reject) => {
                const get = db
                  .transaction("state")
                  .objectStore("state")
                  .get("root");
                get.onsuccess = () => resolve(get.result);
                get.onerror = () => reject(get.error);
              });
              return (
                !state.cloud.pending &&
                Object.keys(state.replica.revisions).every((id) =>
                  state.replica.published.includes(id),
                )
              );
            } finally {
              db.close();
            }
          }),
        { timeout: 15000 },
      )
      .toBe(true);
    await sync(pb);
    await pb
      .getByRole("button", { name: "Рецепты", exact: true })
      .first()
      .click();
    await expect(
      pb.getByRole("button", {
        name: "Открыть Автоматическая публикация",
        exact: true,
      }),
    ).toBeVisible();
    await settings(pa);
    const downloadPromise = pa.waitForEvent("download");
    await pa.getByRole("button", { name: "Скачать ZIP", exact: true }).click();
    const download = await downloadPromise;
    const zip = unzipSync(await fs.readFile((await download.path())!));
    const contents = Object.values(zip)
      .map((bytes) => new TextDecoder().decode(bytes))
      .join("\n");
    expect(contents).not.toContain("synthetic-token");
    expect(contents).not.toContain("synthetic-refresh-");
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
      await expect(
        page.getByRole("heading", { name: title, exact: true }),
      ).toBeVisible();
      await settings(page);
      await page.getByRole("button", { name: /^Продукты ·/ }).click();
      await page
        .getByRole("button", { name: "Изменить Мука Dropbox", exact: true })
        .click();
      await page
        .getByRole("textbox", {
          name: "Единица по умолчанию · необязательно",
          exact: true,
        })
        .fill(title.includes("Android") ? "кг" : "л");
      await page
        .getByRole("button", { name: "Сохранить элемент", exact: true })
        .click();
      await expect(
        page.getByRole("button", {
          name: "Изменить Мука Dropbox",
          exact: true,
        }),
      ).toBeVisible();
      await page
        .getByRole("button", { name: "Закрыть окно", exact: true })
        .click();
    }
    await a.setOffline(false);
    await b.setOffline(false);
    await sync(pa);
    await sync(pb);
    await sync(pa);
    await expect(pa.getByTestId("object-conflicts")).toContainText(
      "Конфликты объектов · 2",
    );
    await pa
      .getByTestId("object-conflicts")
      .locator(".copy-row")
      .filter({ hasText: "Версия" })
      .getByRole("button", { name: "Сравнить версии", exact: true })
      .click();
    await expect(pa.getByRole("dialog")).toContainText("Версия Android");
    await expect(pa.getByRole("dialog")).toContainText("Версия iPhone");
    await pa
      .getByRole("button", { name: "Выбрать вариант 2", exact: true })
      .click();
    await expect(pa.getByTestId("object-conflicts")).toContainText(
      "Конфликты объектов · 1",
    );
    await pa.getByRole("button", { name: /^Продукты ·/ }).click();
    await expect(
      pa.getByRole("button", { name: "Изменить Мука Dropbox", exact: true }),
    ).toBeDisabled();
    await pa.getByRole("button", { name: "Закрыть окно", exact: true }).click();
    await pa
      .getByRole("button", { name: "Сравнить версии", exact: true })
      .click();
    await expect(pa.getByRole("dialog")).toContainText(
      "единица по умолчанию: кг",
    );
    await expect(pa.getByRole("dialog")).toContainText(
      "единица по умолчанию: л",
    );
    await pa
      .getByRole("button", { name: "Выбрать вариант 1", exact: true })
      .click();
    await sync(pa);
    await sync(pb);
    await expect(pb.getByTestId("object-conflicts")).toHaveCount(0);
    pa.once("dialog", (d) => d.accept());
    await pa
      .getByRole("button", { name: "Отключить Dropbox", exact: true })
      .click();
    await expect(
      pa.getByRole("button", { name: "Войти в Dropbox", exact: true }),
    ).toBeVisible();
    await pa.reload();
    await settings(pa);
    await expect(
      pa.getByRole("button", { name: "Войти в Dropbox", exact: true }),
    ).toBeVisible();
    expect(refreshes).toBe(1);
    expect(authorizations).toBe(1);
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
