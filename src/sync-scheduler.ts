import { db, load } from "./store";
import { syncCloud } from "./cloud-sync";
import { hasCloudAccess } from "./cloud-provider";
import { CloudError } from "./cloud-transport";
// Foreground only. Correctness never depends on background jobs or a final unload request.
export function startCloudScheduler() {
  let stopped = false,
    running = false,
    delay = 1500,
    timer: ReturnType<typeof setTimeout>;
  let notBefore = 0;
  const schedule = (ms = 1500) => {
    clearTimeout(timer);
    if (!stopped)
      timer = setTimeout(() => {
        void run();
      }, ms);
  };
  const run = async () => {
    if (
      stopped ||
      running ||
      document.visibilityState === "hidden" ||
      !navigator.onLine
    )
      return;
    if (Date.now() < notBefore) {
      schedule(notBefore - Date.now());
      return;
    }
    const s = await load(db).catch(() => undefined);
    if (!s?.cloud || !hasCloudAccess(s.cloud.provider || "drive")) return;
    running = true;
    try {
      await syncCloud();
      delay = 1500;
      notBefore = 0;
    } catch (e) {
      delay = Math.min(Math.max(delay * 2, 15000), 5 * 60000);
      notBefore =
        Date.now() +
        Math.max(delay, e instanceof CloudError ? e.retryAfter || 0 : 0);
    } finally {
      running = false;
      schedule(Math.max(delay, 60000));
    }
  };
  const foreground = () => {
    if (document.visibilityState !== "hidden") schedule();
  };
  const saved = (event: Event) => {
    if ((event as CustomEvent).detail?.syncNeeded) schedule();
  };
  window.addEventListener("online", foreground);
  window.addEventListener("multichef-saved", saved);
  document.addEventListener("visibilitychange", foreground);
  const heartbeat = setInterval(() => schedule(), 60000);
  schedule();
  return () => {
    stopped = true;
    clearTimeout(timer);
    clearInterval(heartbeat);
    window.removeEventListener("online", foreground);
    window.removeEventListener("multichef-saved", saved);
    document.removeEventListener("visibilitychange", foreground);
  };
}
