import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DRIVE_SCOPE } from "../src/drive";
let options: any, request: ReturnType<typeof vi.fn>;
beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  request = vi.fn();
  vi.stubGlobal("window", {
    google: {
      accounts: {
        oauth2: {
          initTokenClient(config: unknown) {
            options = config;
            return { requestAccessToken: request };
          },
        },
      },
    },
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
it("requests only drive.file on a user action, keeps access in memory and expires it without silent popup renewal", async () => {
  const auth = await import("../src/google-auth");
  await auth.prepareGoogle("test.apps.googleusercontent.com");
  expect(request).not.toHaveBeenCalled();
  expect(options.scope).toBe(DRIVE_SCOPE);
  expect(options.include_granted_scopes).toBe(false);
  const result = auth.connectGoogle();
  expect(request).toHaveBeenCalledWith({ prompt: "" });
  options.callback({
    access_token: "synthetic-secret",
    expires_in: 3600,
    scope: DRIVE_SCOPE,
  });
  await result;
  expect(auth.accessToken()).toBe("synthetic-secret");
  await vi.advanceTimersByTimeAsync(3600000);
  expect(auth.hasGoogleAccess()).toBe(false);
  expect(() => auth.accessToken()).toThrow("Подключите Google");
  expect(request).toHaveBeenCalledTimes(1);
});
it("handles denied scope, blocked popup and absent callbacks without blocking a later reconnect", async () => {
  const auth = await import("../src/google-auth");
  await auth.prepareGoogle("test.apps.googleusercontent.com");
  let result = auth.connectGoogle();
  const denied = expect(result).rejects.toThrow("не предоставил");
  options.callback({ access_token: "wrong", expires_in: 3600, scope: "other" });
  await denied;
  expect(auth.hasGoogleAccess()).toBe(false);
  result = auth.connectGoogle();
  const closed = expect(result).rejects.toThrow("закрыто");
  options.error_callback({ type: "popup_closed" });
  await closed;
  result = auth.connectGoogle();
  const timeout = expect(result).rejects.toThrow("не завершил");
  await vi.advanceTimersByTimeAsync(120000);
  await timeout;
  result = auth.connectGoogle();
  options.callback({
    access_token: "fresh",
    expires_in: 3600,
    scope: DRIVE_SCOPE,
  });
  await result;
  expect(auth.accessToken()).toBe("fresh");
  auth.forgetGoogleAccess();
  expect(auth.hasGoogleAccess()).toBe(false);
});
