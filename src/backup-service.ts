import { recordChanges, seed } from "./replica";
import { commit, load, switchLibrary, db, Changed } from "./store";
import type { AppDB } from "./store";
import type { Restored } from "./backup";
export async function restoreBackup(
  restored: Restored,
  expected: number,
  database: AppDB = db,
) {
  const s = await load(database);
  if (s.version !== expected) throw new Changed();
  s.archives.push(...restored.archives);
  s.conflicts.push(...restored.conflicts);
  switchLibrary(s, restored.active);
  const replica = restored.replica
    ? structuredClone(restored.replica)
    : await seed(restored.active);
  replica.published = [];
  // Preserve import replay protection without inventing edits against the pre-restore active library.
  await recordChanges(replica, restored.active, s.library);
  s.replica = replica;
  await commit(s, expected, restored.blobs, database, { replicaOnly: true });
}
