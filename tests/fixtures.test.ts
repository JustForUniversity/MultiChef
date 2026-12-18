import { expect, it } from "vitest";
import fs from "node:fs/promises";
import { emptyLibrary } from "../src/domain";
import { previewImport } from "../src/exchange";
const read = (file: string) => fs.readFile("fixtures/" + file, "utf8");
it("ships valid full/minimal/batch fixtures and updates based on the real canonical revision", async () => {
  for (const file of ["01-title-only.json", "02-full.json", "03-batch.json"])
    expect(
      (
        await previewImport(
          await read(file),
          emptyLibrary(),
          async () => undefined,
        )
      ).result.recipes.length,
    ).toBeGreaterThan(0);
  const full = await previewImport(
    await read("02-full.json"),
    emptyLibrary(),
    async () => undefined,
  );
  const r = full.result.recipes[0];
  const result = await previewImport(
    await read("04-update-actions.json"),
    full.result,
    async () => undefined,
  );
  expect(result.result.recipes[0].actions[0].text).toContain(
    "проверить уровень жидкости",
  );
  expect(result.result.recipes[0].photos).toEqual(r.photos);
  const clear = await previewImport(
    await read("05-clear-tags.json"),
    full.result,
    async () => undefined,
  );
  expect(clear.result.recipes[0].tags).toEqual([]);
  expect(clear.result.recipes[0].notes).toEqual(r.notes);
});
it("rejects every documented negative fixture without changing the initial library", async () => {
  const full = await previewImport(
    await read("02-full.json"),
    emptyLibrary(),
    async () => undefined,
  );
  const before = structuredClone(full.result);
  for (const file of (await fs.readdir("fixtures")).filter((f) =>
    f.startsWith("invalid-"),
  )) {
    await expect(
      previewImport(await read(file), full.result, async () => undefined),
      file,
    ).rejects.toThrow();
    expect(full.result, file).toEqual(before);
  }
});
