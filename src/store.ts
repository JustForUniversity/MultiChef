import Dexie from "dexie";
import { checkLibrary } from "./validation";
import type { Table } from "dexie";
import {
  emptyLibrary,
  mergeProtection,
  recipeRevision,
  sha,
  uid,
  validateRecipe,
} from "./domain";
import type { BlobRecord, Cooking, Library, Variant } from "./domain";
import type { Publication, Base } from "./sync";
import {
  seed,
  recordChanges,
  replicaPhotos,
  project,
  canonicalLibrary,
} from "./replica";
import type { Replica } from "./replica";
import type { CloudState } from "./cloud-sync";
export type Root = {
  id: "root";
  version: number;
  library: Library;
  previous?: Library;
  archives: Variant[];
  conflicts: Variant[];
  cooking?: Cooking;
  finished?: import("./domain").Recipe;
  deviceId: string;
  replica?: Replica;
  previousReplica?: Replica;
  cloud?: CloudState;
  sync: {
    base?: Base;
    pending?: Publication;
    status: string;
    endpoint?: string;
    namespace?: string;
  };
};
export type Draft = {
  key: string;
  recipe: import("./domain").Recipe;
  blobs: BlobRecord[];
  baseRevision?: string;
  editToken?: string;
  instructionText?: string;
  quantityInputs?: Record<string, string>;
};
export type CommitOptions = {
  removeDraft?: { key: string; editToken?: string };
  replicaOnly?: boolean;
};
export class AppDB extends Dexie {
  state!: Table<Root, string>;
  blobs!: Table<BlobRecord, string>;
  drafts!: Table<Draft, string>;
  constructor(name = "multichef-v1") {
    super(name);
    this.version(1).stores({ state: "id", blobs: "hash", drafts: "key" });
    // Close connected older clients before they discard the new draft fields.
    // Records are preserved; inline draft photos migrate lazily on opening.
    this.version(2).stores({ state: "id", blobs: "hash", drafts: "key" });
    this.version(3).stores({ state: "id", blobs: "hash", drafts: "key" });
    this.version(4).stores({ state: "id", blobs: "hash", drafts: "key" });
    this.version(5).stores({ state: "id", blobs: "hash", drafts: "key" });
    this.on("versionchange", () => {
      this.close();
      if (typeof window !== "undefined")
        window.dispatchEvent(new Event("db-versionchange"));
      // Suppress Dexie's default handler, which enables automatic reopening.
      return false;
    });
  }
}
export const db = new AppDB();
export const initial = (): Root => ({
  id: "root",
  version: 0,
  library: emptyLibrary(),
  archives: [],
  conflicts: [],
  deviceId: uid(),
  sync: { status: "Не подключено" },
});
export async function load(database = db): Promise<Root> {
  await database.transaction("rw", database.state, async () => {
    if (!(await database.state.get("root")))
      await database.state.add(initial());
  });
  return (await database.state.get("root"))!;
}
export class Changed extends Error {
  constructor() {
    super(
      "Данные изменились в другой вкладке. Обновите просмотр и повторите действие.",
    );
  }
}
export async function commit(
  next: Root,
  expected: number,
  blobs: BlobRecord[] = [],
  database = db,
  options: CommitOptions = {},
) {
  for (const r of next.library.recipes) {
    validateRecipe(r);
    r.revision = await recipeRevision(r);
  }
  const before = await database.state.get("root");
  if (!before || before.version !== expected) throw new Changed();
  if (before.replica && !next.replica) next.replica = await seed(next.library);
  if (next.replica) {
    if (next.replica.libraryId !== next.library.id) {
      next.replica = await seed(next.library);
      delete next.cloud;
    } else if (options.replicaOnly || before.library.id !== next.library.id) {
      if (
        canonicalLibrary(project(next.replica)) !==
        canonicalLibrary(next.library)
      )
        throw Error("Проекция реплики не совпадает с библиотекой");
    } else {
      await recordChanges(next.replica, before.library, next.library);
      // Re-apply monotonic import metadata after any local registry change.
      const projected = project(next.replica);
      next.library.receipts = projected.receipts;
      next.library.rejected = projected.rejected;
    }
  }
  if (
    next.sync.base &&
    !next.sync.status.startsWith("Конфликт") &&
    !next.sync.pending
  ) {
    next.sync.status =
      (await sha(next.library)) === next.sync.base.contentHash
        ? "Подтверждено на момент сверки"
        : "Ожидает обмена";
  }
  await checkLibrary(next.library);
  next.version = expected + 1;
  await database.transaction(
    "rw",
    database.state,
    database.blobs,
    database.drafts,
    async () => {
      const current = await database.state.get("root");
      if (!current || current.version !== expected) throw new Changed();
      if (options.removeDraft) {
        const stored = await database.drafts.get(options.removeDraft.key);
        if (stored?.editToken === options.removeDraft.editToken)
          await database.drafts.delete(options.removeDraft.key);
      }
      for (const b of blobs) {
        const old = await database.blobs.get(b.hash);
        if (old && old.mime !== b.mime) throw Error("Конфликт вложения");
        await database.blobs.put(b);
      }
      const libs = [
        next.library,
        ...(next.previous ? [next.previous] : []),
        ...next.archives.map((x) => x.library),
        ...next.conflicts.map((x) => x.library),
      ];
      const refs = new Set(
        libs.flatMap((l) =>
          l.recipes.flatMap((r) => r.photos.map((p) => p.hash)),
        ),
      );
      if (next.replica)
        for (const hash of replicaPhotos(next.replica).keys()) refs.add(hash);
      if (next.previousReplica)
        for (const hash of replicaPhotos(next.previousReplica).keys())
          refs.add(hash);
      next.cooking?.recipe.photos.forEach((p) => refs.add(p.hash));
      next.finished?.photos.forEach((p) => refs.add(p.hash));
      for (const draft of await database.drafts.toArray())
        draft.recipe.photos.forEach((p) => {
          if (!draft.blobs.some((b) => b.hash === p.hash)) refs.add(p.hash);
        });
      for (const packet of [next.sync.pending])
        packet?.library.recipes.forEach((r) =>
          r.photos.forEach((p) => refs.add(p.hash)),
        );
      for (const hash of refs)
        if (
          !(await database.blobs.get(hash)) &&
          !next.replica?.missingPhotos.includes(hash) &&
          !next.previousReplica?.missingPhotos.includes(hash)
        )
          throw Error("Вложение отсутствует. Сохранение отменено.");
      await database.state.put(next);
      // Blob reclamation is part of the same transaction and respects sessions, pending and archives.
      for (const key of await database.blobs.toCollection().primaryKeys())
        if (!refs.has(key)) await database.blobs.delete(key);
    },
  );
  if (typeof window !== "undefined")
    window.dispatchEvent(
      new CustomEvent("multichef-saved", {
        detail: {
          syncNeeded:
            !options.replicaOnly &&
            canonicalLibrary(before.library) !== canonicalLibrary(next.library),
        },
      }),
    );
}
export async function mutate(
  fn: (state: Root) => void,
  expected?: number,
  database = db,
  blobs: BlobRecord[] = [],
  options: CommitOptions = {},
) {
  const current = await load(database);
  if (expected !== undefined && current.version !== expected)
    throw new Changed();
  const next = structuredClone(current);
  fn(next);
  await commit(next, current.version, blobs, database, options);
  return next;
}
export async function persistDraft(draft: Draft, database = db) {
  await database.transaction(
    "rw",
    database.drafts,
    database.blobs,
    async () => {
      for (const b of draft.blobs) {
        const old = await database.blobs.get(b.hash);
        if (old && old.mime !== b.mime)
          throw Error("Конфликт вложения черновика");
        if (!old) await database.blobs.add(b);
      }
      await database.drafts.put({ ...draft, blobs: [] });
    },
  );
}
export const getBlob = (hash: string) => db.blobs.get(hash);
export async function applyLibrary(
  library: Library,
  expectedHash: string,
  _expectedVersion: number,
  blobs: BlobRecord[] = [],
) {
  const root = await load();
  if ((await sha(root.library)) !== expectedHash) throw new Changed();
  return mutate(
    (s) => {
      s.library = library;
    },
    root.version,
    db,
    blobs,
  );
}
export function variant(library: Library, label: string): Variant {
  return {
    id: uid(),
    label,
    createdAt: new Date().toISOString(),
    library: structuredClone(library),
  };
}
export function switchLibrary(state: Root, library: Library) {
  if (state.cooking)
    throw Error("Перед переключением завершите или отмените текущую готовку");
  const selected = mergeProtection(library, [
    state.library,
    ...(state.previous ? [state.previous] : []),
    ...state.archives.map((v) => v.library),
    ...state.conflicts.map((v) => v.library),
  ]);
  state.previous = structuredClone(state.library);
  state.previousReplica = state.replica
    ? structuredClone(state.replica)
    : undefined;
  state.library = selected;
  state.sync = { status: "Не подключено" };
  delete state.cloud;
  delete state.replica;
}
export function deleteArchive(state: Root, id: string) {
  const removed = state.archives.find((v) => v.id === id);
  if (!removed) throw Error("Архив уже удалён");
  state.library = mergeProtection(state.library, [removed.library]);
  if (state.previous)
    state.previous = mergeProtection(state.previous, [removed.library]);
  state.archives = state.archives
    .filter((v) => v.id !== id)
    .map((v) => ({
      ...v,
      library: mergeProtection(v.library, [removed.library]),
    }));
  state.conflicts = state.conflicts.map((v) => ({
    ...v,
    library: mergeProtection(v.library, [removed.library]),
  }));
}
