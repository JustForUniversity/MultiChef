import { DRIVE_SCOPE, DriveError } from "./drive";
type TokenResponse = {
  access_token?: string;
  expires_in?: number;
  scope?: string;
  error?: string;
};
type TokenClient = { requestAccessToken(options: { prompt: string }): void };
type GoogleAPI = {
  accounts: {
    oauth2: {
      initTokenClient(options: {
        client_id: string;
        scope: string;
        include_granted_scopes: boolean;
        callback: (response: TokenResponse) => void;
        error_callback: (error: { type: string }) => void;
      }): TokenClient;
    };
  };
};
let token = "",
  expiresAt = 0;
let client: TokenClient | undefined,
  clientId = "",
  loading: Promise<void> | undefined;
let resolveToken: (() => void) | undefined,
  rejectToken: ((e: Error) => void) | undefined;
let tokenTimer: ReturnType<typeof setTimeout> | undefined;
function finishToken() {
  clearTimeout(tokenTimer);
  resolveToken = undefined;
  rejectToken = undefined;
}
const googleAPI = () => (window as unknown as { google?: GoogleAPI }).google;
export function accessToken(): string {
  if (!token || Date.now() >= expiresAt) {
    token = "";
    throw new DriveError(
      401,
      "Подключите Google для продолжения синхронизации",
    );
  }
  return token;
}
export const hasGoogleAccess = () => !!token && Date.now() < expiresAt;
export function forgetGoogleAccess() {
  token = "";
  expiresAt = 0;
}
// Loaded only on the settings screen. Never required to start or use the app offline.
export async function prepareGoogle(id: string): Promise<void> {
  if (!/^[a-zA-Z0-9_-]+\.apps\.googleusercontent\.com$/.test(id))
    throw Error("Укажите браузерный OAuth Client ID Google");
  if (client && clientId === id) return;
  if (!googleAPI()) {
    loading ||= new Promise<void>((resolve, reject) => {
      const script = document.createElement("script");
      script.src = "https://accounts.google.com/gsi/client";
      script.async = true;
      const timeout = setTimeout(() => {
        script.remove();
        loading = undefined;
        reject(Error("Google недоступен. Локальная работа доступна."));
      }, 20000);
      script.onload = () => {
        clearTimeout(timeout);
        resolve();
      };
      script.onerror = () => {
        clearTimeout(timeout);
        script.remove();
        loading = undefined;
        reject(Error("Не удалось загрузить подключение Google"));
      };
      document.head.append(script);
    });
    await loading;
  }
  clientId = id;
  client = googleAPI()!.accounts.oauth2.initTokenClient({
    client_id: id,
    scope: DRIVE_SCOPE,
    include_granted_scopes: false,
    callback: (response) => {
      if (
        !response.access_token ||
        !response.scope?.split(" ").includes(DRIVE_SCOPE) ||
        !response.expires_in
      ) {
        forgetGoogleAccess();
        rejectToken?.(
          Error("Google не предоставил доступ к файлам приложения"),
        );
      } else {
        token = response.access_token;
        expiresAt = Date.now() + Math.max(0, response.expires_in - 30) * 1000;
        resolveToken?.();
      }
      finishToken();
    },
    error_callback: () => {
      rejectToken?.(
        Error("Окно Google закрыто или заблокировано. Повторите подключение."),
      );
      finishToken();
    },
  });
}
// Must be invoked synchronously by a click after prepareGoogle; no popup during auto-sync.
export function connectGoogle(): Promise<void> {
  if (!client)
    return Promise.reject(Error("Сначала подготовьте подключение Google"));
  if (resolveToken)
    return Promise.reject(Error("Подключение Google уже выполняется"));
  return new Promise<void>((resolve, reject) => {
    resolveToken = resolve;
    rejectToken = reject;
    tokenTimer = setTimeout(() => {
      rejectToken?.(
        Error(
          "Google не завершил подключение. Повторите вход; локальные данные сохранены.",
        ),
      );
      finishToken();
    }, 120000);
    try {
      client!.requestAccessToken({ prompt: "" });
    } catch {
      finishToken();
      reject(Error("Не удалось открыть подключение Google. Повторите вход."));
    }
  });
}
