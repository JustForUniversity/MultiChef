import { sha, canonical, uid } from "./domain";
import { strictJSON, decodeUTF8 } from "./exchange";
import { CloudError, limitedBytes } from "./cloud-transport";
import type { CloudFile, CloudFolder, CloudTransport } from "./cloud-transport";
const API = "https://api.dropboxapi.com/2/",
  CONTENT = "https://content.dropboxapi.com/2/";
const ROOT = "/multichef",
  FOLDER_MIME = "application/x-multichef-folder";
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const operation = /^dbx-[a-f0-9-]{36}$/;
type Entry = {
  ".tag": string;
  name: string;
  path_lower?: string;
  rev?: string;
  size?: number;
};
export class DropboxError extends CloudError {}
export class DropboxTransport implements CloudTransport {
  readonly provider = "dropbox" as const;
  readonly folderMimeType = FOLDER_MIME;
  constructor(
    private token: () => string | Promise<string>,
    private request: typeof fetch = (...args) => globalThis.fetch(...args),
  ) {}
  private folder(id: string) {
    if (!operation.test(id))
      throw Error("Некорректный идентификатор библиотеки Dropbox");
    return `${ROOT}/${id}`;
  }
  private path(path: string) {
    if (
      !/^\/multichef\/dbx-[a-f0-9-]{36}(?:\/(?:library\.json|batch-dbx-[a-f0-9-]{36}\.json|photo-[a-f0-9]{64}-dbx-[a-f0-9-]{36}\.(?:png|jpeg|webp)))?$/.test(
        path,
      )
    )
      throw Error("Недопустимый путь Dropbox");
    return path;
  }
  private async call(
    route: string,
    body: unknown,
    content?: { bytes: Uint8Array; arg: unknown },
  ): Promise<Response> {
    const token = await this.token();
    if (!token)
      throw new DropboxError(
        401,
        "Подключите Dropbox для продолжения синхронизации",
      );
    const headers: Record<string, string> = {
      Authorization: `Bearer ${token}`,
    };
    if (content) {
      headers["Content-Type"] = "application/octet-stream";
      headers["Dropbox-API-Arg"] = JSON.stringify(content.arg);
    } else headers["Content-Type"] = "application/json";
    const response = await this.request((content ? CONTENT : API) + route, {
      method: "POST",
      headers,
      body: content
        ? new Uint8Array(content.bytes).buffer
        : JSON.stringify(body),
      signal: AbortSignal.timeout(45000),
      cache: "no-store",
    });
    if (!response.ok) {
      let summary = "";
      try {
        const error = await response.json();
        summary =
          typeof error.error_summary === "string" ? error.error_summary : "";
      } catch {}
      const missing =
        response.status === 409 && summary.startsWith("path/not_found");
      const conflict =
        response.status === 409 &&
        (summary.startsWith("path/conflict") ||
          summary.startsWith("path_lookup/conflict"));
      const status = missing ? 404 : response.status;
      const retry = Number(response.headers.get("Retry-After"));
      const error = new DropboxError(
        status,
        status === 401
          ? "Срок доступа Dropbox истёк. Подключитесь повторно; локальные данные сохранены."
          : status === 429
            ? "Dropbox временно ограничил запросы. Локальная работа доступна."
            : status === 403
              ? "Dropbox не предоставил доступ. Проверьте разрешения приложения."
              : missing
                ? "Файл Dropbox недоступен. Проверьте аккаунт и папку."
                : conflict
                  ? "Путь Dropbox уже занят"
                  : "Dropbox не подтвердил операцию. Подготовленный пакет сохранён для повтора.",
        Number.isFinite(retry) && retry > 0 ? retry * 1000 : undefined,
      );
      // Only the documented path conflict may be treated as an uncertain previous create.
      if (conflict) Object.assign(error, { pathConflict: true });
      throw error;
    }
    return response;
  }
  async account() {
    const data = await (
      await this.call("users/get_current_account", null)
    ).json();
    if (typeof data.account_id !== "string")
      throw Error("Не удалось определить аккаунт Dropbox");
    return {
      id: data.account_id,
      email: typeof data.email === "string" ? data.email : "Dropbox",
    };
  }
  async allocate(count = 1) {
    if (!Number.isInteger(count) || count < 1 || count > 1000)
      throw Error("Некорректное число операций");
    return Array.from({ length: count }, () => `dbx-${uid()}`);
  }
  private async entry(path: string): Promise<Entry> {
    return (
      await this.call("files/get_metadata", { path, include_deleted: true })
    ).json();
  }
  private async list(path: string): Promise<Entry[]> {
    let data = await (
      await this.call("files/list_folder", {
        path,
        recursive: false,
        include_deleted: false,
        limit: 2000,
      })
    ).json();
    const entries: Entry[] = [],
      cursors = new Set<string>();
    while (true) {
      if (!Array.isArray(data.entries) || typeof data.has_more !== "boolean")
        throw Error("Dropbox вернул неполный список файлов");
      entries.push(...data.entries);
      if (!data.has_more) break;
      if (
        typeof data.cursor !== "string" ||
        !data.cursor ||
        cursors.has(data.cursor)
      )
        throw Error("Повтор или отсутствие страницы Dropbox");
      cursors.add(data.cursor);
      data = await (
        await this.call("files/list_folder/continue", { cursor: data.cursor })
      ).json();
    }
    const unique = new Map<string, Entry>();
    for (const e of entries) {
      if (typeof e.path_lower !== "string" || typeof e.name !== "string")
        throw Error("Повреждённая запись Dropbox");
      const old = unique.get(e.path_lower);
      if (old && old.rev !== e.rev)
        throw Error(
          "Список Dropbox изменился во время чтения. Повторите обмен.",
        );
      unique.set(e.path_lower, e);
    }
    return [...unique.values()];
  }
  private async download(path: string, maxBytes: number) {
    const token = await this.token();
    if (!token)
      throw new DropboxError(
        401,
        "Подключите Dropbox для продолжения синхронизации",
      );
    const response = await this.request(CONTENT + "files/download", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Dropbox-API-Arg": JSON.stringify({ path }),
      },
      signal: AbortSignal.timeout(45000),
      cache: "no-store",
    });
    if (!response.ok) {
      let missing = false;
      try {
        missing = (await response.json()).error_summary?.startsWith(
          "path/not_found",
        );
      } catch {}
      const status = missing ? 404 : response.status;
      throw new DropboxError(
        status,
        status === 401
          ? "Срок доступа Dropbox истёк. Подключитесь повторно."
          : status === 404
            ? "Файл Dropbox недоступен"
            : "Не удалось прочитать файл Dropbox",
        Number(response.headers.get("Retry-After")) * 1000 || undefined,
      );
    }
    return limitedBytes(response, maxBytes);
  }
  private async descriptor(id: string) {
    const data = strictJSON(
      decodeUTF8(await this.download(`${this.folder(id)}/library.json`, 4096)),
    ) as { kind: string; schemaVersion: number; libraryId: string };
    if (
      !data ||
      Object.keys(data).sort().join() !== "kind,libraryId,schemaVersion" ||
      data.kind !== "multichef-library" ||
      data.schemaVersion !== 1 ||
      !uuid.test(data.libraryId)
    )
      throw Error("Повреждён паспорт библиотеки Dropbox");
    return data;
  }
  private file(e: Entry, folder: string, libraryId: string): CloudFile {
    const path = this.path(e.path_lower!),
      batch = /^batch-dbx-[a-f0-9-]{36}\.json$/.test(e.name),
      photo = e.name.match(
        /^photo-([a-f0-9]{64})-dbx-[a-f0-9-]{36}\.(png|jpeg|webp)$/,
      );
    return {
      id: path,
      name: e.name,
      mimeType: photo ? `image/${photo[2]}` : "application/json",
      version: e.rev,
      size: String(e.size || 0),
      parents: [folder],
      trashed: e[".tag"] === "deleted",
      properties:
        batch || photo
          ? {
              multichef: "revisions-v1",
              kind: batch ? "batch" : "photo",
              library: libraryId,
              ...(photo ? { hash: photo[1] } : {}),
            }
          : undefined,
    };
  }
  async metadata(id: string): Promise<CloudFile> {
    if (operation.test(id)) {
      const e = await this.entry(this.folder(id));
      if (e[".tag"] !== "folder")
        return {
          id,
          name: e.name,
          mimeType: "",
          trashed: e[".tag"] === "deleted",
        };
      const descriptor = await this.descriptor(id);
      return {
        id,
        name: "MultiChef",
        mimeType: FOLDER_MIME,
        properties: {
          multichef: "revisions-v1",
          library: descriptor.libraryId,
        },
      };
    }
    const path = this.path(id),
      folder = path.split("/")[2],
      entry = await this.entry(path);
    return this.file(entry, folder, (await this.descriptor(folder)).libraryId);
  }
  async folders(): Promise<CloudFolder[]> {
    let entries: Entry[];
    try {
      entries = await this.list(ROOT);
    } catch (e) {
      if (e instanceof CloudError && e.status === 404) return [];
      throw e;
    }
    const folders: CloudFolder[] = [];
    for (const e of entries) {
      if (e[".tag"] !== "folder" || !operation.test(e.name)) continue;
      try {
        const d = await this.descriptor(e.name);
        folders.push({
          id: e.name,
          name: `MultiChef · ${d.libraryId.slice(0, 8)}`,
          libraryId: d.libraryId,
        });
      } catch (error) {
        if (error instanceof CloudError && error.status === 404) continue;
        throw error;
      }
    }
    return folders;
  }
  async files(folder: string) {
    const descriptor = await this.descriptor(folder);
    return (await this.list(this.folder(folder)))
      .filter(
        (e) =>
          e[".tag"] === "file" &&
          /^batch-dbx-[a-f0-9-]{36}\.json$|^photo-[a-f0-9]{64}-dbx-[a-f0-9-]{36}\.(png|jpeg|webp)$/.test(
            e.name,
          ),
      )
      .map((e) => this.file(e, folder, descriptor.libraryId));
  }
  private async createFolder(path: string) {
    try {
      await this.call("files/create_folder_v2", { path, autorename: false });
    } catch (e) {
      if (
        !(e instanceof DropboxError) ||
        !(e as DropboxError & { pathConflict?: boolean }).pathConflict
      )
        throw e;
    }
    if ((await this.entry(path))[".tag"] !== "folder")
      throw Error("Путь папки Dropbox занят другим объектом");
  }
  async ensureFolder(id: string, libraryId: string) {
    if (!uuid.test(libraryId)) throw Error("Некорректная библиотека");
    await this.createFolder(ROOT);
    await this.createFolder(this.folder(id));
    const bytes = new TextEncoder().encode(
      canonical({ kind: "multichef-library", schemaVersion: 1, libraryId }),
    );
    await this.immutable(`${this.folder(id)}/library.json`, bytes);
    await this.metadata(id);
  }
  private async immutable(path: string, bytes: Uint8Array) {
    try {
      await this.call("files/upload", null, {
        bytes,
        arg: {
          path,
          mode: "add",
          autorename: false,
          mute: true,
          strict_conflict: true,
        },
      });
    } catch (e) {
      if (
        !(e instanceof DropboxError) ||
        !(e as DropboxError & { pathConflict?: boolean }).pathConflict
      )
        throw e;
    }
    const metadata = await this.entry(path);
    if (metadata[".tag"] !== "file" || metadata.path_lower !== path)
      throw Error("Dropbox сохранил файл по другому пути");
    if (
      (await sha(await this.download(path, Math.max(bytes.length, 1)))) !==
      (await sha(bytes))
    )
      throw Error("Содержимое публикации Dropbox не совпадает");
  }
  async bytes(id: string, maxBytes = 8 * 1024 * 1024) {
    return this.download(this.path(id), maxBytes);
  }
  async json(id: string) {
    return strictJSON(decodeUTF8(await this.bytes(id)));
  }
  async put(
    id: string,
    folder: string,
    _name: string,
    mime: string,
    bytes: Uint8Array,
    properties: Record<string, string>,
  ) {
    if (!operation.test(id)) throw Error("Некорректная операция Dropbox");
    const descriptor = await this.descriptor(folder);
    if (properties.library !== descriptor.libraryId)
      throw Error("Публикация другой библиотеки Dropbox");
    let name: string;
    if (properties.kind === "batch" && mime === "application/json")
      name = `batch-${id}.json`;
    else if (
      properties.kind === "photo" &&
      /^[a-f0-9]{64}$/.test(properties.hash) &&
      ["image/png", "image/jpeg", "image/webp"].includes(mime)
    )
      name = `photo-${properties.hash}-${id}.${mime.slice(6)}`;
    else throw Error("Неизвестный тип публикации Dropbox");
    await this.immutable(this.path(`${this.folder(folder)}/${name}`), bytes);
  }
}
