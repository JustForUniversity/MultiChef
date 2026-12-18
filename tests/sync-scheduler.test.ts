import { afterEach, beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  load: vi.fn(),
  sync: vi.fn(),
  access: vi.fn(),
}));
vi.mock("../src/store", () => ({ db: {}, load: mocks.load }));
vi.mock("../src/cloud-sync", () => ({ syncCloud: mocks.sync }));
vi.mock("../src/cloud-provider", () => ({ hasCloudAccess: mocks.access }));
import { startCloudScheduler } from "../src/sync-scheduler";
import { DriveError } from "../src/drive";
let stop: (() => void) | undefined;
let doc: EventTarget & { visibilityState: string },
  win: EventTarget,
  nav: { onLine: boolean };
beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  doc = Object.assign(new EventTarget(), { visibilityState: "visible" });
  win = new EventTarget();
  nav = { onLine: true };
  vi.stubGlobal("document", doc);
  vi.stubGlobal("window", win);
  vi.stubGlobal("navigator", nav);
  mocks.load.mockResolvedValue({ cloud: {} });
  mocks.sync.mockResolvedValue(undefined);
  mocks.access.mockReturnValue(true);
});
afterEach(() => {
  stop?.();
  stop = undefined;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
it("starts, debounces saves, pauses offline/hidden and resumes with online/foreground events", async () => {
  stop = startCloudScheduler();
  await vi.advanceTimersByTimeAsync(1500);
  expect(mocks.sync).toHaveBeenCalledTimes(1);
  for (let i = 0; i < 3; i++) {
    win.dispatchEvent(
      new CustomEvent("multichef-saved", { detail: { syncNeeded: true } }),
    );
    await vi.advanceTimersByTimeAsync(500);
  }
  expect(mocks.sync).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1000);
  expect(mocks.sync).toHaveBeenCalledTimes(2);
  nav.onLine = false;
  await vi.advanceTimersByTimeAsync(61000);
  expect(mocks.sync).toHaveBeenCalledTimes(2);
  nav.onLine = true;
  win.dispatchEvent(new Event("online"));
  await vi.advanceTimersByTimeAsync(1500);
  expect(mocks.sync).toHaveBeenCalledTimes(3);
  doc.visibilityState = "hidden";
  await vi.advanceTimersByTimeAsync(62000);
  expect(mocks.sync).toHaveBeenCalledTimes(3);
  doc.visibilityState = "visible";
  doc.dispatchEvent(new Event("visibilitychange"));
  await vi.advanceTimersByTimeAsync(1500);
  expect(mocks.sync).toHaveBeenCalledTimes(4);
  stop();
  stop = undefined;
  await vi.advanceTimersByTimeAsync(120000);
  expect(mocks.sync).toHaveBeenCalledTimes(4);
});
it("keeps periodic checks alive after missing authorization or connection and respects Retry-After", async () => {
  mocks.access.mockReturnValue(false);
  stop = startCloudScheduler();
  await vi.advanceTimersByTimeAsync(1500);
  expect(mocks.sync).not.toHaveBeenCalled();
  mocks.access.mockReturnValue(true);
  mocks.load.mockResolvedValue({});
  await vi.advanceTimersByTimeAsync(60000);
  expect(mocks.sync).not.toHaveBeenCalled();
  mocks.load.mockResolvedValue({ cloud: {} });
  mocks.sync.mockRejectedValueOnce(new DriveError(429, "quota", 180000));
  await vi.advanceTimersByTimeAsync(60000);
  expect(mocks.sync).toHaveBeenCalledTimes(1);
  win.dispatchEvent(
    new CustomEvent("multichef-saved", { detail: { syncNeeded: true } }),
  );
  await vi.advanceTimersByTimeAsync(120000);
  expect(mocks.sync).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(61000);
  expect(mocks.sync).toHaveBeenCalledTimes(2);
});
it("checks authorization for the connected provider, not another cloud's session", async () => {
  mocks.load.mockResolvedValue({ cloud: { provider: "dropbox" } });
  mocks.access.mockImplementation((provider) => provider === "drive");
  stop = startCloudScheduler();
  await vi.advanceTimersByTimeAsync(62000);
  expect(mocks.sync).not.toHaveBeenCalled();
  mocks.access.mockImplementation((provider) => provider === "dropbox");
  win.dispatchEvent(new Event("online"));
  await vi.advanceTimersByTimeAsync(1500);
  expect(mocks.sync).toHaveBeenCalledTimes(1);
});
