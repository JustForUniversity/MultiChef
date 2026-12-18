import { sha } from "./domain";
import { strictJSON, decodeUTF8 } from "./exchange";
export const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.file";
export type DriveFile = {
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
export class DriveError extends Error {
  constructor(
    public status: number,
    message: string,
    public retryAfter?: number,
  ) {
    super(message);
  }
}
const API = "https://www.googleapis.com/drive/v3";
const UPLOAD = "https://www.googleapis.com/upload/drive/v3";
const fileFields = "id,name,mimeType,version,size,properties,parents,trashed";
const fileId = (id: string) => {
  if (!/^[a-zA-Z0-9_-]{1,200}$/.test(id))
    throw Error("Некорректный ID Google Drive");
  return id;
};
// The adapter creates immutable files only. No update/delete/CAS is assumed.
export class DriveTransport {
  constructor(
    private token: () => string,
    private request: typeof fetch = (...args) => globalThis.fetch(...args),
  ) {}
  private async call(url: string, init: RequestInit = {}): Promise<Response> {
    const token = this.token();
    if (!token)
      throw new DriveError(
        401,
        "Подключите Google для продолжения синхронизации",
      );
    const response = await this.request(url, {
      ...init,
      headers: { ...init.headers, Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(45000),
      cache: "no-store",
    });
    if (!response.ok) {
      const seconds = Number(response.headers.get("Retry-After"));
      throw new DriveError(
        response.status,
        response.status === 401
          ? "Срок доступа Google истёк. Подключитесь повторно; локальные данные сохранены."
          : response.status === 403 || response.status === 429
            ? "Google Drive временно ограничил доступ или квоту. Локальная работа доступна."
            : response.status === 404
              ? "Файл Google Drive недоступен. Проверьте аккаунт и папку."
              : "Google Drive не подтвердил операцию. Она сохранена для повтора.",
        Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : undefined,
      );
    }
    return response;
  }
  async account(): Promise<{ id: string; email: string }> {
    const data = await (
      await this.call(`${API}/about?fields=user(permissionId,emailAddress)`)
    ).json();
    if (typeof data.user?.permissionId !== "string")
      throw Error("Не удалось определить аккаунт Google");
    return {
      id: data.user.permissionId,
      email: data.user.emailAddress || "Google",
    };
  }
  async allocate(count = 1): Promise<string[]> {
    if (count < 1 || count > 1000) throw Error("Некорректное число ID");
    const data = await (
      await this.call(
        `${API}/files/generateIds?count=${count}&space=drive&type=files`,
      )
    ).json();
    if (!Array.isArray(data.ids) || data.ids.length !== count)
      throw Error("Google Drive не выделил ID");
    return data.ids.map(fileId);
  }
  async metadata(id: string): Promise<DriveFile> {
    return (
      await this.call(`${API}/files/${fileId(id)}?fields=${fileFields}`)
    ).json();
  }
  async list(query: string): Promise<DriveFile[]> {
    const result = new Map<string, DriveFile>(),
      tokens = new Set<string>();
    let page = "";
    do {
      const params = new URLSearchParams({
        q: query,
        spaces: "drive",
        corpora: "user",
        pageSize: "1000",
        fields: `files(${fileFields}),nextPageToken,incompleteSearch`,
      });
      if (page) params.set("pageToken", page);
      const data = await (await this.call(`${API}/files?${params}`)).json();
      if (data.incompleteSearch || !Array.isArray(data.files))
        throw Error(
          "Google Drive вернул неполный список. Повторите синхронизацию.",
        );
      for (const f of data.files) {
        fileId(f.id);
        const old = result.get(f.id);
        if (old && old.version !== f.version)
          throw Error(
            "Список файлов изменился во время чтения. Повторите сверку.",
          );
        result.set(f.id, f);
      }
      page = data.nextPageToken || "";
      if (page && tokens.has(page)) throw Error("Повтор страницы Google Drive");
      tokens.add(page);
    } while (page);
    return [...result.values()];
  }
  async folders(): Promise<CloudFolder[]> {
    const files = await this.list(
      "trashed = false and mimeType = 'application/vnd.google-apps.folder' and properties has { key='multichef' and value='revisions-v1' }",
    );
    return files
      .filter((f) => f.properties?.library)
      .map((f) => ({
        id: f.id,
        name: f.name,
        libraryId: f.properties!.library,
      }));
  }
  async files(folder: string): Promise<DriveFile[]> {
    return this.list(`trashed = false and '${fileId(folder)}' in parents`);
  }
  async bytes(id: string, maxBytes = 8 * 1024 * 1024): Promise<Uint8Array> {
    const response = await this.call(`${API}/files/${fileId(id)}?alt=media`);
    if (Number(response.headers.get("Content-Length")) > maxBytes)
      throw Error("Файл Drive превышает безопасный размер");
    if (!response.body) throw Error("Пустой ответ Drive");
    const reader = response.body.getReader(),
      chunks: Uint8Array[] = [];
    let length = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        length += value.length;
        if (length > maxBytes)
          throw Error("Файл Drive превышает безопасный размер");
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
  async json(id: string): Promise<unknown> {
    return strictJSON(decodeUTF8(await this.bytes(id)));
  }
  async ensureFolder(id: string, libraryId: string): Promise<void> {
    const meta = {
      id: fileId(id),
      name: "MultiChef",
      mimeType: "application/vnd.google-apps.folder",
      properties: { multichef: "revisions-v1", library: libraryId },
    };
    try {
      await this.call(`${API}/files?fields=id`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(meta),
      });
    } catch (e) {
      if (!(e instanceof DriveError) || e.status !== 409) throw e;
    }
    const stored = await this.metadata(id);
    if (
      stored.trashed ||
      stored.mimeType !== meta.mimeType ||
      stored.properties?.library !== libraryId ||
      stored.properties.multichef !== "revisions-v1"
    )
      throw Error("ID папки занят другими данными");
  }
  async put(
    id: string,
    folder: string,
    name: string,
    mime: string,
    bytes: Uint8Array,
    properties: Record<string, string>,
  ): Promise<void> {
    const boundary = `multichef_${crypto.randomUUID()}`;
    const metadata = {
      id: fileId(id),
      name,
      mimeType: mime,
      parents: [fileId(folder)],
      properties: { multichef: "revisions-v1", ...properties },
    };
    const body = new Blob([
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n--${boundary}\r\nContent-Type: ${mime}\r\n\r\n`,
      new Uint8Array(bytes).buffer,
      `\r\n--${boundary}--`,
    ]);
    try {
      await this.call(`${UPLOAD}/files?uploadType=multipart&fields=id`, {
        method: "POST",
        headers: { "Content-Type": `multipart/related; boundary=${boundary}` },
        body,
      });
    } catch (e) {
      if (!(e instanceof DriveError) || e.status !== 409) throw e;
    }
    // A 409 is not proof of success: verify both destination and exact contents.
    const stored = await this.metadata(id);
    if (
      stored.trashed ||
      stored.mimeType !== mime ||
      !stored.parents?.includes(folder) ||
      Object.entries(metadata.properties).some(
        ([k, v]) => stored.properties?.[k] !== v,
      )
    )
      throw Error("ID файла занят другим содержимым");
    if (
      (await sha(await this.bytes(id, Math.max(bytes.length, 1)))) !==
      (await sha(bytes))
    )
      throw Error("Содержимое публикации Drive не совпадает");
  }
}
