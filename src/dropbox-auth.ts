import { CloudError } from "./cloud-transport";
import {
  savedDropboxCredential,
  saveDropboxCredential,
  removeDropboxCredential,
} from "./dropbox-credentials";
const ATTEMPT = "multichef-dropbox-pkce-v1";
export const DROPBOX_SCOPES = [
  "account_info.read",
  "files.metadata.read",
  "files.content.read",
  "files.content.write",
];
let token = "",
  expires = 0;
export const hasDropboxAccess = () => !!token && Date.now() < expires;
export function dropboxAccessToken() {
  if (!hasDropboxAccess()) {
    token = "";
    throw new CloudError(
      401,
      "Подключите Dropbox для продолжения синхронизации",
    );
  }
  return token;
}
export function invalidateDropboxAccess() {
  token = "";
  expires = 0;
}
let generation = 0;
export async function forgetDropboxAccess() {
  generation++;
  invalidateDropboxAccess();
  await removeDropboxCredential();
  window.dispatchEvent(new Event("multichef-dropbox-authorized"));
}
export async function hasSavedDropboxAccess() {
  return !!(await savedDropboxCredential());
}
const nativeFetch: typeof fetch = (...args) => globalThis.fetch(...args);
let refreshing: Promise<boolean> | undefined;
export function prepareDropboxAccess(
  request: typeof fetch = nativeFetch,
): Promise<boolean> {
  if (hasDropboxAccess()) return Promise.resolve(true);
  if (refreshing) return refreshing;
  refreshing = refreshSaved(request).finally(() => {
    refreshing = undefined;
  });
  return refreshing;
}
async function refreshSaved(request: typeof fetch) {
  const started = generation;
  const credential = await savedDropboxCredential();
  if (!credential || !navigator.onLine) return false;
  const response = await request("https://api.dropboxapi.com/oauth2/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: credential.refreshToken,
      client_id: credential.appKey,
    }),
    signal: AbortSignal.timeout(30000),
    cache: "no-store",
  });
  if (!response.ok) {
    let error = "";
    try {
      error = (await response.json()).error;
    } catch {}
    if (response.status === 400 && error === "invalid_grant") {
      await removeDropboxCredential(credential.session);
      if (started === generation) invalidateDropboxAccess();
      window.dispatchEvent(new Event("multichef-dropbox-authorized"));
      throw new CloudError(
        401,
        "Доступ Dropbox отозван. Войдите повторно; локальные данные сохранены.",
      );
    }
    throw new CloudError(
      response.status,
      "Не удалось обновить доступ Dropbox. Повторим при наличии сети; локальная работа доступна.",
      Number(response.headers.get("Retry-After")) * 1000 || undefined,
    );
  }
  const data = await response.json();
  const access = checkedAccess(data, false);
  // A late response must not resurrect an explicitly forgotten/replaced connection.
  if (
    started !== generation ||
    (await savedDropboxCredential())?.session !== credential.session
  )
    return false;
  acceptAccess(access);
  return true;
}
export async function dropboxToken() {
  if (!(await prepareDropboxAccess()))
    throw new CloudError(
      401,
      "Подключите Dropbox для продолжения синхронизации",
    );
  return dropboxAccessToken();
}
function checkedAccess(data: Record<string, unknown>, requireScope: boolean) {
  const seconds = Number(data.expires_in);
  if (
    typeof data.access_token !== "string" ||
    !data.access_token ||
    !Number.isFinite(seconds) ||
    seconds <= 30 ||
    seconds > 86400 ||
    ((requireScope || data.scope !== undefined) &&
      (typeof data.scope !== "string" ||
        DROPBOX_SCOPES.some(
          (scope) => !(data.scope as string).split(" ").includes(scope),
        )))
  )
    throw Error("Dropbox не предоставил необходимые разрешения");
  return {
    token: data.access_token,
    expires: Date.now() + (seconds - 30) * 1000,
  };
}
function acceptAccess(access: { token: string; expires: number }) {
  token = access.token;
  expires = access.expires;
  window.dispatchEvent(new Event("multichef-dropbox-authorized"));
}
const encode = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
export async function beginDropboxLogin(
  appKey: string,
  redirectUri = new URL(import.meta.env.BASE_URL, location.origin).href,
) {
  if (!/^[a-zA-Z0-9_-]{5,100}$/.test(appKey))
    throw Error("Укажите публичный App key Dropbox");
  const redirect = new URL(redirectUri);
  if (redirect.origin !== location.origin || redirect.search || redirect.hash)
    throw Error("Некорректный адрес возврата Dropbox");
  const verifier = encode(crypto.getRandomValues(new Uint8Array(48))),
    state = `mcdbx-${crypto.randomUUID()}`;
  const challenge = encode(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)),
    ),
  );
  sessionStorage.setItem(
    ATTEMPT,
    JSON.stringify({
      appKey,
      verifier,
      state,
      redirectUri,
      createdAt: Date.now(),
    }),
  );
  localStorage.setItem("multichef-dropbox-app-key", appKey);
  const params = new URLSearchParams({
    client_id: appKey,
    response_type: "code",
    redirect_uri: redirectUri,
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
    token_access_type: "offline",
    scope: DROPBOX_SCOPES.join(" "),
  });
  location.assign("https://www.dropbox.com/oauth2/authorize?" + params);
}
let completion: Promise<boolean> | undefined;
export function completeDropboxLogin(
  request: typeof fetch = (...args) => globalThis.fetch(...args),
): Promise<boolean> {
  if (completion) return completion;
  const params = new URLSearchParams(location.search);
  if (!params.get("state")?.startsWith("mcdbx-")) return Promise.resolve(false);
  completion = finish(params, request).finally(() => {
    completion = undefined;
  });
  return completion;
}
async function finish(params: URLSearchParams, request: typeof fetch) {
  const started = generation;
  const raw = sessionStorage.getItem(ATTEMPT);
  // Remove the single-use authorization code from the visible URL immediately.
  const clean = new URL(location.href);
  for (const key of ["code", "state", "error", "error_description"])
    clean.searchParams.delete(key);
  history.replaceState(null, "", clean.href);
  sessionStorage.removeItem(ATTEMPT);
  if (!raw)
    throw Error(
      "Не найдено начало входа Dropbox. Откройте приложение в том же браузере и повторите подключение.",
    );
  const saved = JSON.parse(raw);
  if (
    saved.state !== params.get("state") ||
    typeof saved.verifier !== "string" ||
    Date.now() - saved.createdAt > 15 * 60000 ||
    saved.createdAt > Date.now() ||
    new URL(saved.redirectUri).origin !== location.origin
  )
    throw Error("Проверка возврата Dropbox не пройдена. Повторите вход.");
  if (params.get("error"))
    throw Error(
      "Вход Dropbox отменён или не разрешён. Локальные данные сохранены.",
    );
  const code = params.get("code");
  if (!code) throw Error("Dropbox не вернул код авторизации");
  const response = await request("https://api.dropboxapi.com/oauth2/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      client_id: saved.appKey,
      redirect_uri: saved.redirectUri,
      code_verifier: saved.verifier,
    }),
    signal: AbortSignal.timeout(30000),
    cache: "no-store",
  });
  if (!response.ok)
    throw Error(
      "Dropbox не завершил вход. Повторите подключение; локальная библиотека сохранена.",
    );
  const data = await response.json();
  const access = checkedAccess(data, true);
  if (typeof data.refresh_token !== "string" || !data.refresh_token)
    throw Error(
      "Dropbox не предоставил постоянное подключение. Повторите вход.",
    );
  if (started !== generation) return false;
  const credential = {
    id: "dropbox" as const,
    session: crypto.randomUUID(),
    appKey: saved.appKey,
    refreshToken: data.refresh_token,
  };
  await saveDropboxCredential(credential);
  if (started !== generation) {
    await removeDropboxCredential(credential.session);
    return false;
  }
  acceptAccess(access);
  return true;
}
