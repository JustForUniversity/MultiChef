import { useCallback, useEffect, useRef, useState } from "react";
import { liveQuery } from "dexie";
import {
  ArrowLeft,
  BookOpen,
  Check,
  ChefHat,
  Circle,
  Clock,
  Download,
  Flame,
  Leaf,
  LayoutGrid,
  List,
  Plus,
  Search,
  Settings,
  ShoppingBasket,
  Timer,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import {
  aggregate,
  canonical,
  emptyLibrary,
  expire,
  mergeProtection,
  normalize,
  parseQuantity,
  quantityText,
  ready,
  startCooking,
  toggleStep,
  uid,
} from "./domain";
import type { Entry, Ingredient, Recipe, Variant } from "./domain";
import {
  applyLibrary,
  db,
  getBlob,
  load,
  mutate,
  switchLibrary,
  variant,
  deleteArchive,
  Changed,
} from "./store";
import type { Draft, Root } from "./store";
import {
  exportRecipes,
  previewImport,
  ImportConflict,
  decodeUTF8,
} from "./exchange";
import type { Preview } from "./exchange";
import { createBackup, readBackup } from "./backup";
import { restoreBackup } from "./backup-service";
import type { Restored } from "./backup";
import { Editor, openDraft, Photo } from "./Editor";
import { resolveRemote, syncNow } from "./sync-service";
import { initializeReplica } from "./cloud-sync";
import { startCloudScheduler } from "./sync-scheduler";
import { completeDropboxLogin } from "./dropbox-auth";
import { cloudName } from "./cloud-provider";
import { objectConflicts, heads, isConflict } from "./replica";
import { CloudPanel, ReplicaPanel } from "./CloudPanel";
import { download, duration, Field, Modal } from "./ui";
import { useLocalPreference } from "./preferences";
import { bulkShopping } from "./shopping";
import { RecipeSection, RecipeGroups, RecipeDetails } from "./RecipeSection";
import { CatalogPanel, ProductField, blockedPoolIds } from "./Pools";
import { defaultUnitText, unitFor, withDefaultUnit } from "./catalog";
type View =
  "library" | "shopping" | "cooking" | "settings" | "recipe" | "editor";
function fieldSummary(value: unknown): string {
  if (value === undefined || value === null || value === "") return "Не задано";
  if (Array.isArray(value)) {
    if (!value.length) return "Пустой список";
    return value
      .map((v: any, i) => {
        if (typeof v === "string") return v;
        if (v.mime) return `Фотография ${i + 1}`;
        return (
          (v.text || v.name || v.title || "Элемент") +
          (v.quantity ? ` · ${quantityText(v.quantity)}` : "") +
          (v.detail ? ` · ${v.detail}` : "") +
          (v.timerSeconds ? ` · таймер ${duration(v.timerSeconds)}` : "") +
          (v.dependencies?.length
            ? ` · зависимостей: ${v.dependencies.length}`
            : "")
        );
      })
      .join("\n");
  }
  return String(value);
}
export default function App() {
  const [root, setRoot] = useState<Root>();
  const [fatal, setFatal] = useState("");
  const [error, setError] = useState("");
  const [toast, setToast] = useState("");
  const [busy, setBusy] = useState(false);
  const [view, setView] = useState<View>("library");
  const [recipeId, setRecipeId] = useState("");
  const [draft, setDraft] = useState<Draft>();
  const [dirty, setDirty] = useState(false);
  const [preview, setPreview] = useState<{ data: Preview; version: number }>();
  const [importConflict, setImportConflict] = useState<ImportConflict>();
  const [restore, setRestore] = useState<{ data: Restored; version: number }>();
  const [exportIds, setExportIds] = useState<string[]>();
  const [photos, setPhotos] = useState(false);
  const [notes, setNotes] = useState(true);
  const [archive, setArchive] = useState<Variant>();
  const [update, setUpdate] = useState<ServiceWorker>();
  const [undo, setUndo] = useState<{ ids: string[] }>();
  const input = useRef<HTMLInputElement>(null);
  const restoreInput = useRef<HTMLInputElement>(null);
  const queueRef = useRef<Promise<void>>(Promise.resolve());
  const queuedJobs = useRef(0);
  useEffect(() => {
    let subscription: { unsubscribe: () => void } | undefined;
    let stopped = false;
    initializeReplica()
      .then(async (s) => {
        if (s.cooking) {
          const c = expire(structuredClone(s.cooking), Date.now());
          if (canonical(c) !== canonical(s.cooking))
            await mutate((x) => {
              if (x.cooking) expire(x.cooking, Date.now());
            }).catch((e) => {
              if (!(e instanceof Changed)) throw e;
            });
        }
        if (!stopped)
          subscription = liveQuery(() => db.state.get("root")).subscribe({
            next: (s) => setRoot(s),
            error: () =>
              setFatal(
                "Не удалось прочитать локальные данные. Повторите запуск; очистка хранилища не требуется.",
              ),
          });
      })
      .catch(() =>
        setFatal(
          "Не удалось открыть локальное хранилище. Проверьте разрешения браузера и свободное место.",
        ),
      );
    const change = () =>
      setFatal(
        "Приложение обновилось в другой вкладке. Закройте старые вкладки и откройте его заново.",
      );
    window.addEventListener("db-versionchange", change);
    return () => {
      stopped = true;
      subscription?.unsubscribe();
      window.removeEventListener("db-versionchange", change);
    };
  }, []);
  useEffect(() => startCloudScheduler(), []);
  useEffect(() => {
    void completeDropboxLogin()
      .then((complete) => {
        if (complete) {
          setView("settings");
          setToast(
            "Вход Dropbox выполнен. Подключённая библиотека синхронизируется автоматически.",
          );
        }
      })
      .catch((e) => {
        setView("settings");
        setError(
          e instanceof Error ? e.message : "Не удалось подключить Dropbox",
        );
      });
  }, []);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => {
      setToast("");
      setUndo(undefined);
    }, 6000);
    return () => clearTimeout(t);
  }, [toast]);
  useEffect(() => {
    if (!import.meta.env.PROD || !("serviceWorker" in navigator)) return;
    let timer: ReturnType<typeof setInterval>;
    navigator.serviceWorker
      .register(`${import.meta.env.BASE_URL}sw.js`, {
        scope: import.meta.env.BASE_URL,
      })
      .then((reg) => {
        const watch = () => {
          if (reg.waiting && navigator.serviceWorker.controller)
            setUpdate(reg.waiting);
        };
        watch();
        reg.addEventListener("updatefound", () =>
          reg.installing?.addEventListener("statechange", watch),
        );
        timer = setInterval(() => {
          void reg.update();
        }, 60000);
      })
      .catch(() =>
        setError(
          "Офлайн-оболочка пока не установлена. Для подготовки офлайн-запуска нужна сеть.",
        ),
      );
    return () => clearInterval(timer);
  }, []);
  const run = useCallback((fn: () => Promise<void>): Promise<void> => {
    queuedJobs.current++;
    setBusy(true);
    const job = queueRef.current
      .then(async () => {
        setError("");
        try {
          await fn();
        } catch (e) {
          setError(
            e instanceof Error &&
              (e.name === "QuotaExceededError" ||
                e.message.startsWith("QuotaExceededError"))
              ? "Недостаточно места для записи. Сохранённые данные остались прежними. Освободите место или скачайте резервную копию."
              : e instanceof Error
                ? e.message
                : "Действие не выполнено. Данные сохранены в прежнем состоянии.",
          );
        }
      })
      .finally(() => {
        queuedJobs.current--;
        if (queuedJobs.current === 0) setBusy(false);
      });
    queueRef.current = job;
    return job;
  }, []);
  const navigate = (v: View) => {
    if (
      view === "editor" &&
      dirty &&
      !confirm(
        "Перейти в другой раздел? Проверьте статус сохранения черновика перед выходом.",
      )
    )
      return;
    setView(v);
    setDirty(false);
  };
  const edit = (r?: Recipe) =>
    void run(async () => {
      const s = await load();
      if (
        r &&
        s.replica &&
        isConflict(heads(s.replica).get(`recipe:${r.id}`) || [])
      )
        throw Error(
          "Сначала выберите версию рецепта в разделе «Хранение и обмен»",
        );
      setDraft(await openDraft(r));
      setView("editor");
    });
  const open = (r: Recipe) => {
    setRecipeId(r.id);
    setView("recipe");
  };
  const addIngredients = (r: Recipe, ingredients: Ingredient[]) =>
    void run(async () => {
      const entries: Entry[] = ingredients.map((i) => ({
        id: uid(),
        name: i.name,
        quantity: i.quantity,
        detail: i.detail,
        done: false,
        source: { recipeId: r.id, ingredientId: i.id, title: r.title },
      }));
      await mutate((s) => {
        s.library.shopping.push(...entries);
      });
      setUndo({ ids: entries.map((e) => e.id) });
      setToast(`В покупки добавлено: ${entries.length}`);
    });
  const exportFor = (ids: string[]) => {
    setExportIds(ids);
    setPhotos(false);
    setNotes(true);
  };
  const importFile = (file: File) =>
    run(async () => {
      if (file.size > 20 * 1024 * 1024) throw Error("Пакет превышает 20 МиБ");
      const s = await load();
      try {
        const data = await previewImport(
          decodeUTF8(new Uint8Array(await file.arrayBuffer())),
          s.library,
          getBlob,
        );
        setPreview({ data, version: s.version });
      } catch (e) {
        if (e instanceof ImportConflict) setImportConflict(e);
        else throw e;
      }
    });
  const backup = () =>
    run(async () => {
      const s = await load();
      const bytes = await createBackup(s, getBlob);
      download(
        `multichef-backup-${new Date().toISOString().slice(0, 10)}.zip`,
        bytes,
        "application/zip",
      );
      setToast(
        "Полная копия подготовлена. Сохраните файл вне этого приложения.",
      );
    });
  if (fatal)
    return (
      <main className="fatal">
        <ChefHat size={42} />
        <h1>Данные требуют внимания</h1>
        <p role="alert">{fatal}</p>
        <button className="primary" onClick={() => location.reload()}>
          Повторить
        </button>
      </main>
    );
  if (!root)
    return (
      <main className="fatal">
        <ChefHat size={42} />
        <h1>Открываем вашу книгу…</h1>
      </main>
    );
  const recipe = root.library.recipes.find((r) => r.id === recipeId);
  const nav = [
    { view: "library" as const, label: "Рецепты", icon: BookOpen },
    { view: "shopping" as const, label: "Покупки", icon: ShoppingBasket },
    { view: "cooking" as const, label: "Готовка", icon: Timer },
    { view: "settings" as const, label: "Хранение и обмен", icon: Settings },
  ];
  const active = view === "recipe" || view === "editor" ? "library" : view;
  const awaitingCloud =
    !!root.cloud &&
    !!root.replica &&
    (Object.keys(root.replica.revisions).some(
      (id) => !root.replica!.published.includes(id),
    ) ||
      !!root.cloud.pending);
  return (
    <div className="shell">
      <aside className="sidebar">
        <a
          className="brand"
          href="#"
          onClick={(e) => {
            e.preventDefault();
            navigate("library");
          }}
        >
          <span className="brand-icon">
            <ChefHat size={26} />
          </span>
          <span>
            MultiChef<small>ВАША КУЛИНАРНАЯ КНИГА</small>
          </span>
        </a>
        <nav>
          {nav.map((n) => (
            <button
              className={active === n.view ? "active" : ""}
              key={n.view}
              onClick={() => navigate(n.view)}
            >
              <n.icon size={21} />
              <span>{n.label}</span>
              {n.view === "shopping" &&
                root.library.shopping.filter((e) => !e.done).length > 0 && (
                  <small>
                    {
                      aggregate(root.library.shopping.filter((e) => !e.done))
                        .length
                    }
                  </small>
                )}
              {n.view === "cooking" && root.cooking && (
                <span className="live-dot" />
              )}
            </button>
          ))}
        </nav>
        <div className="sidebar-note">
          <Leaf size={24} />
          <p>
            Хорошие рецепты
            <br />
            становятся привычкой.
          </p>
          <span>Сохраните то, что хочется повторить.</span>
        </div>
        <div className="local-status">
          <span className="status-dot" /> На этом устройстве
          <small>Доступно без аккаунта</small>
        </div>
      </aside>
      <main className="main" aria-busy={busy}>
        <div className="topbar">
          <span>
            {active === "library"
              ? "Личная коллекция"
              : active === "shopping"
                ? "Всё для следующего блюда"
                : active === "cooking"
                  ? "Готовьте в своём ритме"
                  : "Ваши данные под контролем"}
          </span>
          <div className="topbar-actions">
            <span className="top-status">
              <span className="status-dot" />{" "}
              {busy
                ? "Выполняется действие…"
                : awaitingCloud
                  ? `Сохранено локально · ожидает ${cloudName(root.cloud?.provider)}`
                  : root.cloud
                    ? `Локальное хранение · ${cloudName(root.cloud?.provider)}`
                    : "Локальное хранение"}
            </span>
            <button
              className={`icon-button top-settings${active === "settings" ? " active" : ""}`}
              type="button"
              aria-label="Обмен"
              title="Хранение и обмен"
              aria-current={active === "settings" ? "page" : undefined}
              onClick={() => navigate("settings")}
            >
              <Settings size={21} aria-hidden="true" />
            </button>
          </div>
        </div>
        {error && (
          <div className="banner error" role="alert">
            <span>{error}</span>
            <button
              className="icon-button"
              aria-label="Скрыть сообщение"
              onClick={() => setError("")}
            >
              <X size={18} />
            </button>
          </div>
        )}
        {update && (
          <div className="banner">
            <span>
              Доступно обновление.{" "}
              {dirty || root.cooking
                ? "Примените после сохранения рецепта и завершения готовки."
                : ""}
            </span>
            <button
              disabled={dirty || !!root.cooking}
              onClick={() => {
                navigator.serviceWorker.addEventListener(
                  "controllerchange",
                  () => location.reload(),
                  { once: true },
                );
                update.postMessage({ type: "SKIP_WAITING" });
              }}
            >
              Обновить
            </button>
          </div>
        )}
        {root.cooking && view !== "cooking" && view !== "editor" && (
          <button className="resume-banner" onClick={() => navigate("cooking")}>
            <Timer size={19} />
            <span>
              Продолжить приготовление{" "}
              <strong>{root.cooking.recipe.title}</strong>
            </span>
            <span>Открыть →</span>
          </button>
        )}
        {root.conflicts.length > 0 && view !== "settings" && (
          <button
            className="conflict-banner"
            onClick={() => navigate("settings")}
          >
            Сохранены разные версии библиотеки. Просмотреть и выбрать →
          </button>
        )}
        {root.replica &&
          objectConflicts(root.replica).length > 0 &&
          view !== "settings" && (
            <button
              className="conflict-banner"
              onClick={() => navigate("settings")}
            >
              Есть конфликтующие объекты. Сравнить версии →
            </button>
          )}
        {view === "library" && (
          <LibraryView
            recipes={root.library.recipes}
            onOpen={open}
            onEdit={() => edit()}
            onExport={exportFor}
            onImport={() => input.current?.click()}
          />
        )}
        {view === "recipe" &&
          (recipe ? (
            <RecipeView
              key={recipe.id}
              recipe={recipe}
              locked={
                !!root.replica &&
                isConflict(heads(root.replica).get(`recipe:${recipe.id}`) || [])
              }
              onBack={() => navigate("library")}
              onEdit={() => edit(recipe)}
              onAdd={(items) => addIngredients(recipe, items)}
              onStart={() =>
                void run(async () => {
                  await mutate((s) => {
                    if (s.cooking)
                      throw Error(
                        "Уже есть сохранённая готовка. Завершите или отмените её в разделе «Готовка».",
                      );
                    s.cooking = startCooking(recipe, Date.now());
                  });
                  setView("cooking");
                })
              }
              onExport={() => exportFor([recipe.id])}
              onDelete={() => {
                if (
                  confirm(
                    "Удалить рецепт? Покупки и текущая готовка останутся доступны.",
                  )
                )
                  void run(async () => {
                    await mutate((s) => {
                      s.library.recipes = s.library.recipes.filter(
                        (r) => r.id !== recipe.id,
                      );
                    });
                    setView("library");
                  });
              }}
              onNote={async (text) => {
                let saved = false;
                await run(async () => {
                  await mutate((s) => {
                    const r = s.library.recipes.find((r) => r.id === recipe.id);
                    if (!r) throw Error("Рецепт удалён");
                    r.notes.push({
                      id: uid(),
                      text,
                      createdAt: new Date().toISOString(),
                    });
                  });
                  setToast("Опыт сохранён");
                  saved = true;
                });
                return saved;
              }}
            />
          ) : (
            <div className="page">
              <h1>Рецепт больше недоступен</h1>
              <button className="secondary" onClick={() => navigate("library")}>
                К библиотеке
              </button>
            </div>
          ))}
        {view === "editor" && draft && (
          <Editor
            key={draft.key}
            draft={draft}
            library={root.library}
            blocked={blockedPoolIds(root)}
            busy={busy}
            run={run}
            onDirty={setDirty}
            onClose={() => setView("library")}
            onSaved={(id) => {
              setDirty(false);
              setRecipeId(id);
              setView("recipe");
              setToast("Рецепт сохранён");
            }}
          />
        )}
        {view === "shopping" && <Shopping root={root} busy={busy} run={run} />}
        {view === "cooking" && (
          <CookingView
            root={root}
            run={run}
            onLibrary={() => navigate("library")}
            onOpen={open}
          />
        )}
        {view === "settings" && (
          <Storage
            busy={busy}
            root={root}
            run={run}
            onBackup={() => void backup()}
            onRestore={() => restoreInput.current?.click()}
            onImport={() => input.current?.click()}
            onExport={() => exportFor(root.library.recipes.map((r) => r.id))}
            onArchive={setArchive}
          />
        )}
      </main>
      <nav className="bottom-nav">
        {nav
          .filter((n) => n.view !== "settings")
          .map((n) => (
            <button
              key={n.view}
              className={active === n.view ? "active" : ""}
              onClick={() => navigate(n.view)}
            >
              <n.icon size={21} />
              <span>{n.label}</span>
            </button>
          ))}
      </nav>
      {toast && (
        <div className="toast" role="status">
          <Check size={18} />
          <span>{toast}</span>
          {undo && toast.startsWith("В покупки добавлено:") && (
            <button
              onClick={() =>
                void run(async () => {
                  await mutate((s) => {
                    s.library.shopping = s.library.shopping.filter(
                      (e) => !undo.ids.includes(e.id),
                    );
                  });
                  setUndo(undefined);
                  setToast("Добавление отменено");
                })
              }
            >
              Отменить
            </button>
          )}
          <button
            className="icon-button"
            aria-label="Закрыть уведомление"
            onClick={() => {
              setToast("");
              setUndo(undefined);
            }}
          >
            <X size={15} />
          </button>
        </div>
      )}
      <input
        ref={input}
        type="file"
        accept=".json,application/json"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void importFile(f);
          e.target.value = "";
        }}
      />
      <input
        ref={restoreInput}
        type="file"
        accept=".zip,application/zip"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f)
            void run(async () => {
              if (f.size > 220 * 1024 * 1024)
                throw Error("Архив превышает 220 МиБ");
              const s = await load();
              setRestore({
                data: await readBackup(new Uint8Array(await f.arrayBuffer())),
                version: s.version,
              });
            });
          e.target.value = "";
        }}
      />
      {importConflict && (
        <Modal
          title="Конфликт импорта"
          onClose={() => setImportConflict(undefined)}
        >
          <p>{importConflict.message} Пакет не применён.</p>
          <p className="caption">
            Ниже показаны текущие значения и входящие поля. Исходная редакция не
            восстанавливается по догадке.
          </p>
          {Object.entries(importConflict.incoming).map(([key, incoming]) => (
            <div className="preview-item" key={key}>
              <h3>
                {
                  (
                    {
                      title: "Название",
                      description: "Описание",
                      ingredients: "Ингредиенты",
                      actions: "Шаги",
                      ingredientGroups: "Группы ингредиентов",
                      actionGroups: "Группы шагов",
                      tags: "Теги",
                      notes: "Опыт",
                      photos: "Фото",
                      sources: "Источники",
                    } as Record<string, string>
                  )[key]
                }
              </h3>
              <p className="preserve">
                <strong>Сейчас:</strong>{" "}
                {fieldSummary(
                  (
                    importConflict.current as unknown as Record<string, unknown>
                  )[key],
                )}
              </p>
              <p className="preserve">
                <strong>В файле:</strong> {fieldSummary(incoming)}
              </p>
            </div>
          ))}
          <div className="modal-actions">
            <button
              className="secondary"
              onClick={() => setImportConflict(undefined)}
            >
              Закрыть
            </button>
            <button
              className="primary"
              onClick={() => {
                exportFor([importConflict.current.id]);
                setImportConflict(undefined);
              }}
            >
              Новый экспорт
            </button>
          </div>
        </Modal>
      )}
      {preview && (
        <Modal
          title="Предпросмотр импорта"
          onClose={() => setPreview(undefined)}
        >
          <p className="muted">
            Изменения применятся одним действием. До подтверждения библиотека не
            изменяется.
          </p>
          {preview.data.changes.map((c, i) => (
            <div className="preview-item" key={i}>
              <span className="pill">{c.status}</span>
              <h3>{c.title}</h3>
              {c.details.map((d, j) => (
                <p key={j}>{d}</p>
              ))}
            </div>
          ))}
          <div className="modal-actions">
            <button className="secondary" onClick={() => setPreview(undefined)}>
              Отмена
            </button>
            <button
              className="primary"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  await applyLibrary(
                    preview.data.result,
                    preview.data.libraryHash,
                    preview.version,
                    preview.data.blobs,
                  );
                  setPreview(undefined);
                  setToast(
                    preview.data.duplicate
                      ? "Пакет уже принят"
                      : "Импорт завершён",
                  );
                })
              }
            >
              Применить пакет
            </button>
          </div>
        </Modal>
      )}
      {restore && (
        <Modal
          title="Восстановление библиотеки"
          onClose={() => setRestore(undefined)}
        >
          <p>
            Проверено рецептов:{" "}
            <strong>{restore.data.active.recipes.length}</strong>; покупок:{" "}
            {restore.data.active.shopping.length}; конфликтных копий:{" "}
            {restore.data.conflicts.length}; архивов:{" "}
            {restore.data.archives.length}; тегов в пуле:{" "}
            {restore.data.active.tagPool?.length || 0}; продуктов в пуле:{" "}
            {restore.data.active.productPool?.length || 0}.
          </p>
          <p>
            Текущая библиотека останется предыдущей копией для отката. Облако
            будет отключено. Текущая готовка должна быть завершена или отменена.
          </p>
          <div className="modal-actions">
            <button className="secondary" onClick={() => setRestore(undefined)}>
              Отмена
            </button>
            <button
              className="primary"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  await restoreBackup(restore.data, restore.version);
                  setRestore(undefined);
                  setView("library");
                  setToast("Библиотека восстановлена. Облачной привязки нет.");
                })
              }
            >
              Восстановить
            </button>
          </div>
        </Modal>
      )}
      {exportIds && (
        <Modal title="Экспорт рецептов" onClose={() => setExportIds(undefined)}>
          <p>
            Выбрано рецептов: {exportIds.length}. Файл предназначен для внешнего
            инструмента или интеллектуального агента.
          </p>
          <label className="check-label">
            <input
              type="checkbox"
              checked={notes}
              onChange={(e) => setNotes(e.target.checked)}
            />{" "}
            Включить предыдущий опыт
          </label>
          <label className="check-label">
            <input
              type="checkbox"
              checked={photos}
              onChange={(e) => setPhotos(e.target.checked)}
            />{" "}
            Включить фотографии
          </label>
          <p className="caption">
            Покупки, готовка и настройки в рецептурный файл не входят.
            Исключённые поля сохранятся при обратном обновлении.
          </p>
          <div className="modal-actions">
            <button
              className="secondary"
              onClick={() => setExportIds(undefined)}
            >
              Отмена
            </button>
            <button
              className="primary"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  const s = await load();
                  const pkg = await exportRecipes(
                    s.library.recipes.filter((r) => exportIds.includes(r.id)),
                    getBlob,
                    photos,
                    notes,
                  );
                  const text = JSON.stringify(pkg, null, 2);
                  if (new TextEncoder().encode(text).length > 20 * 1024 * 1024)
                    throw Error(
                      "Экспорт больше 20 МиБ. Выберите меньше рецептов или исключите фото.",
                    );
                  download("multichef-recipes.json", text);
                  setExportIds(undefined);
                })
              }
            >
              <Download size={16} /> Скачать JSON
            </button>
          </div>
        </Modal>
      )}
      {archive && (
        <Modal title={archive.label} onClose={() => setArchive(undefined)}>
          <p className="caption">
            {new Date(archive.createdAt).toLocaleString("ru")} ·{" "}
            {archive.library.recipes.length} рецептов ·{" "}
            {archive.library.shopping.length} покупок
          </p>
          <ArchiveView library={archive.library} />
          <div className="modal-actions">
            <button
              className="secondary"
              onClick={() =>
                void run(async () => {
                  const s = await load();
                  const bytes = await createBackup(
                    {
                      ...s,
                      library: archive.library,
                      replica: undefined,
                      previousReplica: undefined,
                      archives: [],
                      conflicts: [],
                    },
                    getBlob,
                  );
                  download("multichef-copy.zip", bytes, "application/zip");
                })
              }
            >
              <Download size={16} /> Экспорт копии
            </button>
            <button
              className="primary"
              onClick={() => {
                if (
                  confirm(
                    "Сделать эту копию активной? Текущая останется для отката, обмен будет отключён.",
                  )
                )
                  void run(async () => {
                    await mutate((s) => {
                      const selected = mergeProtection(archive.library, [
                        s.library,
                        ...s.archives.map((v) => v.library),
                        ...s.conflicts.map((v) => v.library),
                      ]);
                      switchLibrary(s, selected);
                    });
                    setArchive(undefined);
                    setView("library");
                  });
              }}
            >
              Вернуть копию
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
function LibraryView({
  recipes,
  onOpen,
  onEdit,
  onExport,
  onImport,
}: {
  recipes: Recipe[];
  onOpen: (r: Recipe) => void;
  onEdit: () => void;
  onExport: (ids: string[]) => void;
  onImport: () => void;
}) {
  const [layout, setLayout] = useLocalPreference<"tiles" | "list">(
    "multichef-recipe-layout",
    "tiles",
    ["tiles", "list"],
  );
  const [search, setSearch] = useState("");
  const [tag, setTag] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const tags = [
    ...new Map(
      recipes.flatMap((r) => r.tags).map((t) => [normalize(t), t]),
    ).values(),
  ].sort();
  const found = recipes.filter(
    (r) =>
      (!tag || r.tags.some((t) => normalize(t) === normalize(tag))) &&
      normalize(r.title).includes(normalize(search)),
  );
  return (
    <div className="page library-page">
      <div className="library-heading">
        <h1>
          Мои рецепты<span className="count">{recipes.length}</span>
        </h1>
        <div
          className="library-transfer"
          role="group"
          aria-label="Импорт и экспорт"
        >
          <button
            type="button"
            className="icon-button"
            aria-label="Импорт"
            title="Импорт рецептов"
            onClick={onImport}
          >
            <Upload size={19} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="icon-button library-export"
            aria-label={
              selected.length ? `Экспорт (${selected.length})` : "Экспорт"
            }
            title={
              selected.length
                ? `Экспорт выбранных рецептов: ${selected.length}`
                : "Экспорт рецептов"
            }
            disabled={!recipes.length}
            onClick={() =>
              onExport(selected.length ? selected : recipes.map((r) => r.id))
            }
          >
            <Download size={19} aria-hidden="true" />
            {selected.length > 0 && (
              <span className="export-count" aria-hidden="true">
                {selected.length}
              </span>
            )}
          </button>
        </div>
      </div>
      <button
        type="button"
        className="primary new-recipe-floating"
        aria-label="Новый рецепт"
        title="Новый рецепт"
        onClick={() => {
          window.scrollTo(0, 0);
          onEdit();
        }}
      >
        <Plus size={27} aria-hidden="true" />
      </button>
      <div className="library-tools">
        <div className="search">
          <Search size={20} />
          <input
            aria-label="Поиск рецептов"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Найти рецепт…"
          />
          {search && (
            <button
              className="icon-button"
              aria-label="Очистить поиск"
              onClick={() => setSearch("")}
            >
              <X size={16} />
            </button>
          )}
        </div>
      </div>
      <div className="library-filter-row">
        {tags.length > 0 && (
          <div className="tags filters" aria-label="Фильтр по тегам">
            <button
              className={!tag ? "selected" : ""}
              onClick={() => setTag("")}
            >
              Все рецепты
            </button>
            {tags.map((t) => (
              <button
                className={tag === t ? "selected" : ""}
                key={t}
                onClick={() => setTag(tag === t ? "" : t)}
              >
                {t}
              </button>
            ))}
          </div>
        )}
        <div className="view-switch" role="group" aria-label="Вид рецептов">
          <button
            type="button"
            aria-label="Плитки"
            title="Плитки"
            aria-pressed={layout === "tiles"}
            onClick={() => setLayout("tiles")}
          >
            <LayoutGrid size={18} aria-hidden="true" />
          </button>
          <button
            type="button"
            aria-label="Список"
            title="Список"
            aria-pressed={layout === "list"}
            onClick={() => setLayout("list")}
          >
            <List size={18} aria-hidden="true" />
          </button>
        </div>
      </div>
      {!recipes.length ? (
        <section className="empty library-empty">
          <div className="empty-art">
            <ChefHat size={64} strokeWidth={1.3} />
            <span className="art-leaf">
              <Leaf size={28} />
            </span>
          </div>
          <p className="eyebrow">МЕСТО ДЛЯ ВАШИХ ЛЮБИМЫХ БЛЮД</p>
          <h2>Ваша книга начинается здесь</h2>
          <p>
            Запишите семейный рецепт или идею на ужин.
            <br />
            Названия и пары строк уже достаточно.
          </p>
          <button className="primary" onClick={onEdit}>
            <Plus size={18} /> Добавить первый рецепт
          </button>
          <button className="text-button" onClick={onImport}>
            Уже есть файл? Импортировать рецепты
          </button>
          <div className="empty-features">
            <span>
              <BookOpen size={19} /> Всё в одной книге
            </span>
            <span>
              <Timer size={19} /> Таймеры под рукой
            </span>
            <span>
              <ShoppingBasket size={19} /> Покупки из рецепта
            </span>
          </div>
        </section>
      ) : !found.length ? (
        <div className="empty">
          <Search size={38} />
          <h2>Рецептов пока не нашлось</h2>
          <p>Попробуйте другое название или снимите фильтр.</p>
          <button
            className="secondary"
            onClick={() => {
              setSearch("");
              setTag("");
            }}
          >
            Сбросить поиск
          </button>
        </div>
      ) : (
        <>
          {(tag || search) && (
            <p className="library-result-count">Найдено: {found.length}</p>
          )}
          <div
            className={`recipe-grid${layout === "list" ? " recipe-list" : ""}`}
          >
            {found.map((r, index) => (
              <article className="recipe-card" key={r.id}>
                <button
                  className="card-open"
                  onClick={() => onOpen(r)}
                  aria-label={`Открыть ${r.title}`}
                >
                  <div className={`card-visual tone-${index % 4}`}>
                    {r.photos.length ? (
                      <Photo hash={r.photos[0].hash} mime={r.photos[0].mime} />
                    ) : (
                      <>
                        <ChefHat size={55} strokeWidth={1} />
                        <span>ИЗ ВАШЕЙ КНИГИ</span>
                      </>
                    )}
                  </div>
                  <div className="card-body">
                    <div className="tags">
                      {r.tags.slice(0, 2).map((t) => (
                        <span key={t}>{t}</span>
                      ))}
                    </div>
                    <h2>{r.title}</h2>
                    {r.description && <p>{r.description}</p>}
                    <div className="card-meta">
                      <span>
                        <BookOpen size={14} /> {r.actions.length} шагов
                      </span>
                      {r.actions.some((a) => a.timerSeconds) && (
                        <span>
                          <Clock size={14} />{" "}
                          {Math.ceil(
                            r.actions.reduce(
                              (n, a) => n + (a.timerSeconds || 0),
                              0,
                            ) / 60,
                          )}{" "}
                          мин таймеров
                        </span>
                      )}
                    </div>
                  </div>
                </button>
                <label className="card-select" title="Выбрать для экспорта">
                  <input
                    aria-label={`Выбрать ${r.title}`}
                    type="checkbox"
                    checked={selected.includes(r.id)}
                    onChange={(e) =>
                      setSelected((s) =>
                        e.target.checked
                          ? [...s, r.id]
                          : s.filter((id) => id !== r.id),
                      )
                    }
                  />
                </label>
              </article>
            ))}
          </div>
        </>
      )}
      <div className="page-footnote">
        <Leaf size={16} /> Ваша коллекция хранится на этом устройстве.
        Независимая резервная копия — в разделе «Хранение и обмен».
      </div>
    </div>
  );
}
function RecipeView({
  recipe: r,
  locked,
  onBack,
  onEdit,
  onAdd,
  onStart,
  onExport,
  onDelete,
  onNote,
}: {
  recipe: Recipe;
  locked: boolean;
  onBack: () => void;
  onEdit: () => void;
  onAdd: (i: Ingredient[]) => void;
  onStart: () => void;
  onExport: () => void;
  onDelete: () => void;
  onNote: (t: string) => Promise<boolean>;
}) {
  const [note, setNote] = useState("");
  return (
    <div className="page recipe-detail">
      <button className="back" onClick={onBack}>
        <ArrowLeft size={18} /> Все рецепты
      </button>
      <div className="page-heading">
        <div>
          <div className="tags">
            {r.tags.map((t) => (
              <span key={t}>{t}</span>
            ))}
          </div>
          <h1>{r.title}</h1>
        </div>
        <div className="row">
          <button className="secondary" disabled={locked} onClick={onEdit}>
            Редактировать
          </button>
          <button
            className="icon-button"
            aria-label="Экспорт рецепта"
            onClick={onExport}
          >
            <Download size={20} />
          </button>
          <button
            className="icon-button danger"
            aria-label="Удалить рецепт"
            disabled={locked}
            onClick={onDelete}
          >
            <Trash2 size={20} />
          </button>
        </div>
      </div>
      {locked && (
        <p className="banner">
          У рецепта есть конфликтующие версии. Его можно читать и использовать
          для готовки. Для редактирования выберите версию в разделе «Хранение и
          обмен».
        </p>
      )}
      {r.description && (
        <RecipeSection
          title="Описание"
          preferenceKey={`multichef-recipe:${r.id}:description`}
        >
          <p className="preserve">{r.description}</p>
        </RecipeSection>
      )}
      {r.photos.length > 0 && (
        <RecipeDetails
          className="panel compact"
          preferenceKey={`multichef-recipe:${r.id}:photos`}
          summary={<>Фотографии · {r.photos.length}</>}
        >
          <div className="photo-gallery">
            {r.photos.map((p) => (
              <Photo key={p.id} hash={p.hash} mime={p.mime} />
            ))}
          </div>
        </RecipeDetails>
      )}
      <RecipeDetails
        className="panel compact experience"
        preferenceKey={`multichef-recipe:${r.id}:notes`}
        summary={
          <>
            Предыдущий опыт{" "}
            <span className="muted">
              {r.notes.length ? `· ${r.notes.length}` : "· ваши наблюдения"}
            </span>
          </>
        }
      >
        {r.notes.map((n) => (
          <div className="note" key={n.id}>
            <small>
              {n.createdAt
                ? new Date(n.createdAt).toLocaleDateString("ru")
                : ""}
            </small>
            <p className="preserve">{n.text}</p>
          </div>
        ))}
        <textarea
          aria-label="Новый опыт"
          disabled={locked}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="Что получилось? Что изменить в следующий раз?"
        />
        <button
          className="secondary"
          disabled={locked || !note.trim()}
          onClick={async () => {
            if (await onNote(note.trim())) setNote("");
          }}
        >
          Сохранить наблюдение
        </button>
      </RecipeDetails>
      <div className="recipe-columns">
        {r.ingredients.length > 0 && (
          <RecipeSection
            className="panel ingredients-panel"
            id="ingredients"
            title="Ингредиенты"
            preferenceKey={`multichef-recipe:${r.id}:ingredients`}
            actions={
              <button
                className="text-button"
                onClick={() => onAdd(r.ingredients)}
              >
                <Plus size={17} /> Все в покупки
              </button>
            }
          >
            <RecipeGroups
              items={r.ingredients}
              groups={r.ingredientGroups}
              preferenceKey={`multichef-recipe:${r.id}:ingredients`}
            >
              {(i) => (
                <div className="ingredient-row">
                  <div>
                    <strong>{i.name}</strong>
                    {i.detail && <small>{i.detail}</small>}
                  </div>
                  <span>{quantityText(i.quantity)}</span>
                  <button
                    className="add-circle"
                    aria-label={`В покупки: ${i.name}`}
                    onClick={() => onAdd([i])}
                  >
                    <Plus size={17} />
                  </button>
                </div>
              )}
            </RecipeGroups>
          </RecipeSection>
        )}
        <RecipeSection
          className="panel instructions"
          title="Приготовление"
          preferenceKey={`multichef-recipe:${r.id}:actions`}
          actions={
            r.actions.length > 0 ? (
              <button className="primary" onClick={onStart}>
                <Flame size={17} /> Начать готовить
              </button>
            ) : undefined
          }
        >
          {!r.actions.length && (
            <p className="muted">
              Добавьте шаги в редакторе, чтобы начать готовку с отметками и
              таймерами.
            </p>
          )}
          <RecipeGroups
            items={r.actions}
            groups={r.actionGroups}
            preferenceKey={`multichef-recipe:${r.id}:actions`}
          >
            {(a, index) => (
              <div className="read-step">
                <span className="step-number">{index + 1}</span>
                <div>
                  <p className="preserve">{a.text}</p>
                  {a.timerSeconds && (
                    <span className="timer-label">
                      <Clock size={15} /> {duration(a.timerSeconds)}
                    </span>
                  )}
                  {(a.dependencies || []).length > 0 && (
                    <p className="caption">
                      Рекомендация:{" "}
                      {a
                        .dependencies!.map(
                          (d) =>
                            `${d.event === "start" ? "после начала" : "после завершения"} шага ${r.actions.findIndex((a) => a.id === d.actionId) + 1}`,
                        )
                        .join(", ")}
                    </p>
                  )}
                </div>
              </div>
            )}
          </RecipeGroups>
        </RecipeSection>
      </div>
      {r.sources.length > 0 && (
        <RecipeSection
          title="Источники"
          preferenceKey={`multichef-recipe:${r.id}:sources`}
        >
          {r.sources.map((s, i) => (
            <p key={i}>
              {/^https?:\/\//i.test(s) ? (
                <a href={s} target="_blank" rel="noreferrer">
                  {s}
                </a>
              ) : (
                s
              )}
            </p>
          ))}
        </RecipeSection>
      )}
    </div>
  );
}
function Shopping({
  root,
  busy,
  run,
}: {
  root: Root;
  busy: boolean;
  run: (fn: () => Promise<void>) => Promise<void>;
}) {
  const [name, setName] = useState("");
  const [qty, setQty] = useState("");
  const [editing, setEditing] = useState<Entry>();
  const poolBlocked = blockedPoolIds(root);
  const groups = aggregate(root.library.shopping);
  const conflicted = new Set(
    root.replica
      ? objectConflicts(root.replica)
          .filter(([key]) => key.startsWith("shopping:"))
          .map(([key]) => key.slice(9))
      : [],
  );
  const unfinished = root.library.shopping.filter((entry) => !entry.done);
  const change = (ids: string[], fn: (s: Entry) => void) =>
    run(async () => {
      await mutate((s) => {
        s.library.shopping.filter((e) => ids.includes(e.id)).forEach(fn);
      });
    });
  return (
    <div className="page narrow">
      <div className="page-heading">
        <div>
          <p className="eyebrow">ВЗЯТЬ С СОБОЙ</p>
          <h1>
            Покупки
            <span className="count">
              {groups.filter((g) => !g.done).length}
            </span>
          </h1>
          <p>Из рецептов и от себя. Всё в одном списке.</p>
        </div>
        <div className="row shopping-actions">
          <button
            className="secondary"
            disabled={
              busy ||
              !unfinished.length ||
              unfinished.some((entry) => conflicted.has(entry.id))
            }
            onClick={() =>
              void run(async () => {
                await bulkShopping(unfinished, "complete");
              })
            }
          >
            <Check size={17} aria-hidden="true" /> Всё куплено
          </button>
          <button
            className="secondary danger"
            disabled={
              busy || !root.library.shopping.length || conflicted.size > 0
            }
            onClick={() => {
              if (
                confirm(
                  "Очистить весь список покупок? Будут удалены и отмеченные, и ещё не купленные позиции.",
                )
              )
                void run(async () => {
                  await bulkShopping(root.library.shopping, "clear");
                });
            }}
          >
            <Trash2 size={17} aria-hidden="true" /> Очистить список
          </button>
        </div>
      </div>
      <form
        className="panel shopping-form"
        onSubmit={(e) => {
          e.preventDefault();
          void run(async () => {
            if (!name.trim()) return;
            await mutate((s) => {
              s.library.shopping.push({
                id: uid(),
                name: name.trim(),
                quantity: withDefaultUnit(
                  qty,
                  unitFor(root.library, name, poolBlocked),
                ),
                done: false,
              });
            });
            setName("");
            setQty("");
          });
        }}
      >
        <ProductField
          library={root.library}
          blocked={poolBlocked}
          label="Название покупки"
          value={name}
          onChange={setName}
          onPick={(p) => {
            setName(p.name);
            if (qty.trim()) setQty(defaultUnitText(qty, p.defaultUnit));
          }}
        />
        <input
          aria-label="Количество покупки"
          placeholder={
            unitFor(root.library, name, poolBlocked)
              ? `Количество · ${unitFor(root.library, name, poolBlocked)}`
              : "Количество"
          }
          value={qty}
          onChange={(e) => setQty(e.target.value)}
        />
        <button className="primary" disabled={!name.trim()}>
          <Plus size={18} /> Добавить
        </button>
      </form>
      {!groups.length ? (
        <div className="empty">
          <ShoppingBasket size={50} strokeWidth={1.2} />
          <h2>Список пока пуст</h2>
          <p>
            Добавьте продукт здесь или нажмите плюс
            <br />
            рядом с ингредиентом в рецепте.
          </p>
        </div>
      ) : (
        <>
          {[false, true].map((done) => (
            <section key={String(done)} className="shopping-section">
              <div className="section-heading">
                <h2>
                  {done ? "Куплено или есть дома" : "Нужно купить"}{" "}
                  <small>{groups.filter((g) => g.done === done).length}</small>
                </h2>
                {done && groups.some((g) => g.done) && (
                  <button
                    className="text-button danger"
                    disabled={root.library.shopping.some(
                      (e) => e.done && conflicted.has(e.id),
                    )}
                    onClick={() => {
                      const ids = root.library.shopping
                        .filter((e) => e.done)
                        .map((e) => e.id);
                      if (confirm("Удалить отмеченные позиции из списка?"))
                        void run(async () => {
                          await mutate((s) => {
                            s.library.shopping = s.library.shopping.filter(
                              (e) => !ids.includes(e.id),
                            );
                          });
                        });
                    }}
                  >
                    Очистить отмеченное
                  </button>
                )}
              </div>
              {groups
                .filter((g) => g.done === done)
                .map((g) => (
                  <div
                    className={`shopping-item ${done ? "done" : ""}`}
                    key={g.key}
                  >
                    <button
                      className="check-button"
                      disabled={g.entries.some((e) => conflicted.has(e.id))}
                      aria-label={`${done ? "Вернуть" : "Отметить"} ${g.name}`}
                      onClick={() =>
                        void change(
                          g.entries.map((e) => e.id),
                          (e) => {
                            e.done = !done;
                          },
                        )
                      }
                    >
                      {done ? <Check size={21} /> : <Circle size={23} />}
                    </button>
                    <div className="grow">
                      <div className="shopping-title">
                        <strong>{g.name}</strong>
                        <span>{quantityText(g.quantity)}</span>
                      </div>
                      {g.detail && <p className="caption">{g.detail}</p>}
                      {g.entries.some((e) => conflicted.has(e.id)) && (
                        <p className="caption">
                          Есть конфликт. Выберите версию в разделе «Обмен».
                        </p>
                      )}
                      <details>
                        <summary className="caption">
                          {g.entries.some((e) => e.source)
                            ? "Источники и количества"
                            : "Количество и изменение"}{" "}
                          · {g.entries.length}
                        </summary>
                        {g.entries.map((e) => (
                          <div className="source-row" key={e.id}>
                            <span>
                              {e.source?.title || "Добавлено вручную"} ·{" "}
                              {quantityText(e.quantity) || "без количества"}
                            </span>
                            <button
                              className="text-button"
                              disabled={conflicted.has(e.id)}
                              onClick={() => setEditing(structuredClone(e))}
                            >
                              Изменить
                            </button>
                            <button
                              className="icon-button danger"
                              aria-label="Удалить вклад"
                              disabled={conflicted.has(e.id)}
                              onClick={() =>
                                void run(async () => {
                                  await mutate((s) => {
                                    s.library.shopping =
                                      s.library.shopping.filter(
                                        (x) => x.id !== e.id,
                                      );
                                  });
                                })
                              }
                            >
                              <Trash2 size={14} />
                            </button>
                          </div>
                        ))}
                      </details>
                    </div>
                    <button
                      className="icon-button danger"
                      aria-label={`Удалить ${g.name}`}
                      disabled={g.entries.some((e) => conflicted.has(e.id))}
                      onClick={() => {
                        const ids = g.entries.map((e) => e.id);
                        void run(async () => {
                          await mutate((s) => {
                            s.library.shopping = s.library.shopping.filter(
                              (e) => !ids.includes(e.id),
                            );
                          });
                        });
                      }}
                    >
                      <Trash2 size={17} />
                    </button>
                  </div>
                ))}
            </section>
          ))}
        </>
      )}
      {editing && (
        <Modal
          title="Изменить количество"
          onClose={() => setEditing(undefined)}
        >
          <p>
            {editing.name} · {editing.source?.title || "Ручное добавление"}
          </p>
          <Field label="Количество">
            <input
              autoFocus
              defaultValue={quantityText(editing.quantity)}
              onChange={(e) => {
                editing.quantity = parseQuantity(e.target.value);
              }}
            />
          </Field>
          <div className="modal-actions">
            <button
              className="primary"
              onClick={() =>
                void run(async () => {
                  await mutate((s) => {
                    const e = s.library.shopping.find(
                      (e) => e.id === editing.id,
                    );
                    if (!e) throw Error("Позиция уже удалена");
                    e.quantity = editing.quantity;
                  });
                  setEditing(undefined);
                })
              }
            >
              Сохранить
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
function CookingView({
  root,
  run,
  onLibrary,
  onOpen,
}: {
  root: Root;
  run: (fn: () => Promise<void>) => Promise<void>;
  onLibrary: () => void;
  onOpen: (r: Recipe) => void;
}) {
  const [now, setNow] = useState(Date.now());
  const [showIngredients, setShowIngredients] = useState(false);
  const [note, setNote] = useState("");
  const finished = root.finished;
  const c = root.cooking
    ? expire(structuredClone(root.cooking), now)
    : undefined;
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    if (c && canonical(c) !== canonical(root.cooking))
      void run(async () => {
        await mutate((s) => {
          if (s.cooking?.id === c.id) expire(s.cooking, Date.now());
        });
      });
  }, [now, root.cooking]);
  const end = (cancel = false) => {
    if (!c) return;
    if (
      !confirm(
        cancel
          ? "Отменить приготовление? Прогресс будет удалён."
          : Object.values(c.states).some((s) => s.status !== "done")
            ? "Остались незавершённые шаги. Завершить готовку?"
            : "Завершить приготовление?",
      )
    )
      return;
    void run(async () => {
      await mutate((s) => {
        if (s.cooking?.id !== c.id) throw Error("Готовка изменилась");
        if (!cancel) s.finished = c.recipe;
        delete s.cooking;
      });
    });
  };
  if (!c)
    return (
      <div className="page narrow">
        <p className="eyebrow">ГОТОВЬТЕ В СВОЁМ РИТМЕ</p>
        <h1>Приготовление</h1>
        <div className="empty">
          <ChefHat size={60} strokeWidth={1.2} />
          <h2>
            {finished ? "Приятного аппетита!" : "Что приготовим сегодня?"}
          </h2>
          <p>
            {finished
              ? "Запишите наблюдение, пока впечатления свежи."
              : "Откройте рецепт и нажмите «Начать готовить»."}
          </p>
          {finished && (
            <div className="finish-note">
              <textarea
                aria-label="Опыт после готовки"
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="В следующий раз…"
              />
              <div className="row">
                <button
                  className="primary"
                  disabled={!note.trim()}
                  onClick={() =>
                    void run(async () => {
                      const existing = root.library.recipes.find(
                        (r) => r.id === finished.id,
                      );
                      if (!existing) {
                        download(
                          "multichef-experience.txt",
                          `${finished.title}\n\n${note}`,
                          "text/plain",
                        );
                        await mutate((s) => {
                          delete s.finished;
                        });
                        return;
                      }
                      await mutate((s) => {
                        const recipe = s.library.recipes.find(
                          (r) => r.id === finished.id,
                        );
                        if (!recipe)
                          throw Error(
                            "Рецепт удалён. Опыт остаётся доступен для экспорта.",
                          );
                        recipe.notes.push({
                          id: uid(),
                          text: note.trim(),
                          createdAt: new Date().toISOString(),
                        });
                        delete s.finished;
                      });
                      setNote("");
                    })
                  }
                >
                  {root.library.recipes.some((r) => r.id === finished.id)
                    ? "Сохранить опыт"
                    : "Экспортировать опыт"}
                </button>
                {!root.library.recipes.some((r) => r.id === finished.id) && (
                  <button
                    className="secondary"
                    onClick={() =>
                      void run(async () => {
                        await mutate((s) => {
                          s.library.recipes.push({
                            ...finished,
                            id: uid(),
                            notes: [
                              ...finished.notes,
                              ...(note.trim()
                                ? [
                                    {
                                      id: uid(),
                                      text: note.trim(),
                                      createdAt: new Date().toISOString(),
                                    },
                                  ]
                                : []),
                            ],
                          });
                          delete s.finished;
                        });
                        setNote("");
                      })
                    }
                  >
                    Восстановить рецепт как новый
                  </button>
                )}
              </div>
            </div>
          )}
          <button className="secondary" onClick={onLibrary}>
            Выбрать рецепт
          </button>
        </div>
      </div>
    );
  const running = c.recipe.actions.filter(
    (a) => c.states[a.id].status === "running",
  );
  const done = Object.values(c.states).filter(
    (s) => s.status === "done",
  ).length;
  return (
    <div className="page cooking-page">
      <div className="page-heading">
        <div>
          <p className="eyebrow">СЕЙЧАС ГОТОВИМ</p>
          <h1>{c.recipe.title}</h1>
          <p>Можно читать вперёд и выбирать собственный порядок.</p>
        </div>
        <button className="secondary" onClick={() => end()}>
          Завершить готовку
        </button>
      </div>
      <div className="progress">
        <span style={{ width: `${(100 * done) / c.recipe.actions.length}%` }} />
      </div>
      <div className="row spread caption">
        <span>
          {done} из {c.recipe.actions.length} шагов
        </span>
        <span>Прогресс сохраняется на этом устройстве</span>
      </div>
      {running.length > 0 && (
        <div className="active-timers">
          {running.map((a) => (
            <div key={a.id}>
              <Timer size={22} />
              <div>
                <strong>
                  {duration((c.states[a.id].deadline! - now) / 1000)}
                </strong>
                <p>{a.text.slice(0, 70)}</p>
                <small>
                  До{" "}
                  {new Date(c.states[a.id].deadline!).toLocaleTimeString("ru")}
                </small>
              </div>
            </div>
          ))}
        </div>
      )}
      <button
        className="secondary floating-ingredients"
        onClick={() => setShowIngredients(true)}
      >
        <ShoppingBasket size={17} /> Ингредиенты и фото
      </button>
      {showIngredients && (
        <Modal
          title="Ингредиенты и фотографии"
          onClose={() => setShowIngredients(false)}
        >
          {c.recipe.ingredients.map((i) => (
            <div className="ingredient-row" key={i.id}>
              <span>
                {i.name} {i.detail && `· ${i.detail}`}
              </span>
              <span>{quantityText(i.quantity)}</span>
            </div>
          ))}
          <div className="photo-gallery">
            {c.recipe.photos.map((p) => (
              <Photo key={p.id} hash={p.hash} mime={p.mime} />
            ))}
          </div>
        </Modal>
      )}
      <details className="panel">
        <summary>Ингредиенты и фото · доступны без сброса прогресса</summary>
        {c.recipe.ingredients.map((i) => (
          <div className="ingredient-row" key={i.id}>
            <span>
              {i.name} {i.detail && `· ${i.detail}`}
            </span>
            <span>{quantityText(i.quantity)}</span>
          </div>
        ))}
        <div className="photo-strip">
          {c.recipe.photos.map((p) => (
            <Photo key={p.id} hash={p.hash} mime={p.mime} />
          ))}
        </div>
      </details>
      <section className="panel cooking-steps">
        {c.recipe.actions.map((a, index) => {
          const s = c.states[a.id];
          const recommended = ready(c, a);
          return (
            <div key={a.id}>
              {a.groupId &&
                (index === 0 ||
                  c.recipe.actions[index - 1].groupId !== a.groupId) && (
                  <h3>
                    {
                      c.recipe.actionGroups.find((g) => g.id === a.groupId)
                        ?.title
                    }
                  </h3>
                )}
              <div
                className={`cook-step ${s.status} ${recommended ? "recommended" : ""}`}
              >
                <button
                  className="step-toggle"
                  aria-label={`${s.status === "done" ? "Сбросить" : s.status === "running" ? "Сбросить таймер" : "Отметить"} шаг ${index + 1}`}
                  onClick={() =>
                    void run(async () => {
                      await mutate((x) => {
                        if (x.cooking?.id !== c.id)
                          throw Error("Готовка изменилась");
                        toggleStep(x.cooking, a.id, Date.now());
                      });
                    })
                  }
                >
                  {s.status === "done" ? (
                    <Check size={24} />
                  ) : s.status === "running" ? (
                    <Timer size={24} />
                  ) : (
                    index + 1
                  )}
                </button>
                <div className="grow">
                  <p className="preserve">{a.text}</p>
                  <div className="row">
                    {a.timerSeconds && (
                      <span className="timer-label">
                        <Clock size={14} />
                        {s.status === "running"
                          ? duration((s.deadline! - now) / 1000)
                          : duration(a.timerSeconds)}
                      </span>
                    )}
                    {s.status === "pending" &&
                      (a.dependencies?.length ? (
                        <span className="caption">
                          {recommended
                            ? "Предшествующие события выполнены"
                            : `Рекомендация: дождаться ${a.dependencies.map((d) => `${d.event === "start" ? "начала" : "завершения"} шага ${c.recipe.actions.findIndex((p) => p.id === d.actionId) + 1}`).join(", ")}`}
                        </span>
                      ) : (
                        <span className="caption">
                          Ориентируйтесь на порядок рецепта
                        </span>
                      ))}
                  </div>
                  {s.status === "running" && (
                    <div className="row">
                      <button
                        className="text-button"
                        onClick={() =>
                          void run(async () => {
                            await mutate((x) => {
                              if (x.cooking?.id !== c.id)
                                throw Error("Готовка изменилась");
                              x.cooking.states[a.id] = { status: "done" };
                            });
                          })
                        }
                      >
                        Завершить досрочно
                      </button>
                      <button
                        className="text-button muted"
                        onClick={() => {
                          const minutes = prompt(
                            "Сколько минут осталось? Таймер будет пересчитан от текущего времени.",
                            String(
                              Math.max(
                                1,
                                Math.ceil((s.deadline! - now) / 60000),
                              ),
                            ),
                          );
                          if (minutes !== null)
                            void run(async () => {
                              const n = Number(minutes.replace(",", "."));
                              if (!Number.isFinite(n) || n <= 0 || n > 525600)
                                throw Error(
                                  "Укажите положительное число минут",
                                );
                              await mutate((x) => {
                                if (x.cooking?.id !== c.id)
                                  throw Error("Готовка изменилась");
                                x.cooking.states[a.id] = {
                                  status: "running",
                                  deadline: Date.now() + n * 60000,
                                };
                              });
                            });
                        }}
                      >
                        Исправить таймер
                      </button>
                    </div>
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </section>
      <p className="caption">
        Фоновый сигнал не гарантируется. Истечение таймера означает окончание
        отсчёта; готовность блюда оцениваете вы.
      </p>
      <div className="row spread">
        <button className="text-button danger" onClick={() => end(true)}>
          Отменить приготовление
        </button>
        {root.library.recipes.some((r) => r.id === c.recipe.id) && (
          <button
            className="text-button"
            onClick={() =>
              onOpen(root.library.recipes.find((r) => r.id === c.recipe.id)!)
            }
          >
            Открыть актуальный рецепт →
          </button>
        )}
      </div>
    </div>
  );
}
function ArchiveView({ library }: { library: Root["library"] }) {
  return (
    <div className="archive-preview">
      {library.recipes.map((r) => (
        <details key={r.id}>
          <summary>{r.title}</summary>
          {r.description && <p>{r.description}</p>}
          {r.ingredients.map((i) => (
            <p key={i.id}>
              {i.name} · {quantityText(i.quantity)} · {i.detail}
            </p>
          ))}
          {r.actions.map((a, i) => (
            <p className="preserve" key={a.id}>
              {i + 1}. {a.text}
              {a.timerSeconds ? ` · ${duration(a.timerSeconds)}` : ""}
            </p>
          ))}
          {r.notes.map((n) => (
            <p key={n.id}>Опыт: {n.text}</p>
          ))}
          <div className="photo-strip">
            {r.photos.map((p) => (
              <Photo key={p.id} hash={p.hash} mime={p.mime} />
            ))}
          </div>
        </details>
      ))}
      <h3>Покупки</h3>
      {library.shopping.map((e) => (
        <p key={e.id}>
          {e.done ? "✓ " : ""}
          {e.name} · {quantityText(e.quantity)} · {e.source?.title}
        </p>
      ))}
    </div>
  );
}
function Storage({
  busy,
  root,
  run,
  onBackup,
  onRestore,
  onImport,
  onExport,
  onArchive,
}: {
  busy: boolean;
  root: Root;
  run: (fn: () => Promise<void>) => Promise<void>;
  onBackup: () => void;
  onRestore: () => void;
  onImport: () => void;
  onExport: () => void;
  onArchive: (v: Variant) => void;
}) {
  const [namespace, setNamespace] = useState(
    root.sync.namespace || "kitchen-test",
  );
  const [estimate, setEstimate] = useState("");
  const [persistent, setPersistent] = useState("");
  useEffect(() => {
    navigator.storage
      ?.estimate()
      .then((e) =>
        setEstimate(
          `${((e.usage || 0) / 1024 / 1024).toFixed(1)} МиБ из примерно ${Math.round((e.quota || 0) / 1024 / 1024)} МиБ`,
        ),
      );
    navigator.storage
      ?.persisted()
      .then((p) =>
        setPersistent(
          p
            ? "Запрошен устойчивый режим хранения"
            : "Обычное браузерное хранение",
        ),
      );
  }, [root.version]);
  return (
    <div className="page storage-page">
      <div className="page-heading">
        <div>
          <p className="eyebrow">ВАШИ ДАННЫЕ ПОД КОНТРОЛЕМ</p>
          <h1>Хранение и обмен</h1>
          <p>
            Сохранить копию, обменяться рецептами, продолжить на другом
            устройстве.
          </p>
        </div>
      </div>
      <CatalogPanel root={root} />
      <div className="storage-grid">
        <section className="panel">
          <div className="section-icon">
            <Download size={24} />
          </div>
          <h2>Резервная копия</h2>
          <p>
            Полная библиотека, фотографии, покупки, неразрешённые варианты и
            сохранённые архивы.
          </p>
          <p className="caption">
            Текущая готовка, черновики, предыдущая штатная копия и учётные
            данные исключены.
          </p>
          <div className="row">
            <button className="primary" onClick={onBackup}>
              Скачать ZIP
            </button>
            <button className="secondary" onClick={onRestore}>
              Восстановить
            </button>
          </div>
        </section>
        <section className="panel">
          <div className="section-icon amber">
            <Upload size={24} />
          </div>
          <h2>Обмен рецептами</h2>
          <p>
            Передайте рецепты внешнему инструменту или агенту и проверьте
            обновления перед применением.
          </p>
          <div className="row">
            <button className="primary" onClick={onImport}>
              Импорт JSON
            </button>
            <button
              className="secondary"
              disabled={!root.library.recipes.length}
              onClick={onExport}
            >
              Экспорт рецептов
            </button>
          </div>
          <a
            className="caption"
            href={`${import.meta.env.BASE_URL}recipe-exchange.schema.json`}
            download
          >
            Скачать схему формата
          </a>
        </section>
      </div>
      <section className="panel">
        <div className="section-heading">
          <h2>На этом устройстве</h2>
          <span className="pill">Без регистрации</span>
        </div>
        <p>{estimate || "Сведения об объёме недоступны"}</p>
        <p className="caption">
          {persistent}. Независимая копия нужна при потере устройства, очистке
          данных или смене адреса приложения.
        </p>
        <button
          className="secondary"
          onClick={() =>
            void run(async () => {
              const granted = await navigator.storage?.persist();
              setPersistent(
                granted
                  ? "Запрошен устойчивый режим хранения"
                  : "Браузер не предоставил устойчивый режим",
              );
            })
          }
        >
          Запросить устойчивое хранение
        </button>
      </section>
      <section className="panel">
        <div className="section-heading">
          <h2>Синхронизация</h2>
          <span className="pill warning">Локальные испытания</span>
        </div>
        <p>
          Прежний транспорт сохранён для локальных испытаний снимков. Для
          совместной библиотеки используйте облачный транспорт ниже.
        </p>
        <details>
          <summary>Локальный тестовый транспорт · синтетические данные</summary>
          <p className="caption">
            Сервер запускается командой npm run transport на этом компьютере.
            Это испытание протокола; обмен между телефонами здесь не
            подтверждён.
          </p>
          <Field label="Имя тестовой библиотеки">
            <input
              value={namespace}
              onChange={(e) => setNamespace(e.target.value)}
            />
          </Field>
          <div className="row">
            <button
              className="secondary"
              disabled={!!root.sync.endpoint || !!root.cloud}
              onClick={() =>
                void run(async () => {
                  if (!/^[a-zA-Z0-9_-]{1,60}$/.test(namespace))
                    throw Error(
                      "Используйте латиницу, цифры, дефис или подчёркивание",
                    );
                  await mutate((s) => {
                    if (s.sync.pending)
                      throw Error("Сначала завершите подготовленный обмен");
                    s.sync = {
                      endpoint: "http://127.0.0.1:4322",
                      namespace,
                      status: "Ожидает обмена",
                    };
                  });
                })
              }
            >
              Подключить
            </button>
            <button
              className="primary"
              disabled={!root.sync.endpoint || busy}
              onClick={() =>
                void run(async () => {
                  await syncNow();
                })
              }
            >
              Сверить сейчас
            </button>
            <button
              className="text-button"
              disabled={!root.sync.endpoint}
              onClick={() => {
                if (
                  confirm(
                    "Отключить транспорт? Локальная библиотека и копии останутся.",
                  )
                )
                  void run(async () => {
                    await mutate((s) => {
                      if (s.sync.pending)
                        throw Error(
                          "Есть неподтверждённый пакет. Повторите сверку или разрешите конфликт перед отключением.",
                        );
                      s.sync = { status: "Не подключено" };
                    });
                  });
              }}
            >
              Отключить
            </button>
          </div>
          <p className="caption">
            {root.sync.status}
            {root.sync.namespace ? ` · ${root.sync.namespace}` : ""}
          </p>
        </details>
      </section>
      <CloudPanel root={root} busy={busy} run={run} />
      <ReplicaPanel root={root} busy={busy} run={run} />
      {root.conflicts.length > 0 && (
        <section className="panel">
          <h2>Конфликтующие копии</h2>
          <p>
            Локальная работа доступна. Выберите актуальную копию после
            просмотра; остальные останутся архивами.
          </p>
          <div className="copy-row">
            <strong>Текущая локальная</strong>
            <span>{root.library.recipes.length} рецептов</span>
            <button
              className="secondary"
              onClick={() =>
                onArchive(variant(root.library, "Текущая локальная"))
              }
            >
              Просмотр
            </button>
            <button
              className="primary"
              disabled={!root.sync.endpoint}
              onClick={() => {
                if (
                  confirm(
                    "Выбрать локальную библиотеку общей базой и сохранить остальные как архивы?",
                  )
                )
                  void run(async () => {
                    await resolveRemote("local", root.version);
                  });
              }}
            >
              Выбрать
            </button>
          </div>
          {root.conflicts.map((v) => (
            <div className="copy-row" key={v.id}>
              <strong>{v.label}</strong>
              <span>{v.library.recipes.length} рецептов</span>
              <button className="secondary" onClick={() => onArchive(v)}>
                Просмотр
              </button>
              <button
                className="primary"
                disabled={!root.sync.endpoint || busy}
                onClick={() => {
                  if (
                    confirm(
                      "Выбрать эту библиотеку общей базой и сохранить остальные как архивы?",
                    )
                  )
                    void run(async () => {
                      await resolveRemote(v.id, root.version);
                    });
                }}
              >
                Выбрать
              </button>
              <button
                className="text-button"
                disabled={!!root.sync.endpoint}
                onClick={() => {
                  if (
                    confirm(
                      "Разрешить восстановленный конфликт этой копией? Все остальные варианты останутся архивами.",
                    )
                  )
                    void run(async () => {
                      await mutate((s) => {
                        const selected = mergeProtection(v.library, [
                          s.library,
                          ...s.conflicts.map((v) => v.library),
                        ]);
                        const copies = [
                          variant(s.library, "До разрешения"),
                          ...s.conflicts,
                        ];
                        switchLibrary(s, selected);
                        s.archives.push(...copies);
                        s.conflicts = [];
                      }, root.version);
                    });
                }}
              >
                Выбрать локально
              </button>
            </div>
          ))}
        </section>
      )}
      {(root.previous || root.archives.length > 0) && (
        <section className="panel">
          <h2>Сохранённые копии</h2>
          {root.previous && (
            <div className="copy-row">
              <strong>Предыдущая штатная копия</strong>
              <span>{root.previous.recipes.length} рецептов</span>
              <button
                className="secondary"
                onClick={() =>
                  onArchive(variant(root.previous!, "Предыдущая штатная копия"))
                }
              >
                Просмотр и возврат
              </button>
              <button
                className="text-button"
                onClick={() =>
                  void run(async () => {
                    await mutate((s) => {
                      if (s.previous)
                        s.archives.push(
                          variant(s.previous, "Сохранённая предыдущая копия"),
                        );
                    }, root.version);
                  })
                }
              >
                Сохранить в архив
              </button>
            </div>
          )}
          {root.archives.map((v) => (
            <div className="copy-row" key={v.id}>
              <strong>{v.label}</strong>
              <span>{v.library.recipes.length} рецептов</span>
              <button className="secondary" onClick={() => onArchive(v)}>
                Просмотр и возврат
              </button>
              <button
                className="icon-button danger"
                aria-label="Удалить архив"
                onClick={() => {
                  if (
                    confirm(
                      "Удалить архив с вложениями? Вернуть его без внешней копии будет невозможно. Защитные метаданные импорта сохранятся.",
                    )
                  )
                    void run(async () => {
                      await mutate((s) => {
                        deleteArchive(s, v.id);
                      }, root.version);
                    });
                }}
              >
                <Trash2 size={17} />
              </button>
            </div>
          ))}
        </section>
      )}
    </div>
  );
}
