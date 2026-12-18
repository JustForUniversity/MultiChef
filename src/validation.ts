import Ajv from "ajv";
import recipeSchema from "../public/recipe-exchange.schema.json";
import { recipeRevision, validateRecipe } from "./domain";
import type { Library } from "./domain";
const obj = (
  properties: Record<string, unknown>,
  required = Object.keys(properties),
) => ({ type: "object", properties, required, additionalProperties: false });
const array = (items: unknown, maxItems = 10000) => ({
  type: "array",
  items,
  maxItems,
});
const string = { type: "string", maxLength: 100000 };
const hash = { type: "string", pattern: "^[a-f0-9]{64}$" };
const fields = structuredClone(
  recipeSchema.properties.operations.items.oneOf[0].properties.fields
    .properties,
) as Record<string, unknown>;
const id = recipeSchema.properties.packageId;
fields.description = { type: "string", maxLength: 100000 };
fields.photos = array(
  obj({ id, mime: { enum: ["image/png", "image/jpeg", "image/webp"] }, hash }),
  10000,
);
const recipe = obj({ id, revision: hash, ...fields }, [
  "id",
  "revision",
  "title",
  "ingredients",
  "actions",
  "ingredientGroups",
  "actionGroups",
  "tags",
  "notes",
  "photos",
  "sources",
]);
const quantity =
  recipeSchema.properties.operations.items.oneOf[0].properties.fields.properties
    .ingredients.items.properties.quantity;
const entry = obj(
  {
    id,
    name: string,
    quantity,
    detail: string,
    done: { type: "boolean" },
    source: obj({ recipeId: id, ingredientId: id, title: string }),
  },
  ["id", "name", "done"],
);
const library = obj({
  id,
  recipes: array(recipe, 1000),
  shopping: array(entry),
  receipts: { type: "object", propertyNames: id, additionalProperties: hash },
  rejected: {
    type: "object",
    propertyNames: id,
    additionalProperties: array(hash, 100),
  },
});
const variant = obj({ id, label: string, createdAt: string, library });
const dataSchema = obj({
  active: library,
  conflicts: array(variant, 100),
  archives: array(variant, 100),
});
const ajv = new Ajv({ strict: true });
const validLibrary = ajv.compile(library);
export const validData = ajv.compile(dataSchema);
export async function checkLibrary(l: Library) {
  if (!validLibrary(l))
    throw Error(
      "Неверная структура библиотеки: " +
        validLibrary.errors?.[0]?.instancePath,
    );
  if (
    new Set(l.recipes.map((r) => r.id)).size !== l.recipes.length ||
    new Set(l.shopping.map((e) => e.id)).size !== l.shopping.length
  )
    throw Error("Повтор идентификатора");
  for (const r of l.recipes) {
    validateRecipe(r);
    if ((await recipeRevision(r)) !== r.revision)
      throw Error("Ревизия рецепта не совпадает");
  }
  for (const e of l.shopping) {
    if (!e.name.trim()) throw Error("Пустая покупка");
    if (
      e.quantity?.kind === "number" &&
      (!Number.isFinite(Number(e.quantity.value)) ||
        Number(e.quantity.value) <= 0)
    )
      throw Error("Неверное количество");
  }
}
