import { afterEach, expect, it } from "vitest";
import {
  AppDB,
  commit,
  initial,
  load,
  mutate,
  switchLibrary,
  deleteArchive,
  variant,
  persistDraft,
} from "../src/store";
import { emptyLibrary, startCooking, uid } from "../src/domain";
import { createBackup, readBackup, unpack } from "../src/backup";
import { imageBlob, decode64 } from "../src/exchange";
import { zipSync, strToU8, unzipSync } from "fflate";
import Dexie from "dexie";
import { png, recipe } from "./helpers";
const databases: AppDB[] = [];
const database = () => {
  const d = new AppDB("test-" + uid());
  databases.push(d);
  return d;
};
afterEach(async () => {
  for (const d of databases.splice(0)) {
    d.close();
    await d.delete();
  }
});
it("rejects stale writer and rolls back all writes on transaction failure", async () => {
  const d = database();
  const first = await load(d);
  const next = structuredClone(first);
  next.library.recipes.push(await recipe());
  await commit(next, first.version, [], d);
  await expect(commit(first, first.version, [], d)).rejects.toThrow(
    "другой вкладке",
  );
  const before = await load(d);
  d.blobs.hook("creating", () => {
    throw Error("QuotaExceededError");
  });
  await expect(
    commit(
      structuredClone(before),
      before.version,
      [{ hash: "bad", mime: "image/png", bytes: new Uint8Array([1]) }],
      d,
    ),
  ).rejects.toThrow("Quota");
  expect(await load(d)).toEqual(before);
});
it("retains cooking photos after recipe deletion and reclaims unreferenced blobs", async () => {
  const d = database();
  await load(d);
  const r = await recipe();
  const blob = await imageBlob(decode64(png), "image/png");
  r.photos = [{ id: uid(), mime: blob.mime, hash: blob.hash }];
  await mutate(
    (s) => {
      s.library.recipes = [r];
      s.cooking = startCooking(r, 1);
    },
    undefined,
    d,
    [blob],
  );
  await mutate(
    (s) => {
      s.library.recipes = [];
    },
    undefined,
    d,
  );
  expect(await d.blobs.get(blob.hash)).toBeTruthy();
  await mutate(
    (s) => {
      delete s.cooking;
    },
    undefined,
    d,
  );
  expect(await d.blobs.get(blob.hash)).toBeUndefined();
});
it("backup restores archives, conflicts, receipts and actual photo bytes; detects damage", async () => {
  const s = initial(),
    r = await recipe();
  const b = await imageBlob(decode64(png), "image/png");
  r.photos = [{ id: uid(), mime: b.mime, hash: b.hash }];
  s.library.recipes = [r];
  await commitForRevision(s);
  s.library.receipts[uid()] = "a".repeat(64);
  s.conflicts = [
    {
      id: uid(),
      label: "Вторая",
      createdAt: new Date().toISOString(),
      library: structuredClone(s.library),
    },
  ];
  s.archives = structuredClone(s.conflicts);
  const bytes = await createBackup(s, async () => b);
  const restored = await readBackup(bytes);
  expect(restored.active).toEqual(s.library);
  expect(restored.archives).toHaveLength(1);
  expect(restored.conflicts).toHaveLength(1);
  expect(restored.blobs[0].bytes).toEqual(b.bytes);
  const files = unzipSync(bytes);
  files["attachments/" + b.hash][20] ^= 1;
  await expect(readBackup(zipSync(files))).rejects.toThrow("Повреждение");
});
async function commitForRevision(s: ReturnType<typeof initial>) {
  const { recipeRevision } = await import("../src/domain");
  for (const r of s.library.recipes) r.revision = await recipeRevision(r);
}
it("backup fails closed on missing photos, unsafe paths and active cooking switch", async () => {
  const s = initial(),
    r = await recipe();
  r.photos = [{ id: uid(), mime: "image/png", hash: "a".repeat(64) }];
  s.library.recipes = [r];
  await commitForRevision(s);
  await expect(createBackup(s, async () => undefined)).rejects.toThrow(
    "недоступно",
  );
  expect(() => unpack(zipSync({ "../escape": strToU8("bad") }))).toThrow(
    "путь",
  );
  s.cooking = startCooking(r, 1);
  expect(() => switchLibrary(s, emptyLibrary())).toThrow("готовку");
});
it("local edits obey the backup contract and reject empty notes before committing", async () => {
  const d = database();
  const before = await load(d);
  const r = await recipe();
  r.notes = [{ id: uid(), text: "" }];
  await expect(
    mutate(
      (s) => {
        s.library.recipes = [r];
      },
      undefined,
      d,
    ),
  ).rejects.toThrow("заметки");
  expect((await load(d)).library).toEqual(before.library);
  r.notes[0].text = "Содержательная заметка";
  await mutate(
    (s) => {
      s.library.recipes = [r];
    },
    undefined,
    d,
  );
  const saved = await load(d);
  const restored = await readBackup(
    await createBackup(saved, async () => undefined),
  );
  expect(restored.active).toEqual(saved.library);
  r.actions[0].timerSeconds = 31536001;
  await expect(
    mutate(
      (s) => {
        s.library.recipes = [r];
      },
      undefined,
      d,
    ),
  ).rejects.toThrow("длительность");
});
it("an aborted schema upgrade preserves the complete old database", async () => {
  const d = database();
  await load(d);
  await mutate(
    (s) => {
      s.library.recipes = [structuredClone(fixture)];
    },
    undefined,
    d,
  );
  const before = await load(d);
  const upgrade = new Dexie(d.name);
  upgrade
    .version(d.verno)
    .stores({ state: "id", blobs: "hash", drafts: "key" });
  upgrade
    .version(d.verno + 1)
    .stores({ state: "id,version", blobs: "hash", drafts: "key" })
    .upgrade(async (t) => {
      await t.table("state").clear();
      throw Error("Interrupted migration");
    });
  await expect(upgrade.open()).rejects.toThrow("Interrupted migration");
  upgrade.close();
  await expect(d.state.get("root")).rejects.toMatchObject({
    name: "DatabaseClosedError",
  });
  await d.open();
  expect(await load(d)).toEqual(before);
});
const fixture = await recipe();
it.each([1, 2, 3, 4])(
  "upgrades storage version %i without losing the library or legacy draft photos and closes connected old writers",
  async (version) => {
    const d = database();
    const legacy = new Dexie(d.name);
    legacy
      .version(version)
      .stores({ state: "id", blobs: "hash", drafts: "key" });
    await legacy.open();
    const root = initial();
    root.library.recipes = [await recipe("Сохранённый рецепт")];
    const draftRecipe = await recipe("Черновик прежней версии");
    const b = await imageBlob(decode64(png), "image/png");
    draftRecipe.photos = [{ id: uid(), mime: b.mime, hash: b.hash }];
    await legacy.table("state").put(root);
    await legacy
      .table("drafts")
      .put({ key: "new", recipe: draftRecipe, blobs: [b] });
    let closed = false;
    legacy.on("versionchange", () => {
      closed = true;
      legacy.close();
      return false;
    });
    expect(await load(d)).toEqual(root);
    expect(closed).toBe(true);
    const old = await d.drafts.get("new");
    expect(old?.blobs[0].bytes).toEqual(b.bytes);
    await persistDraft(old!, d);
    expect((await d.drafts.get("new"))?.blobs).toEqual([]);
    expect(await d.blobs.get(b.hash)).toEqual(b);
    await expect(legacy.table("state").put(root)).rejects.toMatchObject({
      name: "DatabaseClosedError",
    });
    legacy.close();
  },
);
it("stores draft photo bytes once and pins them through ordinary library writes", async () => {
  const d = database();
  await load(d);
  const r = await recipe();
  const b = await imageBlob(decode64(png), "image/png");
  r.photos = [{ id: uid(), mime: b.mime, hash: b.hash }];
  let updates = 0;
  d.blobs.hook("updating", () => {
    updates++;
  });
  await persistDraft(
    { key: "new", editToken: "first", recipe: r, blobs: [b] },
    d,
  );
  const stored = await d.drafts.get("new");
  expect(stored?.blobs).toEqual([]);
  expect(await d.blobs.get(b.hash)).toEqual(b);
  await persistDraft(
    {
      key: "new",
      editToken: "second",
      recipe: { ...r, title: "Новая мысль" },
      blobs: [],
    },
    d,
  );
  await mutate(
    (s) => {
      s.library.shopping.push({ id: uid(), name: "Хлеб", done: false });
    },
    undefined,
    d,
  );
  expect(await d.blobs.get(b.hash)).toEqual(b);
  expect(updates).toBe(0);
});
it("commits a recipe and removes its draft atomically; a failed cleanup keeps both old state and draft", async () => {
  const d = database();
  const before = await load(d),
    r = await recipe();
  await persistDraft(
    { key: "new", editToken: "first", recipe: r, blobs: [] },
    d,
  );
  const fail = () => {
    throw Error("Injected draft deletion failure");
  };
  d.drafts.hook("deleting", fail);
  await expect(
    mutate(
      (s) => {
        s.library.recipes = [r];
      },
      undefined,
      d,
      [],
      { removeDraft: { key: "new", editToken: "first" } },
    ),
  ).rejects.toThrow("deletion failure");
  expect(await load(d)).toEqual(before);
  expect(await d.drafts.get("new")).toBeTruthy();
  d.drafts.hook("deleting").unsubscribe(fail);
  await mutate(
    (s) => {
      s.library.recipes = [r];
    },
    undefined,
    d,
    [],
    { removeDraft: { key: "new", editToken: "first" } },
  );
  expect(await d.drafts.get("new")).toBeUndefined();
  expect((await load(d)).library.recipes[0].title).toBe(r.title);
});
it("finishing a save does not remove a newer draft written by another editor", async () => {
  const d = database();
  await load(d);
  const r = await recipe();
  await persistDraft(
    {
      key: "new",
      editToken: "newer",
      recipe: { ...r, description: "Другая правка" },
      blobs: [],
    },
    d,
  );
  await mutate(
    (s) => {
      s.library.recipes = [r];
    },
    undefined,
    d,
    [],
    { removeDraft: { key: "new", editToken: "older" } },
  );
  expect((await d.drafts.get("new"))?.recipe.description).toBe("Другая правка");
});
it("restoring an older known copy and deleting an archive retain transitive replay protection", () => {
  const s = initial();
  const old = structuredClone(s.library);
  const packageId = uid();
  s.library.receipts[packageId] = "a".repeat(64);
  switchLibrary(s, old);
  expect(s.library.receipts[packageId]).toBeUndefined();
  expect(s.library.rejected[packageId]).toEqual(["a".repeat(64)]);
  const branch = structuredClone(s.library),
    next = uid();
  branch.receipts[next] = "b".repeat(64);
  const archive = variant(branch, "Отвергнутый");
  s.archives = [archive, variant(old, "Старый")];
  deleteArchive(s, archive.id);
  expect(s.archives[0].library.rejected[next]).toEqual(["b".repeat(64)]);
  switchLibrary(s, s.archives[0].library);
  expect(s.library.rejected[packageId]).toEqual(["a".repeat(64)]);
  expect(s.library.rejected[next]).toEqual(["b".repeat(64)]);
});
