import { afterEach, expect, it } from "vitest";
import { AppDB, load, mutate, commit, switchLibrary } from "../src/store";
import { attachCloud, initializeReplica, syncCloud } from "../src/cloud-sync";
import { DriveError } from "../src/drive";
import { MemoryDrive } from "./memory-drive";
import { canonical, recipeRevision, sha, uid } from "../src/domain";
import {
  objectConflicts,
  project,
  resolveObject,
  trash,
  canonicalLibrary,
} from "../src/replica";
import { createBackup, readBackup } from "../src/backup";
import { restoreBackup } from "../src/backup-service";
import { imageBlob, decode64 } from "../src/exchange";
import { recipe, png } from "./helpers";
const databases: AppDB[] = [];
const database = () => {
  const d = new AppDB(`cloud-${uid()}`);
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
  await mutate(
    (s) => {
      s.library.recipes = [structuredClone(r1), structuredClone(r2)];
    },
    undefined,
    a,
  );
  await attachCloud(t, undefined, a);
  await syncCloud(t, a);
  await attachCloud(t, (await t.folders())[0], b);
  await syncCloud(t, b);
  return { a, b, t };
}
const r1 = await recipe("Первый"),
  r2 = await recipe("Второй");
it("concurrent first openings create the causal graph once without losing the old library", async () => {
  const a = database();
  await load(a);
  await mutate(
    (s) => {
      s.library.recipes = [structuredClone(r1), structuredClone(r2)];
    },
    undefined,
    a,
  );
  const before = await load(a);
  const [first, second] = await Promise.all([
    initializeReplica(a),
    initializeReplica(a),
  ]);
  expect(first.library).toEqual(before.library);
  expect(second.library).toEqual(before.library);
  expect(Object.keys((await load(a)).replica!.revisions)).toHaveLength(2);
  expect((await load(a)).version).toBe(before.version + 1);
});
it("two durable replicas merge independent offline edits, keep individual cooking local and reuse photo bytes", async () => {
  const { a, b, t } = await pair();
  expect(canonicalLibrary((await load(a)).library)).toBe(
    canonicalLibrary((await load(b)).library),
  );
  await mutate(
    (s) => {
      s.library.recipes.find((r) => r.id === r1.id)!.title = "Android";
    },
    undefined,
    a,
  );
  await mutate(
    (s) => {
      s.library.recipes.find((r) => r.id === r2.id)!.title = "iPhone";
      s.library.shopping.push({ id: uid(), name: "Молоко", done: false });
    },
    undefined,
    b,
  );
  await syncCloud(t, a);
  await syncCloud(t, b);
  await syncCloud(t, a);
  const sa = await load(a),
    sb = await load(b);
  expect(sa.library.recipes.map((r) => r.title).sort()).toEqual([
    "Android",
    "iPhone",
  ]);
  expect(sa.library).toEqual(sb.library);
  expect(objectConflicts(sa.replica!)).toHaveLength(0);
  expect(sa.library.shopping).toHaveLength(1);
  const photo = await imageBlob(decode64(png), "image/png");
  await mutate(
    (s) => {
      s.library.recipes[0].photos = [
        { id: uid(), mime: photo.mime, hash: photo.hash },
      ];
    },
    undefined,
    a,
    [photo],
  );
  await syncCloud(t, a);
  await syncCloud(t, b);
  expect((await b.blobs.get(photo.hash))?.bytes).toEqual(photo.bytes);
  const photoWrites = t.writes.filter(
    (id) => t.data.get(id)?.meta.properties?.kind === "photo",
  ).length;
  await mutate(
    (s) => {
      s.library.recipes[0].description = "Правка текста без фото";
    },
    undefined,
    a,
  );
  await syncCloud(t, a);
  expect(
    t.writes.filter((id) => t.data.get(id)?.meta.properties?.kind === "photo"),
  ).toHaveLength(photoWrites);
});
it("lost acknowledgement survives reopen and retries the same file ID while preserving newer local edits", async () => {
  const { a, b, t } = await pair();
  await mutate(
    (s) => {
      s.library.recipes[0].title = "Снимок отправки";
    },
    undefined,
    a,
  );
  t.beforeBatch = async () => {
    await mutate(
      (s) => {
        s.library.recipes[0].title = "Ещё более новая правка";
      },
      undefined,
      a,
    );
  };
  t.lostResponse = true;
  await expect(syncCloud(t, a)).rejects.toThrow("lost response");
  const pending = (await load(a)).cloud!.pending!;
  expect(pending).toBeTruthy();
  a.close();
  await a.open();
  expect((await load(a)).cloud!.pending).toEqual(pending);
  await syncCloud(t, a);
  await syncCloud(t, b);
  expect(t.writes.filter((id) => id === pending.fileId)).toHaveLength(2);
  expect((await load(a)).cloud!.pending).toBeUndefined();
  expect(
    (await load(b)).library.recipes.some(
      (r) => r.title === "Ещё более новая правка",
    ),
  ).toBe(true);
  expect(objectConflicts((await load(b)).replica!)).toHaveLength(0);
});
it("object conflicts allow unrelated work; divergent resolutions reopen the conflict without cloning recipes", async () => {
  const { a, b, t } = await pair();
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
  await syncCloud(t, a);
  await syncCloud(t, b);
  await syncCloud(t, a);
  const sa = await load(a),
    sb = await load(b),
    [key, rows] = objectConflicts(sa.replica!)[0];
  expect(objectConflicts(sb.replica!)).toHaveLength(1);
  await expect(
    mutate(
      (s) => {
        s.library.recipes.find((r) => r.id === r1.id)!.title = "Нельзя";
      },
      undefined,
      a,
    ),
  ).rejects.toThrow("конфликт");
  for (const [d, selected] of [
    [a, rows[0].id],
    [b, rows[1].id],
  ] as const) {
    const s = await load(d);
    s.replica = await resolveObject(
      s.replica!,
      key,
      selected,
      rows.map((r) => r.id),
    );
    s.library = project(s.replica);
    await commit(s, s.version, [], d, { replicaOnly: true });
  }
  await syncCloud(t, a);
  await syncCloud(t, b);
  await syncCloud(t, a);
  expect(objectConflicts((await load(a)).replica!)).toHaveLength(1);
  expect((await load(a)).library.recipes).toHaveLength(2);
});
it("a missing photo does not prevent text replication, and it is fetched on a later sync", async () => {
  const { a, t } = await pair(),
    c = database();
  const blob = await imageBlob(decode64(png), "image/png");
  await mutate(
    (s) => {
      s.library.recipes[0].photos = [
        { id: uid(), mime: blob.mime, hash: blob.hash },
      ];
    },
    undefined,
    a,
    [blob],
  );
  await syncCloud(t, a);
  const [photoId, photo] = [...t.data].find(
    ([, row]) => row.meta.properties?.kind === "photo",
  )!;
  t.data.delete(photoId);
  await attachCloud(t, (await t.folders())[0], c);
  await syncCloud(t, c);
  expect((await load(c)).library.recipes).toHaveLength(2);
  expect((await load(c)).replica!.missingPhotos).toEqual([blob.hash]);
  t.data.set(photoId, photo);
  await syncCloud(t, c);
  expect((await load(c)).replica!.missingPhotos).toEqual([]);
  expect((await c.blobs.get(blob.hash))?.bytes).toEqual(blob.bytes);
});
it("prevents publication into another account and rejects mutated immutable files", async () => {
  const { a, t } = await pair();
  await mutate(
    (s) => {
      s.library.recipes[0].title = "Ожидает";
    },
    undefined,
    a,
  );
  const writes = t.writes.length,
    before = (await load(a)).library;
  t.accountId = "different-account";
  await expect(syncCloud(t, a)).rejects.toThrow("другой Google");
  expect(t.writes).toHaveLength(writes);
  expect((await load(a)).library).toEqual(before);
  t.accountId = "same-account";
  const batch = [...t.data.values()].find(
    (r) => r.meta.properties?.kind === "batch",
  )!;
  batch.meta.version = "2";
  await syncCloud(t, a); // Metadata-only rename/version changes do not damage immutable contents.
  batch.meta.version = "3";
  batch.bytes = new TextEncoder().encode(
    JSON.stringify({
      ...JSON.parse(new TextDecoder().decode(batch.bytes)),
      changed: true,
    }),
  );
  await expect(syncCloud(t, a)).rejects.toThrow("была изменена");
  expect((await load(a)).library).toEqual(before);
  batch.meta.properties!.kind = "changed";
  await expect(syncCloud(t, a)).rejects.toThrow("признаки");
});
it("backup contains unpublished revisions, tombstones, conflicts and their photos; old restore stays disconnected and cannot overwrite newer history", async () => {
  const { a, b, t } = await pair();
  const blob = await imageBlob(decode64(png), "image/png");
  await mutate(
    (s) => {
      s.library.recipes.find((r) => r.id === r2.id)!.photos = [
        { id: uid(), mime: blob.mime, hash: blob.hash },
      ];
    },
    undefined,
    a,
    [blob],
  );
  await mutate(
    (s) => {
      s.library.recipes.find((r) => r.id === r1.id)!.title =
        "Неопубликованная правка";
      s.library.recipes = s.library.recipes.filter((r) => r.id !== r2.id);
    },
    undefined,
    a,
  );
  const original = await load(a);
  const restored = await readBackup(
    await createBackup(original, (h) => a.blobs.get(h)),
  );
  expect(restored.replica).toBeTruthy();
  expect(trash(restored.replica!)).toHaveLength(1);
  expect(restored.replica!.published).toEqual([]);
  expect(restored.blobs[0].bytes).toEqual(blob.bytes);
  expect(canonical(Object.keys(restored.replica!.revisions).sort())).toBe(
    canonical(Object.keys(original.replica!.revisions).sort()),
  );
  await mutate(
    (s) => {
      s.library.recipes.find((r) => r.id === r1.id)!.title =
        "Новая общая правка";
    },
    undefined,
    b,
  );
  await syncCloud(t, b);
  const c = database();
  await initializeReplica(c);
  await restoreBackup(restored, (await load(c)).version, c);
  expect((await load(c)).cloud).toBeUndefined();
  await attachCloud(t, (await t.folders())[0], c);
  await syncCloud(t, c);
  expect(objectConflicts((await load(c)).replica!)).toHaveLength(1);
  expect((await load(c)).library.recipes).toHaveLength(1);
});
it("repairs a missing cloud photo from a complete local replica without retransmitting recipe text", async () => {
  const { a, b, t } = await pair();
  const blob = await imageBlob(decode64(png), "image/png");
  await mutate(
    (s) => {
      s.library.recipes[0].photos = [
        { id: uid(), mime: blob.mime, hash: blob.hash },
      ];
    },
    undefined,
    a,
    [blob],
  );
  await syncCloud(t, a);
  const photoId = [...t.data].find(
    ([, r]) => r.meta.properties?.kind === "photo",
  )![0];
  t.data.delete(photoId);
  const revisionCount = Object.keys((await load(a)).replica!.revisions).length;
  await syncCloud(t, a);
  await syncCloud(t, b);
  expect((await b.blobs.get(blob.hash))?.bytes).toEqual(blob.bytes);
  expect(Object.keys((await load(a)).replica!.revisions)).toHaveLength(
    revisionCount,
  );
});
it("restoring an older ZIP preserves import replay protection as a new revision and remains disconnected", async () => {
  const { a, t } = await pair();
  const old = await readBackup(
    await createBackup(await load(a), (h) => a.blobs.get(h)),
  );
  const packageId = uid(),
    receipt = "a".repeat(64);
  await mutate(
    (s) => {
      s.library.receipts[packageId] = receipt;
    },
    undefined,
    a,
  );
  const version = (await load(a)).version;
  await restoreBackup(old, version, a);
  const restored = await load(a);
  expect(restored.cloud).toBeUndefined();
  expect(restored.library.rejected[packageId]).toContain(receipt);
  expect(canonicalLibrary(project(restored.replica!))).toBe(
    canonicalLibrary(restored.library),
  );
  await attachCloud(t, (await t.folders())[0], a);
  await syncCloud(t, a);
  expect((await load(a)).library.rejected[packageId]).toContain(receipt);
});
it("quota failure and a missing predecessor leave local changes intact and do not acknowledge an incomplete graph", async () => {
  const { a, b, t } = await pair();
  await mutate(
    (s) => {
      s.library.recipes[0].title = "Сохранено локально";
    },
    undefined,
    a,
  );
  await syncCloud(t, a);
  const batches = [...t.data].filter(
    ([, r]) => r.meta.properties?.kind === "batch",
  );
  const c = database();
  await attachCloud(t, (await t.folders())[0], c);
  const removed = batches[0];
  t.data.delete(removed[0]);
  const before = (await load(c)).library;
  await expect(syncCloud(t, c)).rejects.toThrow("предшествующей");
  expect((await load(c)).library).toEqual(before);
  t.data.set(...removed);
  const beforeB = (await load(b)).library;
  const originalFiles = t.files.bind(t);
  t.files = async () => {
    throw new DriveError(429, "quota");
  };
  await expect(syncCloud(t, b)).rejects.toThrow("quota");
  expect((await load(b)).library).toEqual(beforeB);
  t.files = originalFiles;
  await syncCloud(t, c);
  expect(
    (await load(c)).library.recipes.some(
      (r) => r.title === "Сохранено локально",
    ),
  ).toBe(true);
});
