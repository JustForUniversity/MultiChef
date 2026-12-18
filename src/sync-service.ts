import { allPhotos } from "./backup";
import { checkLibrary } from "./validation";
import { base64, decode64, imageBlob } from "./exchange";
import { mergeProtection, sha } from "./domain";
import type { BlobRecord } from "./domain";
import { db, commit, load, mutate, variant } from "./store";
import type { Root } from "./store";
import { HttpTransport, publication, reconcile, baseToken } from "./sync";
import type { Publication, Remote } from "./sync";
export async function preparePacket(s: Root, covered?: string[]) {
  const p = await publication(s.library, s.deviceId, s.sync.base, covered);
  return p;
}
async function withAttachments(packet: Publication) {
  const p = { ...packet, attachments: {} as Publication["attachments"] };
  for (const [hash, photo] of allPhotos([packet.library])) {
    const blob = await db.blobs.get(hash);
    if (!blob) throw Error("Недоступное фото");
    p.attachments[hash] = { mime: photo.mime, dataBase64: base64(blob.bytes) };
  }
  return p;
}
async function validateRemote(remote: Remote): Promise<BlobRecord[]> {
  if (
    typeof remote !== "object" ||
    typeof remote.complete !== "boolean" ||
    !Array.isArray(remote.publications) ||
    remote.publications.length > 64
  )
    throw Error("Неверный ответ тестового транспорта");
  const blobs = new Map<string, BlobRecord>();
  for (const p of remote.publications) {
    if (
      typeof p.id !== "string" ||
      !Array.isArray(p.covered) ||
      p.covered.some((id) => typeof id !== "string") ||
      typeof p.attachments !== "object"
    )
      throw Error("Повреждённая публикация");
    await checkLibrary(p.library);
    if ((await sha(p.library)) !== p.contentHash)
      throw Error("Неверный хеш публикации");
    for (const [h, photo] of allPhotos([p.library])) {
      if (blobs.has(h)) continue;
      const encoded = p.attachments[h];
      if (!encoded || encoded.mime !== photo.mime)
        throw Error("В публикации отсутствует фото");
      const cached = await db.blobs.get(h);
      const blob =
        cached && cached.mime === photo.mime && (await sha(cached.bytes)) === h
          ? cached
          : await imageBlob(decode64(encoded.dataBase64), encoded.mime);
      if (blob.hash !== h) throw Error("Повреждено фото публикации");
      blobs.set(h, blob);
    }
  }
  return [...blobs.values()];
}
export async function syncNow() {
  let s = await load();
  if (!s.sync.endpoint || !s.sync.namespace)
    throw Error("Подключите локальный тестовый транспорт");
  const transport = new HttpTransport(s.sync.endpoint, s.sync.namespace);
  // A prepared packet survives uncertain transport results and is retried under the same ID.
  if (s.sync.pending) {
    await transport.publish(
      await withAttachments(s.sync.pending),
      s.sync.pending.baseToken,
    );
  }
  let remote = await transport.read();
  let blobs = await validateRemote(remote);
  if (s.sync.pending) {
    const pending = s.sync.pending;
    const head = remote.publications.find((p) => p.id === remote.head);
    if (!remote.complete)
      throw Error("Публикация отправлена, сверка не завершена");
    if (
      head?.id === pending.id &&
      head.contentHash === pending.contentHash &&
      !remote.publications.some(
        (p) => p.id !== head.id && !head.covered.includes(p.id),
      )
    ) {
      return mutate(
        (x) => {
          if (x.sync.pending?.id !== pending.id)
            throw Error("Состояние обмена изменилось");
          x.sync.base = baseToken(head);
          delete x.sync.pending;
          x.sync.status = "Подтверждено на момент сверки";
        },
        undefined,
        db,
        blobs,
      );
    }
    return saveConflict(
      await load(),
      remote,
      blobs,
      "Публикация сохранена, требуется выбор общей базы",
    );
  }
  let decision = await reconcile(s.library, s.sync.base, remote);
  if (decision.kind === "stop") throw Error(decision.reason);
  if (decision.kind === "conflict")
    return saveConflict(s, remote, blobs, decision.reason!);
  if (decision.kind === "push") {
    if (remote.publications.length >= 30)
      throw Error(
        "Тестовый транспорт достиг 30 публикаций. Очистка не квалифицирована; создайте резервную копию.",
      );
    if (!s.sync.pending) {
      const packet = await preparePacket(s);
      s = await mutate((x) => {
        x.sync.pending = packet;
        x.sync.status = "Ожидает обмена";
      }, s.version);
    }
    await transport.publish(
      await withAttachments(s.sync.pending!),
      remote.head,
    );
    remote = await transport.read();
    blobs = await validateRemote(remote);
    const pending = s.sync.pending!;
    if (!remote.complete)
      throw Error("Публикация отправлена, сверка не завершена");
    const head = remote.publications.find((p) => p.id === remote.head);
    if (
      !head ||
      head.id !== pending.id ||
      head.contentHash !== pending.contentHash ||
      remote.publications.some(
        (p) => p.id !== head.id && !head.covered.includes(p.id),
      )
    )
      return saveConflict(
        await load(),
        remote,
        blobs,
        "Конкурирующая публикация",
      );
    // Re-read current state: edits made while uploading must remain in the active library.
    return mutate(
      (x) => {
        if (x.sync.pending?.id !== pending.id)
          throw Error("Состояние обмена изменилось");
        x.sync.base = baseToken(head);
        delete x.sync.pending;
        x.sync.status = "Подтверждено на момент сверки";
      },
      undefined,
      db,
      blobs,
    );
  }
  const head = remote.publications.find((p) => p.id === remote.head)!;
  const next = structuredClone(s);
  if (decision.kind === "pull") {
    next.previous = structuredClone(s.library);
    next.library = head.library;
  }
  next.sync.base = baseToken(head);
  next.sync.status = "Подтверждено на момент сверки";
  await commit(next, s.version, blobs);
  return next;
}
async function saveConflict(
  s: Root,
  remote: Remote,
  blobs: BlobRecord[],
  reason: string,
) {
  const head = remote.publications.find((p) => p.id === remote.head);
  const candidates = remote.publications.filter(
    (p) => p.id === remote.head || !head?.covered.includes(p.id),
  );
  return mutate(
    (x) => {
      for (const p of candidates)
        if (!x.conflicts.some((v) => v.id === p.id))
          x.conflicts.push({
            ...variant(p.library, `Устройство ${p.deviceId.slice(0, 6)}`),
            id: p.id,
          });
      x.sync.status = "Конфликт: " + reason;
    },
    s.version,
    db,
    blobs,
  );
}
export async function resolveRemote(
  selectedId: "local" | string,
  expected: number,
) {
  const s = await load();
  if (s.version !== expected)
    throw Error("Изменились локальные данные. Повторите выбор.");
  if (s.cooking) throw Error("Завершите или отмените текущую готовку");
  const transport = new HttpTransport(s.sync.endpoint!, s.sync.namespace!);
  const remote = await transport.read();
  const blobs = await validateRemote(remote);
  if (!remote.complete) throw Error("Неполная сверка");
  const unseen = remote.publications.filter(
    (p) =>
      (p.id === remote.head ||
        !remote.publications
          .find((h) => h.id === remote.head)
          ?.covered.includes(p.id)) &&
      !s.conflicts.some((v) => v.id === p.id),
  );
  if (unseen.length) {
    await saveConflict(
      s,
      remote,
      blobs,
      "Появилась новая версия; повторите выбор",
    );
    throw Error("Появилась новая версия; повторите выбор");
  }
  const selected =
    selectedId === "local"
      ? s.library
      : s.conflicts.find((v) => v.id === selectedId)?.library;
  if (!selected) throw Error("Копия не найдена");
  const next = structuredClone(s);
  next.archives.push(
    variant(s.library, "До разрешения конфликта"),
    ...s.conflicts,
  );
  next.library = mergeProtection(selected, [
    s.library,
    ...s.conflicts.map((v) => v.library),
  ]);
  next.previous = s.library;
  next.conflicts = [];
  // Stage resolution durably. Its covered set contains exactly the observed variants.
  const head = remote.publications.find((p) => p.id === remote.head);
  next.sync.base = head ? baseToken(head) : undefined;
  next.sync.pending = await preparePacket(
    next,
    remote.publications.map((p) => p.id),
  );
  next.sync.status = "Ожидает завершения разрешения";
  await commit(next, s.version, blobs);
  return syncNow();
}
