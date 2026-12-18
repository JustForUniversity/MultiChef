import { expect, it } from "vitest";
import { emptyLibrary, uid } from "../src/domain";
import { MemoryTransport, publication, reconcile } from "../src/sync";
import { library, recipe } from "./helpers";
it("sequential A→B→A handles same, push, pull and independent conflicts", async () => {
  const l = await library(),
    t = new MemoryTransport();
  expect((await reconcile(l, undefined, await t.read())).kind).toBe("push");
  const p = await publication(l, "a");
  await t.publish(p);
  expect(
    (await reconcile(emptyLibrary(), undefined, await t.read())).kind,
  ).toBe("pull");
  const b = structuredClone(l);
  b.recipes.push(await recipe("Гуляш"));
  const q = await publication(b, "b", p);
  await t.publish(q, p.id);
  expect((await reconcile(l, p, await t.read())).kind).toBe("pull");
  expect((await reconcile(b, q, await t.read())).kind).toBe("same");
  const a = structuredClone(l);
  a.recipes.push(await recipe("Суп"));
  expect((await reconcile(a, p, await t.read())).kind).toBe("conflict");
});
it("a late losing publication reopens a conflict after prior acknowledgement", async () => {
  const l = await library(),
    t = new MemoryTransport();
  const base = await publication(l, "a");
  await t.publish(base);
  const left = structuredClone(l),
    right = structuredClone(l);
  left.recipes.push(await recipe("A"));
  right.recipes = [];
  const p = await publication(left, "a", base),
    q = await publication(right, "b", base);
  await t.publish(p, base.id);
  expect((await reconcile(left, p, await t.read())).kind).toBe("same");
  await t.publish(q, base.id);
  expect((await reconcile(left, p, await t.read())).kind).toBe("conflict");
  expect(t.remote.publications).toHaveLength(3);
});
it("uncertain publish retries same immutable packet without duplication", async () => {
  const t = new MemoryTransport();
  const p = await publication(await library(), "a");
  t.failAfterPublish = true;
  await expect(t.publish(p)).rejects.toThrow();
  t.failAfterPublish = false;
  await t.publish(p);
  expect(t.remote.publications).toHaveLength(1);
  await expect(t.publish({ ...p, contentHash: "different" })).rejects.toThrow(
    "занят",
  );
});
it("incomplete listings, corrupted contents and unknown lineage stop replacement", async () => {
  const l = await library(),
    p = await publication(l, "a");
  expect(
    (await reconcile(l, p, { complete: false, head: p.id, publications: [p] }))
      .kind,
  ).toBe("stop");
  const bad = structuredClone(p);
  bad.library.recipes = [];
  expect(
    (await reconcile(l, p, { complete: true, head: p.id, publications: [bad] }))
      .kind,
  ).toBe("stop");
  const other = await publication(await library(), "x");
  expect(
    (
      await reconcile(l, p, {
        complete: true,
        head: other.id,
        publications: [other],
      })
    ).kind,
  ).toBe("conflict");
});
it("bounded randomized concurrent schedules never overwrite a losing publication", async () => {
  let seed = 541;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  for (let run = 0; run < 60; run++) {
    const t = new MemoryTransport();
    const l = await library();
    const b = await publication(l, "base");
    await t.publish(b);
    const a = structuredClone(l),
      c = structuredClone(l);
    a.recipes[0].title = "a-" + uid();
    c.recipes[0].title = "b-" + uid();
    const p = await publication(a, "a", b),
      q = await publication(c, "b", b);
    const order = rand() < 0.5 ? [p, q] : [q, p];
    for (const x of order) await t.publish(x, b.id);
    expect(t.remote.publications.find((x) => x.id === p.id)?.library).toEqual(
      a,
    );
    expect(t.remote.publications.find((x) => x.id === q.id)?.library).toEqual(
      c,
    );
    expect((await reconcile(a, p, await t.read())).kind).toBe("conflict");
  }
});
