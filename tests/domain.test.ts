import { describe, expect, it } from "vitest";
import {
  addDecimal,
  aggregate,
  emptyLibrary,
  expire,
  mergeProtection,
  parseQuantity,
  ready,
  recipeRevision,
  startCooking,
  toggleStep,
  uid,
  validateRecipe,
} from "../src/domain";
import { recipe } from "./helpers";
describe("cooking and shopping invariants", () => {
  it("aggregates valid large contributions without imposing the input length limit on the derived total", () => {
    const value = "9".repeat(40);
    const entries = Array.from({ length: 3 }, () => ({
      id: uid(),
      name: "Мука",
      quantity: { kind: "number" as const, value, unit: "г" },
      done: false,
    }));
    expect(aggregate(entries)[0].quantity).toEqual({
      kind: "number",
      value: (BigInt(value) * 3n).toString(),
      unit: "г",
    });
  });
  it("keeps invalid quantity drafts editable until validation instead of throwing during input", async () => {
    const r = await recipe();
    const huge = "9".repeat(80) + " г";
    expect(() => parseQuantity(huge)).not.toThrow();
    r.ingredients = [
      { id: uid(), name: "Мука", quantity: parseQuantity(huge) },
    ];
    expect(() => validateRecipe(r)).toThrow("Количество");
    r.ingredients[0].quantity = parseQuantity("0 г");
    expect(() => validateRecipe(r)).toThrow("Количество");
    expect(parseQuantity("1/2 стакана")).toEqual({
      kind: "text",
      text: "1/2 стакана",
    });
  });
  it("runs independent deadlines, restores expiry and resets without cascading", async () => {
    const r = await recipe();
    r.actions.push({
      id: uid(),
      text: "Второй таймер",
      timerSeconds: 120,
      dependencies: [{ actionId: r.actions[0].id, event: "start" }],
    });
    const c = startCooking(r, 1000);
    expect(ready(c, r.actions[2])).toBe(false);
    toggleStep(c, r.actions[0].id, 1000);
    expect(ready(c, r.actions[2])).toBe(true);
    toggleStep(c, r.actions[2].id, 2000);
    toggleStep(c, r.actions[1].id, 3000);
    expire(c, 62000);
    expect(c.states[r.actions[0].id].status).toBe("done");
    expect(c.states[r.actions[2].id].status).toBe("running");
    toggleStep(c, r.actions[0].id, 65000);
    expect(c.states[r.actions[1].id].status).toBe("done");
    expect(ready(c, r.actions[2])).toBe(false);
    r.actions[0].text = "Изменён";
    expect(c.recipe.actions[0].text).toBe("Вскипятить воду");
  });
  it("rejects unsupported start, cycles and dangling references", async () => {
    const r = await recipe();
    r.actions[0].dependencies = [{ actionId: r.actions[1].id, event: "start" }];
    expect(() => validateRecipe(r)).toThrow("только");
    r.actions[0].dependencies = [
      { actionId: r.actions[1].id, event: "finish" },
    ];
    r.actions[1].dependencies = [
      { actionId: r.actions[0].id, event: "finish" },
    ];
    expect(() => validateRecipe(r)).toThrow("Цикл");
    r.actions[1].dependencies = [{ actionId: uid(), event: "finish" }];
    expect(() => validateRecipe(r)).toThrow();
  });
  it("sums decimals exactly and keeps refinements, units, text and done separate", () => {
    expect(addDecimal("0.1", "0.2")).toBe("0.3");
    const entry = (detail: string, quantity = parseQuantity("0.1 л")) => ({
      id: uid(),
      name: " МОЛОКО ",
      quantity,
      detail,
      done: false,
    });
    const a = entry("обычное"),
      b = entry("обычное"),
      c = entry("безлактозное"),
      d = entry("обычное", parseQuantity("по вкусу")),
      e = entry("обычное", parseQuantity("100 г"));
    const result = aggregate([a, b, c, d, e]);
    expect(result).toHaveLength(4);
    expect(result[0].quantity).toEqual({
      kind: "number",
      value: "0.2",
      unit: "л",
    });
  });
  it("preserves transitive rejected IDs without claiming accepted effects", () => {
    const a = emptyLibrary(),
      b = structuredClone(a),
      c = structuredClone(a);
    const x = uid(),
      y = uid();
    b.receipts[x] = "hash-x";
    const ab = mergeProtection(a, [b]);
    ab.receipts[y] = "hash-y";
    const ac = mergeProtection(c, [ab]);
    expect(ac.rejected[x]).toEqual(["hash-x"]);
    expect(ac.rejected[y]).toEqual(["hash-y"]);
    expect(ac.receipts[x]).toBeUndefined();
    const independent = emptyLibrary();
    independent.receipts[uid()] = "unrelated";
    expect(mergeProtection(ac, [independent])).toEqual(ac);
  });
  it("revision reflects contents, not property insertion order", async () => {
    const a = await recipe();
    const b = { ...structuredClone(a), revision: "arbitrary" };
    expect(await recipeRevision(a)).toBe(await recipeRevision(b));
    b.notes.push({ id: uid(), text: "Опыт" });
    expect(await recipeRevision(a)).not.toBe(await recipeRevision(b));
  });
});
