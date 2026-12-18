import { canonical, sha } from "./domain";
import type { BlobRecord } from "./domain";
import { db, load, commit, mutate, Changed } from "./store";
import type { AppDB, Root } from "./store";
import {
  seed,
  mergeRevisions,
  project,
  replicaPhotos,
  objectConflicts,
} from "./replica";
import type { RevisionBatch, Revision } from "./replica";
import { CloudError } from "./cloud-transport";
import type {
  CloudProvider,
  CloudTransport,
  CloudFile,
  CloudFolder,
} from "./cloud-transport";
import { cloudTransport, forgetCloudAccess } from "./cloud-provider";
import { imageBlob } from "./exchange";

export type CloudPending = {
  fileId: string;
  batch: RevisionBatch;
  photos: Record<string, string>;
};
export type CloudState = {
  provider?: CloudProvider;
  accountId: string;
  folderId: string;
  libraryId: string;
  ready: boolean;
  status: string;
  lastSuccess?: string;
  pending?: CloudPending;
  seen: Record<string, { version: string; hash: string }>;
};
export async function initializeReplica(database = db): Promise<Root> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const s = await load(database);
    if (s.replica) return s;
    const next = structuredClone(s);
    next.replica = await seed(s.library);
    try {
      await commit(next, s.version, [], database, { replicaOnly: true });
      return next;
    } catch (e) {
      if (!(e instanceof Changed) || attempt === 4) throw e;
    }
  }
  throw new Changed();
}
export async function attachCloud(
  transport: CloudTransport,
  folder?: CloudFolder,
  database = db,
): Promise<void> {
  const account = await transport.account();
  const s = await initializeReplica(database);
  if (s.cloud) {
    if (s.cloud.accountId !== account.id)
      throw Error(
        transport.provider === "drive"
          ? "Выбран другой Google-аккаунт. Подключите прежний; автоматического переноса данных нет."
          : "Выбран другой аккаунт Dropbox. Автоматического переноса данных нет.",
      );
    throw Error(
      "Библиотека уже подключена. Для смены папки сначала отключите синхронизацию.",
    );
  }
  if (s.sync.endpoint || s.sync.pending)
    throw Error("Сначала отключите прежний тестовый транспорт");
  const folderId = folder?.id || (await transport.allocate())[0];
  const libraryId = folder?.libraryId || s.library.id;
  // Validate the destination before any local attachment or upload.
  if (folder) await verifyFolder(transport, folder.id, libraryId);
  const next = structuredClone(s);
  next.library.id = libraryId;
  next.replica!.libraryId = libraryId;
  next.replica!.published = [];
  next.cloud = {
    provider: transport.provider,
    accountId: account.id,
    folderId,
    libraryId,
    ready: !!folder,
    status: "Ожидает синхронизации",
    seen: {},
  };
  await commit(next, s.version, [], database, { replicaOnly: true });
  // For a new folder its allocated ID is already durable if the response is lost.
}
export async function detachCloud(database = db): Promise<void> {
  const s = await load(database);
  if (s.cloud?.pending || (s.cloud && !s.cloud.ready))
    throw Error(
      "Есть неподтверждённая операция. Повторите синхронизацию перед отключением.",
    );
  await mutate(
    (x) => {
      delete x.cloud;
      if (x.replica) x.replica.published = [];
    },
    s.version,
    database,
  );
}
async function verifyFolder(t: CloudTransport, id: string, libraryId: string) {
  const folder = await t.metadata(id);
  if (
    folder.trashed ||
    folder.mimeType !== t.folderMimeType ||
    folder.properties?.multichef !== "revisions-v1" ||
    folder.properties.library !== libraryId
  )
    throw Error("Папка не является библиотекой MultiChef или изменилась");
}
const encoder = new TextEncoder();
function assertConnection(current: Root, original: CloudState) {
  if (
    !current.cloud ||
    current.cloud.accountId !== original.accountId ||
    current.cloud.folderId !== original.folderId ||
    current.cloud.libraryId !== original.libraryId ||
    (current.cloud.provider || "drive") !== (original.provider || "drive")
  )
    throw Error("Подключение изменилось во время обмена");
}
async function retryCommit(
  database: AppDB,
  change: (s: Root) => Promise<{ blobs?: BlobRecord[] } | void>,
) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const s = await load(database);
    const result = await change(s);
    try {
      await commit(s, s.version, result?.blobs || [], database, {
        replicaOnly: true,
      });
      return;
    } catch (e) {
      if (!(e instanceof Changed) || attempt === 4) throw e;
    }
  }
}
async function pull(
  t: CloudTransport,
  original: CloudState,
  database: AppDB,
): Promise<CloudFile[]> {
  const files = await t.files(original.folderId);
  const s = await load(database);
  assertConnection(s, original);
  const incoming: Revision[] = [],
    seen = { ...s.cloud!.seen };
  for (const id of Object.keys(seen))
    if (!files.some((f) => f.id === id)) {
      const meta = await t.metadata(id);
      if (meta.trashed || !meta.parents?.includes(original.folderId))
        throw Error(
          "Из облачной папки удалена ранее полученная публикация. Локальные данные сохранены; скачайте ZIP и проверьте папку.",
        );
    }
  for (const file of files) {
    if (
      seen[file.id] &&
      (file.properties?.multichef !== "revisions-v1" ||
        file.properties.kind !== "batch" ||
        file.properties.library !== original.libraryId)
    )
      throw Error(
        "Изменены признаки ранее полученной публикации. Проверьте облачную папку; локальные данные сохранены.",
      );
    if (
      file.properties?.multichef !== "revisions-v1" ||
      file.properties.kind !== "batch"
    )
      continue;
    if (file.properties.library !== original.libraryId)
      throw Error("В папке обнаружена публикация другой библиотеки");
    if (seen[file.id] && file.version && seen[file.id].version === file.version)
      continue;
    const batch = (await t.json(file.id)) as RevisionBatch;
    const hash = await sha(batch);
    if (seen[file.id] && seen[file.id].hash !== hash)
      throw Error(
        "Неизменяемая публикация была изменена в облаке. Обмен остановлен; локальные данные сохранены.",
      );
    if (
      !batch ||
      Object.keys(batch).sort().join() !==
        "kind,libraryId,revisions,schemaVersion" ||
      batch.kind !== "multichef-revisions" ||
      batch.schemaVersion !== 1 ||
      batch.libraryId !== original.libraryId ||
      !Array.isArray(batch.revisions) ||
      batch.revisions.length > 1000
    )
      throw Error("Неизвестный формат облачной публикации");
    incoming.push(...batch.revisions);
    seen[file.id] = { version: file.version || "", hash };
  }
  // Never replace a replica with a remote snapshot. Union remains safe under delayed listings.
  const merged = await mergeRevisions(s.replica!, incoming);
  const blobs: BlobRecord[] = [],
    missing: string[] = [];
  for (const [hash, photo] of replicaPhotos(merged)) {
    const cached = await database.blobs.get(hash);
    if (
      cached &&
      cached.mime === photo.mime &&
      (await sha(cached.bytes)) === hash
    )
      continue;
    const candidates = files.filter(
      (f) =>
        f.properties?.multichef === "revisions-v1" &&
        f.properties.kind === "photo" &&
        f.properties.hash === hash &&
        f.properties.library === original.libraryId,
    );
    let found: BlobRecord | undefined;
    for (const file of candidates) {
      try {
        const blob = await imageBlob(
          await t.bytes(file.id, 20 * 1024 * 1024),
          photo.mime,
        );
        if (blob.hash !== hash) continue;
        found = blob;
        break;
      } catch (e) {
        if (
          e instanceof CloudError &&
          (e.status === 401 ||
            e.status === 403 ||
            e.status === 429 ||
            e.status >= 500)
        )
          throw e;
        // Missing or corrupt individual photos do not block text or other objects.
      }
    }
    if (found) blobs.push(found);
    else missing.push(hash);
  }
  await retryCommit(database, async (current) => {
    assertConnection(current, original);
    current.replica = await mergeRevisions(current.replica!, incoming);
    current.replica.published = [
      ...new Set([...current.replica.published, ...incoming.map((r) => r.id)]),
    ];
    current.replica.missingPhotos = missing;
    current.library = project(current.replica);
    current.cloud!.seen = { ...current.cloud!.seen, ...seen };
    return { blobs };
  });
  return files;
}
async function prepare(
  t: CloudTransport,
  original: CloudState,
  files: CloudFile[],
  database: AppDB,
): Promise<CloudPending | undefined> {
  const s = await load(database);
  assertConnection(s, original);
  if (s.cloud!.pending) return s.cloud!.pending;
  const published = new Set(s.replica!.published);
  const revisions = [];
  let size = 0;
  for (const r of Object.values(s.replica!.revisions)) {
    if (published.has(r.id)) continue;
    const bytes = encoder.encode(canonical(r)).length;
    if (
      revisions.length &&
      (revisions.length >= 100 || size + bytes > 2 * 1024 * 1024)
    )
      break;
    if (bytes > 6 * 1024 * 1024)
      throw Error(
        "Объект слишком велик для публикации. Локальные данные сохранены; скачайте копию.",
      );
    revisions.push(r);
    size += bytes;
  }
  const required = replicaPhotos(s.replica!);
  const hashes: string[] = [];
  for (const hash of required.keys()) {
    if (
      files.some(
        (f) =>
          f.properties?.kind === "photo" &&
          f.properties.hash === hash &&
          f.properties.library === original.libraryId &&
          f.properties.multichef === "revisions-v1",
      )
    )
      continue;
    if (await database.blobs.get(hash)) hashes.push(hash);
  }
  if (!revisions.length && !hashes.length) return;
  // One batch can also repair photos even when no text changed. Bound request size, not the library.
  const selectedHashes = hashes.slice(0, 100);
  const ids = await t.allocate(selectedHashes.length + 1);
  const pending: CloudPending = {
    fileId: ids[0],
    batch: {
      kind: "multichef-revisions",
      schemaVersion: 1,
      libraryId: original.libraryId,
      revisions,
    },
    photos: Object.fromEntries(
      selectedHashes.map((hash, i) => [hash, ids[i + 1]]),
    ),
  };
  // Persist IDs and exact contents before the first write; later edits are separate revisions.
  await retryCommit(database, async (current) => {
    assertConnection(current, original);
    if (current.cloud!.pending)
      throw Error("Обмен уже подготавливается в другой вкладке");
    current.cloud!.pending = pending;
    current.cloud!.status = "Подготовлена публикация";
  });
  return pending;
}
async function publish(
  t: CloudTransport,
  original: CloudState,
  pending: CloudPending,
  database: AppDB,
) {
  for (const [hash, id] of Object.entries(pending.photos)) {
    const blob = await database.blobs.get(hash);
    if (!blob) continue; // Publish recoverable text even if an individual photo was lost elsewhere.
    if ((await sha(blob.bytes)) !== hash)
      throw Error(
        "Повреждена локальная фотография; публикация сохранена для повтора",
      );
    await t.put(
      id,
      original.folderId,
      `${hash}.${blob.mime.split("/")[1]}`,
      blob.mime,
      blob.bytes,
      { kind: "photo", library: original.libraryId, hash },
    );
  }
  await t.put(
    pending.fileId,
    original.folderId,
    `revisions-${pending.fileId}.json`,
    "application/json",
    encoder.encode(canonical(pending.batch)),
    { kind: "batch", library: original.libraryId },
  );
  await retryCommit(database, async (current) => {
    assertConnection(current, original);
    if (current.cloud!.pending?.fileId !== pending.fileId)
      throw Error("Подготовленная публикация изменилась");
    current.replica!.published = [
      ...new Set([
        ...current.replica!.published,
        ...pending.batch.revisions.map((r) => r.id),
      ]),
    ];
    delete current.cloud!.pending;
  });
}
const running = new WeakMap<AppDB, Promise<void>>();
export function syncCloud(t?: CloudTransport, database = db): Promise<void> {
  const old = running.get(database);
  if (old) return old;
  const promise = exchange(t, database).finally(() => {
    running.delete(database);
  });
  running.set(database, promise);
  return promise;
}
async function exchange(
  supplied: CloudTransport | undefined,
  database: AppDB,
): Promise<void> {
  const s = await initializeReplica(database),
    original = s.cloud;
  if (!original) throw Error("Подключите облачную библиотеку");
  const t = supplied || cloudTransport(original.provider || "drive");
  if (t.provider !== (original.provider || "drive"))
    throw Error("Выбран другой облачный транспорт");
  try {
    const account = await t.account();
    if (account.id !== original.accountId)
      throw Error(
        t.provider === "drive"
          ? "Выбран другой Google-аккаунт. Подключите прежний; публикация остановлена."
          : "Выбран другой аккаунт Dropbox. Подключите прежний; публикация остановлена.",
      );
    if (!original.ready) {
      await t.ensureFolder(original.folderId, original.libraryId);
      await retryCommit(database, async (x) => {
        assertConnection(x, original);
        x.cloud!.ready = true;
      });
    } else await verifyFolder(t, original.folderId, original.libraryId);
    if (original.pending)
      await publish(t, original, original.pending, database);
    let files = await pull(t, original, database);
    for (let i = 0; i < 8; i++) {
      const pending = await prepare(t, original, files, database);
      if (!pending) break;
      await publish(t, original, pending, database);
      files = await pull(t, original, database);
    }
    await retryCommit(database, async (x) => {
      assertConnection(x, original);
      const conflicts = objectConflicts(x.replica!).length;
      x.cloud!.status = conflicts
        ? `Конфликтов объектов: ${conflicts}`
        : x.replica!.missingPhotos.length
          ? `Не загружено фото: ${x.replica!.missingPhotos.length}`
          : "Сверка завершена";
      x.cloud!.lastSuccess = new Date().toISOString();
    });
  } catch (e) {
    if (e instanceof CloudError && e.status === 401)
      forgetCloudAccess(original.provider || "drive");
    const message =
      e instanceof Error
        ? e.message
        : "Синхронизация прервана; локальная работа доступна";
    await retryCommit(database, async (x) => {
      assertConnection(x, original);
      x.cloud!.status = message;
    }).catch(() => {});
    throw e;
  }
}
