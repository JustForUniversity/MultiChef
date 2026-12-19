import { canonical } from "./domain";
import type { Entry } from "./domain";
import { db, mutate, Changed } from "./store";
// Operate on the entries the user saw. New arrivals are retained; unseen edits
// cancel the entire operation instead of being silently checked off or removed.
export async function bulkShopping(
  observed: Entry[],
  action: "complete" | "clear",
  database = db,
) {
  const expected = new Map(
    observed.map((entry) => [entry.id, canonical(entry)]),
  );
  return mutate(
    (state) => {
      for (const entry of state.library.shopping) {
        if (
          expected.has(entry.id) &&
          expected.get(entry.id) !== canonical(entry)
        )
          throw new Changed();
      }
      if (action === "clear")
        state.library.shopping = state.library.shopping.filter(
          (entry) => !expected.has(entry.id),
        );
      else
        for (const entry of state.library.shopping)
          if (expected.has(entry.id)) entry.done = true;
    },
    undefined,
    database,
  );
}
