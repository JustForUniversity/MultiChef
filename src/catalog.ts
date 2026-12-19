import { normalize, parseQuantity, sha } from "./domain";
import type { Library, Quantity, PoolTag, PoolProduct } from "./domain";
export type PoolKind = "tag" | "product";
export type PoolItem = PoolTag | PoolProduct;
export const cleanPoolName = (name: string) => name.trim().replace(/\s+/g, " ");
export function checkPoolItem(kind: PoolKind, item: PoolItem) {
  if (
    !item ||
    typeof item.name !== "string" ||
    !item.name ||
    item.name.length > 300 ||
    cleanPoolName(item.name) !== item.name
  )
    throw Error("Название в пуле должно содержать от 1 до 300 символов");
  if (kind === "tag" && item.name.includes(","))
    throw Error("В названии тега не должно быть запятых");
  const unit = (item as PoolProduct).defaultUnit;
  if (
    unit !== undefined &&
    (typeof unit !== "string" ||
      !unit ||
      unit.length > 30 ||
      cleanPoolName(unit) !== unit)
  )
    throw Error("Единица по умолчанию должна содержать от 1 до 30 символов");
}
// Stable birth identity prevents duplicate concurrent additions of the same name.
// Renaming an existing item retains its identity.
export async function poolId(kind: PoolKind, name: string) {
  const hash = await sha({ kind, name: normalize(name) });
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-8${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}
export function defaultUnitText(text: string, unit?: string) {
  return unit && /^\d+(?:[.,]\d+)?$/.test(text.trim())
    ? `${text.trim()} ${unit}`
    : text;
}
export function withDefaultUnit(
  text: string,
  unit?: string,
): Quantity | undefined {
  return parseQuantity(defaultUnitText(text, unit));
}
export function poolItems(library: Library, kind: PoolKind): PoolItem[] {
  return kind === "tag" ? library.tagPool || [] : library.productPool || [];
}
export function unitFor(
  library: Library,
  name: string,
  blocked = new Set<string>(),
) {
  const matches = (library.productPool || []).filter(
    (p) => !blocked.has(p.id) && normalize(p.name) === normalize(name),
  );
  return new Set(matches.map((p) => normalize(p.defaultUnit || ""))).size === 1
    ? matches[0]?.defaultUnit
    : undefined;
}
export function uniquePool(items: PoolItem[]) {
  const names = new Set<string>();
  return [...items]
    .sort((a, b) => a.id.localeCompare(b.id))
    .filter((item) => {
      const key =
        normalize(item.name) +
        "\n" +
        normalize((item as PoolProduct).defaultUnit || "");
      if (names.has(key)) return false;
      names.add(key);
      return true;
    })
    .sort((a, b) => a.name.localeCompare(b.name, "ru"));
}
export type PoolCandidate = { name: string; defaultUnit?: string };
export function poolCandidates(library: Library) {
  const tags = new Map<string, PoolCandidate>(),
    products = new Map<string, { name: string; units: Set<string> }>();
  const skipped: string[] = [];
  for (const recipe of library.recipes)
    for (const text of recipe.tags) {
      const name = cleanPoolName(text);
      if (!name) continue;
      if (name.length > 300 || name.includes(",")) {
        skipped.push(name);
        continue;
      }
      if (!tags.has(normalize(name))) tags.set(normalize(name), { name });
    }
  const entries = [
    ...library.recipes.flatMap((r) => r.ingredients),
    ...library.shopping,
  ];
  for (const entry of entries) {
    const name = cleanPoolName(entry.name);
    if (!name) continue;
    if (name.length > 300) {
      skipped.push(name);
      continue;
    }
    const key = normalize(name),
      candidate = products.get(key) || { name, units: new Set<string>() };
    const unit =
      entry.quantity?.kind === "number"
        ? cleanPoolName(entry.quantity.unit)
        : "";
    if (
      unit &&
      unit.length <= 30 &&
      ![...candidate.units].some(
        (existing) => normalize(existing) === normalize(unit),
      )
    )
      candidate.units.add(unit);
    products.set(key, candidate);
  }
  const existingTags = new Set(
    (library.tagPool || []).map((p) => normalize(p.name)),
  );
  const existingProducts = new Set(
    (library.productPool || []).map((p) => normalize(p.name)),
  );
  return {
    tags: [...tags.values()]
      .filter((t) => !existingTags.has(normalize(t.name)))
      .sort((a, b) => a.name.localeCompare(b.name, "ru")),
    products: [...products.values()]
      .filter((p) => !existingProducts.has(normalize(p.name)))
      .map((p) => ({
        name: p.name,
        ...(p.units.size === 1 ? { defaultUnit: [...p.units][0] } : {}),
      }))
      .sort((a, b) => a.name.localeCompare(b.name, "ru")),
    skipped: [...new Set(skipped)],
  };
}
