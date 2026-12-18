import { expect, it } from "vitest";
import { DriveTransport, DriveError } from "../src/drive";
const reply = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), {
    status,
    headers: { "Content-Type": "application/json" },
  });
it("uses scoped Bearer requests, follows even empty pages and rejects incomplete/cyclic listings", async () => {
  const urls: string[] = [];
  const t = new DriveTransport(
    () => "test-token",
    async (url, init) => {
      urls.push(String(url));
      expect((init?.headers as Record<string, string>).Authorization).toBe(
        "Bearer test-token",
      );
      expect(String(url)).not.toContain("test-token");
      return urls.length === 1
        ? reply({ files: [], nextPageToken: "next" })
        : reply({
            files: [{ id: "one", name: "1", mimeType: "application/json" }],
          });
    },
  );
  expect(await t.files("folder")).toHaveLength(1);
  expect(urls[1]).toContain("pageToken=next");
  const incomplete = new DriveTransport(
    () => "token",
    async () => reply({ files: [], incompleteSearch: true }),
  );
  await expect(incomplete.files("folder")).rejects.toThrow("неполный");
  const loop = new DriveTransport(
    () => "token",
    async () => reply({ files: [], nextPageToken: "same" }),
  );
  await expect(loop.files("folder")).rejects.toThrow("Повтор страницы");
});
it("does not acknowledge a 409 without checking destination, metadata and exact bytes", async () => {
  const bytes = new TextEncoder().encode("immutable payload"),
    calls: string[] = [];
  let wrongBytes = false,
    wrongFolder = false;
  const t = new DriveTransport(
    () => "token",
    async (url, init) => {
      calls.push(init?.method || "GET");
      if (init?.method === "POST") return reply({}, 409);
      if (String(url).includes("alt=media"))
        return new Response(wrongBytes ? "changed" : bytes);
      return reply({
        id: "id",
        mimeType: "application/json",
        parents: [wrongFolder ? "other" : "folder"],
        properties: { multichef: "revisions-v1", kind: "batch" },
      });
    },
  );
  await t.put("id", "folder", "revisions.json", "application/json", bytes, {
    kind: "batch",
  });
  expect(calls).toEqual(["POST", "GET", "GET"]);
  wrongBytes = true;
  await expect(
    t.put("id", "folder", "r.json", "application/json", bytes, {
      kind: "batch",
    }),
  ).rejects.toThrow("не совпадает");
  wrongFolder = true;
  await expect(
    t.put("id", "folder", "r.json", "application/json", bytes, {
      kind: "batch",
    }),
  ).rejects.toThrow("другим содержимым");
});
it("classifies auth/quota errors, enforces read bounds and sends no request without a token", async () => {
  let calls = 0;
  const noAuth = new DriveTransport(
    () => "",
    async () => {
      calls++;
      return reply({});
    },
  );
  await expect(noAuth.account()).rejects.toMatchObject({ status: 401 });
  expect(calls).toBe(0);
  const quota = new DriveTransport(
    () => "t",
    async () =>
      new Response("", { status: 429, headers: { "Retry-After": "20" } }),
  );
  await expect(quota.allocate()).rejects.toMatchObject({
    status: 429,
    retryAfter: 20000,
  });
  const big = new DriveTransport(
    () => "t",
    async () => new Response("too long"),
  );
  await expect(big.bytes("id", 3)).rejects.toThrow("безопасный размер");
  expect(new DriveError(401, "auth")).toBeInstanceOf(Error);
});
