// Standalone reference generator: no application code or schema imports.
// Actual external-agent acceptance remains a separate test.
import fs from "node:fs/promises";
import { randomUUID } from "node:crypto";
const [input, output] = process.argv.slice(2);
if (!input || !output)
  throw Error(
    "Usage: node scripts/example-generator.mjs export.json changed.json",
  );
const source = JSON.parse(await fs.readFile(input, "utf8"));
if (source.kind !== "recipe-exchange" || source.schemaVersion !== 1)
  throw Error("Unsupported input");
const operations = source.operations.map((op) => {
  if (op.op !== "update" || !op.baseRevision)
    throw Error("An application export with baseRevision is required");
  const actions = structuredClone(op.fields.actions || []);
  if (actions.length) actions[0].text += "\nУточнение из внешнего файла.";
  else
    actions.push({
      id: randomUUID(),
      text: "Уточнить инструкцию после пробной готовки.",
    });
  return {
    op: "update",
    recipeId: op.recipeId,
    baseRevision: op.baseRevision,
    fields: { actions },
  };
});
await fs.writeFile(
  output,
  JSON.stringify(
    {
      kind: "recipe-exchange",
      schemaVersion: 1,
      packageId: randomUUID(),
      operations,
    },
    null,
    2,
  ) + "\n",
);
