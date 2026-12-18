import { DriveTransport, DriveError } from "../src/drive";
import type { DriveFile, CloudFolder } from "../src/drive";
import { sha } from "../src/domain";
export class MemoryDrive extends DriveTransport {
  data = new Map<string, { meta: DriveFile; bytes: Uint8Array }>();
  accountId = "same-account";
  allocated = 0;
  lostResponse = false;
  writes: string[] = [];
  beforeBatch?: () => Promise<void>;
  override async account() {
    return { id: this.accountId, email: "synthetic@example.test" };
  }
  override async allocate(count = 1) {
    return Array.from({ length: count }, () => `drive-${++this.allocated}`);
  }
  override async metadata(id: string) {
    const row = this.data.get(id);
    if (!row) throw new DriveError(404, "missing");
    return structuredClone(row.meta);
  }
  override async folders(): Promise<CloudFolder[]> {
    return [...this.data.values()]
      .filter((r) => r.meta.mimeType === "application/vnd.google-apps.folder")
      .map((r) => ({
        id: r.meta.id,
        libraryId: r.meta.properties!.library,
        name: r.meta.name,
      }));
  }
  override async files(folder: string) {
    return [...this.data.values()]
      .filter((r) => r.meta.parents?.includes(folder))
      .map((r) => structuredClone(r.meta));
  }
  override async bytes(id: string) {
    const r = this.data.get(id);
    if (!r) throw new DriveError(404, "missing");
    return new Uint8Array(r.bytes);
  }
  override async json(id: string) {
    return JSON.parse(new TextDecoder().decode(await this.bytes(id)));
  }
  override async ensureFolder(id: string, libraryId: string) {
    if (!this.data.has(id))
      this.data.set(id, {
        meta: {
          id,
          name: "MultiChef",
          mimeType: "application/vnd.google-apps.folder",
          properties: { multichef: "revisions-v1", library: libraryId },
          version: "1",
        },
        bytes: new Uint8Array(),
      });
  }
  override async put(
    id: string,
    folder: string,
    name: string,
    mime: string,
    bytes: Uint8Array,
    properties: Record<string, string>,
  ) {
    if (properties.kind === "batch" && this.beforeBatch) {
      const fn = this.beforeBatch;
      this.beforeBatch = undefined;
      await fn();
    }
    const old = this.data.get(id);
    if (old && (await sha(old.bytes)) !== (await sha(bytes)))
      throw Error("occupied");
    this.writes.push(id);
    this.data.set(id, {
      meta: {
        id,
        name,
        mimeType: mime,
        parents: [folder],
        properties: { multichef: "revisions-v1", ...properties },
        version: "1",
        size: String(bytes.length),
      },
      bytes: new Uint8Array(bytes),
    });
    if (properties.kind === "batch" && this.lostResponse) {
      this.lostResponse = false;
      throw Error("lost response");
    }
  }
}
