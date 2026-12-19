import { afterEach, expect, it } from "vitest";
import { AppDB, load, mutate } from "../src/store";
import {
  addPoolItems,
  seedPools,
  updatePoolItem,
} from "../src/catalog-service";
import {
  defaultUnitText,
  poolCandidates,
  unitFor,
  withDefaultUnit,
} from "../src/catalog";
import { canonical, emptyLibrary, uid } from "../src/domain";
import { checkLibrary } from "../src/validation";
import {
  canonicalLibrary,
  checkGraph,
  heads,
  mergeRevisions,
  objectConflicts,
  project,
  resolveObject,
  restoreObject,
  trash,
} from "../src/replica";
import { attachCloud, initializeReplica, syncCloud } from "../src/cloud-sync";
import { createBackup, readBackup } from "../src/backup";
import { restoreBackup } from "../src/backup-service";
import { MemoryDrive } from "./memory-drive";
import { recipe } from "./helpers";
const databases: AppDB[] = [];
const database = () => {
  const d = new AppDB(`pool-${uid()}`);
  databases.push(d);
  return d;
};
afterEach(async () => {
  for (const d of databases.splice(0)) {
    d.close();
    await d.delete();
  }
});
async function pair() {
  const a = database(),
    b = database(),
    t = new MemoryDrive(() => "test");
  await initializeReplica(a);
  await attachCloud(t, undefined, a);
  await syncCloud(t, a);
  await attachCloud(t, (await t.folders())[0], b);
  await syncCloud(t, b);
  return { a, b, t };
}
async function exchange(a: AppDB, b: AppDB, t: MemoryDrive) {
  await syncCloud(t, a);
  await syncCloud(t, b);
  await syncCloud(t, a);
}

it("adds only explicitly, folds case/spacing, keeps synonyms and tag/product namespaces separate", async () => {
  const d = database();
  await initializeReplica(d);
  await mutate(
    (s) => {
      s.library.recipes = [{ ...structuredClone(fixture), tags: ["Ужин"] }];
      s.library.shopping = [{ id: uid(), name: "Молоко", done: false }];
    },
    undefined,
    d,
  );
  expect((await load(d)).library.tagPool).toBeUndefined();
  expect((await load(d)).library.productPool).toBeUndefined();
  await addPoolItems(
    "product",
    [
      { name: "  Молоко   цельное ", defaultUnit: " мл " },
      { name: "молоко цельное", defaultUnit: "л" },
      { name: "Томат" },
      { name: "Помидор" },
    ],
    d,
  );
  await addPoolItems("tag", [{ name: "Молоко цельное" }], d);
  const l = (await load(d)).library;
  expect(l.productPool).toHaveLength(3);
  expect(
    l.productPool?.find((p) => p.name === "Молоко цельное")?.defaultUnit,
  ).toBe("мл");
  expect(l.tagPool?.[0].id).not.toBe(
    l.productPool?.find((p) => p.name === "Молоко цельное")?.id,
  );
});
it("uses optional default units only for bare numeric quantities, respecting explicit units and free text", () => {
  expect(withDefaultUnit(" 1,5 ", "кг")).toEqual({
    kind: "number",
    value: "1.5",
    unit: "кг",
  });
  expect(withDefaultUnit("200 мл", "кг")).toEqual({
    kind: "number",
    value: "200",
    unit: "мл",
  });
  expect(withDefaultUnit("по вкусу", "г")).toEqual({
    kind: "text",
    text: "по вкусу",
  });
  expect(withDefaultUnit("", "г")).toBeUndefined();
  expect(withDefaultUnit("2")).toEqual({
    kind: "number",
    value: "2",
    unit: "",
  });
});
it("previews initial candidates without changing data and infers units only when unambiguous", async () => {
  const l = emptyLibrary();
  l.recipes = [
    {
      ...structuredClone(fixture),
      tags: [" Ужин ", "ужин", "С запятой, нельзя"],
      ingredients: [
        {
          id: uid(),
          name: "  Мука ",
          quantity: { kind: "number", value: "2", unit: "кг" },
        },
        {
          id: uid(),
          name: "Молоко",
          quantity: { kind: "number", value: "100", unit: "мл" },
        },
      ],
    },
  ];
  l.shopping = [
    {
      id: uid(),
      name: "МОЛОКО",
      quantity: { kind: "number", value: "1", unit: "л" },
      done: false,
    },
  ];
  const before = canonical(l),
    preview = poolCandidates(l);
  expect(canonical(l)).toBe(before);
  expect(preview.tags).toEqual([{ name: "Ужин" }]);
  expect(preview.products).toEqual([
    { name: "Молоко" },
    { name: "Мука", defaultUnit: "кг" },
  ]);
  expect(preview.skipped).toEqual(["С запятой, нельзя"]);
  const d = database();
  await initializeReplica(d);
  await seedPools(preview, d);
  await seedPools(preview, d);
  expect((await load(d)).library.productPool).toHaveLength(2);
  expect(poolCandidates((await load(d)).library).products).toHaveLength(0);
});
it("rejects invalid pool data atomically before modifying either pool", async () => {
  const d = database();
  await initializeReplica(d);
  const before = await load(d);
  await expect(
    seedPools(
      {
        tags: [{ name: "Ужин" }],
        products: [{ name: "Мука", defaultUnit: "x".repeat(31) }],
      },
      d,
    ),
  ).rejects.toThrow("Единица");
  expect(await load(d)).toEqual(before);
  await expect(addPoolItems("tag", [{ name: "два,тега" }], d)).rejects.toThrow(
    "запятых",
  );
  await expect(
    checkLibrary({
      ...emptyLibrary(),
      productPool: [{ id: uid(), name: "Неверный", defaultUnit: " " }],
    }),
  ).rejects.toThrow();
});
it("renames/removes pool items without rewriting recipe revisions or purchase snapshots, and can reuse the old name", async () => {
  const d = database();
  await initializeReplica(d);
  await addPoolItems("product", [{ name: "Мука", defaultUnit: "г" }], d);
  await addPoolItems("tag", [{ name: "Ужин" }], d);
  await mutate(
    (s) => {
      s.library.recipes = [
        {
          ...structuredClone(fixture),
          tags: ["Ужин"],
          ingredients: [
            {
              id: uid(),
              name: "Мука",
              quantity: { kind: "number", value: "200", unit: "г" },
            },
          ],
        },
      ];
      s.library.shopping = [
        {
          id: uid(),
          name: "Мука",
          quantity: { kind: "number", value: "1", unit: "кг" },
          done: false,
        },
      ];
    },
    undefined,
    d,
  );
  const before = await load(d),
    p = before.library.productPool![0],
    tag = before.library.tagPool![0];
  await updatePoolItem(
    "product",
    p,
    { name: "Пшеничная мука", defaultUnit: "кг" },
    d,
  );
  await updatePoolItem("tag", tag, undefined, d);
  await addPoolItems("product", [{ name: "Мука" }], d);
  const after = await load(d);
  expect(after.library.recipes).toEqual(before.library.recipes);
  expect(after.library.shopping).toEqual(before.library.shopping);
  expect(after.library.productPool).toHaveLength(2);
  expect(
    after.library.productPool?.find((x) => x.name === "Мука")?.id,
  ).not.toBe(p.id);
  expect(after.library.tagPool || []).toHaveLength(0);
});
it("guards stale edits/removals and duplicate rename targets while permitting unrelated changes", async () => {
  const d = database();
  await initializeReplica(d);
  await addPoolItems("product", [{ name: "Мука" }, { name: "Соль" }], d);
  const p = (await load(d)).library.productPool!.find(
    (p) => p.name === "Мука",
  )!;
  await addPoolItems("tag", [{ name: "Ужин" }], d);
  await updatePoolItem("product", p, { name: "Мука", defaultUnit: "кг" }, d);
  const current = (await load(d)).library.productPool!.find(
    (x) => x.id === p.id,
  )!;
  await expect(updatePoolItem("product", p, undefined, d)).rejects.toThrow(
    "другой вкладке",
  );
  await expect(
    updatePoolItem("product", current, { name: " соль " }, d),
  ).rejects.toThrow("уже есть");
  expect(
    (await load(d)).library.productPool!.find((x) => x.id === p.id),
  ).toEqual(current);
});
it("synchronizes independent offline pool additions and folds concurrent identical names without false conflicts", async () => {
  const { a, b, t } = await pair();
  await addPoolItems(
    "product",
    [
      { name: "Молоко", defaultUnit: "мл" },
      { name: "Мука", defaultUnit: "г" },
    ],
    a,
  );
  await addPoolItems(
    "product",
    [{ name: " молоко ", defaultUnit: "МЛ" }, { name: "Соль" }],
    b,
  );
  await addPoolItems("tag", [{ name: "Ужин" }], b);
  await exchange(a, b, t);
  const sa = await load(a),
    sb = await load(b);
  expect(canonicalLibrary(sa.library)).toBe(canonicalLibrary(sb.library));
  expect(sa.library.productPool).toHaveLength(3);
  expect(sa.library.tagPool).toHaveLength(1);
  expect(objectConflicts(sa.replica!)).toHaveLength(0);
  await checkGraph(sa.replica!);
});
it("retains conflicting default units, locks that pool item and resolves with observed revisions", async () => {
  const { a, b, t } = await pair();
  await addPoolItems("product", [{ name: "Мука", defaultUnit: "г" }], a);
  await addPoolItems("product", [{ name: "Мука", defaultUnit: "кг" }], b);
  await exchange(a, b, t);
  const s = await load(a),
    p = s.library.productPool![0],
    key = `product:${p.id}` as const;
  expect(objectConflicts(s.replica!)).toHaveLength(1);
  await expect(
    updatePoolItem("product", p, { name: "Мука", defaultUnit: "л" }, a),
  ).rejects.toThrow("разрешите конфликт");
  const rows = heads(s.replica!).get(key)!;
  const resolved = await resolveObject(
    s.replica!,
    key,
    rows[0].id,
    rows.map((r) => r.id),
  );
  expect(objectConflicts(resolved)).toHaveLength(0);
  await checkGraph(resolved);
});
it("does not resurrect deleted pool items from old peers; offline rename/delete remains an explicit conflict", async () => {
  const { a, b, t } = await pair();
  await addPoolItems("product", [{ name: "Мука" }], a);
  await exchange(a, b, t);
  const s = await load(a),
    p = s.library.productPool![0];
  await updatePoolItem("product", p, undefined, a);
  const deleted = (await load(a)).replica!;
  expect(
    project(await mergeRevisions(deleted, Object.values(s.replica!.revisions)))
      .productPool || [],
  ).toHaveLength(0);
  await updatePoolItem("product", p, { name: "Мука пшеничная" }, b);
  await exchange(a, b, t);
  expect(objectConflicts((await load(a)).replica!)).toHaveLength(1);
  const item = trash(deleted)[0];
  const restored = await restoreObject(deleted, item.key);
  expect(project(restored).productPool?.[0].name).toBe("Мука");
});
it("round-trips pools, deletions and unresolved pool variants through ZIP backup and restore", async () => {
  const { a, b, t } = await pair();
  await addPoolItems("product", [{ name: "Мука", defaultUnit: "г" }], a);
  await addPoolItems("product", [{ name: "Мука", defaultUnit: "кг" }], b);
  await addPoolItems("tag", [{ name: "Ужин" }], a);
  await exchange(a, b, t);
  const tag = (await load(a)).library.tagPool![0];
  await updatePoolItem("tag", tag, undefined, a);
  const s = await load(a),
    bytes = await createBackup(s, async () => undefined),
    restored = await readBackup(bytes);
  expect(canonicalLibrary(restored.active)).toBe(canonicalLibrary(s.library));
  expect(objectConflicts(restored.replica!)).toHaveLength(1);
  expect(trash(restored.replica!)).toHaveLength(1);
  const c = database(),
    initial = await load(c);
  await restoreBackup(restored, initial.version, c);
  expect(canonicalLibrary((await load(c)).library)).toBe(
    canonicalLibrary(s.library),
  );
});
it("preserves old canonical libraries and accepts old backups without inventing pools", async () => {
  const d = database();
  await initializeReplica(d);
  const s = await load(d);
  expect(canonicalLibrary({ ...s.library, tagPool: [], productPool: [] })).toBe(
    canonicalLibrary(s.library),
  );
  const restored = await readBackup(
    await createBackup(s, async () => undefined),
  );
  expect(restored.active.tagPool).toBeUndefined();
  expect(restored.active.productPool).toBeUndefined();
});
const fixture = await recipe();

it("does not infer units from conflicted or ambiguous product names", () => {
  const l = emptyLibrary(),
    a = { id: uid(), name: "Мука", defaultUnit: "г" };
  l.productPool = [a];
  expect(unitFor(l, "мука", new Set([a.id]))).toBeUndefined();
  l.productPool.push({ id: uid(), name: "МУКА", defaultUnit: "кг" });
  expect(unitFor(l, "Мука")).toBeUndefined();
});

it("preserves exact quantity input while appending an optional unit", () => {
  expect(defaultUnitText("1,50 кг", "г")).toBe("1,50 кг");
  expect(defaultUnitText("1,50", "г")).toBe("1,50 г");
  expect(defaultUnitText("1,50")).toBe("1,50");
});
