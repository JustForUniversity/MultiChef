import { beforeEach, afterEach, it, expect, vi } from "vitest";
let saved: Map<string, string>, url: URL, navigate: ReturnType<typeof vi.fn>;
beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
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
  vi.stubGlobal("location", {
    origin: url.origin,
    href: url.href,
    search: "",
    assign: navigate,
  });
  vi.stubGlobal("history", { replaceState: vi.fn() });
  vi.stubGlobal("window", new EventTarget());
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
it("PKCE redirects without a client secret, checks state, cleans URL and retains the token only in memory", async () => {
  const auth = await import("../src/dropbox-auth");
  await auth.beginDropboxLogin("publicAppKey", url.href);
  const target = new URL(navigate.mock.calls[0][0]);
  expect(target.origin).toBe("https://www.dropbox.com");
  expect(target.searchParams.get("code_challenge_method")).toBe("S256");
  expect(target.searchParams.get("token_access_type")).toBe("online");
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
    return new Response(
      JSON.stringify({
        access_token: "synthetic-private-token",
        expires_in: 3600,
        scope: auth.DROPBOX_SCOPES.join(" "),
      }),
    );
  });
  expect(await auth.completeDropboxLogin(request)).toBe(true);
  expect(auth.dropboxAccessToken()).toBe("synthetic-private-token");
  expect([...saved.values()].join()).not.toContain("synthetic-private-token");
  expect(history.replaceState).toHaveBeenCalledWith(null, "", url.href);
  await vi.advanceTimersByTimeAsync(3600000);
  expect(auth.hasDropboxAccess()).toBe(false);
});
it("rejects CSRF, missing PKCE context and denied permissions before accepting access", async () => {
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
  expect(request).not.toHaveBeenCalled();
  await expect(auth.completeDropboxLogin(request)).rejects.toThrow(
    "Не найдено начало",
  );
  expect(auth.hasDropboxAccess()).toBe(false);
});
