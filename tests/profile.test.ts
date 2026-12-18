import { it, expect } from "vitest";
import fs from "node:fs/promises";
import { profilePNG as png } from "./profile-png";
import { initial } from "../src/store";
import { newRecipe, recipeRevision, sha, uid } from "../src/domain";
import type { BlobRecord } from "../src/domain";
import { base64 } from "../src/exchange";
import { createBackup, readBackup } from "../src/backup";
import { MemoryTransport, publication, reconcile } from "../src/sync";
it.skipIf(process.env.PROFILE !== "1")(
  "measures 20/200 recipes, 2 real PNG images each, 10 full publications and backup roundtrip",
  async () => {
    const reports = [];
    for (const count of [20, 200]) {
      const root = initial(),
        blobs = new Map<string, BlobRecord>();
      let photoBytes = 0;
      for (let n = 0; n < count; n++) {
        const r = { ...newRecipe(), title: "Испытательный рецепт " + n };
        for (let p = 0; p < 2; p++) {
          const bytes = png();
          photoBytes += bytes.length;
          const hash = await sha(bytes);
          blobs.set(hash, { hash, mime: "image/png", bytes });
          r.photos.push({ id: uid(), hash, mime: "image/png" });
        }
        r.revision = await recipeRevision(r);
        root.library.recipes.push(r);
      }
      const attachments: Record<string, { mime: string; dataBase64: string }> =
        {};
      for (const [h, b] of blobs)
        attachments[h] = { mime: b.mime, dataBase64: base64(b.bytes) };
      const transport = new MemoryTransport();
      let previous;
      let trafficBytes = 0;
      const times = [];
      for (let n = 0; n < 10; n++) {
        const start = performance.now();
        root.library.recipes[0].description = "Правка " + n;
        root.library.recipes[0].revision = await recipeRevision(
          root.library.recipes[0],
        );
        const packet = await publication(root.library, "profile", previous);
        packet.attachments = attachments;
        const text = JSON.stringify(packet);
        trafficBytes += Buffer.byteLength(text);
        await transport.publish(packet, previous?.id);
        expect(
          (await reconcile(root.library, packet, await transport.read())).kind,
        ).toBe("same");
        previous = packet;
        times.push(performance.now() - start);
      }
      const start = performance.now();
      const backup = await createBackup(root, async (h) => blobs.get(h));
      const backupMs = performance.now() - start;
      const readStart = performance.now();
      const restored = await readBackup(backup);
      expect(restored.active).toEqual(root.library);
      reports.push({
        recipes: count,
        photos: count * 2,
        photoBytes,
        tenPublicationBytes: trafficBytes,
        publicationMs: times,
        retainedPublications: transport.remote.publications.length,
        backupBytes: backup.length,
        backupMs,
        restoreMs: performance.now() - readStart,
        processPeakRSSBytes: process.resourceUsage().maxRSS * 1024,
        note: "Node-only synthetic PNG profile. Memory transport clones full snapshots; no cloud/mobile timings. Peak RSS is cumulative for this process; retention cleanup remains disabled.",
      });
    }
    await fs.writeFile(
      "reports/profile.json",
      JSON.stringify(
        {
          environment: {
            node: process.version,
            platform: process.platform,
            arch: process.arch,
          },
          reports,
        },
        null,
        2,
      ) + "\n",
    );
  },
  180000,
);
