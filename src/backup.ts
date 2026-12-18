import { zip, Unzip, UnzipInflate, strToU8 } from "fflate";
import { sha } from "./domain";
import { checkLibrary, validData } from "./validation";
import type { BlobRecord, Library, Recipe, Variant } from "./domain";
import { imageBlob, strictJSON, decodeUTF8 } from "./exchange";
import type { Root } from "./store";
import {
  checkGraph,
  replicaPhotos,
  project,
  canonicalLibrary,
} from "./replica";
import type { Replica } from "./replica";
export function allPhotos(
  libraries: Library[],
): Map<string, Recipe["photos"][number]> {
  const refs = new Map<string, Recipe["photos"][number]>();
  for (const l of libraries)
    for (const r of l.recipes)
      for (const p of r.photos) {
        if (refs.has(p.hash) && refs.get(p.hash)!.mime !== p.mime)
          throw Error("Конфликт MIME");
        refs.set(p.hash, p);
      }
  return refs;
}
export async function createBackup(
  root: Root,
  getBlob: (h: string) => Promise<BlobRecord | undefined>,
): Promise<Uint8Array> {
  const data = {
    active: root.library,
    conflicts: root.conflicts,
    archives: root.archives,
  };
  if (!validData(data))
    throw Error("Данные копии не соответствуют формату. Копия не создана.");
  for (const l of [
    data.active,
    ...data.conflicts.map((v) => v.library),
    ...data.archives.map((v) => v.library),
  ])
    await checkLibrary(l);
  const files: Record<string, Uint8Array> = {
    "data.json": strToU8(JSON.stringify(data)),
  };
  const photos = allPhotos([
    data.active,
    ...data.conflicts.map((v) => v.library),
    ...data.archives.map((v) => v.library),
  ]);
  const replica =
    root.replica?.libraryId === root.library.id ? root.replica : undefined;
  if (replica) {
    await checkGraph(replica);
    if (canonicalLibrary(project(replica)) !== canonicalLibrary(root.library))
      throw Error("Реплика и библиотека копии не совпадают");
    files["replica.json"] = strToU8(
      JSON.stringify({ ...replica, published: [] }),
    );
    for (const [h, p] of replicaPhotos(replica)) photos.set(h, p);
  }
  for (const [h, p] of photos) {
    const b = await getBlob(h);
    if (!b || (await sha(b.bytes)) !== h || b.mime !== p.mime)
      throw Error("Вложение недоступно. Полная копия не создана.");
    files["attachments/" + h] = b.bytes;
  }
  if (
    Object.values(files).reduce((n, b) => n + b.length, 0) >
    200 * 1024 * 1024
  )
    throw Error("Копия превышает лимит 200 МиБ");
  const manifest = {
    kind: "library-backup",
    schemaVersion: replica ? 2 : 1,
    createdAt: new Date().toISOString(),
    excluded: ["previous", "cooking", "credentials"],
    files: await Promise.all(
      Object.entries(files).map(async ([path, bytes]) => ({
        path,
        sha256: await sha(bytes),
      })),
    ),
  };
  files["manifest.json"] = strToU8(JSON.stringify(manifest));
  return new Promise((resolve, reject) =>
    zip(files, { level: 1 }, (e, b) => (e ? reject(e) : resolve(b))),
  );
}
export function unpack(bytes: Uint8Array): Record<string, Uint8Array> {
  if (bytes.length > 220 * 1024 * 1024) throw Error("Архив превышает лимит");
  const files: Record<string, Uint8Array> = Object.create(null);
  const seen = new Set<string>();
  let total = 0;
  const unzip = new Unzip((file) => {
    if (
      !/^(manifest\.json|data\.json|replica\.json|attachments\/[a-f0-9]{64})$/.test(
        file.name,
      ) ||
      seen.has(file.name) ||
      seen.size >= 20000
    )
      throw Error(
        "Небезопасный путь, повтор или слишком много файлов в архиве",
      );
    seen.add(file.name);
    let size = 0;
    const chunks: Uint8Array[] = [];
    file.ondata = (error, chunk, final) => {
      if (error) throw error;
      size += chunk.length;
      total += chunk.length;
      if (total > 200 * 1024 * 1024)
        throw Error("Распакованный архив превышает 200 МиБ");
      chunks.push(chunk);
      if (final) {
        const output = new Uint8Array(size);
        let pos = 0;
        for (const c of chunks) {
          output.set(c, pos);
          pos += c.length;
        }
        files[file.name] = output;
      }
    };
    file.start();
  });
  unzip.register(UnzipInflate);
  for (let pos = 0; pos < bytes.length; pos += 65536)
    unzip.push(bytes.subarray(pos, pos + 65536), pos + 65536 >= bytes.length);
  if (seen.size !== Object.keys(files).length) throw Error("Архив не завершён");
  return files;
}
export type Restored = {
  active: Library;
  conflicts: Variant[];
  archives: Variant[];
  blobs: BlobRecord[];
  replica?: Replica;
};
export async function readBackup(bytes: Uint8Array): Promise<Restored> {
  const files = unpack(bytes);
  if (!files["manifest.json"] || !files["data.json"])
    throw Error("Отсутствует manifest или data");
  const manifest = strictJSON(decodeUTF8(files["manifest.json"])) as {
    kind: string;
    schemaVersion: number;
    files: { path: string; sha256: string }[];
  };
  if (
    manifest.kind !== "library-backup" ||
    ![1, 2].includes(manifest.schemaVersion) ||
    !Array.isArray(manifest.files)
  )
    throw Error("Неизвестный формат резервной копии");
  const listed = new Set<string>();
  for (const item of manifest.files) {
    if (
      !item ||
      typeof item.path !== "string" ||
      listed.has(item.path) ||
      !files[item.path] ||
      item.path === "manifest.json" ||
      (await sha(files[item.path])) !== item.sha256
    )
      throw Error("Повреждение или неполный состав копии");
    listed.add(item.path);
  }
  if (Object.keys(files).some((p) => p !== "manifest.json" && !listed.has(p)))
    throw Error("Незаявленный файл в копии");
  const data = strictJSON(decodeUTF8(files["data.json"])) as Restored;
  if (!validData(data))
    throw Error(
      "Неверные данные копии: " + validData.errors?.[0]?.instancePath,
    );
  const libs = [
    data.active,
    ...data.conflicts.map((v) => v.library),
    ...data.archives.map((v) => v.library),
  ];
  for (const l of libs) await checkLibrary(l);
  let replica: Replica | undefined;
  if (manifest.schemaVersion === 2) {
    if (!files["replica.json"])
      throw Error("В копии отсутствует история ревизий");
    replica = strictJSON(decodeUTF8(files["replica.json"])) as Replica;
    await checkGraph(replica);
    if (canonicalLibrary(project(replica)) !== canonicalLibrary(data.active))
      throw Error("Реплика и библиотека копии не совпадают");
    replica.published = [];
  } else if (files["replica.json"]) throw Error("Неизвестный состав копии");
  const blobs: BlobRecord[] = [];
  const photos = allPhotos(libs);
  if (replica) for (const [h, p] of replicaPhotos(replica)) photos.set(h, p);
  for (const [h, p] of photos) {
    const bytes = files["attachments/" + h];
    if (!bytes) throw Error("В копии нет необходимого фото");
    const b = await imageBlob(bytes, p.mime);
    if (b.hash !== h) throw Error("Хеш вложения не совпадает");
    blobs.push(b);
  }
  return { ...data, blobs, ...(replica ? { replica } : {}) };
}
