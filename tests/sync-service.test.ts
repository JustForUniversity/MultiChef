import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { db, load, mutate } from "../src/store";
import { syncNow, resolveRemote } from "../src/sync-service";
import { MemoryTransport, publication, baseToken } from "../src/sync";
import { recipeRevision } from "../src/domain";
import { recipe, library } from "./helpers";
let transport: MemoryTransport;
let loseResponse = false;
let incomplete = false;
let beforeRead: (() => Promise<void>) | undefined;
beforeEach(async () => {
  loseResponse = false;
  incomplete = false;
  beforeRead = undefined;
  await db.delete();
  await db.open();
  await load();
  transport = new MemoryTransport();
  vi.stubGlobal("fetch", async (_url: string, options?: RequestInit) => {
    if (options?.method === "POST") {
      const { packet, expected } = JSON.parse(options.body as string);
      await transport.publish(packet, expected);
      if (loseResponse) {
        loseResponse = false;
        throw Error("Ответ потерян");
      }
      return new Response('{"published":true}');
    }
    if (beforeRead) {
      const fn = beforeRead;
      beforeRead = undefined;
      await fn();
    }
    const r = await transport.read();
    r.complete = !incomplete;
    return new Response(JSON.stringify(r));
  });
  await mutate((s) => {
    s.sync = {
      endpoint: "http://127.0.0.1:4322",
      namespace: "test",
      status: "Ожидает обмена",
    };
  });
});
it("reconciliation without changes makes no extra publications; transport failure does not block local editing", async () => {
  await mutate((s) => {
    s.library.recipes = [structuredClone(skeleton)];
  });
  await syncNow();
  await syncNow();
  expect(transport.remote.publications).toHaveLength(1);
  vi.stubGlobal("fetch", async () => {
    throw Error("Нет сети");
  });
  await expect(syncNow()).rejects.toThrow("сети");
  await mutate((s) => {
    s.library.shopping.push({
      id: crypto.randomUUID(),
      name: "Локальная покупка",
      done: false,
    });
  });
  expect((await load()).library.shopping[0].name).toBe("Локальная покупка");
});
it("retention limit stops publication with all existing copies intact", async () => {
  await mutate((s) => {
    s.library.recipes = [structuredClone(skeleton)];
  });
  await syncNow();
  let previous = transport.remote.publications[0];
  for (let i = 1; i < 30; i++) {
    const l = structuredClone(previous.library);
    l.recipes[0].description = "Правка " + i;
    l.recipes[0].revision = await recipeRevision(l.recipes[0]);
    const p = await publication(l, "a", previous);
    await transport.publish(p, previous.id);
    previous = p;
  }
  await mutate((s) => {
    s.library = structuredClone(previous.library);
    s.sync.base = baseToken(previous);
  });
  await mutate((s) => {
    s.library.recipes[0].title = "Неотправленная правка";
  });
  await expect(syncNow()).rejects.toThrow("30 публикаций");
  expect(transport.remote.publications).toHaveLength(30);
  expect((await load()).library.recipes[0].title).toBe("Неотправленная правка");
  expect((await load()).sync.pending).toBeUndefined();
});
afterEach(async () => {
  vi.unstubAllGlobals();
  await db.delete();
});
it("persists pending before upload and retains newer local edits across uncertain publication", async () => {
  await mutate((s) => {
    s.library.recipes.push({ ...skeleton });
  });
  loseResponse = true;
  await expect(syncNow()).rejects.toThrow("Ответ");
  const pending = (await load()).sync.pending!;
  expect(pending).toBeTruthy();
  await mutate((s) => {
    s.library.recipes[0].title = "Новая локальная правка";
  });
  await syncNow();
  let s = await load();
  expect(s.sync.pending).toBeUndefined();
  expect(s.sync.base?.id).toBe(pending.id);
  expect(s.library.recipes[0].title).toBe("Новая локальная правка");
  expect(s.sync.status).toBe("Ожидает обмена");
  expect(transport.remote.publications).toHaveLength(1);
  await syncNow();
  s = await load();
  expect(
    transport.remote.publications.find((p) => p.id === s.sync.base?.id)?.library
      .recipes[0].title,
  ).toBe("Новая локальная правка");
  expect(transport.remote.publications).toHaveLength(2);
});
const skeleton = await recipe("Подготовленный рецепт");
it("preserves only unresolved candidates and resumes a crashed conflict resolution", async () => {
  await mutate((s) => {
    s.library.recipes = [structuredClone(skeleton)];
  });
  await syncNow();
  const initial = await load();
  const base = initial.sync.base!;
  const left = structuredClone(initial.library),
    right = structuredClone(initial.library);
  left.recipes = [];
  right.shopping.push({
    id: crypto.randomUUID(),
    name: "Другая покупка",
    done: false,
  });
  const a = await publication(left, "a", base),
    b = await publication(right, "b", base);
  await transport.publish(a, base.id);
  await transport.publish(b, base.id);
  await syncNow();
  let s = await load();
  expect(s.conflicts).toHaveLength(2);
  expect(s.library.recipes).toHaveLength(1);
  loseResponse = true;
  await expect(resolveRemote("local", s.version)).rejects.toThrow("Ответ");
  s = await load();
  expect(s.sync.pending).toBeTruthy();
  expect(s.archives).toHaveLength(3);
  await mutate((x) => {
    x.library.recipes[0].title = "После выбора";
  });
  await syncNow();
  s = await load();
  expect(s.library.recipes[0].title).toBe("После выбора");
  expect(s.conflicts).toHaveLength(0);
  expect(s.sync.pending).toBeUndefined();
  expect(transport.remote.publications).toHaveLength(4);
});
it("incomplete listing and a competing local write cannot replace the active library", async () => {
  const incoming = await library();
  await transport.publish(await publication(incoming, "remote"));
  incomplete = true;
  const before = await load();
  await expect(syncNow()).rejects.toThrow("Неполное");
  expect((await load()).library).toEqual(before.library);
  incomplete = false;
  beforeRead = async () => {
    await mutate((s) => {
      s.library.shopping.push({
        id: crypto.randomUUID(),
        name: "Во время получения",
        done: false,
      });
    });
  };
  await expect(syncNow()).rejects.toThrow("изменились");
  expect((await load()).library.shopping[0].name).toBe("Во время получения");
});
