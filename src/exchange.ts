import Ajv from "ajv";
import { parse } from "lossless-json";
import schema from "../public/recipe-exchange.schema.json";
import {
  canonical,
  newRecipe,
  recipeRevision,
  sha,
  uid,
  validateRecipe,
} from "./domain";
import type { BlobRecord, Library, Photo, Recipe } from "./domain";
export type WirePhoto = { id: string; mime: string; dataBase64: string };
export type Fields = Partial<
  Omit<Recipe, "id" | "revision" | "photos" | "description">
> & { description?: string | null; photos?: WirePhoto[] };
export type Operation = {
  op: "create" | "update";
  recipeId: string;
  baseRevision?: string;
  fields: Fields;
};
export type Package = {
  kind: "recipe-exchange";
  schemaVersion: 1;
  packageId: string;
  operations: Operation[];
};
export type Preview = {
  package: Package;
  hash: string;
  libraryHash: string;
  result: Library;
  blobs: BlobRecord[];
  changes: { title: string; status: string; details: string[] }[];
  duplicate: boolean;
};
export class ImportConflict extends Error {
  constructor(
    message: string,
    public current: Recipe,
    public incoming: Fields,
  ) {
    super(message);
  }
}
const validate = new Ajv({ allErrors: false, strict: true }).compile(schema);
export function strictJSON(text: string): unknown {
  if (new TextEncoder().encode(text).length > 200 * 1024 * 1024)
    throw Error("Файл слишком большой");
  return parse(text, undefined, {
    parseNumber: (s) => {
      const n = Number(s);
      if (!Number.isFinite(n)) throw Error("Некорректное число");
      return n;
    },
  });
}
export function decodeUTF8(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw Error(
      "Файл не закодирован в UTF-8. Попросите инструмент сохранить корректный JSON-файл.",
    );
  }
}
export function base64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 8192)
    s += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(s);
}
export function decode64(s: string): Uint8Array {
  if (
    !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(s)
  )
    throw Error("Некорректное кодирование фото");
  return Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
}
export async function imageBlob(
  bytes: Uint8Array,
  mime: string,
): Promise<BlobRecord> {
  if (bytes.length > 5 * 1024 * 1024 || bytes.length < 12)
    throw Error("Фото повреждено или превышает 5 МиБ");
  const hex = [...bytes.slice(0, 12)]
    .map((x) => x.toString(16).padStart(2, "0"))
    .join("");
  const matches =
    mime === "image/png"
      ? hex.startsWith("89504e470d0a1a0a")
      : mime === "image/jpeg"
        ? hex.startsWith("ffd8ff")
        : mime === "image/webp"
          ? hex.startsWith("52494646") && hex.endsWith("57454250")
          : false;
  if (!matches) throw Error("Формат фото не соответствует MIME");
  const dimensions = imageDimensions(bytes, mime);
  if (
    !dimensions[0] ||
    !dimensions[1] ||
    dimensions[0] > 16384 ||
    dimensions[1] > 16384 ||
    dimensions[0] * dimensions[1] > 24000000
  )
    throw Error("Некорректный размер или слишком большое изображение");
  if (typeof createImageBitmap === "function") {
    let bitmap: ImageBitmap;
    try {
      bitmap = await createImageBitmap(
        new Blob([new Uint8Array(bytes).buffer], { type: mime }),
      );
    } catch {
      throw Error("Не удалось прочитать фотографию: изображение повреждено");
    }
    const valid =
      bitmap.width > 0 &&
      bitmap.height > 0 &&
      bitmap.width * bitmap.height <= 24000000;
    bitmap.close();
    if (!valid) throw Error("Слишком большое изображение");
  } else if (typeof Image !== "undefined") {
    const url = URL.createObjectURL(
      new Blob([new Uint8Array(bytes).buffer], { type: mime }),
    );
    try {
      const image = new Image();
      image.src = url;
      await image.decode();
      if (image.naturalWidth * image.naturalHeight > 24000000)
        throw Error("Слишком большое изображение");
    } catch {
      throw Error("Не удалось прочитать фотографию");
    } finally {
      URL.revokeObjectURL(url);
    }
  }
  return { hash: await sha(bytes), mime, bytes };
}
export function imageDimensions(b: Uint8Array, mime: string): [number, number] {
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (mime === "image/png" && b.length >= 24)
    return [view.getUint32(16), view.getUint32(20)];
  if (mime === "image/jpeg") {
    let offset = 2;
    while (offset + 8 < b.length) {
      if (b[offset] !== 255) break;
      let marker = b[offset + 1];
      if (marker === 255) {
        offset++;
        continue;
      }
      if (marker === 216 || marker === 217) {
        offset += 2;
        continue;
      }
      const size = view.getUint16(offset + 2);
      if (size < 2 || offset + 2 + size > b.length) break;
      if (
        [
          192, 193, 194, 195, 197, 198, 199, 201, 202, 203, 205, 206, 207,
        ].includes(marker)
      )
        return [view.getUint16(offset + 7), view.getUint16(offset + 5)];
      offset += 2 + size;
    }
  }
  if (mime === "image/webp" && b.length >= 30) {
    const kind = String.fromCharCode(...b.slice(12, 16));
    const uint24 = (offset: number) =>
      b[offset] | (b[offset + 1] << 8) | (b[offset + 2] << 16);
    if (kind === "VP8X") return [1 + uint24(24), 1 + uint24(27)];
    if (kind === "VP8L" && b[20] === 47)
      return [
        1 + (b[21] | ((b[22] & 63) << 8)),
        1 + ((b[22] >> 6) | (b[23] << 2) | ((b[24] & 15) << 10)),
      ];
    if (kind === "VP8 " && b[23] === 157 && b[24] === 1 && b[25] === 42)
      return [
        view.getUint16(26, true) & 16383,
        view.getUint16(28, true) & 16383,
      ];
  }
  throw Error("Некорректный заголовок фотографии");
}
export async function previewImport(
  text: string,
  library: Library,
  getBlob: (hash: string) => Promise<BlobRecord | undefined>,
): Promise<Preview> {
  if (new TextEncoder().encode(text).length > 20 * 1024 * 1024)
    throw Error("Рецептурный пакет превышает 20 МиБ");
  const parsed = strictJSON(text);
  if (!validate(parsed))
    throw Error(
      "Неверный формат пакета. Попросите внешний инструмент проверить файл по схеме версии 1. Изменения не внесены.",
      { cause: validate.errors },
    );
  const pkg = parsed as Package;
  const ids = pkg.operations.map((o) => o.recipeId);
  if (new Set(ids).size !== ids.length)
    throw Error("В пакете несколько операций на один рецепт");
  const hash = await sha(pkg);
  const libraryHash = await sha(library);
  const result = structuredClone(library);
  const blobs: BlobRecord[] = [];
  const changes: Preview["changes"] = [];
  const receipt = Object.prototype.hasOwnProperty.call(
    library.receipts,
    pkg.packageId,
  )
    ? library.receipts[pkg.packageId]
    : undefined;
  if (receipt) {
    if (receipt !== hash)
      throw Error("Этот ID пакета уже принят с другим содержимым");
    return {
      package: pkg,
      hash,
      libraryHash,
      result,
      blobs,
      changes: [
        {
          title: "Пакет уже принят",
          status: "Без изменений",
          details: ["Рецепты могли измениться после его принятия."],
        },
      ],
      duplicate: true,
    };
  }
  if (Object.prototype.hasOwnProperty.call(library.rejected, pkg.packageId))
    throw Error(
      "Пакет относится к другой версии библиотеки. Сделайте новый экспорт и новый пакет.",
    );
  for (const op of pkg.operations) {
    const old = result.recipes.find((r) => r.id === op.recipeId);
    if (op.op === "update" && !old) throw Error("Обновляемый рецепт не найден");
    if (op.op === "update" && old!.revision !== op.baseRevision)
      throw new ImportConflict(
        `Рецепт «${old!.title}» изменился. Нужен новый экспорт.`,
        old!,
        op.fields,
      );
    const next =
      op.op === "update"
        ? structuredClone(old!)
        : { ...newRecipe(), id: op.recipeId };
    const { photos, ...fields } = op.fields;
    Object.assign(next, fields);
    if (fields.description === null) delete next.description;
    if (photos) {
      const mapped: Photo[] = [];
      for (const p of photos) {
        const b = await imageBlob(decode64(p.dataBase64), p.mime);
        const oldPhoto = old?.photos.find((x) => x.id === p.id);
        if (oldPhoto && oldPhoto.hash !== b.hash)
          throw Error("Существующее фото изменено под прежним ID");
        const stored = await getBlob(b.hash);
        if (stored && stored.mime !== b.mime)
          throw Error("Несовпадающий MIME вложения");
        blobs.push(b);
        mapped.push({ id: p.id, mime: p.mime, hash: b.hash });
      }
      next.photos = mapped;
    }
    validateRecipe(next);
    next.revision = await recipeRevision(next);
    if (op.op === "create" && old && old.revision !== next.revision)
      throw new ImportConflict(
        `ID рецепта «${old.title}» уже занят`,
        old,
        op.fields,
      );
    const equal = old?.revision === next.revision;
    const labels: Record<string, string> = {
      title: "Название",
      description: "Описание",
      ingredients: "Ингредиенты",
      actions: "Шаги",
      ingredientGroups: "Группы ингредиентов",
      actionGroups: "Группы шагов",
      tags: "Теги",
      notes: "Опыт",
      photos: "Фотографии",
      sources: "Источники",
    };
    const details = Object.keys(op.fields)
      .filter(
        (k) =>
          canonical(
            (old as unknown as Record<string, unknown>)?.[k] ?? null,
          ) !==
          canonical((next as unknown as Record<string, unknown>)[k] ?? null),
      )
      .map((k) => {
        const before = (old as unknown as Record<string, unknown>)?.[k];
        const after = (next as unknown as Record<string, unknown>)[k];
        if (Array.isArray(after)) {
          const previous = Array.isArray(before) ? before : [];
          const key = (v: any) => (typeof v === "object" ? v.id : v);
          const label = (v: any) =>
            typeof v === "object"
              ? v.name || v.text || v.title || "Фотография"
              : String(v);
          const lines: string[] = [];
          for (const item of previous)
            if (!after.some((v) => key(v) === key(item)))
              lines.push("− Удаляется: " + label(item));
          for (const item of after) {
            const oldItem = previous.find((v) => key(v) === key(item));
            if (!oldItem) lines.push("+ Добавляется: " + label(item));
            else if (canonical(oldItem) !== canonical(item))
              lines.push(
                "Изменяется: " +
                  label(oldItem) +
                  " → " +
                  label(item) +
                  (k === "actions"
                    ? ` (таймер: ${oldItem.timerSeconds || 0} → ${item.timerSeconds || 0} сек; зависимости: ${oldItem.dependencies?.length || 0} → ${item.dependencies?.length || 0})`
                    : ""),
              );
          }
          if (previous.length === after.length && lines.length === 0)
            lines.push("Изменён порядок");
          return labels[k] + ":\n" + lines.join("\n");
        }
        return `${labels[k]}: ${before || "не задано"} → ${after || "очищено"}`;
      });
    if (
      !old &&
      library.recipes.some(
        (r) =>
          r.title.trim().toLocaleLowerCase() ===
          next.title.trim().toLocaleLowerCase(),
      )
    )
      details.push("Есть рецепт с таким же названием; будет отдельная запись");
    changes.push({
      title: next.title,
      status: equal ? "Без изменений" : old ? "Изменение" : "Создание",
      details,
    });
    result.recipes = old
      ? result.recipes.map((r) => (r.id === next.id ? next : r))
      : [...result.recipes, next];
  }
  result.receipts[pkg.packageId] = hash;
  return {
    package: pkg,
    hash,
    libraryHash,
    result,
    blobs,
    changes,
    duplicate: false,
  };
}
export async function exportRecipes(
  recipes: Recipe[],
  getBlob: (h: string) => Promise<BlobRecord | undefined>,
  includePhotos = false,
  includeNotes = true,
): Promise<Package> {
  const operations: Operation[] = [];
  for (const r of recipes) {
    const { id, revision, photos, notes, ...rest } = structuredClone(r);
    const fields: Fields = rest;
    if (includeNotes) fields.notes = notes;
    if (includePhotos) {
      if (photos.length > 20)
        throw Error(
          "Формат обмена v1 допускает 20 фото на рецепт. Используйте ZIP-копию для всех фотографий или экспортируйте JSON без фото.",
        );
      fields.photos = [];
      for (const p of photos) {
        const b = await getBlob(p.hash);
        if (!b) throw Error("Фото недоступно. Полный экспорт невозможен");
        fields.photos.push({
          id: p.id,
          mime: p.mime,
          dataBase64: base64(b.bytes),
        });
      }
    }
    operations.push({
      op: "update",
      recipeId: id,
      baseRevision: revision,
      fields,
    });
  }
  if (!operations.length) throw Error("Выберите хотя бы один рецепт");
  return {
    kind: "recipe-exchange",
    schemaVersion: 1,
    packageId: uid(),
    operations,
  };
}
