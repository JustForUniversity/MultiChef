import { afterEach, it, expect } from "vitest";
import { AppDB, load, mutate, commit, Changed } from "../src/store";
import { initializeReplica, attachCloud, syncCloud } from "../src/cloud-sync";
import { bulkShopping } from "../src/shopping";
import { uid, canonical } from "../src/domain";
import type { Entry } from "../src/domain";
import { DropboxAPI } from "./dropbox-memory";
import {
  mergeRevisions,
  recordChanges,
  project,
  objectConflicts,
} from "../src/replica";
const databases: AppDB[] = [];
const database = () => {
  const d = new AppDB("bulk-shopping-" + uid());
  databases.push(d);
  return d;
};
const entry = (name = "Молоко"): Entry => ({
  id: uid(),
  name,
  quantity: { kind: "number", value: "0.5", unit: "л" },
  done: false,
  source: { recipeId: uid(), ingredientId: uid(), title: "Каша" },
});
afterEach(async () => {
  for (const d of databases.splice(0)) {
    d.close();
    await d.delete();
  }
});
it("publishes bulk completion and tombstones for every contribution, including aggregated items, to another replica", async () => {
  const a = database(),
    b = database(),
    api = new DropboxAPI();
  await initializeReplica(a);
  await mutate(
    (s) => {
      s.library.shopping = [entry(), entry(), entry("Яйца")];
    },
    undefined,
    a,
  );
  await attachCloud(api.transport(), undefined, a);
  await syncCloud(api.transport(), a);
  await attachCloud(api.transport(), (await api.transport().folders())[0], b);
  await syncCloud(api.transport(), b);
  const before = (await load(a)).library.shopping;
  await bulkShopping(before, "complete", a);
  expect((await load(a)).library.shopping).toEqual(
    before.map((e) => ({ ...e, done: true })),
  );
  await syncCloud(api.transport(), a);
  await syncCloud(api.transport(), b);
  expect((await load(b)).library.shopping.every((e) => e.done)).toBe(true);
  await bulkShopping((await load(b)).library.shopping, "clear", b);
  await syncCloud(api.transport(), b);
  await syncCloud(api.transport(), a);
  expect((await load(a)).library.shopping).toEqual([]);
  expect((await load(b)).library.shopping).toEqual([]);
  // Every original position remains in the causal history as a deletion.
  const state = await load(a);
  expect(
    before.every((e) =>
      Object.values(state.replica!.revisions).some(
        (r) => r.object === `shopping:${e.id}` && r.value === null,
      ),
    ),
  ).toBe(true);
});
it("retains new arrivals and atomically refuses to clear entries edited after the user saw them", async () => {
  const a = database();
  await initializeReplica(a);
  await mutate(
    (s) => {
      s.library.shopping = [entry(), entry("Хлеб")];
    },
    undefined,
    a,
  );
  const observed = (await load(a)).library.shopping;
  const added = entry("Яблоки");
  await mutate(
    (s) => {
      s.library.shopping.push(added);
    },
    undefined,
    a,
  );
  await bulkShopping(observed, "complete", a);
  const done = (await load(a)).library.shopping;
  expect(done.find((e) => e.id === added.id)?.done).toBe(false);
  const clearing = done.filter((e) => e.id !== added.id);
  await mutate(
    (s) => {
      s.library.shopping.find((e) => e.id === clearing[0].id)!.quantity = {
        kind: "text",
        text: "ещё две бутылки",
      };
    },
    undefined,
    a,
  );
  const changed = await load(a);
  await expect(bulkShopping(clearing, "clear", a)).rejects.toBeInstanceOf(
    Changed,
  );
  expect(await load(a)).toEqual(changed);
  await bulkShopping(
    changed.library.shopping.filter((e) => e.id !== added.id),
    "clear",
    a,
  );
  expect((await load(a)).library.shopping).toEqual([added]);
});
it("never partly applies a bulk operation containing a conflicted position", async () => {
  const a = database();
  await initializeReplica(a);
  await mutate(
    (s) => {
      s.library.shopping = [entry(), entry("Хлеб")];
    },
    undefined,
    a,
  );
  const initial = await load(a),
    left = structuredClone(initial.replica!),
    right = structuredClone(initial.replica!);
  const l = structuredClone(initial.library),
    r = structuredClone(initial.library);
  l.shopping[1].name = "Хлеб A";
  r.shopping[1].name = "Хлеб B";
  await recordChanges(left, initial.library, l);
  await recordChanges(right, initial.library, r);
  initial.replica = await mergeRevisions(left, Object.values(right.revisions));
  initial.library = project(initial.replica);
  await commit(initial, initial.version, [], a, { replicaOnly: true });
  const conflicted = await load(a);
  expect(objectConflicts(conflicted.replica!)).toHaveLength(1);
  await expect(
    bulkShopping(conflicted.library.shopping, "complete", a),
  ).rejects.toThrow("Сначала разрешите конфликт");
  expect(canonical(await load(a))).toBe(canonical(conflicted));
  await expect(
    bulkShopping(conflicted.library.shopping, "clear", a),
  ).rejects.toThrow("Сначала разрешите конфликт");
  expect(canonical(await load(a))).toBe(canonical(conflicted));
});
