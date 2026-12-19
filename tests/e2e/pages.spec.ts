import { test, expect } from "@playwright/test";
test("nested GitHub Pages build installs its scoped worker and opens offline without Google", async ({
  page,
  context,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("http://127.0.0.1:4176/MultiChef/");
  await expect(
    page.getByRole("heading", { name: "Мои рецепты" }),
  ).toBeVisible();
  const manifest = await (
    await page.request.get(
      "http://127.0.0.1:4176/MultiChef/manifest.webmanifest",
    )
  ).json();
  expect(manifest.start_url).toBe(".");
  expect(manifest.scope).toBe(".");
  expect(
    manifest.icons.every((i: { src: string }) => !i.src.startsWith("/")),
  ).toBe(true);
  await page.getByRole("button", { name: "Новый рецепт", exact: true }).click();
  await page
    .getByRole("textbox", { name: "Название рецепта", exact: true })
    .fill("Офлайн на Pages");
  await page
    .getByRole("button", { name: "Сохранить рецепт", exact: true })
    .first()
    .click();
  await expect(
    page.getByRole("heading", { name: "Офлайн на Pages", exact: true }),
  ).toBeVisible();
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller)
      await new Promise<void>((resolve) =>
        navigator.serviceWorker.addEventListener(
          "controllerchange",
          () => resolve(),
          { once: true },
        ),
      );
  });
  expect(
    await page.evaluate(
      async () => (await navigator.serviceWorker.ready).scope,
    ),
  ).toBe("http://127.0.0.1:4176/MultiChef/");
  await context.setOffline(true);
  await page.reload();
  await expect(
    page.getByRole("button", { name: "Открыть Офлайн на Pages", exact: true }),
  ).toBeVisible();
  await page.evaluate(() =>
    localStorage.setItem("multichef-dropbox-app-key", "previous-saved-app-key"),
  );
  await page.getByRole("button", { name: "Обмен", exact: true }).click();
  await expect(
    page.getByRole("textbox", { name: "App key Dropbox" }),
  ).toHaveValue(process.env.VITE_DROPBOX_APP_KEY || "previous-saved-app-key");
  await expect(
    page.getByRole("link", { name: "Скачать схему формата" }),
  ).toHaveAttribute("href", "/MultiChef/recipe-exchange.schema.json");
  const schema = await page.evaluate(async () =>
    (await fetch("/MultiChef/recipe-exchange.schema.json")).json(),
  );
  expect(schema.title).toBe("MultiChef Recipe Exchange v1");
  expect(errors).toEqual([]);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});
test("camera photo is optimized for a phone and remains available after reload", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Новый рецепт", exact: true }).click();
  await page
    .getByRole("textbox", { name: "Название рецепта", exact: true })
    .fill("Фото с телефона");
  const base64 = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 2400;
    canvas.height = 1800;
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "#385e4a";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = "#ffc870";
    ctx.fillRect(400, 300, 1400, 900);
    return canvas.toDataURL("image/png").split(",")[1];
  });
  await page
    .locator('input[type=file][accept="image/png,image/jpeg,image/webp"]')
    .setInputFiles({
      name: "camera.png",
      mimeType: "image/png",
      buffer: Buffer.from(base64, "base64"),
    });
  await expect(page.locator(".editor img")).toHaveCount(1);
  await expect(page.locator(".editor img")).toHaveJSProperty(
    "naturalWidth",
    1600,
  );
  await expect(page.locator(".editor img")).toHaveJSProperty(
    "naturalHeight",
    1200,
  );
  await page
    .getByRole("button", { name: "Сохранить рецепт", exact: true })
    .first()
    .click();
  await expect(
    page.getByRole("heading", { name: "Фото с телефона", exact: true }),
  ).toBeVisible();
  await page.reload();
  await page
    .getByRole("button", { name: "Открыть Фото с телефона", exact: true })
    .click();
  await page.getByText("Фотографии · 1", { exact: true }).click();
  await expect(page.locator(".photo-gallery img")).toHaveJSProperty(
    "naturalWidth",
    1600,
  );
});
