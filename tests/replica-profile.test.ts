import { expect, it } from "vitest";
import fs from "node:fs/promises";
import { AppDB, load, mutate } from "../src/store";
import { initializeReplica, attachCloud, syncCloud } from "../src/cloud-sync";
import { newRecipe, uid, sha } from "../src/domain";
import type { BlobRecord, Recipe } from "../src/domain";
import { MemoryDrive } from "./memory-drive";
import { profilePNG } from "./profile-png";
it.skipIf(process.env.REPLICA_PROFILE !== "1")(
  "profiles incremental binary transport with 20/200 recipes and ten text edits",
  async () => {
    const reports = [];
    for (const count of [20, 200]) {
      const a = new AppDB(`profile-a-${uid()}`),
        b = new AppDB(`profile-b-${uid()}`),
        t = new MemoryDrive(() => "synthetic");
      try {
        const recipes: Recipe[] = [],
          blobs: BlobRecord[] = [];
        for (let i = 0; i < count; i++) {
          const r = { ...newRecipe(), title: `Профиль ${i}` };
          for (let p = 0; p < 2; p++) {
            const bytes = profilePNG(),
              hash = await sha(bytes),
              mime = "image/png";
            blobs.push({ bytes, hash, mime });
            r.photos.push({ id: uid(), hash, mime });
          }
          recipes.push(r);
        }
        await initializeReplica(a);
        await mutate(
          (s) => {
            s.library.recipes = recipes;
          },
          undefined,
          a,
          blobs,
        );
        const photoBytes = blobs.reduce((n, b) => n + b.bytes.length, 0);
        const start = performance.now();
        await attachCloud(t, undefined, a);
        await syncCloud(t, a);
        await attachCloud(t, (await t.folders())[0], b);
        await syncCloud(t, b);
        const initialMs = performance.now() - start;
        const initialBytes = [...t.data.values()].reduce(
          (n, f) => n + f.bytes.length,
          0,
        );
        const previousWrites = t.writes.length,
          previousIds = new Set(t.data.keys()),
          times = [];
        for (let i = 0; i < 10; i++) {
          const begin = performance.now();
          await mutate(
            (s) => {
              s.library.recipes[0].description = `Текстовая правка ${i}`;
            },
            undefined,
            a,
          );
          await syncCloud(t, a);
          await syncCloud(t, b);
          times.push(performance.now() - begin);
        }
        const newFiles = [...t.data.values()].filter(
          (r) => !previousIds.has(r.meta.id),
        );
        const incrementalPhotoUploads = t.writes
          .slice(previousWrites)
          .filter(
            (id) => t.data.get(id)?.meta.properties?.kind === "photo",
          ).length;
        expect(incrementalPhotoUploads).toBe(0);
        expect(newFiles).toHaveLength(10);
        expect((await load(b)).library.recipes).toEqual(
          (await load(a)).library.recipes,
        );
        expect(await b.blobs.count()).toBe(count * 2);
        reports.push({
          recipes: count,
          photos: count * 2,
          photoBytes,
          initialStoredPayloadBytes: initialBytes,
          tenTextEditPayloadBytes: newFiles.reduce(
            (n, f) => n + f.bytes.length,
            0,
          ),
          incrementalPhotoUploads,
          editAndTwoClientSyncMs: times,
          initialTwoClientMs: initialMs,
          processPeakRSSBytes: process.resourceUsage().maxRSS * 1024,
        });
      } finally {
        a.close();
        b.close();
        await a.delete();
        await b.delete();
        t.data.clear();
      }
    }
    await fs.mkdir("reports", { recursive: true });
    await fs.writeFile(
      "reports/replica-profile.json",
      JSON.stringify(
        {
          environment: { node: process.version, platform: process.platform },
          note: "Synthetic valid PNG, Node/fake IndexedDB and in-memory Drive adapter. Payload bytes exclude HTTP/metadata overhead and verification/download traffic. Timings and cumulative peak RSS are not mobile/real Google measurements.",
          reports,
        },
        null,
        2,
      ) + "\n",
    );
  },
  120000,
);
