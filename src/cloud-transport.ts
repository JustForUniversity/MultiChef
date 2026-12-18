// Provider-neutral metadata used by the revision exchange. Authentication stays in the adapters.
export type CloudProvider = "drive" | "dropbox";
export type CloudFile = {
  id: string;
  name: string;
  mimeType: string;
  version?: string;
  size?: string;
  properties?: Record<string, string>;
  parents?: string[];
  trashed?: boolean;
};
export type CloudFolder = { id: string; libraryId: string; name: string };
export class CloudError extends Error {
  constructor(
    public status: number,
    message: string,
    public retryAfter?: number,
  ) {
    super(message);
  }
}
export interface CloudTransport {
  readonly provider: CloudProvider;
  readonly folderMimeType: string;
  account(): Promise<{ id: string; email: string }>;
  allocate(count?: number): Promise<string[]>;
  metadata(id: string): Promise<CloudFile>;
  folders(): Promise<CloudFolder[]>;
  files(folder: string): Promise<CloudFile[]>;
  ensureFolder(id: string, libraryId: string): Promise<void>;
  bytes(id: string, maxBytes?: number): Promise<Uint8Array>;
  json(id: string): Promise<unknown>;
  put(
    id: string,
    folder: string,
    name: string,
    mime: string,
    bytes: Uint8Array,
    properties: Record<string, string>,
  ): Promise<void>;
}
export async function limitedBytes(
  response: Response,
  maxBytes: number,
): Promise<Uint8Array> {
  if (
    Number(response.headers.get("Content-Length")) > maxBytes ||
    !response.body
  )
    throw Error("Облачный файл пуст или превышает безопасный размер");
  const reader = response.body.getReader(),
    chunks: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.length;
      if (length > maxBytes)
        throw Error("Облачный файл превышает безопасный размер");
      chunks.push(value);
    }
  } catch (e) {
    await reader.cancel().catch(() => {});
    throw e;
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}
