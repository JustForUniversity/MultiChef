import { expect, it } from "vitest";
import { emptyLibrary, recipeRevision, uid } from "../src/domain";
import type { Library } from "../src/domain";
import {
  seed,
  recordChanges,
  project,
  mergeRevisions,
  heads,
  objectConflicts,
  resolveObject,
  restoreObject,
  trash,
  clearTrash,
  checkGraph,
  revision,
} from "../src/replica";
import { recipe } from "./helpers";
async function change(
  base: Awaited<ReturnType<typeof seed>>,
  fn: (l: Library) => void,
) {
  const replica = structuredClone(base),
    before = project(replica),
    after = structuredClone(before);
  fn(after);
  for (const r of after.recipes) r.revision = await recipeRevision(r);
  await recordChanges(replica, before, after);
  return replica;
}
async function setup() {
  const l = emptyLibrary();
  l.recipes = [await recipe("Первый"), await recipe("Второй")];
  return { l, base: await seed(l) };
}
it("merges independent recipe/shopping changes, irrespective of delivery order or duplicates", async () => {
  const { l, base } = await setup();
  const a = await change(base, (l) => {
    l.recipes[0].description = "На первом телефоне";
  });
  const b = await change(base, (l) => {
    l.recipes[1].description = "На втором телефоне";
    l.shopping.push({ id: uid(), name: "Молоко", done: false });
  });
  const ar = Object.values(a.revisions),
    br = Object.values(b.revisions);
  const x = await mergeRevisions(await mergeRevisions(base, ar), br);
  const y = await mergeRevisions(
    await mergeRevisions(base, [...br].reverse()),
    [...ar].reverse(),
  );
  expect(project(x)).toEqual(project(y));
  expect(project(await mergeRevisions(x, [...ar, ...br, ...ar]))).toEqual(
    project(x),
  );
  expect(objectConflicts(x)).toHaveLength(0);
  expect(project(x).recipes.every((r) => r.description)).toBe(true);
  expect(
    project(x)
      .recipes.map((r) => r.id)
      .sort(),
  ).toEqual(l.recipes.map((r) => r.id).sort());
});
it("tracks sequential edits and equivalent concurrent edits without false conflicts, preserving both causal branches", async () => {
  const { base } = await setup();
  const a = await change(base, (l) => {
    l.recipes[0].title = "Одинаково";
  });
  const b = await change(base, (l) => {
    l.recipes[0].title = "Промежуточно";
  });
  const c = await change(b, (l) => {
    l.recipes[0].title = "Одинаково";
  });
  const merged = await mergeRevisions(a, Object.values(c.revisions));
  expect(objectConflicts(merged)).toHaveLength(0);
  const next = await change(merged, (l) => {
    l.recipes[0].description = "Новая правка";
  });
  const rows = heads(next).get(`recipe:${project(next).recipes[0].id}`)!;
  expect(rows).toHaveLength(1);
  expect(rows[0].parents).toHaveLength(2);
});
it("retains edit/delete conflicts and blocks ordinary edits only on that object", async () => {
  const { base } = await setup();
  const id = project(base).recipes[0].id;
  const a = await change(base, (l) => {
    l.recipes = l.recipes.filter((r) => r.id !== id);
  });
  const b = await change(base, (l) => {
    l.recipes.find((r) => r.id === id)!.title = "Правка в офлайне";
  });
  const x = await mergeRevisions(a, Object.values(b.revisions));
  expect(objectConflicts(x)).toHaveLength(1);
  expect(project(x).recipes.find((r) => r.id === id)?.title).toBe(
    "Правка в офлайне",
  );
  await expect(
    change(x, (l) => {
      l.recipes.find((r) => r.id === id)!.title = "Нельзя";
    }),
  ).rejects.toThrow("разрешите конфликт");
  const y = await change(x, (l) => {
    l.recipes.find((r) => r.id !== id)!.title = "Можно";
  });
  expect(project(y).recipes.some((r) => r.title === "Можно")).toBe(true);
});
it("does not resurrect deleted objects on an arbitrarily old replica and restores explicitly as a new descendant", async () => {
  const { base } = await setup();
  const id = project(base).recipes[0].id;
  let current = base;
  for (let i = 0; i < 80; i++)
    current = await change(current, (l) => {
      l.recipes.find((r) => r.id === id)!.description = `Правка ${i}`;
    });
  current = await change(current, (l) => {
    l.recipes = l.recipes.filter((r) => r.id !== id);
  });
  const x = await mergeRevisions(
    base,
    Object.values(current.revisions).reverse(),
  );
  expect(project(x).recipes.some((r) => r.id === id)).toBe(false);
  expect(objectConflicts(x)).toHaveLength(0);
  expect(trash(x)).toHaveLength(1);
  const restored = await restoreObject(x, `recipe:${id}`);
  expect(project(restored).recipes.find((r) => r.id === id)?.description).toBe(
    "Правка 79",
  );
  expect(trash(restored)).toHaveLength(0);
  expect(
    objectConflicts(
      await mergeRevisions(current, Object.values(restored.revisions)),
    ),
  ).toHaveLength(0);
});
it("resolution observes exact heads; late edits and divergent concurrent resolutions reopen a conflict", async () => {
  const { base } = await setup();
  const id = project(base).recipes[0].id,
    key = `recipe:${id}` as const;
  const a = await change(base, (l) => {
    l.recipes[0].title = "A";
  });
  const b = await change(base, (l) => {
    l.recipes[0].title = "B";
  });
  const x = await mergeRevisions(a, Object.values(b.revisions));
  const rows = heads(x).get(key)!,
    observed = rows.map((r) => r.id);
  const resolvedA = await resolveObject(x, key, rows[0].id, observed);
  const resolvedB = await resolveObject(x, key, rows[1].id, observed);
  expect(objectConflicts(resolvedA)).toHaveLength(0);
  expect(
    objectConflicts(
      await mergeRevisions(resolvedA, Object.values(resolvedB.revisions)),
    ),
  ).toHaveLength(1);
  const late = await change(base, (l) => {
    l.recipes[0].title = "C";
  });
  const lateMerged = await mergeRevisions(
    resolvedA,
    Object.values(late.revisions),
  );
  expect(objectConflicts(lateMerged)).toHaveLength(1);
  await expect(
    resolveObject(lateMerged, key, rows[0].id, observed),
  ).rejects.toThrow("новая версия");
});
it("rejects unknown ancestry, wrong-object parents, modified payloads and invalid domain data atomically", async () => {
  const { base } = await setup(),
    before = structuredClone(base);
  const key = `recipe:${project(base).recipes[0].id}` as const;
  const unknown = await revision(key, ["a".repeat(64)], null);
  await expect(mergeRevisions(base, [unknown])).rejects.toThrow(
    "предшествующей",
  );
  const parent = heads(base).get(key)![0];
  const wrong = await revision(
    `recipe:${project(base).recipes[1].id}`,
    [parent.id],
    null,
  );
  await expect(mergeRevisions(base, [wrong])).rejects.toThrow(
    "другого объекта",
  );
  await expect(
    mergeRevisions(base, [{ ...parent, value: null }]),
  ).rejects.toThrow("Повреждена");
  const invalid = await revision(key, [parent.id], {
    ...project(base).recipes[0],
    title: "",
  });
  await expect(mergeRevisions(base, [invalid])).rejects.toThrow();
  expect(base).toEqual(before);
  await checkGraph(base);
});
it("joins import protection monotonically and retains both concurrent receipt hashes without a user conflict", async () => {
  const { base } = await setup(),
    id = uid(),
    hashA = "a".repeat(64),
    hashB = "b".repeat(64);
  const a = await change(base, (l) => {
    l.receipts[id] = hashA;
  });
  const b = await change(base, (l) => {
    l.receipts[id] = hashB;
    l.rejected[id] = ["c".repeat(64)];
  });
  const ab = await mergeRevisions(a, Object.values(b.revisions)),
    ba = await mergeRevisions(b, Object.values(a.revisions));
  expect(project(ab)).toEqual(project(ba));
  expect(objectConflicts(ab)).toHaveLength(0);
  const l = project(ab);
  expect(new Set([l.receipts[id], ...l.rejected[id]])).toEqual(
    new Set([hashA, hashB, "c".repeat(64)]),
  );
  const restored = await change(ab, (l) => {
    delete l.receipts[id];
    delete l.rejected[id];
  });
  expect(project(restored).rejected[id]).toEqual([
    hashA,
    hashB,
    "c".repeat(64),
  ]);
});

it("clears user-facing trash while preserving history, merges idempotently and never revives from an old replica", async () => {
  const { base } = await setup();
  const deleted = await change(base, (l) => {
    l.recipes = [];
  });
  const observed = trash(deleted);
  expect(observed).toHaveLength(2);
  const cleared = await clearTrash(deleted, observed);
  expect(trash(cleared)).toEqual([]);
  expect(project(cleared).recipes).toEqual([]);
  for (const [id, r] of Object.entries(deleted.revisions))
    expect(cleared.revisions[id]).toEqual(r);
  const independent = await clearTrash(deleted, observed);
  expect(Object.keys(cleared.revisions).sort()).toEqual(
    Object.keys(independent.revisions).sort(),
  );
  const replayed = await mergeRevisions(cleared, Object.values(base.revisions));
  expect(trash(replayed)).toEqual([]);
  expect(project(replayed).recipes).toEqual([]);
  await expect(restoreObject(replayed, observed[0].key)).rejects.toThrow(
    "больше не находится",
  );
  await checkGraph(replayed);
});
it("clears only observed deletions and rejects stale observations without mutating the replica", async () => {
  const { base } = await setup();
  const [first, second] = project(base).recipes;
  const deleted = await change(base, (l) => {
    l.recipes = l.recipes.filter((r) => r.id !== first.id);
  });
  const observed = trash(deleted);
  const moreDeleted = await change(deleted, (l) => {
    l.recipes = [];
  });
  const cleared = await clearTrash(moreDeleted, observed);
  expect(trash(cleared).map((item) => item.key)).toEqual([
    `recipe:${second.id}`,
  ]);
  const restored = await restoreObject(deleted, `recipe:${first.id}`);
  const before = structuredClone(restored);
  await expect(clearTrash(restored, observed)).rejects.toThrow(
    "Корзина изменилась",
  );
  expect(restored).toEqual(before);
  const againDeleted = await change(restored, (l) => {
    l.recipes = l.recipes.filter((r) => r.id !== first.id);
  });
  expect(trash(againDeleted)).toHaveLength(1);
  await expect(clearTrash(againDeleted, observed)).rejects.toThrow(
    "Корзина изменилась",
  );
});
it("keeps offline edits/restores as conflicts and a later independent deletion visible after an earlier clear", async () => {
  const { base } = await setup();
  const id = project(base).recipes[0].id;
  const deleted = await change(base, (l) => {
    l.recipes = l.recipes.filter((r) => r.id !== id);
  });
  const cleared = await clearTrash(deleted);
  const edited = await change(base, (l) => {
    l.recipes.find((r) => r.id === id)!.title = "Поздняя офлайн-правка";
  });
  const editMerged = await mergeRevisions(
    cleared,
    Object.values(edited.revisions),
  );
  expect(objectConflicts(editMerged)).toHaveLength(1);
  const offlineRestored = await restoreObject(deleted, `recipe:${id}`);
  expect(
    objectConflicts(
      await mergeRevisions(cleared, Object.values(offlineRestored.revisions)),
    ),
  ).toHaveLength(1);
  const laterDeleted = await change(edited, (l) => {
    l.recipes = l.recipes.filter((r) => r.id !== id);
  });
  const merged = await mergeRevisions(
    cleared,
    Object.values(laterDeleted.revisions),
  );
  expect(objectConflicts(merged)).toHaveLength(0);
  expect(trash(merged)).toHaveLength(1);
  expect(
    (trash(merged)[0].previous.value as import("../src/domain").Recipe).title,
  ).toBe("Поздняя офлайн-правка");
  expect(trash(await clearTrash(merged))).toEqual([]);
});
