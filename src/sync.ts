import { sha, uid } from "./domain";
import type { Library } from "./domain";
export type Publication = {
  id: string;
  deviceId: string;
  baseToken?: string;
  contentHash: string;
  library: Library;
  covered: string[];
  attachments: Record<string, { mime: string; dataBase64: string }>;
};
export type Base = Omit<Publication, "library" | "attachments">;
export function baseToken(p: Publication): Base {
  const { library: _, attachments: __, ...token } = p;
  return token;
}
export type Remote = {
  head?: string;
  publications: Publication[];
  complete: boolean;
};
export type Decision = {
  kind: "same" | "pull" | "push" | "conflict" | "stop";
  reason?: string;
};
export async function reconcile(
  local: Library,
  base: Base | undefined,
  remote: Remote,
): Promise<Decision> {
  if (!remote.complete)
    return {
      kind: "stop",
      reason: "Неполное чтение транспорта. Повторите обмен.",
    };
  if (
    new Set(remote.publications.map((p) => p.id)).size !==
    remote.publications.length
  )
    return { kind: "stop", reason: "Повтор ID публикации" };
  if (!remote.head) {
    if (remote.publications.length || base)
      return { kind: "stop", reason: "Неизвестная удалённая база" };
    return { kind: "push" };
  }
  const head = remote.publications.find((p) => p.id === remote.head);
  if (!head) return { kind: "stop", reason: "Удалённый пакет недоступен" };
  for (const p of remote.publications)
    if ((await sha(p.library)) !== p.contentHash)
      return { kind: "stop", reason: "Нарушена целостность публикации" };
  if (
    remote.publications.some(
      (p) => p.id !== head.id && !head.covered.includes(p.id),
    )
  )
    return { kind: "conflict", reason: "Обнаружены независимые публикации" };
  const localHash = await sha(local);
  if (localHash === head.contentHash) return { kind: "same" };
  if (!base) {
    if (
      !local.recipes.length &&
      !local.shopping.length &&
      !local.tagPool?.length &&
      !local.productPool?.length &&
      !Object.keys(local.receipts).length &&
      !Object.keys(local.rejected).length
    )
      return { kind: "pull" };
    return { kind: "conflict", reason: "Непустые библиотеки без общей базы" };
  }
  if (head.id === base.id) {
    if (head.contentHash !== base.contentHash)
      return { kind: "stop", reason: "Базовая публикация изменилась" };
    return { kind: "push" };
  }
  if (head.baseToken !== base.id)
    return {
      kind: "conflict",
      reason: "Нет подтверждённой связи с общей базой",
    };
  if (localHash === base.contentHash) return { kind: "pull" };
  return { kind: "conflict", reason: "Оба устройства изменили библиотеку" };
}
export async function publication(
  library: Library,
  deviceId: string,
  base?: Base,
  covered?: string[],
): Promise<Publication> {
  return {
    id: uid(),
    deviceId,
    baseToken: base?.id,
    contentHash: await sha(library),
    library: structuredClone(library),
    covered: covered || [...(base?.covered || []), ...(base ? [base.id] : [])],
    attachments: {},
  };
}
export class MemoryTransport {
  remote: Remote = { complete: true, publications: [] };
  hidden = new Set<string>();
  failAfterPublish = false;
  async read(): Promise<Remote> {
    return structuredClone({
      ...this.remote,
      publications: this.remote.publications.filter(
        (p) => !this.hidden.has(p.id),
      ),
    });
  }
  async publish(packet: Publication, expected?: string) {
    const old = this.remote.publications.find((p) => p.id === packet.id);
    if (old && old.contentHash !== packet.contentHash)
      throw Error("ID публикации занят другим содержимым");
    if (!old) {
      this.remote.publications.push(structuredClone(packet));
      if (this.remote.head === expected) this.remote.head = packet.id;
    }
    if (this.failAfterPublish) throw Error("Ответ утрачен");
  }
}
export class HttpTransport {
  constructor(
    private endpoint: string,
    private namespace: string,
  ) {
    const url = new URL(endpoint);
    if (
      url.protocol !== "http:" ||
      !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
    )
      throw Error("Тестовый транспорт доступен только на этом компьютере");
    if (!/^[a-zA-Z0-9_-]{1,60}$/.test(namespace))
      throw Error("Некорректное имя тестовой библиотеки");
  }
  private url() {
    return this.endpoint.replace(/\/$/, "") + "/libraries/" + this.namespace;
  }
  async read(): Promise<Remote> {
    const response = await fetch(this.url(), {
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) throw Error("Тестовый транспорт недоступен");
    return response.json();
  }
  async publish(packet: Publication, expected?: string) {
    const response = await fetch(this.url(), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ packet, expected }),
      signal: AbortSignal.timeout(30000),
    });
    if (!response.ok)
      throw Error(
        "Публикация не подтверждена. Подготовленный пакет сохранён для повтора.",
      );
  }
}
