import { afterEach, expect, it } from "vitest";
import { DropboxAPI } from "./dropbox-memory";
import { AppDB, load, mutate, commit } from "../src/store";
import { initializeReplica, attachCloud, syncCloud } from "../src/cloud-sync";
import { createBackup, readBackup } from "../src/backup";
import { uid } from "../src/domain";
import {
  objectConflicts,
  project,
  resolveObject,
  trash,
  clearTrash,
} from "../src/replica";
import { recipe, png } from "./helpers";
import { imageBlob, decode64 } from "../src/exchange";
const databases: AppDB[] = [];
const database = () => {
  const db = new AppDB(`dropbox-${uid()}`);
  databases.push(db);
  return db;
};
afterEach(async () => {
  for (const db of databases.splice(0)) {
    db.close();
    await db.delete();
  }
});
it("Dropbox paginated transport preserves binary bytes and retries an immutable create without overwriting", async () => {
  const api = new DropboxAPI(),
    t = api.transport(),
    folder = (await t.allocate())[0],
    libraryId = uid();
  await t.ensureFolder(folder, libraryId);
  await t.ensureFolder(folder, libraryId);
  expect(await t.folders()).toEqual([
    { id: folder, name: `MultiChef · ${libraryId.slice(0, 8)}`, libraryId },
  ]);
  const id = (await t.allocate())[0],
    bytes = new Uint8Array([0, 1, 127, 255]);
  await t.put(id, folder, "unused", "image/png", bytes, {
    kind: "photo",
    library: libraryId,
    hash: "a".repeat(64),
  });
  await t.put(id, folder, "unused", "image/png", bytes, {
    kind: "photo",
    library: libraryId,
    hash: "a".repeat(64),
  });
  const files = await t.files(folder);
  expect(files).toHaveLength(1);
  expect(await t.bytes(files[0].id)).toEqual(bytes);
  await expect(
    t.put(id, folder, "unused", "image/png", new Uint8Array([3, 4, 5, 6]), {
      kind: "photo",
      library: libraryId,
      hash: "a".repeat(64),
    }),
  ).rejects.toThrow("не совпадает");
  await expect(t.bytes("/outside/personal.txt")).rejects.toThrow("путь");
});
it("two independent Dropbox-backed replicas merge offline changes and retain conflicts, including photo transfer", async () => {
  const api = new DropboxAPI(),
    a = database(),
    b = database();
  await initializeReplica(a);
  const r1 = await recipe("Суп"),
    r2 = await recipe("Салат"),
    blob = await imageBlob(decode64(png), "image/png");
  r1.photos = [{ id: uid(), mime: blob.mime, hash: blob.hash }];
  await mutate(
    (s) => {
      s.library.recipes = [r1, r2];
    },
    undefined,
    a,
    [blob],
  );
  await attachCloud(api.transport(), undefined, a);
  await syncCloud(api.transport(), a);
  await attachCloud(api.transport(), (await api.transport().folders())[0], b);
  await syncCloud(api.transport(), b);
  expect((await b.blobs.get(blob.hash))?.bytes).toEqual(blob.bytes);
  await mutate(
    (s) => {
      s.library.recipes.find((r) => r.id === r1.id)!.title = "Суп A";
    },
    undefined,
    a,
  );
  await mutate(
    (s) => {
      s.library.recipes.find((r) => r.id === r2.id)!.title = "Салат B";
    },
    undefined,
    b,
  );
  await syncCloud(api.transport(), a);
  await syncCloud(api.transport(), b);
  await syncCloud(api.transport(), a);
  expect((await load(a)).library).toEqual((await load(b)).library);
  expect(objectConflicts((await load(a)).replica!)).toHaveLength(0);
  await mutate(
    (s) => {
      s.library.recipes.find((r) => r.id === r1.id)!.title = "Версия A";
    },
    undefined,
    a,
  );
  await mutate(
    (s) => {
      s.library.recipes.find((r) => r.id === r1.id)!.title = "Версия B";
    },
    undefined,
    b,
  );
  await syncCloud(api.transport(), a);
  await syncCloud(api.transport(), b);
  const state = await load(b),
    [key, rows] = objectConflicts(state.replica!)[0];
  state.replica = await resolveObject(
    state.replica!,
    key,
    rows[0].id,
    rows.map((r) => r.id),
  );
  state.library = project(state.replica);
  await commit(state, state.version, [], b, { replicaOnly: true });
  await syncCloud(api.transport(), b);
  await syncCloud(api.transport(), a);
  expect(objectConflicts((await load(a)).replica!)).toHaveLength(0);
  expect((await load(a)).library.recipes).toHaveLength(2);
  expect(api.writes.filter((p) => p.includes("/photo-"))).toHaveLength(1);
});
it("lost Dropbox upload response survives reopen, and another account cannot receive pending changes", async () => {
  const api = new DropboxAPI(),
    a = database();
  await initializeReplica(a);
  await mutate(
    (s) => {
      s.library.recipes = [r];
    },
    undefined,
    a,
  );
  await attachCloud(api.transport(), undefined, a);
  api.lostResponse = true;
  await expect(syncCloud(api.transport(), a)).rejects.toThrow(
    "lost upload response",
  );
  const pending = (await load(a)).cloud!.pending!;
  a.close();
  await a.open();
  await mutate(
    (s) => {
      s.library.recipes[0].title = "Новая правка";
    },
    undefined,
    a,
  );
  api.accountId = "other-account";
  const count = api.writes.length;
  await expect(syncCloud(api.transport(), a)).rejects.toThrow(
    "другой аккаунт Dropbox",
  );
  expect(api.writes).toHaveLength(count);
  api.accountId = "shared-dropbox-account";
  await syncCloud(api.transport(), a);
  expect((await load(a)).cloud!.pending).toBeUndefined();
  expect((await load(a)).library.recipes[0].title).toBe("Новая правка");
  expect(api.writes.filter((p) => p.includes(pending.fileId))).toHaveLength(1);
});
const r = await recipe();

it("trash clearing syncs between Dropbox replicas and survives ZIP while retaining historical photos", async () => {
  const api = new DropboxAPI(),
    a = database(),
    b = database();
  const item = await recipe("Удаляемый рецепт"),
    blob = await imageBlob(decode64(png), "image/png");
  item.photos = [{ id: uid(), hash: blob.hash, mime: blob.mime }];
  await initializeReplica(a);
  await mutate(
    (s) => {
      s.library.recipes = [item];
      s.library.shopping = [{ id: uid(), name: "Соль", done: false }];
    },
    undefined,
    a,
    [blob],
  );
  await attachCloud(api.transport(), undefined, a);
  await syncCloud(api.transport(), a);
  await attachCloud(api.transport(), (await api.transport().folders())[0], b);
  await syncCloud(api.transport(), b);
  await mutate(
    (s) => {
      s.library.recipes = [];
      s.library.shopping = [];
    },
    undefined,
    a,
  );
  await syncCloud(api.transport(), a);
  await syncCloud(api.transport(), b);
  expect(trash((await load(b)).replica!)).toHaveLength(2);
  const s = await load(a);
  s.replica = await clearTrash(s.replica!);
  s.library = project(s.replica);
  await commit(s, s.version, [], a, { replicaOnly: true });
  await syncCloud(api.transport(), a);
  await syncCloud(api.transport(), b);
  expect(trash((await load(b)).replica!)).toEqual([]);
  expect((await b.blobs.get(blob.hash))?.bytes).toEqual(blob.bytes);
  const saved = await createBackup(await load(b), (hash) => b.blobs.get(hash));
  const restored = await readBackup(saved);
  expect(trash(restored.replica!)).toEqual([]);
  expect(restored.blobs.find((b) => b.hash === blob.hash)?.bytes).toEqual(
    blob.bytes,
  );
});
