import { expect, it } from "vitest";
import { emptyLibrary, recipeRevision, uid } from "../src/domain";
import {
  exportRecipes,
  previewImport,
  strictJSON,
  imageBlob,
  decode64,
  decodeUTF8,
} from "../src/exchange";
import { library, pkg, png } from "./helpers";
const missing = async () => undefined;
it("rejects invalid UTF-8 rather than replacing recipe text silently", () => {
  expect(() =>
    decodeUTF8(new Uint8Array([123, 34, 255, 34, 58, 49, 125])),
  ).toThrow("UTF-8");
  expect(decodeUTF8(new TextEncoder().encode("Гречка"))).toBe("Гречка");
});
it("accepts title-only create and receipts prevent replay after later editing", async () => {
  const l = emptyLibrary();
  const p = pkg([
    { op: "create", recipeId: uid(), fields: { title: "Гречка" } },
  ]);
  const preview = await previewImport(JSON.stringify(p), l, missing);
  expect(preview.result.recipes[0].actions).toEqual([]);
  const changed = preview.result;
  changed.recipes[0].title = "Гречка новая";
  changed.recipes[0].revision = await recipeRevision(changed.recipes[0]);
  const repeat = await previewImport(JSON.stringify(p), changed, missing);
  expect(repeat.duplicate).toBe(true);
  expect(repeat.result.recipes[0].title).toBe("Гречка новая");
  p.operations[0].fields.title = "Подмена";
  await expect(
    previewImport(JSON.stringify(p), changed, missing),
  ).rejects.toThrow("другим содержимым");
});
it("update omission preserves fields while [] clears, and rejects stale revision", async () => {
  const l = await library();
  const r = l.recipes[0];
  r.notes = [{ id: uid(), text: "Не забыть" }];
  r.tags = ["Завтрак"];
  r.revision = await recipeRevision(r);
  const p = pkg([
    {
      op: "update",
      recipeId: r.id,
      baseRevision: r.revision,
      fields: { description: "Новое", tags: [] },
    },
  ]);
  const result = (await previewImport(JSON.stringify(p), l, missing)).result;
  expect(result.recipes[0].notes).toEqual(r.notes);
  expect(result.recipes[0].tags).toEqual([]);
  p.packageId = uid();
  await expect(
    previewImport(JSON.stringify(p), result, missing),
  ).rejects.toThrow("изменился");
});
it("validates the whole package without mutating any recipe", async () => {
  const l = await library();
  const before = structuredClone(l);
  const p = pkg([
    { op: "create", recipeId: uid(), fields: { title: "OK" } },
    {
      op: "update",
      recipeId: l.recipes[0].id,
      baseRevision: l.recipes[0].revision,
      fields: {
        actions: [
          {
            id: uid(),
            text: "Сбой",
            dependencies: [{ actionId: uid(), event: "finish" }],
          },
        ],
      },
    },
  ]);
  await expect(previewImport(JSON.stringify(p), l, missing)).rejects.toThrow(
    "неизвестный",
  );
  expect(l).toEqual(before);
});
it("rejects duplicate keys/operations, unknown fields/version and invalid image", async () => {
  expect(() => strictJSON('{"x":1,"x":2}')).toThrow();
  const l = await library();
  const p = pkg([
    { op: "create", recipeId: uid(), fields: { title: "Новый" } },
  ]);
  p.operations.push(p.operations[0]);
  await expect(previewImport(JSON.stringify(p), l, missing)).rejects.toThrow(
    "несколько",
  );
  await expect(
    previewImport(JSON.stringify({ ...p, schemaVersion: 2 }), l, missing),
  ).rejects.toThrow("формат");
  p.operations = [p.operations[0]];
  await expect(
    previewImport(JSON.stringify({ ...p, unknown: true }), l, missing),
  ).rejects.toThrow("формат");
  p.operations[0].fields.photos = [
    {
      id: uid(),
      mime: "image/png",
      dataBase64: btoa("<script>alert(1)</script>"),
    },
  ];
  await expect(previewImport(JSON.stringify(p), l, missing)).rejects.toThrow(
    "MIME",
  );
});
it("export roundtrip preserves revision, excludes photos explicitly, records no-op receipt", async () => {
  const l = await library();
  const p = await exportRecipes(l.recipes, missing);
  expect(p.operations[0].fields).not.toHaveProperty("photos");
  const result = await previewImport(JSON.stringify(p), l, missing);
  expect(result.changes[0].status).toBe("Без изменений");
  expect(result.result.receipts[p.packageId]).toBeTruthy();
  expect(
    (await previewImport(JSON.stringify(p), result.result, missing)).duplicate,
  ).toBe(true);
});
it("rejects IDs belonging only to rejected branches", async () => {
  const l = await library();
  const p = pkg([
    { op: "create", recipeId: uid(), fields: { title: "Новый" } },
  ]);
  l.rejected[p.packageId] = ["known"];
  await expect(previewImport(JSON.stringify(p), l, missing)).rejects.toThrow(
    "другой версии",
  );
});
it("rejects excessive image dimensions before attempting bitmap allocation", async () => {
  const bytes = decode64(png);
  new DataView(bytes.buffer).setUint32(16, 1000000);
  await expect(imageBlob(bytes, "image/png")).rejects.toThrow(
    "слишком большое",
  );
});
