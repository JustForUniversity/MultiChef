import Dexie from "dexie";
import type { Table } from "dexie";
// Intentionally separate from the library DB: never part of ZIP, JSON or cloud sync.
export type DropboxCredential = {
  id: "dropbox";
  session: string;
  appKey: string;
  refreshToken: string;
};
class CredentialDB extends Dexie {
  credentials!: Table<DropboxCredential, string>;
  constructor() {
    super("multichef-credentials-v1");
    this.version(1).stores({ credentials: "id" });
  }
}
export const dropboxCredentials = new CredentialDB();
export const savedDropboxCredential = () =>
  dropboxCredentials.credentials.get("dropbox");
export const saveDropboxCredential = (credential: DropboxCredential) =>
  dropboxCredentials.credentials.put(credential);
export async function removeDropboxCredential(session?: string) {
  await dropboxCredentials.transaction(
    "rw",
    dropboxCredentials.credentials,
    async () => {
      const current = await savedDropboxCredential();
      if (!session || current?.session === session)
        await dropboxCredentials.credentials.delete("dropbox");
    },
  );
}
