import { useEffect, useState } from "react";
import {
  connectGoogle,
  prepareGoogle,
  hasGoogleAccess,
  forgetGoogleAccess,
  accessToken,
} from "./google-auth";
import { DriveTransport } from "./drive";
import type { CloudFolder } from "./drive";
import { attachCloud, detachCloud, syncCloud } from "./cloud-sync";
import { commit, db, load } from "./store";
import type { Root } from "./store";
import {
  objectConflicts,
  heads,
  project,
  resolveObject,
  restoreObject,
  clearTrash,
  trash,
} from "./replica";
import type { ObjectKey, Revision } from "./replica";
import { canonical, quantityText } from "./domain";
import type { Recipe, Entry, PoolProduct } from "./domain";
import { Field, Modal, duration } from "./ui";
import { Photo } from "./Editor";
import { DropboxPanel } from "./DropboxPanel";
import type { CloudProvider } from "./cloud-transport";
type Props = {
  root: Root;
  busy: boolean;
  run: (fn: () => Promise<void>) => Promise<void>;
};
const configuredClient = () => {
  try {
    return (
      localStorage.getItem("multichef-oauth-client") ||
      import.meta.env.VITE_GOOGLE_CLIENT_ID ||
      ""
    );
  } catch {
    return "";
  }
};
export function CloudPanel(props: Props) {
  const [provider, setProvider] = useState<CloudProvider>(
    props.root.cloud?.provider || (props.root.cloud ? "drive" : "dropbox"),
  );
  const active =
    props.root.cloud?.provider || (props.root.cloud ? "drive" : provider);
  return (
    <>
      <section className="panel">
        <Field label="Облачное хранилище">
          <select
            value={active}
            disabled={!!props.root.cloud}
            onChange={(e) => setProvider(e.target.value as CloudProvider)}
          >
            <option value="dropbox">Dropbox</option>
            <option value="drive">Google Drive</option>
          </select>
        </Field>
      </section>
      {active === "dropbox" ? (
        <DropboxPanel {...props} />
      ) : (
        <DrivePanel {...props} />
      )}
    </>
  );
}
function DrivePanel({ root, busy, run }: Props) {
  const [clientId, setClientId] = useState(configuredClient);
  const [prepared, setPrepared] = useState(false);
  const [authorized, setAuthorized] = useState(hasGoogleAccess);
  const [account, setAccount] = useState("");
  const [folders, setFolders] = useState<CloudFolder[]>();
  const [folder, setFolder] = useState("");
  useEffect(() => {
    const id = setInterval(() => setAuthorized(hasGoogleAccess()), 10000);
    return () => clearInterval(id);
  }, []);
  const discover = async () => {
    const transport = new DriveTransport(accessToken);
    const account = await transport.account();
    if (root.cloud && root.cloud.accountId !== account.id) {
      forgetGoogleAccess();
      setAuthorized(false);
      throw Error(
        "Выбран другой аккаунт Google. Подключите аккаунт этой библиотеки.",
      );
    }
    setAuthorized(true);
    setAccount(account.email);
    if (!root.cloud) {
      const found = await transport.folders();
      setFolders(found);
      setFolder(found[0]?.id || "");
    } else await syncCloud(transport);
  };
  const unpublished = root.replica
    ? Object.keys(root.replica.revisions).filter(
        (id) => !root.replica!.published.includes(id),
      ).length
    : 0;
  return (
    <section className="panel" data-testid="google-drive-panel">
      <div className="section-heading">
        <h2>Google Drive</h2>
        <span className="pill">
          {root.cloud ? "Подключена библиотека" : "Общая библиотека"}
        </span>
      </div>
      <p>
        Полная копия хранится на телефоне. Сеть нужна для обмена изменениями.
        Готовка и таймеры остаются на этом устройстве.
      </p>
      {root.cloud && (
        <>
          <p role="status">{root.cloud.status}</p>
          <p className="caption">
            Локально сохранено, ожидает публикации: {unpublished} ревизий.
            {root.cloud.pending
              ? " Подготовленный пакет сохранён для повтора."
              : ""}
          </p>
          {root.cloud.lastSuccess && (
            <p className="caption">
              Последняя сверка:{" "}
              {new Date(root.cloud.lastSuccess).toLocaleString("ru")}. Новые
              изменения другого телефона появятся при следующем обмене.
            </p>
          )}
          {!authorized && (
            <p className="caption">
              Для продолжения обмена подключите Google. Локальная работа
              доступна.
            </p>
          )}
        </>
      )}
      {!authorized && (
        <>
          <Field label="OAuth Client ID Google">
            <input
              value={clientId}
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              onChange={(e) => {
                setClientId(e.target.value.trim());
                setPrepared(false);
              }}
              placeholder="…apps.googleusercontent.com"
            />
          </Field>
          <p className="caption">
            Это публичный идентификатор приложения. Пароль аккаунта и client
            secret здесь не нужны.
          </p>
          <div className="row">
            <button
              className="secondary"
              disabled={busy || prepared}
              onClick={() =>
                void run(async () => {
                  await prepareGoogle(clientId);
                  localStorage.setItem("multichef-oauth-client", clientId);
                  setPrepared(true);
                })
              }
            >
              Подготовить подключение
            </button>
            <button
              className="primary"
              disabled={busy || !prepared}
              onClick={() => {
                // Call before the async UI queue to preserve the popup's user activation on iOS.
                const connection = connectGoogle();
                void run(async () => {
                  await connection;
                  await discover();
                });
              }}
            >
              Войти в Google
            </button>
          </div>
        </>
      )}
      {authorized && (
        <>
          {account && <p className="caption">{account}</p>}
          {!root.cloud && (
            <>
              <button
                className="secondary"
                disabled={busy}
                onClick={() => void run(discover)}
              >
                Найти библиотеки
              </button>
              {folders && (
                <>
                  {folders.length > 0 && (
                    <Field label="Библиотека в Google Drive">
                      <select
                        value={folder}
                        onChange={(e) => setFolder(e.target.value)}
                      >
                        {folders.map((f) => (
                          <option key={f.id} value={f.id}>
                            {f.name} · {f.libraryId.slice(0, 8)}
                          </option>
                        ))}
                      </select>
                    </Field>
                  )}
                  <p className="caption">
                    На втором телефоне выберите существующую библиотеку.
                    Локальные рецепты будут добавлены; несовместимые версии
                    останутся для выбора.
                  </p>
                  <div className="row">
                    <button
                      className="primary"
                      disabled={busy || !folder}
                      onClick={() =>
                        void run(async () => {
                          await attachCloud(
                            new DriveTransport(accessToken),
                            folders.find((f) => f.id === folder),
                          );
                          await syncCloud();
                        })
                      }
                    >
                      Подключить выбранную библиотеку
                    </button>
                    <button
                      className="secondary"
                      disabled={busy}
                      onClick={() => {
                        if (
                          confirm(
                            "Создать отдельную библиотеку в новой папке MultiChef? На другом телефоне затем выберите эту папку.",
                          )
                        )
                          void run(async () => {
                            await attachCloud(new DriveTransport(accessToken));
                            await syncCloud();
                          });
                      }}
                    >
                      Создать новую библиотеку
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
              Синхронизировать сейчас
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
                "Отключить синхронизацию? Локальная библиотека сохранится. Несинхронизированные изменения следует сохранить в ZIP.",
              )
            )
              void run(async () => {
                await detachCloud();
                forgetGoogleAccess();
                setAuthorized(false);
                setFolders(undefined);
              });
          }}
        >
          Отключить Google Drive
        </button>
      )}
      <p className="caption">
        Используется только доступ к файлам приложения (drive.file). Обычная
        папка MultiChef доступна через Google Drive. Независимая ZIP-копия нужна
        и при работающей синхронизации.
      </p>
    </section>
  );
}
function VersionView({
  revision,
  versions,
}: {
  revision: Revision;
  versions: Revision[];
}) {
  if (revision.value === null) return <p>Объект удалён</p>;
  if (revision.object.startsWith("recipe:")) {
    const r = revision.value as Recipe;
    const changed = (key: keyof Recipe) =>
      new Set(
        versions.map((v) =>
          canonical((v.value as Recipe | null)?.[key] ?? null),
        ),
      ).size > 1;
    const fields: [keyof Recipe, string, string][] = [
      ["title", "Название", r.title],
      ["description", "Описание", r.description || "Не задано"],
      [
        "ingredients",
        "Ингредиенты",
        r.ingredients
          .map(
            (i) =>
              `${i.name} · ${quantityText(i.quantity)}${i.detail ? ` · ${i.detail}` : ""}${i.groupId ? ` · ${r.ingredientGroups.find((g) => g.id === i.groupId)?.title || ""}` : ""}`,
          )
          .join("\n"),
      ],
      [
        "actions",
        "Шаги",
        r.actions
          .map(
            (a, i) =>
              `${i + 1}. ${a.text}${a.timerSeconds ? ` · таймер ${duration(a.timerSeconds)}` : ""}${a.dependencies?.length ? ` · после ${a.dependencies.map((d) => `${d.event === "start" ? "начала" : "завершения"} шага ${r.actions.findIndex((a) => a.id === d.actionId) + 1}`).join(", ")}` : ""}`,
          )
          .join("\n"),
      ],
      [
        "ingredientGroups",
        "Группы ингредиентов",
        r.ingredientGroups.map((g) => g.title).join(", "),
      ],
      [
        "actionGroups",
        "Группы шагов",
        r.actionGroups.map((g) => g.title).join(", "),
      ],
      ["tags", "Теги", r.tags.join(", ")],
      ["notes", "Заметки", r.notes.map((n) => n.text).join("\n\n")],
      ["sources", "Источники", r.sources.join("\n")],
    ];
    const renderField = ([key, title, text]: (typeof fields)[number]) => (
      <div key={key} className={changed(key) ? "revision-changed" : ""}>
        <dt>
          {title}
          {changed(key) ? " · отличается" : ""}
        </dt>
        <dd className="preserve">{text || "Пусто"}</dd>
      </div>
    );
    const photos = (
      <>
        <p>
          {changed("photos") ? "Фотографии отличаются" : "Фотографии"} ·{" "}
          {r.photos.length}
        </p>
        <div className="photo-strip">
          {r.photos.map((p) => (
            <Photo key={p.id} hash={p.hash} mime={p.mime} />
          ))}
        </div>
      </>
    );
    return (
      <div>
        <dl className="revision-fields">
          {fields.filter(([key]) => changed(key)).map(renderField)}
        </dl>
        {changed("photos") && photos}
        <details>
          <summary>Остальное содержимое версии</summary>
          <dl className="revision-fields">
            {fields.filter(([key]) => !changed(key)).map(renderField)}
          </dl>
          {!changed("photos") && photos}
        </details>
      </div>
    );
  }
  if (revision.object.startsWith("shopping:")) {
    const entry = revision.value as Entry;
    return (
      <div>
        <h3>{entry.name}</h3>
        <p>
          {quantityText(entry.quantity)} · {entry.detail}
        </p>
        <p>{entry.done ? "Куплено" : "Нужно купить"}</p>
        {entry.source && <p>Из рецепта: {entry.source.title}</p>}
      </div>
    );
  }
  if (/^(tag|product):/.test(revision.object)) {
    const item = revision.value as PoolProduct;
    return (
      <div>
        <h3>{item.name}</h3>
        <p>
          {revision.object.startsWith("tag:")
            ? "Тег из пула"
            : `Продукт из пула · единица по умолчанию: ${item.defaultUnit || "не задана"}`}
        </p>
        <p className="caption">
          Сохранённые рецепты и покупки останутся без изменений.
        </p>
      </div>
    );
  }
  return (
    <p>
      Служебные сведения о ранее обработанном пакете:{" "}
      {Array.isArray(revision.value)
        ? `отклонённых вариантов — ${revision.value.length}`
        : "пакет применён"}
      .
    </p>
  );
}
export function ReplicaPanel({ root, busy, run }: Props) {
  const [selected, setSelected] = useState<ObjectKey>();
  if (!root.replica) return null;
  const replica = root.replica,
    conflicts = objectConflicts(replica),
    deleted = trash(replica);
  const versions = selected ? heads(replica).get(selected) : undefined;
  const label = (rows: Revision[]) => {
    const value = rows.find((r) => r.value !== null)?.value;
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Recipe).title || (value as Entry).name
      : "Метаданные обмена";
  };
  return (
    <>
      {conflicts.length > 0 && (
        <section className="panel" data-testid="object-conflicts">
          <h2>Конфликты объектов · {conflicts.length}</h2>
          <p>
            Остальная библиотека доступна. Этот объект можно просматривать и
            использовать для готовки; редактирование доступно после выбора
            версии.
          </p>
          {conflicts.map(([key, rows]) => (
            <div className="copy-row" key={key}>
              <strong>{label(rows)}</strong>
              <span>Версий: {rows.length}</span>
              <button className="secondary" onClick={() => setSelected(key)}>
                Сравнить версии
              </button>
            </div>
          ))}
        </section>
      )}
      <section className="panel" data-testid="trash">
        <div className="section-heading">
          <h2>Корзина · {deleted.length}</h2>
          <button
            className="secondary danger"
            disabled={busy || !deleted.length}
            onClick={() => {
              if (
                confirm(
                  `Очистить корзину (${deleted.length})? Восстановление этих объектов из корзины станет недоступно. История обмена сохраняется.`,
                )
              )
                void run(async () => {
                  const state = await load();
                  if (state.library.id !== replica.libraryId)
                    throw Error(
                      "Библиотека изменилась. Проверьте корзину и повторите очистку.",
                    );
                  state.replica = await clearTrash(state.replica!, deleted);
                  state.library = project(state.replica);
                  await commit(state, state.version, [], db, {
                    replicaOnly: true,
                  });
                  window.dispatchEvent(
                    new CustomEvent("multichef-saved", {
                      detail: { syncNeeded: true },
                    }),
                  );
                });
            }}
          >
            Очистить корзину
          </button>
        </div>
        <p className="caption">
          Очистка передаётся другим устройствам и убирает возможность
          восстановления из корзины. Сохранённые резервные копии и история
          обмена остаются.
        </p>
        {!deleted.length && <p>Корзина пуста.</p>}
        {deleted.map((item) => (
          <div className="copy-row" key={item.key}>
            <strong>{label([item.previous])}</strong>
            <button
              className="secondary"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  const s = await load();
                  s.replica = await restoreObject(s.replica!, item.key);
                  s.library = project(s.replica);
                  await commit(s, s.version, [], db, { replicaOnly: true });
                  window.dispatchEvent(
                    new CustomEvent("multichef-saved", {
                      detail: { syncNeeded: true },
                    }),
                  );
                })
              }
            >
              Восстановить объект
            </button>
          </div>
        ))}
      </section>
      {versions && selected && (
        <Modal
          title="Выбор версии объекта"
          onClose={() => setSelected(undefined)}
        >
          <p>
            Выберите версию целиком. Отличающиеся поля выделены. Решение
            учитывает все показанные варианты; другая поздняя версия снова
            появится как конфликт.
          </p>
          <div className="revision-versions">
            {versions.map((r, i) => (
              <section className="panel" key={r.id}>
                <h3>Вариант {i + 1}</h3>
                <VersionView revision={r} versions={versions} />
                <button
                  className="primary"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      const s = await load();
                      s.replica = await resolveObject(
                        s.replica!,
                        selected,
                        r.id,
                        versions.map((r) => r.id),
                      );
                      s.library = project(s.replica);
                      await commit(s, s.version, [], db, { replicaOnly: true });
                      setSelected(undefined);
                      window.dispatchEvent(
                        new CustomEvent("multichef-saved", {
                          detail: { syncNeeded: true },
                        }),
                      );
                    })
                  }
                >
                  Выбрать вариант {i + 1}
                </button>
              </section>
            ))}
          </div>
        </Modal>
      )}
    </>
  );
}
