import { it, expect } from "vitest";
import fs from "node:fs/promises";
import { aggregate, emptyLibrary, recipeRevision, uid } from "../src/domain";
import { previewImport } from "../src/exchange";
import { MemoryTransport, publication, reconcile } from "../src/sync";
import { library } from "./helpers";
it("sequential shopping contributions add exactly; independent copies never silently sum", async () => {
  const base = emptyLibrary();
  const transport = new MemoryTransport();
  const p = await publication(base, "a");
  await transport.publish(p);
  const a = structuredClone(base);
  a.shopping.push({
    id: uid(),
    name: "Мука",
    quantity: { kind: "number", value: "0.1", unit: "кг" },
    done: false,
  });
  const q = await publication(a, "a", p);
  await transport.publish(q, p.id);
  expect((await reconcile(base, p, await transport.read())).kind).toBe("pull");
  const b = structuredClone(a);
  b.shopping.push({
    id: uid(),
    name: "мука",
    quantity: { kind: "number", value: "0.2", unit: "кг" },
    done: false,
  });
  expect(aggregate(b.shopping)[0].quantity).toEqual({
    kind: "number",
    value: "0.3",
    unit: "кг",
  });
  const r = await publication(b, "b", q);
  await transport.publish(r, q.id);
  const independent = structuredClone(a);
  independent.shopping[0].done = true;
  expect((await reconcile(independent, q, await transport.read())).kind).toBe(
    "conflict",
  );
  expect(independent.shopping).toHaveLength(1);
  expect(b.shopping[1].done).toBe(false);
  expect(
    transport.remote.publications.find((p) => p.id === r.id)?.library.shopping,
  ).toHaveLength(2);
});
it("deletion propagates to an unchanged client but conflicts with a new note", async () => {
  const l = await library(),
    base = await publication(l, "a"),
    transport = new MemoryTransport();
  await transport.publish(base);
  const deleted = structuredClone(l);
  deleted.recipes = [];
  const p = await publication(deleted, "a", base);
  await transport.publish(p, base.id);
  expect((await reconcile(l, base, await transport.read())).kind).toBe("pull");
  const edited = structuredClone(l);
  edited.recipes[0].notes.push({ id: uid(), text: "Новый опыт" });
  edited.recipes[0].revision = await recipeRevision(edited.recipes[0]);
  expect((await reconcile(edited, base, await transport.read())).kind).toBe(
    "conflict",
  );
  expect(edited.recipes[0].notes[0].text).toBe("Новый опыт");
});
it("same package on two proven-base offline clients produces equivalent states and no duplicate IDs", async () => {
  const base = emptyLibrary();
  const source = await fs.readFile("fixtures/01-title-only.json", "utf8");
  const a = (await previewImport(source, base, async () => undefined)).result,
    b = (
      await previewImport(source, structuredClone(base), async () => undefined)
    ).result;
  const original = await publication(base, "base"),
    p = await publication(a, "a", original);
  const remote = { head: p.id, publications: [original, p], complete: true };
  expect((await reconcile(b, original, remote)).kind).toBe("same");
  expect(a.recipes).toHaveLength(1);
  b.recipes[0].notes.push({ id: uid(), text: "Локальное дополнение" });
  b.recipes[0].revision = await recipeRevision(b.recipes[0]);
  expect((await reconcile(b, original, remote)).kind).toBe("conflict");
});
it("listing order cannot turn a concurrent branch into a sequential update", async () => {
  const l = await library(),
    base = await publication(l, "base");
  const a = structuredClone(l),
    b = structuredClone(l);
  a.shopping.push({ id: uid(), name: "A", done: false });
  b.shopping.push({ id: uid(), name: "B", done: false });
  const p = await publication(a, "a", base),
    q = await publication(b, "b", base);
  for (const publications of [
    [base, p, q],
    [q, base, p],
    [p, q, base],
  ])
    expect(
      (await reconcile(a, p, { head: p.id, publications, complete: true }))
        .kind,
    ).toBe("conflict");
});
