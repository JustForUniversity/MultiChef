import fs from "node:fs/promises";
import { createHash } from "node:crypto";
const id = (n) => "00000000-0000-4000-8000-" + String(n).padStart(12, "0");
const png =
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAE0lEQVR4nGNQDXH4dCyNAYiBLAAosgWvrfV31QAAAABJRU5ErkJggg==";
const packet = (n, operations) => ({
  kind: "recipe-exchange",
  schemaVersion: 1,
  packageId: id(n),
  operations,
});
const full = {
  op: "create",
  recipeId: id(2),
  fields: {
    title: "Гуляш с овощами",
    description:
      "Синтетический рецепт для проверки приложения. Время условное.",
    ingredientGroups: [
      { id: id(20), title: "Основа" },
      { id: id(21), title: "Овощи" },
    ],
    ingredients: [
      {
        id: id(30),
        name: "Говядина",
        quantity: { kind: "number", value: "500", unit: "г" },
        detail: "без кости",
        groupId: id(20),
      },
      {
        id: id(31),
        name: "Лук",
        quantity: { kind: "number", value: "2", unit: "шт" },
        groupId: id(21),
      },
      {
        id: id(32),
        name: "Соль",
        quantity: { kind: "text", text: "по вкусу" },
        groupId: id(20),
      },
    ],
    actionGroups: [
      { id: id(40), title: "Приготовление" },
      { id: id(41), title: "Подача" },
    ],
    actions: [
      {
        id: id(50),
        text: "Начать тушение. Условный тестовый таймер.",
        timerSeconds: 5,
        groupId: id(40),
      },
      {
        id: id(51),
        text: "Подготовить овощи параллельно.",
        groupId: id(40),
        dependencies: [{ actionId: id(50), event: "start" }],
      },
      {
        id: id(52),
        text: "Соединить компоненты.",
        groupId: id(40),
        dependencies: [
          { actionId: id(50), event: "finish" },
          { actionId: id(51), event: "finish" },
        ],
      },
      { id: id(53), text: "Дать постоять.", timerSeconds: 10, groupId: id(41) },
    ],
    tags: ["Мультиварка", "Ужин"],
    notes: [
      { id: id(60), text: "В следующий раз проверить количество жидкости." },
    ],
    sources: ["Синтетические испытательные данные"],
    photos: [{ id: id(70), mime: "image/png", dataBase64: png }],
  },
};
const write = (name, p) =>
  fs.writeFile(
    "fixtures/" + name,
    typeof p === "string" ? p : JSON.stringify(p, null, 2) + "\n",
  );
await write(
  "01-title-only.json",
  packet(100, [
    { op: "create", recipeId: id(1), fields: { title: "Идея завтрака" } },
  ]),
);
await write("02-full.json", packet(101, [full]));
await write(
  "03-batch.json",
  packet(102, [
    { op: "create", recipeId: id(1), fields: { title: "Идея завтрака" } },
    full,
  ]),
);
await write("invalid-version.json", {
  ...packet(201, [full]),
  schemaVersion: 2,
});
await write("invalid-unknown-field.json", {
  ...packet(202, [full]),
  extra: true,
});
await write(
  "invalid-duplicate-keys.json",
  '{"kind":"recipe-exchange","kind":"recipe-exchange"}',
);
await write("invalid-duplicate-operation.json", packet(203, [full, full]));
const broken = structuredClone(full);
broken.fields.actions[0].dependencies = [
  { actionId: id(999), event: "finish" },
];
await write("invalid-reference.json", packet(204, [broken]));
const cycle = structuredClone(full);
cycle.fields.actions[0].dependencies = [{ actionId: id(52), event: "finish" }];
await write("invalid-cycle.json", packet(205, [cycle]));
const start = structuredClone(full);
start.fields.actions[0].dependencies = [{ actionId: id(51), event: "start" }];
await write("invalid-start.json", packet(206, [start]));
const photo = structuredClone(full);
photo.fields.photos[0].dataBase64 =
  Buffer.from("<svg></svg>").toString("base64");
await write("invalid-photo.json", packet(207, [photo]));
const ids = structuredClone(full);
ids.fields.ingredients.push(ids.fields.ingredients[0]);
await write("invalid-element-ids.json", packet(208, [ids]));
const collision = structuredClone(full);
collision.fields.title = "Другой рецепт с прежним ID";
await write("invalid-receipt-hash.json", packet(101, [collision]));
await write(
  "invalid-stale-update.json",
  packet(209, [
    {
      op: "update",
      recipeId: id(2),
      baseRevision: "stale",
      fields: { description: "Устаревшее изменение" },
    },
  ]),
);

const recipe = {
  id: full.recipeId,
  title: "",
  ingredients: [],
  actions: [],
  ingredientGroups: [],
  actionGroups: [],
  tags: [],
  notes: [],
  photos: [],
  sources: [],
  ...structuredClone(full.fields),
};
recipe.photos = recipe.photos.map((p) => ({
  id: p.id,
  mime: p.mime,
  hash: createHash("sha256")
    .update(Buffer.from(p.dataBase64, "base64"))
    .digest("hex"),
}));
const canonical = (v) =>
  v === null || typeof v !== "object"
    ? JSON.stringify(v)
    : Array.isArray(v)
      ? "[" + v.map(canonical).join(",") + "]"
      : "{" +
        Object.keys(v)
          .sort()
          .map((k) => JSON.stringify(k) + ":" + canonical(v[k]))
          .join(",") +
        "}";
const baseRevision = createHash("sha256")
  .update(canonical(recipe))
  .digest("hex");
const actions = structuredClone(recipe.actions);
actions[0].text += " Уточнение: проверить уровень жидкости.";
await write(
  "04-update-actions.json",
  packet(110, [
    { op: "update", recipeId: recipe.id, baseRevision, fields: { actions } },
  ]),
);
await write(
  "05-clear-tags.json",
  packet(111, [
    { op: "update", recipeId: recipe.id, baseRevision, fields: { tags: [] } },
  ]),
);
