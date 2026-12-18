import { beforeEach, afterEach, it, expect, vi } from "vitest";
let saved: Map<string, string>, url: URL, navigate: ReturnType<typeof vi.fn>;
beforeEach(async () => {
  vi.resetModules();
  // Only fake Date: IndexedDB must retain its real asynchronous event queue.
  vi.useFakeTimers({ toFake: ["Date"] });
  saved = new Map();
  url = new URL("https://app.example/MultiChef/");
  navigate = vi.fn();
  const storage = {
    getItem: (k: string) => saved.get(k) || null,
    setItem: (k: string, v: string) => saved.set(k, v),
    removeItem: (k: string) => saved.delete(k),
  };
  vi.stubGlobal("sessionStorage", storage);
  vi.stubGlobal("localStorage", { ...storage });
  vi.stubGlobal("navigator", { onLine: true });
  vi.stubGlobal("location", {
    origin: url.origin,
    href: url.href,
    search: "",
    assign: navigate,
  });
  vi.stubGlobal("history", { replaceState: vi.fn() });
  vi.stubGlobal("window", new EventTarget());
  const { dropboxCredentials } = await import("../src/dropbox-credentials");
  await dropboxCredentials.credentials.clear();
});
afterEach(async () => {
  const { dropboxCredentials } = await import("../src/dropbox-credentials");
  dropboxCredentials.close();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
const payload = () => ({
  access_token: "synthetic-private-token",
  expires_in: 3600,
  refresh_token: "synthetic-private-refresh",
  scope:
    "account_info.read files.metadata.read files.content.read files.content.write",
});
async function signIn() {
  const auth = await import("../src/dropbox-auth");
  await auth.beginDropboxLogin("publicAppKey", url.href);
  const attempt = JSON.parse(saved.get("multichef-dropbox-pkce-v1")!);
  const returned = new URL(url);
  returned.search = new URLSearchParams({
    code: "one-use-code",
    state: attempt.state,
  }).toString();
  vi.stubGlobal("location", {
    origin: returned.origin,
    href: returned.href,
    search: returned.search,
  });
  const request = vi.fn(async (_url, init) => {
    const params = init.body as URLSearchParams;
    expect(params.get("code_verifier")).toBe(attempt.verifier);
    expect(params.has("client_secret")).toBe(false);
    return new Response(JSON.stringify(payload()));
  });
  expect(await auth.completeDropboxLogin(request)).toBe(true);
  return auth;
}
it("requests offline PKCE, cleans callback URL and stores only refresh credentials outside the library", async () => {
  const auth = await signIn();
  const target = new URL(navigate.mock.calls[0][0]);
  expect(target.origin).toBe("https://www.dropbox.com");
  expect(target.searchParams.get("code_challenge_method")).toBe("S256");
  expect(target.searchParams.get("token_access_type")).toBe("offline");
  expect(auth.dropboxAccessToken()).toBe("synthetic-private-token");
  const { savedDropboxCredential } = await import("../src/dropbox-credentials");
  const credential = await savedDropboxCredential();
  expect(credential?.refreshToken).toBe("synthetic-private-refresh");
  expect(JSON.stringify(credential)).not.toContain('"access_token"');
  expect([...saved.values()].join()).not.toContain("synthetic-private");
  expect(history.replaceState).toHaveBeenCalledWith(null, "", url.href);
  vi.setSystemTime(Date.now() + 3600000);
  expect(auth.hasDropboxAccess()).toBe(false);
});
it("restores after module reload without a redirect and deduplicates concurrent refresh requests", async () => {
  await signIn();
  vi.resetModules();
  const auth = await import("../src/dropbox-auth");
  expect(auth.hasDropboxAccess()).toBe(false);
  const request = vi.fn(async (_url, init) => {
    const params = init.body as URLSearchParams;
    expect(params.get("grant_type")).toBe("refresh_token");
    expect(params.get("refresh_token")).toBe("synthetic-private-refresh");
    expect(params.get("client_id")).toBe("publicAppKey");
    expect(params.has("client_secret")).toBe(false);
    // Dropbox refresh responses need not repeat scope or refresh_token.
    return new Response(
      JSON.stringify({ access_token: "renewed", expires_in: 14400 }),
    );
  });
  expect(
    await Promise.all([
      auth.prepareDropboxAccess(request),
      auth.prepareDropboxAccess(request),
    ]),
  ).toEqual([true, true]);
  expect(request).toHaveBeenCalledTimes(1);
  expect(auth.dropboxAccessToken()).toBe("renewed");
  expect(navigate).toHaveBeenCalledTimes(1);
});
it("keeps the saved connection offline and after temporary network/quota errors", async () => {
  const auth = await signIn();
  auth.invalidateDropboxAccess();
  const request = vi.fn();
  vi.stubGlobal("navigator", { onLine: false });
  expect(await auth.prepareDropboxAccess(request)).toBe(false);
  expect(request).not.toHaveBeenCalled();
  expect(await auth.hasSavedDropboxAccess()).toBe(true);
  vi.stubGlobal("navigator", { onLine: true });
  request.mockRejectedValueOnce(new TypeError("network lost"));
  await expect(auth.prepareDropboxAccess(request)).rejects.toThrow(
    "network lost",
  );
  request.mockResolvedValueOnce(
    new Response("{}", { status: 429, headers: { "Retry-After": "120" } }),
  );
  await expect(auth.prepareDropboxAccess(request)).rejects.toMatchObject({
    status: 429,
    retryAfter: 120000,
  });
  expect(await auth.hasSavedDropboxAccess()).toBe(true);
});
it("removes a revoked refresh grant, allowing explicit login without an automatic redirect loop", async () => {
  const auth = await signIn();
  auth.invalidateDropboxAccess();
  const request = vi.fn(
    async () =>
      new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 }),
  );
  await expect(auth.prepareDropboxAccess(request)).rejects.toThrow("отозван");
  expect(await auth.hasSavedDropboxAccess()).toBe(false);
  expect(await auth.prepareDropboxAccess(request)).toBe(false);
  expect(request).toHaveBeenCalledTimes(1);
  expect(navigate).toHaveBeenCalledTimes(1);
});
it("forgetting the connection while a refresh is in flight cannot restore access later", async () => {
  const auth = await signIn();
  auth.invalidateDropboxAccess();
  let answer!: (response: Response) => void;
  let began!: () => void;
  const started = new Promise<void>((resolve) => {
    began = resolve;
  });
  const request = vi.fn(() => {
    began();
    return new Promise<Response>((resolve) => {
      answer = resolve;
    });
  });
  const result = auth.prepareDropboxAccess(request);
  await started;
  await auth.forgetDropboxAccess();
  answer(
    new Response(
      JSON.stringify({ access_token: "late-token", expires_in: 3600 }),
    ),
  );
  expect(await result).toBe(false);
  expect(auth.hasDropboxAccess()).toBe(false);
  expect(await auth.hasSavedDropboxAccess()).toBe(false);
});
it("rejects CSRF and a missing PKCE context before accepting access", async () => {
  const auth = await import("../src/dropbox-auth");
  await auth.beginDropboxLogin("publicAppKey", url.href);
  vi.stubGlobal("location", {
    origin: url.origin,
    href: url.href + "?state=mcdbx-forged&code=x",
    search: "?state=mcdbx-forged&code=x",
  });
  const request = vi.fn();
  await expect(auth.completeDropboxLogin(request)).rejects.toThrow(
    "Проверка возврата",
  );
  await expect(auth.completeDropboxLogin(request)).rejects.toThrow(
    "Не найдено начало",
  );
  expect(request).not.toHaveBeenCalled();
  expect(auth.hasDropboxAccess()).toBe(false);
});
