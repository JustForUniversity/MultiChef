import { canonical, emptyLibrary, sha } from "./domain";
import { normalize } from "./domain";
import type {
  Library,
  Recipe,
  Entry,
  Photo,
  PoolTag,
  PoolProduct,
} from "./domain";
import { checkLibrary } from "./validation";

// Content hashes identify revisions, not their delivery or the device clock.
export type ObjectKey =
  | `recipe:${string}`
  | `shopping:${string}`
  | `tag:${string}`
  | `product:${string}`
  | `receipt:${string}`
  | `rejected:${string}`;
export type ObjectValue =
  Recipe | Entry | PoolTag | PoolProduct | string | string[] | null;
export type Revision = {
  id: string;
  object: ObjectKey;
  parents: string[];
  value: ObjectValue;
};
export type RevisionBatch = {
  kind: "multichef-revisions";
  schemaVersion: 1;
  libraryId: string;
  revisions: Revision[];
};
export type Replica = {
  schemaVersion: 1;
  libraryId: string;
  revisions: Record<string, Revision>;
  // A revision is acknowledged only after its exact bytes have been read back.
  published: string[];
  preferred: Record<string, string>;
  missingPhotos: string[];
};
export const emptyReplica = (libraryId: string): Replica => ({
  schemaVersion: 1,
  libraryId,
  revisions: {},
  published: [],
  preferred: {},
  missingPhotos: [],
});
export function objects(library: Library): Map<ObjectKey, ObjectValue> {
  const result = new Map<ObjectKey, ObjectValue>();
  for (const r of library.recipes) result.set(`recipe:${r.id}`, r);
  for (const e of library.shopping) result.set(`shopping:${e.id}`, e);
  for (const item of library.tagPool || []) result.set(`tag:${item.id}`, item);
  for (const item of library.productPool || [])
    result.set(`product:${item.id}`, item);
  for (const [id, value] of Object.entries(library.receipts))
    result.set(`receipt:${id}`, value);
  for (const [id, value] of Object.entries(library.rejected))
    result.set(`rejected:${id}`, [...value].sort());
  return result;
}
export const canonicalLibrary = (l: Library) => {
  const { tagPool, productPool, ...rest } = l;
  return canonical({
    ...rest,
    recipes: [...l.recipes].sort((a, b) => a.id.localeCompare(b.id)),
    shopping: [...l.shopping].sort((a, b) => a.id.localeCompare(b.id)),
    ...(tagPool?.length
      ? { tagPool: [...tagPool].sort((a, b) => a.id.localeCompare(b.id)) }
      : {}),
    ...(productPool?.length
      ? {
          productPool: [...productPool].sort((a, b) =>
            a.id.localeCompare(b.id),
          ),
        }
      : {}),
  });
};
export const revisionHash = (r: Omit<Revision, "id">) =>
  sha({ schemaVersion: 1, ...r });
export async function revision(
  object: ObjectKey,
  parents: string[],
  value: ObjectValue,
): Promise<Revision> {
  const body = {
    object,
    parents: [...new Set(parents)].sort(),
    value: structuredClone(value),
  };
  return { id: await revisionHash(body), ...body };
}
export function heads(replica: Replica): Map<ObjectKey, Revision[]> {
  const superseded = new Set(
    Object.values(replica.revisions).flatMap((r) => r.parents),
  );
  const result = new Map<ObjectKey, Revision[]>();
  for (const r of Object.values(replica.revisions)) {
    if (superseded.has(r.id)) continue;
    const rows = result.get(r.object) || [];
    rows.push(r);
    result.set(r.object, rows);
  }
  for (const rows of result.values())
    rows.sort((a, b) => a.id.localeCompare(b.id));
  return result;
}
export function isConflict(rows: Revision[]): boolean {
  return (
    new Set(
      rows.map((r) =>
        /^(tag|product):/.test(r.object) && r.value
          ? canonical({
              name: normalize((r.value as PoolTag).name),
              unit: normalize((r.value as PoolProduct).defaultUnit || ""),
            })
          : canonical(r.value),
      ),
    ).size > 1
  );
}
export function objectConflicts(replica: Replica) {
  return [...heads(replica)].filter(
    ([key, rows]) =>
      /^(recipe|shopping|tag|product):/.test(key) && isConflict(rows),
  );
}
export function chosen(
  replica: Replica,
  key: ObjectKey,
  rows: Revision[],
): Revision {
  // Equivalent spellings of a pool item share one deterministic display value.
  if (/^(tag|product):/.test(key) && !isConflict(rows)) return rows[0];
  // Prefer the previously displayed local version; on a fresh device use a stable live version.
  return (
    (/^(recipe|shopping|tag|product):/.test(key)
      ? rows.find((r) => r.id === replica.preferred[key] && r.value !== null)
      : undefined) ||
    rows.find((r) => r.value !== null) ||
    rows[0]
  );
}
export function project(replica: Replica): Library {
  const library = { ...emptyLibrary(), id: replica.libraryId };
  for (const [key, rows] of heads(replica)) {
    const value = chosen(replica, key, rows).value;
    if (value === null) continue;
    const id = key.slice(key.indexOf(":") + 1);
    if (key.startsWith("recipe:"))
      library.recipes.push(structuredClone(value as Recipe));
    if (key.startsWith("shopping:"))
      library.shopping.push(structuredClone(value as Entry));
    if (key.startsWith("tag:"))
      (library.tagPool ||= []).push(structuredClone(value as PoolTag));
    if (key.startsWith("product:"))
      (library.productPool ||= []).push(structuredClone(value as PoolProduct));
    if (key.startsWith("receipt:")) library.receipts[id] = value as string;
    if (key.startsWith("rejected:")) library.rejected[id] = value as string[];
  }
  library.tagPool?.sort((a, b) => a.id.localeCompare(b.id));
  library.productPool?.sort((a, b) => a.id.localeCompare(b.id));
  library.recipes.sort((a, b) => a.id.localeCompare(b.id));
  library.shopping.sort((a, b) => a.id.localeCompare(b.id));
  // Import replay protection is monotonic technical metadata, not a user-editable object.
  // Every historical receipt stays protected even if a restored branch no longer accepts it.
  for (const r of Object.values(replica.revisions)) {
    const id = r.object.slice(r.object.indexOf(":") + 1);
    const hashes =
      r.object.startsWith("rejected:") && Array.isArray(r.value)
        ? r.value
        : r.object.startsWith("receipt:") &&
            typeof r.value === "string" &&
            library.receipts[id] !== r.value
          ? [r.value]
          : [];
    if (hashes.length)
      library.rejected[id] = [
        ...new Set([...(library.rejected[id] || []), ...hashes]),
      ].sort();
  }
  return library;
}
export async function seed(library: Library): Promise<Replica> {
  const replica = emptyReplica(library.id);
  for (const [key, value] of objects(library)) {
    const r = await revision(key, [], value);
    replica.revisions[r.id] = r;
    replica.preferred[key] = r.id;
  }
  return replica;
}
export async function recordChanges(
  replica: Replica,
  before: Library,
  after: Library,
): Promise<void> {
  if (before.id !== after.id || after.id !== replica.libraryId)
    throw Error("Изменилась библиотека реплики");
  const old = objects(before),
    next = objects(after),
    tips = heads(replica);
  for (const key of new Set([...old.keys(), ...next.keys()])) {
    const a = old.get(key) ?? null,
      b = next.get(key) ?? null;
    if (canonical(a) === canonical(b)) continue;
    const rows = tips.get(key) || [];
    if (/^(recipe|shopping|tag|product):/.test(key) && isConflict(rows))
      throw Error(
        "Сначала разрешите конфликт этого объекта. Остальная библиотека доступна.",
      );
    const r = await revision(
      key,
      rows.map((r) => r.id),
      b,
    );
    replica.revisions[r.id] = r;
    replica.preferred[key] = r.id;
  }
}
const hashPattern = /^[a-f0-9]{64}$/;
const keyPattern =
  /^(recipe|shopping|tag|product|receipt|rejected):[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
export async function checkRevision(r: Revision): Promise<void> {
  if (
    !r ||
    typeof r !== "object" ||
    Object.keys(r).sort().join() !== "id,object,parents,value" ||
    !hashPattern.test(r.id) ||
    !keyPattern.test(r.object) ||
    !Array.isArray(r.parents) ||
    r.parents.some((id) => !hashPattern.test(id)) ||
    canonical(r.parents) !== canonical([...new Set(r.parents)].sort()) ||
    (await revisionHash({
      object: r.object,
      parents: r.parents,
      value: r.value,
    })) !== r.id
  )
    throw Error("Повреждена ревизия объекта");
  if (r.value === null) return;
  const id = r.object.slice(r.object.indexOf(":") + 1);
  const l = { ...emptyLibrary(), id };
  if (r.object.startsWith("recipe:")) {
    if ((r.value as Recipe).id !== id) throw Error("Не совпадает ID рецепта");
    l.recipes = [r.value as Recipe];
  } else if (r.object.startsWith("shopping:")) {
    if ((r.value as Entry).id !== id) throw Error("Не совпадает ID покупки");
    l.shopping = [r.value as Entry];
  } else if (r.object.startsWith("tag:") || r.object.startsWith("product:")) {
    if ((r.value as PoolTag).id !== id)
      throw Error("Не совпадает ID элемента пула");
    if (r.object.startsWith("tag:")) l.tagPool = [r.value as PoolTag];
    else l.productPool = [r.value as PoolProduct];
  } else if (r.object.startsWith("receipt:"))
    l.receipts[id] = r.value as string;
  else l.rejected[id] = r.value as string[];
  await checkLibrary(l);
}
export async function checkGraph(replica: Replica): Promise<void> {
  if (
    replica.schemaVersion !== 1 ||
    !replica.revisions ||
    !Array.isArray(replica.published) ||
    !replica.preferred ||
    !Array.isArray(replica.missingPhotos)
  )
    throw Error("Неизвестный формат реплики");
  for (const [id, r] of Object.entries(replica.revisions)) {
    if (id !== r.id) throw Error("ID ревизии не совпадает");
    await checkRevision(r);
    for (const parent of r.parents) {
      const p = replica.revisions[parent];
      if (!p)
        throw Error(
          "Не хватает предшествующей ревизии. Повторите синхронизацию.",
        );
      if (p.object !== r.object) throw Error("Предшественник другого объекта");
    }
  }
  // Iterative topological validation avoids recursion limits after a long offline history.
  const degrees = new Map<string, number>(),
    children = new Map<string, string[]>();
  for (const r of Object.values(replica.revisions)) {
    degrees.set(r.id, r.parents.length);
    for (const p of r.parents)
      children.set(p, [...(children.get(p) || []), r.id]);
  }
  const queue = [...degrees].filter(([, n]) => n === 0).map(([id]) => id);
  for (let i = 0; i < queue.length; i++)
    for (const child of children.get(queue[i]) || []) {
      degrees.set(child, degrees.get(child)! - 1);
      if (!degrees.get(child)) queue.push(child);
    }
  if (queue.length !== degrees.size) throw Error("Цикл ревизий");
  if (replica.published.some((id) => !replica.revisions[id]))
    throw Error("Неизвестная подтверждённая ревизия");
  await checkLibrary(project(replica));
}
export async function mergeRevisions(
  replica: Replica,
  incoming: Revision[],
): Promise<Replica> {
  const next = structuredClone(replica);
  for (const r of incoming) {
    await checkRevision(r);
    const old = next.revisions[r.id];
    if (old && canonical(old) !== canonical(r))
      throw Error("Изменена неизменяемая ревизия");
    next.revisions[r.id] = structuredClone(r);
  }
  await checkGraph(next);
  return next;
}
export async function resolveObject(
  replica: Replica,
  key: ObjectKey,
  selected: string,
  observed: string[],
): Promise<Replica> {
  const rows = heads(replica).get(key) || [];
  if (
    canonical(rows.map((r) => r.id).sort()) !== canonical([...observed].sort())
  )
    throw Error("Появилась новая версия. Повторите выбор.");
  const selection = rows.find((r) => r.id === selected);
  if (!selection) throw Error("Версия уже изменилась");
  const next = structuredClone(replica);
  const r = await revision(
    key,
    rows.map((r) => r.id),
    selection.value,
  );
  next.revisions[r.id] = r;
  next.preferred[key] = r.id;
  return next;
}
export type TrashItem = {
  key: ObjectKey;
  deleted: Revision;
  previous: Revision;
  deletionIds: string[];
};
// Confirming an already deleted object creates a null child of null heads.
// This closes its user-facing trash entry without removing causal history.
function clearedDeletion(replica: Replica, r: Revision): boolean {
  return (
    r.value === null &&
    r.parents.length > 0 &&
    r.parents.every((id) => replica.revisions[id]?.value === null)
  );
}
export function trash(replica: Replica): TrashItem[] {
  const result: TrashItem[] = [];
  for (const [key, rows] of heads(replica)) {
    if (
      isConflict(rows) ||
      rows[0].value !== null ||
      !/^(recipe|shopping|tag|product):/.test(key)
    )
      continue;
    const available = rows.filter((r) => !clearedDeletion(replica, r));
    if (!available.length) continue;
    const deleted = available[0];
    const queue = [...deleted.parents],
      seen = new Set<string>();
    for (let i = 0; i < queue.length; i++) {
      const previous = replica.revisions[queue[i]];
      if (!previous || seen.has(previous.id)) continue;
      seen.add(previous.id);
      if (previous.value !== null) {
        result.push({
          key,
          deleted,
          previous,
          deletionIds: rows.map((r) => r.id),
        });
        break;
      }
      queue.push(...previous.parents);
    }
  }
  return result;
}
export async function clearTrash(
  replica: Replica,
  observed: TrashItem[] = trash(replica),
): Promise<Replica> {
  const tips = heads(replica),
    current = new Map(trash(replica).map((item) => [item.key, item]));
  const next = structuredClone(replica);
  for (const item of observed) {
    const actual = current.get(item.key);
    if (
      !actual ||
      canonical(actual.deletionIds) !== canonical(item.deletionIds)
    )
      throw Error("Корзина изменилась. Проверьте список и повторите очистку.");
    const r = await revision(
      item.key,
      tips.get(item.key)!.map((row) => row.id),
      null,
    );
    next.revisions[r.id] = r;
    next.preferred[item.key] = r.id;
  }
  return next;
}

export async function restoreObject(
  replica: Replica,
  key: ObjectKey,
): Promise<Replica> {
  const item = trash(replica).find((i) => i.key === key);
  if (!item) throw Error("Объект больше не находится в корзине");
  const next = structuredClone(replica);
  const r = await revision(
    key,
    heads(replica)
      .get(key)!
      .map((r) => r.id),
    item.previous.value,
  );
  next.revisions[r.id] = r;
  next.preferred[key] = r.id;
  return next;
}
export function replicaPhotos(replica: Replica): Map<string, Photo> {
  const refs = new Map<string, Photo>();
  for (const r of Object.values(replica.revisions))
    if (r.object.startsWith("recipe:") && r.value) {
      for (const p of (r.value as Recipe).photos) {
        if (refs.has(p.hash) && refs.get(p.hash)!.mime !== p.mime)
          throw Error("Конфликт MIME фотографии");
        refs.set(p.hash, p);
      }
    }
  return refs;
}
