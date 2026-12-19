export type Quantity =
  | { kind: "number"; value: string; unit: string }
  | { kind: "text"; text: string };
export type Group = { id: string; title: string };
export type Ingredient = {
  id: string;
  name: string;
  quantity?: Quantity;
  detail?: string;
  groupId?: string;
};
export type Action = {
  id: string;
  text: string;
  groupId?: string;
  timerSeconds?: number;
  dependencies?: { actionId: string; event: "start" | "finish" }[];
};
export type Note = {
  id: string;
  text: string;
  createdAt?: string;
  updatedAt?: string;
};
export type Photo = { id: string; mime: string; hash: string };
export type Recipe = {
  id: string;
  revision: string;
  title: string;
  description?: string;
  ingredients: Ingredient[];
  actions: Action[];
  ingredientGroups: Group[];
  actionGroups: Group[];
  tags: string[];
  notes: Note[];
  photos: Photo[];
  sources: string[];
};
export type Entry = {
  id: string;
  name: string;
  quantity?: Quantity;
  detail?: string;
  done: boolean;
  source?: { recipeId: string; ingredientId: string; title: string };
};
export type PoolTag = { id: string; name: string };
export type PoolProduct = { id: string; name: string; defaultUnit?: string };
export type Library = {
  id: string;
  recipes: Recipe[];
  shopping: Entry[];
  tagPool?: PoolTag[];
  productPool?: PoolProduct[];
  receipts: Record<string, string>;
  rejected: Record<string, string[]>;
};
export type Variant = {
  id: string;
  label: string;
  library: Library;
  createdAt: string;
};
export type Cooking = {
  id: string;
  recipe: Recipe;
  states: Record<
    string,
    { status: "pending" | "running" | "done"; deadline?: number }
  >;
  startedAt: number;
};
export type BlobRecord = { hash: string; mime: string; bytes: Uint8Array };
export const uid = () => crypto.randomUUID();
export const normalize = (s: string) =>
  s.trim().replace(/\s+/g, " ").toLocaleLowerCase("ru");
export const emptyLibrary = (): Library => ({
  id: uid(),
  recipes: [],
  shopping: [],
  receipts: {},
  rejected: {},
});
export const newRecipe = (): Recipe => ({
  id: uid(),
  revision: "",
  title: "",
  ingredients: [],
  actions: [],
  ingredientGroups: [],
  actionGroups: [],
  tags: [],
  notes: [],
  photos: [],
  sources: [],
});
export function canonical(value: unknown): string {
  if (value === undefined) throw Error("Неопределённое значение в данных");
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  return (
    "{" +
    Object.entries(value)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, v]) => JSON.stringify(k) + ":" + canonical(v))
      .join(",") +
    "}"
  );
}
export async function sha(value: unknown): Promise<string> {
  const bytes =
    value instanceof Uint8Array
      ? value
      : new TextEncoder().encode(canonical(value));
  return [
    ...new Uint8Array(
      await crypto.subtle.digest("SHA-256", new Uint8Array(bytes).buffer),
    ),
  ]
    .map((n) => n.toString(16).padStart(2, "0"))
    .join("");
}
export const recipeRevision = ({ revision: _, ...r }: Recipe) => sha(r);
export function quantityText(q?: Quantity) {
  return !q ? "" : q.kind === "text" ? q.text : `${q.value} ${q.unit}`.trim();
}
export function parseQuantity(text: string): Quantity | undefined {
  const s = text.trim();
  if (!s) return undefined;
  const match = s.match(/^(-?\d+(?:[.,]\d+)?)\s*(.*)$/);
  if (match && !match[2].startsWith("/")) {
    const raw = match[1].replace(",", ".");
    // Keep an invalid numeric draft editable; validation reports it on save.
    return {
      kind: "number",
      value:
        raw.length <= 40 && Number.isFinite(Number(raw)) && Number(raw) > 0
          ? decimal(raw)
          : raw,
      unit: match[2].trim(),
    };
  }
  return { kind: "text", text: s };
}
export function decimal(s: string): string {
  if (
    !/^\d+(\.\d+)?$/.test(s) ||
    s.length > 40 ||
    Number(s) <= 0 ||
    !Number.isFinite(Number(s))
  )
    throw Error("Количество должно быть положительным десятичным числом");
  return s
    .replace(/^0+(?=\d)/, "")
    .replace(/(\.\d*?)0+$/, "$1")
    .replace(/\.$/, "");
}
export function addDecimal(a: string, b: string): string {
  const places = Math.max(
    a.split(".")[1]?.length || 0,
    b.split(".")[1]?.length || 0,
  );
  const int = (s: string) =>
    BigInt(
      s.replace(".", "") + "0".repeat(places - (s.split(".")[1]?.length || 0)),
    );
  const sum = (int(a) + int(b)).toString().padStart(places + 1, "0");
  // The input limit applies to contributions, not to their exact derived sum.
  return (places ? sum.slice(0, -places) + "." + sum.slice(-places) : sum)
    .replace(/(\.\d*?)0+$/, "$1")
    .replace(/\.$/, "");
}
export function appendInstructions(recipe: Recipe, text: string): Recipe {
  return {
    ...recipe,
    actions: [
      ...recipe.actions,
      ...text
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
        .map((text) => ({ id: uid(), text })),
    ],
  };
}
export function aggregate(entries: Entry[]) {
  const map = new Map<
    string,
    {
      key: string;
      entries: Entry[];
      name: string;
      detail?: string;
      quantity?: Quantity;
      done: boolean;
    }
  >();
  for (const entry of entries) {
    const q = entry.quantity;
    const key = canonical([
      normalize(entry.name),
      normalize(entry.detail || ""),
      entry.done,
      q?.kind === "number" ? normalize(q.unit) : entry.id,
    ]);
    const group = map.get(key);
    if (group) {
      group.entries.push(entry);
      if (group.quantity?.kind === "number" && q?.kind === "number")
        group.quantity = {
          ...group.quantity,
          value: addDecimal(group.quantity.value, q.value),
        };
    } else
      map.set(key, {
        key,
        entries: [entry],
        name: entry.name,
        detail: entry.detail,
        quantity: q,
        done: entry.done,
      });
  }
  return [...map.values()];
}
export function validateRecipe(r: Recipe) {
  if (!r.title.trim()) throw Error("Укажите название рецепта");
  for (const note of r.notes)
    if (!note.text.trim())
      throw Error("Введите текст заметки или удалите пустую заметку");
  if (r.tags.some((t) => !t.trim()) || r.sources.some((s) => !s.trim()))
    throw Error("Удалите пустые теги и источники");
  if (
    r.title.length > 300 ||
    r.actions.length > 200 ||
    r.ingredients.length > 1000 ||
    r.notes.length > 500 ||
    r.tags.length > 100 ||
    r.sources.length > 100 ||
    r.ingredientGroups.length > 100 ||
    r.actionGroups.length > 100
  )
    throw Error("Превышен лимит элементов рецепта");
  const unique = (items: { id: string }[]) => {
    if (new Set(items.map((x) => x.id)).size !== items.length)
      throw Error("Повтор идентификатора элемента");
  };
  [
    r.ingredients,
    r.actions,
    r.ingredientGroups,
    r.actionGroups,
    r.notes,
    r.photos,
  ].forEach(unique);
  const checkGroup = (id: string | undefined, groups: Group[]) => {
    if (id && !groups.some((g) => g.id === id))
      throw Error("Ссылка на неизвестную группу");
  };
  for (const i of r.ingredients) {
    if (!i.name.trim()) throw Error("Пустое название ингредиента");
    checkGroup(i.groupId, r.ingredientGroups);
    if (i.quantity?.kind === "number") decimal(i.quantity.value);
    else if (i.quantity && !i.quantity.text.trim())
      throw Error("Пустое количество");
  }
  for (const g of [...r.ingredientGroups, ...r.actionGroups])
    if (!g.title.trim()) throw Error("Пустое название группы");
  const visited = new Set<string>();
  const visit = (id: string, path: Set<string>) => {
    if (visited.has(id)) return;
    if (path.has(id)) throw Error("Цикл зависимостей");
    const action = r.actions.find((a) => a.id === id);
    if (!action) throw Error("Ссылка на неизвестный шаг");
    for (const d of action.dependencies || []) {
      const p = r.actions.find((a) => a.id === d.actionId);
      if (!p) throw Error("Ссылка на неизвестный шаг");
      if (d.event === "start" && !p.timerSeconds)
        throw Error("Начало можно указать только для шага с таймером");
      visit(d.actionId, new Set([...path, id]));
    }
    visited.add(id);
  };
  for (const a of r.actions) {
    if (!a.text.trim()) throw Error("Пустой текст шага");
    checkGroup(a.groupId, r.actionGroups);
    if (
      a.timerSeconds !== undefined &&
      (!Number.isSafeInteger(a.timerSeconds) ||
        a.timerSeconds <= 0 ||
        a.timerSeconds > 31536000)
    )
      throw Error("Некорректная длительность таймера");
    visit(a.id, new Set());
  }
}
export function startCooking(r: Recipe, now: number): Cooking {
  if (!r.actions.length) throw Error("Сначала добавьте шаги");
  return {
    id: uid(),
    recipe: structuredClone(r),
    states: Object.fromEntries(
      r.actions.map((a) => [a.id, { status: "pending" }]),
    ),
    startedAt: now,
  };
}
export function expire(c: Cooking, now: number) {
  for (const s of Object.values(c.states))
    if (s.status === "running" && s.deadline! <= now) s.status = "done";
  return c;
}
export function toggleStep(c: Cooking, id: string, now: number) {
  expire(c, now);
  const a = c.recipe.actions.find((a) => a.id === id)!;
  const s = c.states[id];
  if (s.status === "pending")
    c.states[id] = a.timerSeconds
      ? { status: "running", deadline: now + a.timerSeconds * 1000 }
      : { status: "done" };
  else c.states[id] = { status: "pending" };
}
export function ready(c: Cooking, a: Action) {
  return (
    c.states[a.id].status === "pending" &&
    (a.dependencies || []).every((d) => {
      const s = c.states[d.actionId];
      return d.event === "start" ? s.status !== "pending" : s.status === "done";
    })
  );
}
export function mergeProtection(selected: Library, others: Library[]): Library {
  const next = structuredClone(selected);
  for (const l of [selected, ...others]) {
    if (l.id !== selected.id) continue;
    for (const [id, hashes] of Object.entries(l.rejected))
      next.rejected[id] = [
        ...new Set([...(next.rejected[id] || []), ...hashes]),
      ];
    if (l !== selected)
      for (const [id, h] of Object.entries(l.receipts))
        next.rejected[id] = [...new Set([...(next.rejected[id] || []), h])];
  }
  return next;
}
