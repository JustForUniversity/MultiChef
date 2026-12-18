import { emptyLibrary, newRecipe, recipeRevision, uid } from "../src/domain";
import type { Recipe } from "../src/domain";
import type { Package } from "../src/exchange";
export const png =
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAE0lEQVR4nGNQDXH4dCyNAYiBLAAosgWvrfV31QAAAABJRU5ErkJggg==";
export async function recipe(title = "Овсянка"): Promise<Recipe> {
  const r = {
    ...newRecipe(),
    title,
    actions: [
      { id: uid(), text: "Вскипятить воду", timerSeconds: 60 },
      { id: uid(), text: "Добавить хлопья" },
    ],
  };
  r.revision = await recipeRevision(r);
  return r;
}
export const pkg = (operations: Package["operations"]): Package => ({
  kind: "recipe-exchange",
  schemaVersion: 1,
  packageId: uid(),
  operations,
});
export async function library() {
  const l = emptyLibrary();
  l.recipes = [await recipe()];
  return l;
}
