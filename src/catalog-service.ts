import { canonical, normalize, uid } from "./domain";
import type { PoolTag, PoolProduct } from "./domain";
import { db, mutate, Changed } from "./store";
import { heads, isConflict } from "./replica";
import { cleanPoolName, checkPoolItem, poolId, poolItems } from "./catalog";
import type { PoolKind, PoolItem, PoolCandidate } from "./catalog";
async function prepare(kind: PoolKind, candidates: PoolCandidate[]) {
  return Promise.all(
    candidates.map(async (c) => {
      const name = cleanPoolName(c.name),
        unit = kind === "product" ? cleanPoolName(c.defaultUnit || "") : "";
      const item = {
        id: await poolId(kind, name),
        name,
        ...(unit ? { defaultUnit: unit } : {}),
      };
      checkPoolItem(kind, item);
      return item;
    }),
  );
}
function append(
  s: import("./store").Root,
  kind: PoolKind,
  prepared: PoolItem[],
) {
  const items = [...poolItems(s.library, kind)],
    names = new Set(items.map((p) => normalize(p.name)));
  const tips = s.replica ? heads(s.replica) : undefined;
  for (const item of prepared) {
    if (names.has(normalize(item.name))) continue;
    if (isConflict(tips?.get(`${kind}:${item.id}`) || []))
      throw Error("Сначала разрешите конфликт элемента пула в разделе «Обмен»");
    items.push(
      items.some((p) => p.id === item.id) ? { ...item, id: uid() } : item,
    );
    names.add(normalize(item.name));
  }
  if (kind === "tag") s.library.tagPool = items as PoolTag[];
  else s.library.productPool = items as PoolProduct[];
}
export async function addPoolItems(
  kind: PoolKind,
  candidates: PoolCandidate[],
  database = db,
) {
  const prepared = await prepare(kind, candidates);
  return mutate((s) => append(s, kind, prepared), undefined, database);
}
export async function seedPools(
  candidates: { tags: PoolCandidate[]; products: PoolCandidate[] },
  database = db,
) {
  const [tags, products] = await Promise.all([
    prepare("tag", candidates.tags),
    prepare("product", candidates.products),
  ]);
  return mutate(
    (s) => {
      append(s, "tag", tags);
      append(s, "product", products);
    },
    undefined,
    database,
  );
}
export async function updatePoolItem(
  kind: PoolKind,
  observed: PoolItem,
  changes: PoolCandidate | undefined,
  database = db,
) {
  return mutate(
    (s) => {
      const items = poolItems(s.library, kind),
        current = items.find((p) => p.id === observed.id);
      if (!current || canonical(current) !== canonical(observed))
        throw new Changed();
      if (changes) {
        const name = cleanPoolName(changes.name),
          unit =
            kind === "product" ? cleanPoolName(changes.defaultUnit || "") : "";
        const next = {
          id: observed.id,
          name,
          ...(unit ? { defaultUnit: unit } : {}),
        };
        checkPoolItem(kind, next);
        if (
          items.some(
            (p) =>
              p.id !== observed.id && normalize(p.name) === normalize(name),
          )
        )
          throw Error("Такое название уже есть в пуле");
        if (kind === "tag")
          s.library.tagPool = items.map((p) =>
            p.id === observed.id ? next : p,
          );
        else
          s.library.productPool = items.map((p) =>
            p.id === observed.id ? next : p,
          );
      } else {
        if (kind === "tag")
          s.library.tagPool = items.filter((p) => p.id !== observed.id);
        else s.library.productPool = items.filter((p) => p.id !== observed.id);
      }
    },
    undefined,
    database,
  );
}
