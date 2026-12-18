import { useEffect, useState } from "react";
import {
  beginDropboxLogin,
  hasDropboxAccess,
  forgetDropboxAccess,
  dropboxAccessToken,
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
  try {
    return (
      localStorage.getItem("multichef-dropbox-app-key") ||
      import.meta.env.VITE_DROPBOX_APP_KEY ||
      ""
    );
  } catch {
    return "";
  }
};
export function DropboxPanel({ root, busy, run }: Props) {
  const [appKey, setAppKey] = useState(configuredKey),
    [authorized, setAuthorized] = useState(hasDropboxAccess),
    [folders, setFolders] = useState<CloudFolder[]>(),
    [folder, setFolder] = useState(""),
    [email, setEmail] = useState("");
  useEffect(() => {
    const timer = setInterval(() => setAuthorized(hasDropboxAccess()), 10000);
    return () => clearInterval(timer);
  }, []);
  const discover = async () => {
    const t = new DropboxTransport(dropboxAccessToken),
      account = await t.account();
    if (root.cloud && root.cloud.accountId !== account.id) {
      forgetDropboxAccess();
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
                            new DropboxTransport(dropboxAccessToken),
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
                              new DropboxTransport(dropboxAccessToken),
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
                forgetDropboxAccess();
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
        синхронизации.
      </p>
    </section>
  );
}
