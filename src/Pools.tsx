import { useId, useState } from "react";
import { createPortal } from "react-dom";
import { List, Plus, Pencil, Trash2 } from "lucide-react";
import type { Library, PoolProduct } from "./domain";
import { normalize } from "./domain";
import type { Root } from "./store";
import { objectConflicts } from "./replica";
import { poolCandidates, poolItems, uniquePool } from "./catalog";
import type { PoolItem, PoolKind } from "./catalog";
import { addPoolItems, seedPools, updatePoolItem } from "./catalog-service";
import { Field, Modal } from "./ui";

export function blockedPoolIds(root: Root) {
  return new Set(
    root.replica
      ? objectConflicts(root.replica)
          .filter(([key]) => /^(tag|product):/.test(key))
          .map(([key]) => key.slice(key.indexOf(":") + 1))
      : [],
  );
}
type PoolProps = { library: Library; blocked: Set<string> };
const plural = (kind: PoolKind) => (kind === "tag" ? "тегов" : "продуктов");
function available({ library, blocked }: PoolProps, kind: PoolKind) {
  return uniquePool(poolItems(library, kind).filter((p) => !blocked.has(p.id)));
}
function PoolDialog({
  library,
  blocked,
  kind,
  onClose,
  manage = false,
  initialName = "",
  onPick,
  selected,
}: PoolProps & {
  kind: PoolKind;
  onClose: () => void;
  manage?: boolean;
  initialName?: string;
  onPick?: (item: PoolItem) => void;
  selected?: string[];
}) {
  const [search, setSearch] = useState("");
  const [form, setForm] = useState<PoolItem | "new" | undefined>(
    initialName ? "new" : undefined,
  );
  const [name, setName] = useState(initialName);
  const [unit, setUnit] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const all = manage
    ? poolItems(library, kind)
        .slice()
        .sort((a, b) => a.name.localeCompare(b.name, "ru"))
    : available({ library, blocked }, kind);
  const filtered = all.filter((p) =>
    normalize(p.name).includes(normalize(search)),
  );
  const act = async (fn: () => Promise<unknown>) => {
    setPending(true);
    setError("");
    try {
      await fn();
      setForm(undefined);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setPending(false);
    }
  };
  return (
    <Modal
      title={
        manage
          ? `Пул ${plural(kind)}`
          : `${kind === "tag" ? "Теги" : "Продукты"} из пула`
      }
      onClose={() => {
        if (!pending) onClose();
      }}
    >
      <p className="caption">
        Выбирайте из общего пула или вводите произвольные названия. В пул они
        попадают только по отдельной кнопке.
      </p>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {form ? (
        <div className="pool-form">
          <h3>{form === "new" ? "Добавить в пул" : "Изменить элемент пула"}</h3>
          <Field label="Название в пуле">
            <input
              value={name}
              maxLength={300}
              onChange={(e) => setName(e.target.value)}
            />
          </Field>
          {kind === "product" && (
            <Field label="Единица по умолчанию · необязательно">
              <input
                value={unit}
                maxLength={30}
                placeholder="г, мл, шт."
                onChange={(e) => setUnit(e.target.value)}
              />
            </Field>
          )}
          <p className="caption">
            Ранее сохранённые рецепты и покупки останутся без изменений.
          </p>
          <div className="row">
            <button
              type="button"
              className="primary"
              disabled={pending || !name.trim()}
              onClick={() =>
                void act(() =>
                  form === "new"
                    ? addPoolItems(kind, [{ name, defaultUnit: unit }])
                    : updatePoolItem(kind, form, { name, defaultUnit: unit }),
                )
              }
            >
              {form === "new" ? "Добавить в пул" : "Сохранить элемент"}
            </button>
            <button
              type="button"
              className="secondary"
              disabled={pending}
              onClick={() => {
                setForm(undefined);
                setError("");
              }}
            >
              Отмена
            </button>
          </div>
        </div>
      ) : (
        <>
          <div className="pool-toolbar">
            <input
              aria-label={`Поиск в пуле ${plural(kind)}`}
              placeholder="Поиск по названию"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <button
              type="button"
              className="secondary"
              onClick={() => {
                setName(search);
                setUnit("");
                setForm("new");
                setError("");
              }}
            >
              <Plus size={17} /> Добавить в пул
            </button>
          </div>
          <div className="pool-list">
            {!filtered.length && (
              <p className="muted">
                {all.length ? "Ничего не найдено" : "Пул пока пуст"}
              </p>
            )}
            {filtered.slice(0, 100).map((item) => (
              <div className="pool-row" key={item.id}>
                {manage ? (
                  <span>
                    {item.name}
                    {(item as PoolProduct).defaultUnit && (
                      <small> · {(item as PoolProduct).defaultUnit}</small>
                    )}
                  </span>
                ) : selected ? (
                  <label className="pool-choice">
                    <input
                      type="checkbox"
                      checked={selected.some(
                        (t) => normalize(t) === normalize(item.name),
                      )}
                      onChange={() => onPick?.(item)}
                    />
                    <span>{item.name}</span>
                  </label>
                ) : (
                  <button
                    type="button"
                    className="pool-choice"
                    onClick={() => {
                      onPick?.(item);
                      onClose();
                    }}
                  >
                    {item.name}
                    {(item as PoolProduct).defaultUnit && (
                      <small>{(item as PoolProduct).defaultUnit}</small>
                    )}
                  </button>
                )}
                {manage && (
                  <div className="row">
                    <button
                      type="button"
                      className="icon-button"
                      disabled={pending || blocked.has(item.id)}
                      aria-label={`Изменить ${item.name}`}
                      onClick={() => {
                        setName(item.name);
                        setUnit((item as PoolProduct).defaultUnit || "");
                        setForm(item);
                        setError("");
                      }}
                    >
                      <Pencil size={17} />
                    </button>
                    <button
                      type="button"
                      className="icon-button danger"
                      disabled={pending || blocked.has(item.id)}
                      aria-label={`Удалить из пула ${item.name}`}
                      onClick={() => {
                        if (
                          confirm(
                            `Удалить «${item.name}» из пула? Названия в рецептах и покупках останутся прежними.`,
                          )
                        )
                          void act(() => updatePoolItem(kind, item, undefined));
                      }}
                    >
                      <Trash2 size={17} />
                    </button>
                  </div>
                )}
                {blocked.has(item.id) && (
                  <small>Конфликт — разрешите ниже в «Обмене»</small>
                )}
              </div>
            ))}
          </div>
          {filtered.length > 100 && (
            <p className="caption">
              Первые 100 из {filtered.length}. Уточните поиск.
            </p>
          )}
          {selected && (
            <button type="button" className="primary" onClick={onClose}>
              Готово
            </button>
          )}
        </>
      )}
    </Modal>
  );
}

type ProductChoiceProps = PoolProps & {
  label: string;
  value: string;
  onPick: (p: PoolProduct) => void;
};
export function ProductPoolTools({
  library,
  blocked,
  label,
  value,
  onPick,
  withText = false,
}: ProductChoiceProps & { withText?: boolean }) {
  const [dialog, setDialog] = useState<"browse" | "add">();
  const items = poolItems(library, "product");
  return (
    <>
      <button
        type="button"
        className={withText ? "secondary" : "icon-button"}
        title="Весь пул продуктов"
        aria-label={`Весь пул продуктов: ${label}`}
        onClick={() => setDialog("browse")}
      >
        <List size={18} />
        {withText && "Выбрать из пула"}
      </button>
      <button
        type="button"
        className={withText ? "secondary" : "icon-button"}
        title="Добавить название в пул"
        aria-label={`Добавить в пул продуктов: ${label}`}
        disabled={
          !value.trim() ||
          items.some((p) => normalize(p.name) === normalize(value))
        }
        onClick={() => setDialog("add")}
      >
        <Plus size={18} />
        {withText && "Добавить в пул"}
      </button>
      {dialog &&
        createPortal(
          <PoolDialog
            library={library}
            blocked={blocked}
            kind="product"
            initialName={dialog === "add" ? value : ""}
            onPick={(p) => onPick(p as PoolProduct)}
            onClose={() => setDialog(undefined)}
          />,
          document.body,
        )}
    </>
  );
}

export function ProductField({
  library,
  blocked,
  label,
  value,
  onChange,
  onPick,
  showTools = true,
  autoFocus = false,
}: ProductChoiceProps & {
  onChange: (v: string) => void;
  showTools?: boolean;
  autoFocus?: boolean;
}) {
  const id = useId(),
    listId = `${id}-list`;
  const [focused, setFocused] = useState(false),
    [index, setIndex] = useState(-1);
  const items = available({ library, blocked }, "product");
  const matches = items
    .filter(
      (p) =>
        normalize(p.name).includes(normalize(value)) &&
        normalize(p.name) !== normalize(value),
    )
    .slice(0, 6);
  const open = focused && !!value.trim() && matches.length > 0;
  const pick = (p: PoolItem) => {
    onPick(p as PoolProduct);
    setFocused(false);
    setIndex(-1);
  };
  return (
    <div className="pool-field">
      <div className="pool-input-row">
        <input
          autoFocus={autoFocus}
          role="combobox"
          aria-label={label}
          aria-expanded={open}
          aria-autocomplete="list"
          aria-controls={listId}
          aria-activedescendant={
            open && index >= 0 && index < matches.length
              ? `${listId}-${index}`
              : undefined
          }
          autoComplete="off"
          placeholder="Продукт"
          value={value}
          onFocus={() => setFocused(true)}
          onBlur={() => {
            setFocused(false);
            setIndex(-1);
          }}
          onChange={(e) => {
            onChange(e.target.value);
            setFocused(true);
            setIndex(-1);
          }}
          onKeyDown={(e) => {
            if (open && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
              e.preventDefault();
              setIndex((i) =>
                i < 0 && e.key === "ArrowUp"
                  ? matches.length - 1
                  : (i +
                      (e.key === "ArrowDown" ? 1 : matches.length - 1) +
                      matches.length) %
                    matches.length,
              );
            } else if (
              open &&
              e.key === "Enter" &&
              index >= 0 &&
              matches[index]
            ) {
              e.preventDefault();
              pick(matches[index]);
            } else if (e.key === "Escape" && open) {
              e.preventDefault();
              e.stopPropagation();
              setFocused(false);
            }
          }}
        />
        {showTools && (
          <ProductPoolTools
            library={library}
            blocked={blocked}
            label={label}
            value={value}
            onPick={pick}
          />
        )}
      </div>
      {open && (
        <div
          className="pool-suggestions"
          role="listbox"
          id={listId}
          aria-label="Подсказки продуктов"
        >
          {matches.map((p, i) => (
            <button
              type="button"
              role="option"
              aria-selected={i === index}
              id={`${listId}-${i}`}
              key={p.id}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => pick(p)}
            >
              {p.name}
              {(p as PoolProduct).defaultUnit && (
                <small>{(p as PoolProduct).defaultUnit}</small>
              )}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export function TagField({
  library,
  blocked,
  tags,
  onChange,
}: PoolProps & { tags: string[]; onChange: (tags: string[]) => void }) {
  const id = useId();
  const [dialog, setDialog] = useState<"browse" | "add">();
  const partial = tags.at(-1)?.trim() || "";
  const options = available({ library, blocked }, "tag")
    .filter(
      (p) =>
        (!partial || normalize(p.name).includes(normalize(partial))) &&
        !tags.some((t) => normalize(t) === normalize(p.name)),
    )
    .slice(0, 6);
  return (
    <div className="field tag-pool-field">
      <label htmlFor={id}>Теги · через запятую</label>
      <input
        id={id}
        value={tags.join(", ")}
        placeholder="Ужин, мультиварка"
        onChange={(e) =>
          onChange(e.target.value.split(",").map((t) => t.trimStart()))
        }
        onBlur={() =>
          onChange([...new Set(tags.map((t) => t.trim()).filter(Boolean))])
        }
      />
      <div className="pool-tag-options">
        {options.map((p) => (
          <button
            type="button"
            className="tag"
            key={p.id}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() =>
              onChange([
                ...tags.slice(0, partial ? -1 : tags.length).filter(Boolean),
                p.name,
                "",
              ])
            }
          >
            {p.name}
          </button>
        ))}
      </div>
      <div className="row">
        <button
          type="button"
          className="text-button"
          onClick={() => setDialog("browse")}
        >
          <List size={16} /> Весь пул тегов
        </button>
        <button
          type="button"
          className="text-button"
          disabled={
            !partial ||
            poolItems(library, "tag").some(
              (p) => normalize(p.name) === normalize(partial),
            )
          }
          onClick={() => setDialog("add")}
        >
          <Plus size={16} /> Добавить в пул
        </button>
      </div>
      {dialog && (
        <PoolDialog
          library={library}
          blocked={blocked}
          kind="tag"
          selected={tags}
          initialName={dialog === "add" ? partial : ""}
          onPick={(p) =>
            onChange(
              tags.some((t) => normalize(t) === normalize(p.name))
                ? tags.filter((t) => normalize(t) !== normalize(p.name))
                : [...tags.filter(Boolean), p.name],
            )
          }
          onClose={() => setDialog(undefined)}
        />
      )}
    </div>
  );
}

export function CatalogPanel({ root }: { root: Root }) {
  const [kind, setKind] = useState<PoolKind>();
  const [preview, setPreview] = useState<ReturnType<typeof poolCandidates>>();
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const blocked = blockedPoolIds(root);
  return (
    <section className="panel catalog-panel">
      <h2>Пулы тегов и продуктов</h2>
      <p>
        Общие перечни для рецептов и покупок. Расширяйте их вручную;
        произвольные названия по-прежнему разрешены.
      </p>
      <div className="row">
        <button
          type="button"
          className="secondary"
          onClick={() => setKind("tag")}
        >
          Теги · {root.library.tagPool?.length || 0}
        </button>
        <button
          type="button"
          className="secondary"
          onClick={() => setKind("product")}
        >
          Продукты · {root.library.productPool?.length || 0}
        </button>
        <button
          type="button"
          className="text-button"
          onClick={() => {
            setPreview(poolCandidates(root.library));
            setError("");
          }}
        >
          Заполнить из библиотеки
        </button>
      </div>
      <p className="caption">
        Пулы входят в синхронизацию и полную ZIP-копию. Импорт JSON сам их не
        пополняет.
      </p>
      {kind && (
        <PoolDialog
          library={root.library}
          blocked={blocked}
          kind={kind}
          manage
          onClose={() => setKind(undefined)}
        />
      )}
      {preview && (
        <Modal
          title="Наполнение пулов из библиотеки"
          onClose={() => {
            if (!pending) setPreview(undefined);
          }}
        >
          <p>
            Будут добавлены только новые названия. Синонимы не объединяются.
            Единица по умолчанию заполняется, если в библиотеке встречается
            единственный вариант.
          </p>
          <h3>Теги · {preview.tags.length}</h3>
          <div className="pool-preview">
            {preview.tags.map((p) => (
              <span className="tag" key={p.name}>
                {p.name}
              </span>
            ))}
          </div>
          <h3>Продукты · {preview.products.length}</h3>
          <div className="pool-preview">
            {preview.products.map((p) => (
              <span className="tag" key={p.name}>
                {p.name}
                {p.defaultUnit ? ` · ${p.defaultUnit}` : ""}
              </span>
            ))}
          </div>
          {preview.skipped.length > 0 && (
            <p>
              Пропущены названия длиннее 300 символов или теги с запятыми:{" "}
              {preview.skipped.length}.
            </p>
          )}
          {error && (
            <p role="alert" className="error">
              {error}
            </p>
          )}
          <div className="row">
            <button
              type="button"
              className="primary"
              disabled={
                pending || !(preview.tags.length + preview.products.length)
              }
              onClick={async () => {
                setPending(true);
                try {
                  await seedPools(preview);
                  setPreview(undefined);
                } catch (e) {
                  setError(e instanceof Error ? e.message : String(e));
                } finally {
                  setPending(false);
                }
              }}
            >
              Добавить в пулы
            </button>
            <button
              type="button"
              className="secondary"
              disabled={pending}
              onClick={() => setPreview(undefined)}
            >
              Отмена
            </button>
          </div>
        </Modal>
      )}
    </section>
  );
}
