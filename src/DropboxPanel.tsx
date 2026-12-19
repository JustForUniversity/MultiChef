import { useEffect, useState } from "react";
import {
  beginDropboxLogin,
  hasDropboxAccess,
  forgetDropboxAccess,
  dropboxToken,
  prepareDropboxAccess,
  hasSavedDropboxAccess,
} from "./dropbox-auth";
import { DropboxTransport } from "./dropbox";
import type { CloudFolder } from "./cloud-transport";
import { attachCloud, detachCloud, syncCloud } from "./cloud-sync";
import type { Root } from "./store";
import { Field } from "./ui";
type Props = {
  root: Root;
  busy: boolean;
  run: (fn: () => Promise<void>) => Promise<void>;
};
const configuredKey = () => {
  // A published app change takes precedence over a key saved by an older release.
  // Existing refresh credentials retain their own appKey until explicit disconnect.
  const bundled = import.meta.env.VITE_DROPBOX_APP_KEY;
  if (bundled) return bundled;
  try {
    return localStorage.getItem("multichef-dropbox-app-key") || "";
  } catch {
    return "";
  }
};

export function DropboxPanel({ root, busy, run }: Props) {
  const [appKey, setAppKey] = useState(configuredKey),
    [authorized, setAuthorized] = useState(hasDropboxAccess),
    [remembered, setRemembered] = useState(false),
    [folders, setFolders] = useState<CloudFolder[]>(),
    [folder, setFolder] = useState(""),
    [email, setEmail] = useState("");
  useEffect(() => {
    let stopped = false;
    const update = async () => {
      const saved = await hasSavedDropboxAccess().catch(() => false);
      if (!stopped) {
        setAuthorized(hasDropboxAccess());
        setRemembered(saved);
      }
    };
    const restore = () => {
      void prepareDropboxAccess()
        .catch(() => {})
        .finally(() => {
          void update();
        });
    };
    restore();
    window.addEventListener("multichef-dropbox-authorized", update);
    window.addEventListener("online", restore);
    const timer = setInterval(() => {
      void update();
    }, 10000);
    return () => {
      stopped = true;
      clearInterval(timer);
      window.removeEventListener("multichef-dropbox-authorized", update);
      window.removeEventListener("online", restore);
    };
  }, []);
  const discover = async () => {
    const t = new DropboxTransport(dropboxToken),
      account = await t.account();
    if (root.cloud && root.cloud.accountId !== account.id) {
      await forgetDropboxAccess();
      setAuthorized(false);
      throw Error(
        "Выбран другой аккаунт Dropbox. Подключите аккаунт этой библиотеки.",
      );
    }
    setEmail(account.email);
    if (root.cloud) await syncCloud(t);
    else {
      const list = await t.folders();
      setFolders(list);
      setFolder(list[0]?.id || "");
    }
  };
  const pending = root.replica
    ? Object.keys(root.replica.revisions).filter(
        (id) => !root.replica!.published.includes(id),
      ).length
    : 0;
  return (
    <section className="panel" data-testid="dropbox-panel">
      <div className="section-heading">
        <h2>Dropbox</h2>
        <span className="pill">
          {root.cloud ? "Подключена библиотека" : "Общая библиотека"}
        </span>
      </div>
      <p>
        На обоих телефонах войдите в один выделенный аккаунт Dropbox. Каждый
        телефон хранит полную локальную библиотеку и работает офлайн независимо.
      </p>
      {root.cloud && (
        <>
          <p role="status">{root.cloud.status}</p>
          <p className="caption">
            Локально сохранено, ожидает публикации: {pending} ревизий.
            {root.cloud.pending
              ? " Подготовленный пакет сохранён для повтора."
              : ""}
          </p>
          {root.cloud.lastSuccess && (
            <p className="caption">
              Последняя сверка:{" "}
              {new Date(root.cloud.lastSuccess).toLocaleString("ru")}. Другой
              телефон получит изменения при своём обмене.
            </p>
          )}
        </>
      )}
      <p className="caption">
        Подключение запоминается на этом устройстве. Доступ и синхронизация
        возобновляются автоматически при наличии сети. После отзыва доступа
        потребуется повторный вход.
      </p>
      {remembered && !authorized && (
        <p role="status">
          Подключение сохранено; доступ обновится при наличии сети.
        </p>
      )}
      {!authorized && (
        <>
          <Field label="App key Dropbox">
            <input
              value={appKey}
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              onChange={(e) => setAppKey(e.target.value.trim())}
              placeholder="Публичный ключ приложения"
            />
          </Field>
          <p className="caption">
            Нужен App key из настроек приложения Dropbox. Пароль, App secret и
            access token здесь не вводятся. Вход откроется на сайте Dropbox и
            вернёт вас в приложение.
          </p>
          <button
            className="primary"
            disabled={busy || !appKey}
            onClick={() =>
              void run(async () => {
                await beginDropboxLogin(appKey);
              })
            }
          >
            Войти в Dropbox
          </button>
        </>
      )}
      {authorized && (
        <>
          {email && <p className="caption">{email}</p>}
          {!root.cloud && (
            <>
              <button
                className="secondary"
                disabled={busy}
                onClick={() => void run(discover)}
              >
                Найти библиотеки Dropbox
              </button>
              {folders && (
                <>
                  {folders.length > 0 && (
                    <Field label="Библиотека в Dropbox">
                      <select
                        value={folder}
                        onChange={(e) => setFolder(e.target.value)}
                      >
                        {folders.map((f) => (
                          <option key={f.id} value={f.id}>
                            {f.name}
                          </option>
                        ))}
                      </select>
                    </Field>
                  )}
                  <p className="caption">
                    На втором телефоне подключите существующую библиотеку. Новая
                    библиотека создаёт отдельный набор данных.
                  </p>
                  <div className="row">
                    <button
                      className="primary"
                      disabled={busy || !folder}
                      onClick={() =>
                        void run(async () => {
                          await attachCloud(
                            new DropboxTransport(dropboxToken),
                            folders.find((f) => f.id === folder),
                          );
                          await syncCloud();
                        })
                      }
                    >
                      Подключить выбранную библиотеку Dropbox
                    </button>
                    <button
                      className="secondary"
                      disabled={busy}
                      onClick={() => {
                        if (
                          confirm(
                            "Создать новую библиотеку Dropbox? На втором телефоне выберите эту же библиотеку.",
                          )
                        )
                          void run(async () => {
                            await attachCloud(
                              new DropboxTransport(dropboxToken),
                            );
                            await syncCloud();
                          });
                      }}
                    >
                      Создать библиотеку Dropbox
                    </button>
                  </div>
                </>
              )}
            </>
          )}
          {root.cloud && (
            <button
              className="primary"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  await syncCloud();
                })
              }
            >
              Синхронизировать Dropbox сейчас
            </button>
          )}
        </>
      )}
      {root.cloud && (
        <button
          className="text-button"
          disabled={busy}
          onClick={() => {
            if (
              confirm(
                "Отключить Dropbox? Локальные данные сохранятся. Перед сменой облака скачайте ZIP.",
              )
            )
              void run(async () => {
                await detachCloud();
                await forgetDropboxAccess();
                setAuthorized(false);
                setFolders(undefined);
              });
          }}
        >
          Отключить Dropbox
        </button>
      )}
      <p className="caption">
        Доступ ограничен папкой приложения Dropbox. Обычные личные файлы
        аккаунта не запрашиваются. Независимый ZIP нужен и при работающей
        синхронизации. Сохранённое разрешение доступа остаётся на устройстве и
        не входит в ZIP. При отключении Dropbox оно удаляется.
      </p>
    </section>
  );
}
