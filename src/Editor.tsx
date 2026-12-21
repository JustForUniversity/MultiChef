import { useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  Plus,
  Trash2,
  ImagePlus,
  ChevronUp,
  ChevronDown,
} from "lucide-react";
import {
  canonical,
  appendInstructions,
  newRecipe,
  quantityText,
  uid,
} from "./domain";
import type {
  Action,
  BlobRecord,
  Recipe,
  Library,
  PoolProduct,
} from "./domain";
import { db, getBlob, mutate, persistDraft } from "./store";
import { heads, isConflict } from "./replica";
import { preparePhoto } from "./photo";
import { liveQuery } from "dexie";
import type { Draft } from "./store";
import { base64 } from "./exchange";
import { Field, Modal, download } from "./ui";
import { ProductField, ProductPoolTools, TagField } from "./Pools";
import { defaultUnitText, unitFor, withDefaultUnit } from "./catalog";
type Props = {
  library: Library;
  blocked: Set<string>;
  draft: Draft;
  onClose: () => void;
  onSaved: (id: string) => void;
  run: (fn: () => Promise<void>) => Promise<void>;
  onDirty: (v: boolean) => void;
  busy: boolean;
};
function draftSignature(d: Draft) {
  return canonical({
    recipe: d.recipe,
    instructionText: d.instructionText || "",
    quantityInputs: d.quantityInputs || {},
  });
}
export function Editor({
  draft: initial,
  library,
  blocked,
  onClose,
  onSaved,
  run,
  onDirty,
  busy,
}: Props) {
  const [draft, setDraftState] = useState(initial);
  const setDraft = (update: (d: Draft) => Draft) =>
    setDraftState((d) => ({ ...update(d), editToken: uid() }));
  const ingredientAdd = useRef<HTMLButtonElement>(null);
  const [activeIngredient, setActiveIngredient] = useState<string | undefined>(
    initial.recipe.ingredients.find((i) => !i.name.trim())?.id ??
      (!initial.baseRevision ? initial.recipe.ingredients[0]?.id : undefined),
  );
  const [expanded, setExpanded] = useState<string[]>([]);
  const [draftError, setDraftError] = useState("");
  const [saving, setSaving] = useState(false);
  const [draftStatus, setDraftStatus] = useState<"saving" | "saved" | "error">(
    "saving",
  );
  const [savedToken, setSavedToken] = useState<string | undefined>();
  const [bulkOpen, setBulkOpen] = useState(!!initial.instructionText);
  const [removeGroup, setRemoveGroup] = useState<{
    kind: "ingredientGroups" | "actionGroups";
    id: string;
  }>();
  const alive = useRef(true);
  const r = draft.recipe;
  const baseline = useRef(draftSignature(initial));
  const contentSignature = draftSignature(draft);
  const dirty = contentSignature !== baseline.current;
  const latestToken = useRef(draft.editToken);
  latestToken.current = draft.editToken;
  useEffect(() => {
    onDirty(dirty);
    const before = (e: BeforeUnloadEvent) => {
      if (dirty) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", before);
    return () => window.removeEventListener("beforeunload", before);
  }, [dirty, onDirty]);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      onDirty(false);
    };
  }, [onDirty]);
  useEffect(() => {
    setDraftStatus("saving");
    persistDraft(draft)
      .then(() => {
        if (alive.current) {
          if (latestToken.current === draft.editToken) {
            setSavedToken(draft.editToken);
            setDraftStatus("saved");
            setDraftError("");
          }
          const savedHashes = new Set(draft.blobs.map((b) => b.hash));
          if (savedHashes.size)
            setDraftState((current) => {
              const remaining = current.blobs.filter(
                (b) => !savedHashes.has(b.hash),
              );
              return remaining.length === current.blobs.length
                ? current
                : { ...current, blobs: remaining };
            });
        }
      })
      .catch(() => {
        if (alive.current && latestToken.current === draft.editToken) {
          setDraftStatus("error");
          setDraftError(
            "Не удалось сохранить черновик. Сохраните рецепт или скопируйте текст перед выходом.",
          );
        }
      });
  }, [contentSignature, draft.editToken]);
  const patch = (fn: (r: Recipe) => void) =>
    setDraft((d) => {
      const next = { ...d, recipe: structuredClone(d.recipe) };
      fn(next.recipe);
      return next;
    });
  const pickIngredientProduct = (id: string, product: PoolProduct) =>
    setDraft((d) => {
      const item = d.recipe.ingredients.find((i) => i.id === id);
      if (!item) return d;
      const raw = d.quantityInputs?.[id] ?? quantityText(item.quantity);
      return {
        ...d,
        quantityInputs: {
          ...d.quantityInputs,
          [id]: defaultUnitText(raw, product.defaultUnit),
        },
        recipe: {
          ...d.recipe,
          ingredients: d.recipe.ingredients.map((i) =>
            i.id === id
              ? {
                  ...i,
                  name: product.name,
                  quantity: withDefaultUnit(raw, product.defaultUnit),
                }
              : i,
          ),
        },
      };
    });
  const close = () => {
    if (
      !dirty ||
      confirm(
        "Оставить редактор? Проверьте статус сохранения черновика перед выходом.",
      )
    )
      onClose();
  };
  const move = (kind: "ingredients" | "actions", index: number, dir: number) =>
    patch((x) => {
      const a = x[kind];
      if (index + dir >= 0 && index + dir < a.length)
        [a[index], a[index + dir]] = [a[index + dir], a[index]];
    });
  const save = async () => {
    if (saving) return;
    setSaving(true);
    const recipe = appendInstructions(
      structuredClone(r),
      draft.instructionText || "",
    );
    recipe.tags = [
      ...new Set(recipe.tags.map((t) => t.trim()).filter(Boolean)),
    ];
    try {
      await run(async () => {
        await mutate(
          (s) => {
            const old = s.library.recipes.find((x) => x.id === r.id);
            if (old?.revision !== draft.baseRevision)
              throw Error(
                "Рецепт изменился в другой вкладке. Черновик сохранён; сделайте экспорт перед повторным редактированием.",
              );
            const photoChanged = recipe.photos.some((p) => {
              const before = old?.photos.find((x) => x.id === p.id);
              return before && before.hash !== p.hash;
            });
            if (photoChanged)
              throw Error("Существующее фото не может менять содержимое");
            s.library.recipes = old
              ? s.library.recipes.map((x) => (x.id === r.id ? recipe : x))
              : [...s.library.recipes, recipe];
          },
          undefined,
          db,
          draft.blobs,
          { removeDraft: { key: draft.key, editToken: draft.editToken } },
        );
        onSaved(r.id);
      });
    } finally {
      if (alive.current) setSaving(false);
    }
  };
  const addPhoto = (file: File) =>
    run(async () => {
      const b = await preparePhoto(file);
      setDraft((d) => ({
        ...d,
        blobs: [...d.blobs, b],
        recipe: {
          ...d.recipe,
          photos: [
            ...d.recipe.photos,
            { id: uid(), hash: b.hash, mime: b.mime },
          ],
        },
      }));
    });
  return (
    <fieldset className="page editor editor-fields" disabled={saving}>
      <button className="back" onClick={close}>
        <ArrowLeft size={18} /> К рецептам
      </button>
      <div className="page-heading">
        <div>
          <p className="eyebrow">ВАША КУЛИНАРНАЯ КНИГА</p>
          <h1>{draft.baseRevision ? "Редактирование" : "Новый рецепт"}</h1>
          <p>Начните с названия. Остальное можно добавить позже.</p>
        </div>
        <button className="primary" disabled={busy} onClick={save}>
          Сохранить рецепт
        </button>
      </div>
      {draftError && (
        <div role="alert" className="error">
          {draftError}
        </div>
      )}
      <div className="editor-grid">
        <div>
          <section className="panel">
            <Field label="Название рецепта">
              <input
                autoFocus
                value={r.title}
                maxLength={300}
                placeholder="Например, гречка с грибами"
                onChange={(e) =>
                  patch((x) => {
                    x.title = e.target.value;
                  })
                }
              />
            </Field>
            <Field label="Короткое описание · необязательно">
              <textarea
                value={r.description || ""}
                placeholder="Что делает этот рецепт особенным?"
                onChange={(e) =>
                  patch((x) => {
                    x.description = e.target.value;
                  })
                }
              />
            </Field>
          </section>
          <section className="panel">
            <div className="section-heading">
              <h2>
                Ингредиенты <small>{r.ingredients.length || ""}</small>
              </h2>
              <button
                className="text-button"
                ref={ingredientAdd}
                onClick={() => {
                  const id = uid();
                  patch((x) => x.ingredients.push({ id, name: "" }));
                  setActiveIngredient(id);
                }}
              >
                <Plus size={16} /> Добавить
              </button>
            </div>
            {!r.ingredients.length && (
              <p className="muted">
                Добавьте продукты, когда захотите составить покупки.
              </p>
            )}
            {r.ingredients.map((i, index) => (
              <div
                className={`ingredient-edit${activeIngredient === i.id ? " is-open" : ""}`}
                key={i.id}
              >
                <button
                  type="button"
                  className="ingredient-editor-toggle"
                  id={`ingredient-toggle-${i.id}`}
                  aria-label={`Изменить ингредиент ${index + 1}: ${i.name || "Новый продукт"}`}
                  aria-expanded={activeIngredient === i.id}
                  aria-controls={`ingredient-editor-${i.id}`}
                  onClick={() =>
                    setActiveIngredient((current) =>
                      current === i.id ? undefined : i.id,
                    )
                  }
                >
                  <ChevronDown size={17} aria-hidden="true" />
                  <span className="ingredient-editor-name">
                    {i.name || "Новый продукт"}
                  </span>
                  <span className="ingredient-editor-quantity">
                    {draft.quantityInputs?.[i.id] ?? quantityText(i.quantity)}
                  </span>
                </button>
                {activeIngredient === i.id && (
                  <div
                    className="ingredient-edit-body"
                    id={`ingredient-editor-${i.id}`}
                  >
                    <ProductField
                      library={library}
                      blocked={blocked}
                      label={`Ингредиент ${index + 1}`}
                      value={i.name}
                      onChange={(name) =>
                        patch((x) => {
                          x.ingredients[index].name = name;
                        })
                      }
                      showTools={false}
                      autoFocus={!i.name}
                      onPick={(p) => pickIngredientProduct(i.id, p)}
                    />
                    <input
                      aria-label={`Количество ${index + 1}`}
                      placeholder={
                        unitFor(library, i.name, blocked)
                          ? `Количество · ${unitFor(library, i.name, blocked)}`
                          : "200 г / по вкусу"
                      }
                      value={
                        draft.quantityInputs?.[i.id] ?? quantityText(i.quantity)
                      }
                      onBlur={() =>
                        setDraft((d) => {
                          const quantity = d.recipe.ingredients.find(
                            (item) => item.id === i.id,
                          )?.quantity;
                          const raw =
                            d.quantityInputs?.[i.id] ?? quantityText(quantity);
                          return {
                            ...d,
                            quantityInputs: {
                              ...d.quantityInputs,
                              [i.id]: defaultUnitText(
                                raw,
                                quantity?.kind === "number"
                                  ? quantity.unit
                                  : undefined,
                              ),
                            },
                          };
                        })
                      }
                      onChange={(e) => {
                        const text = e.target.value;
                        setDraft((d) => ({
                          ...d,
                          quantityInputs: { ...d.quantityInputs, [i.id]: text },
                          recipe: {
                            ...d.recipe,
                            ingredients: d.recipe.ingredients.map((item) =>
                              item.id === i.id
                                ? {
                                    ...item,
                                    quantity: withDefaultUnit(
                                      text,
                                      unitFor(library, i.name, blocked),
                                    ),
                                  }
                                : item,
                            ),
                          },
                        }));
                      }}
                    />
                    <details className="ingredient-extra">
                      <summary
                        aria-label={`Дополнительные поля ингредиента ${index + 1}`}
                      >
                        Ещё
                      </summary>
                      <div className="ingredient-extra-fields">
                        <input
                          aria-label={`Уточнение ${index + 1}`}
                          placeholder="Уточнение"
                          value={i.detail || ""}
                          onChange={(e) =>
                            patch((x) => {
                              x.ingredients[index].detail = e.target.value;
                            })
                          }
                        />
                        <select
                          aria-label={`Группа ингредиента ${index + 1}`}
                          value={i.groupId || ""}
                          onChange={(e) =>
                            patch((x) => {
                              x.ingredients[index].groupId =
                                e.target.value || undefined;
                            })
                          }
                        >
                          <option value="">Без группы</option>
                          {r.ingredientGroups.map((g) => (
                            <option key={g.id} value={g.id}>
                              {g.title}
                            </option>
                          ))}
                        </select>
                        <div className="row ingredient-pool-actions">
                          <ProductPoolTools
                            withText
                            library={library}
                            blocked={blocked}
                            label={`Ингредиент ${index + 1}`}
                            value={i.name}
                            onPick={(p) => pickIngredientProduct(i.id, p)}
                          />
                        </div>
                        <div className="row">
                          <button
                            className="icon-button"
                            disabled={index === 0}
                            aria-label="Ингредиент выше"
                            onClick={() => move("ingredients", index, -1)}
                          >
                            <ChevronUp size={16} />
                          </button>
                          <button
                            className="icon-button"
                            disabled={index === r.ingredients.length - 1}
                            aria-label="Ингредиент ниже"
                            onClick={() => move("ingredients", index, 1)}
                          >
                            <ChevronDown size={16} />
                          </button>
                          <button
                            className="icon-button danger"
                            aria-label={`Удалить ингредиент ${index + 1}`}
                            onClick={() => {
                              patch((x) => {
                                x.ingredients.splice(index, 1);
                              });
                              const nextId =
                                r.ingredients[index + 1]?.id ??
                                r.ingredients[index - 1]?.id;
                              setActiveIngredient(nextId);
                              requestAnimationFrame(() => {
                                if (nextId)
                                  document
                                    .getElementById(
                                      `ingredient-toggle-${nextId}`,
                                    )
                                    ?.focus();
                                else ingredientAdd.current?.focus();
                              });
                            }}
                          >
                            <Trash2 size={16} />
                          </button>
                        </div>
                      </div>
                    </details>
                  </div>
                )}
              </div>
            ))}
          </section>
          <section className="panel">
            <div className="section-heading">
              <h2>
                Приготовление <small>{r.actions.length || ""}</small>
              </h2>
              <button
                className="text-button"
                onClick={() =>
                  patch((x) => x.actions.push({ id: uid(), text: "" }))
                }
              >
                <Plus size={16} /> Шаг
              </button>
            </div>
            {r.actions.map((a, index) => (
              <div className="action-edit" key={a.id}>
                <div className="step-number">{index + 1}</div>
                <div className="grow">
                  <textarea
                    aria-label={`Шаг ${index + 1}`}
                    placeholder="Что нужно сделать?"
                    value={a.text}
                    onChange={(e) =>
                      patch((x) => {
                        x.actions[index].text = e.target.value;
                      })
                    }
                  />
                  <button
                    className="text-button muted"
                    onClick={() =>
                      setExpanded((s) =>
                        s.includes(a.id)
                          ? s.filter((id) => id !== a.id)
                          : [...s, a.id],
                      )
                    }
                  >
                    {expanded.includes(a.id)
                      ? "Скрыть параметры"
                      : "Таймер, группа и зависимости"}{" "}
                    {a.timerSeconds ? `· ${a.timerSeconds / 60} мин` : ""}
                  </button>
                  {expanded.includes(a.id) && (
                    <div className="advanced">
                      <Field label="Таймер, минут">
                        <input
                          type="number"
                          min="0"
                          step="0.0166666667"
                          value={a.timerSeconds ? a.timerSeconds / 60 : ""}
                          onChange={(e) =>
                            patch((x) => {
                              x.actions[index].timerSeconds = e.target.value
                                ? Math.round(Number(e.target.value) * 60)
                                : undefined;
                            })
                          }
                        />
                      </Field>
                      <Field label="Группа">
                        <select
                          value={a.groupId || ""}
                          onChange={(e) =>
                            patch((x) => {
                              x.actions[index].groupId =
                                e.target.value || undefined;
                            })
                          }
                        >
                          <option value="">Без группы</option>
                          {r.actionGroups.map((g) => (
                            <option key={g.id} value={g.id}>
                              {g.title}
                            </option>
                          ))}
                        </select>
                      </Field>
                      <p className="muted">
                        Рекомендовать после события. Шаги остаются доступными в
                        любом порядке.
                      </p>
                      {(a.dependencies || []).map((dep, n) => (
                        <div className="row" key={n}>
                          <select
                            aria-label="Предшествующий шаг"
                            value={dep.actionId}
                            onChange={(e) =>
                              patch((x) => {
                                const d = x.actions[index].dependencies![n];
                                d.actionId = e.target.value;
                                const p = x.actions.find(
                                  (a) => a.id === d.actionId,
                                );
                                if (!p?.timerSeconds) d.event = "finish";
                              })
                            }
                          >
                            {r.actions
                              .filter((p) => p.id !== a.id)
                              .map((p) => (
                                <option key={p.id} value={p.id}>
                                  {r.actions.indexOf(p) + 1}.{" "}
                                  {p.text.slice(0, 35) || "Пустой шаг"}
                                </option>
                              ))}
                          </select>
                          <select
                            aria-label="Событие зависимости"
                            value={dep.event}
                            onChange={(e) =>
                              patch((x) => {
                                x.actions[index].dependencies![n].event = e
                                  .target.value as "start" | "finish";
                              })
                            }
                          >
                            <option value="finish">Завершение</option>
                            {r.actions.find((p) => p.id === dep.actionId)
                              ?.timerSeconds && (
                              <option value="start">Начало</option>
                            )}
                          </select>
                          <button
                            className="icon-button"
                            aria-label="Удалить зависимость"
                            onClick={() =>
                              patch((x) => {
                                x.actions[index].dependencies!.splice(n, 1);
                              })
                            }
                          >
                            <Trash2 size={15} />
                          </button>
                        </div>
                      ))}
                      {r.actions.length > 1 && (
                        <button
                          className="text-button"
                          onClick={() =>
                            patch((x) => {
                              const action = x.actions[index];
                              action.dependencies = [
                                ...(action.dependencies || []),
                                {
                                  actionId: x.actions.find(
                                    (p) => p.id !== a.id,
                                  )!.id,
                                  event: "finish",
                                },
                              ];
                            })
                          }
                        >
                          + Зависимость
                        </button>
                      )}
                    </div>
                  )}
                </div>
                <div className="vertical">
                  <button
                    className="icon-button"
                    aria-label="Шаг выше"
                    onClick={() => move("actions", index, -1)}
                  >
                    <ChevronUp size={16} />
                  </button>
                  <button
                    className="icon-button"
                    aria-label="Шаг ниже"
                    onClick={() => move("actions", index, 1)}
                  >
                    <ChevronDown size={16} />
                  </button>
                  <button
                    className="icon-button danger"
                    aria-label={`Удалить шаг ${index + 1}`}
                    onClick={() => {
                      const refs = r.actions.filter((p) =>
                        p.dependencies?.some((d) => d.actionId === a.id),
                      );
                      if (
                        !refs.length ||
                        confirm("Удалить шаг и связанные с ним зависимости?")
                      )
                        patch((x) => {
                          x.actions = x.actions
                            .filter((p) => p.id !== a.id)
                            .map((p) => ({
                              ...p,
                              dependencies: p.dependencies?.filter(
                                (d) => d.actionId !== a.id,
                              ),
                            }));
                        });
                    }}
                  >
                    <Trash2 size={16} />
                  </button>
                </div>
              </div>
            ))}
            <details
              className="bulk"
              open={bulkOpen}
              onToggle={(e) => setBulkOpen(e.currentTarget.open)}
            >
              <summary>Вставить инструкцию текстом</summary>
              <textarea
                aria-label="Текст инструкции"
                value={draft.instructionText || ""}
                onChange={(e) =>
                  setDraft((d) => ({ ...d, instructionText: e.target.value }))
                }
                placeholder="Каждая непустая строка станет шагом при сохранении рецепта."
              />
              <button
                className="secondary"
                onClick={() => {
                  setDraft((d) => ({
                    ...d,
                    recipe: appendInstructions(
                      d.recipe,
                      d.instructionText || "",
                    ),
                    instructionText: "",
                  }));
                }}
              >
                Добавить строки
              </button>
            </details>
          </section>
        </div>
        <aside>
          <section className="panel">
            <h2>Детали рецепта</h2>
            <TagField
              library={library}
              blocked={blocked}
              tags={r.tags}
              onChange={(tags) =>
                patch((x) => {
                  x.tags = tags;
                })
              }
            />
            <Field label="Источники · по одному на строку">
              <textarea
                value={r.sources.join("\n")}
                onChange={(e) =>
                  patch((x) => {
                    x.sources = e.target.value.split("\n");
                  })
                }
                onBlur={() =>
                  patch((x) => {
                    x.sources = x.sources.map((s) => s.trim()).filter(Boolean);
                  })
                }
                placeholder="Ссылка или название книги"
              />
            </Field>
            <h3>Фотографии</h3>
            <div className="photo-strip">
              {r.photos.map((p) => (
                <div key={p.id}>
                  <Photo hash={p.hash} mime={p.mime} blobs={draft.blobs} />
                  <button
                    className="icon-button danger"
                    aria-label="Удалить фото"
                    onClick={() =>
                      patch((x) => {
                        x.photos = x.photos.filter((v) => v.id !== p.id);
                      })
                    }
                  >
                    <Trash2 size={16} />
                  </button>
                </div>
              ))}
            </div>
            <label className="upload-button">
              <ImagePlus size={17} /> Добавить фото
              <input
                type="file"
                accept="image/png,image/jpeg,image/webp"
                onChange={(e) => {
                  if (e.target.files?.[0]) void addPhoto(e.target.files[0]);
                  e.target.value = "";
                }}
              />
            </label>
            <p className="caption">JPEG, PNG или WebP, до 5 МиБ.</p>
          </section>
          <section className="panel">
            <h2>Группы</h2>
            {(["ingredientGroups", "actionGroups"] as const).map((kind) => (
              <div key={kind}>
                <h3>{kind === "ingredientGroups" ? "Ингредиенты" : "Шаги"}</h3>
                {r[kind].map((g, index) => (
                  <div className="row" key={g.id}>
                    <input
                      aria-label="Название группы"
                      placeholder="Название группы"
                      value={g.title}
                      onChange={(e) =>
                        patch((x) => {
                          x[kind][index].title = e.target.value;
                        })
                      }
                    />
                    <button
                      className="icon-button danger"
                      aria-label="Удалить группу"
                      onClick={() => setRemoveGroup({ kind, id: g.id })}
                    >
                      <Trash2 size={16} />
                    </button>
                  </div>
                ))}
                <button
                  className="text-button"
                  onClick={() =>
                    patch((x) => {
                      x[kind].push({ id: uid(), title: "" });
                    })
                  }
                >
                  + Группа
                </button>
              </div>
            ))}
          </section>
          <section className="panel">
            <h2>Предыдущий опыт</h2>
            {r.notes.map((n, i) => (
              <div className="note" key={n.id}>
                <textarea
                  aria-label={`Заметка ${i + 1}`}
                  value={n.text}
                  onChange={(e) =>
                    patch((x) => {
                      x.notes[i].text = e.target.value;
                      x.notes[i].updatedAt = new Date().toISOString();
                    })
                  }
                />
                <button
                  className="text-button danger"
                  onClick={() => {
                    if (confirm("Удалить эту заметку из рецепта?"))
                      patch((x) => {
                        x.notes = x.notes.filter((v) => v.id !== n.id);
                      });
                  }}
                >
                  Удалить заметку
                </button>
              </div>
            ))}
            <button
              className="text-button"
              onClick={() =>
                patch((x) => {
                  x.notes.push({
                    id: uid(),
                    text: "",
                    createdAt: new Date().toISOString(),
                  });
                })
              }
            >
              + Наблюдение
            </button>
          </section>
          <section className="panel tip">
            <p>
              Рецепт может состоять только из названия. Сохраняйте идеи сейчас,
              уточняйте после готовки.
            </p>
            <p className="caption" role="status">
              {draftStatus === "saved" && savedToken === draft.editToken
                ? "Черновик сохранён на этом устройстве."
                : draftStatus === "error"
                  ? "Черновик пока не сохранён."
                  : "Сохраняем черновик…"}
            </p>
          </section>
        </aside>
      </div>
      <div className="editor-footer">
        <button className="secondary" onClick={close}>
          Закрыть редактор
        </button>
        <button className="primary" disabled={busy} onClick={save}>
          Сохранить рецепт
        </button>
      </div>
      <div className="row">
        <button
          className="text-button"
          onClick={() =>
            void run(async () => {
              const blobs: {
                hash: string;
                mime: string;
                dataBase64: string;
              }[] = [];
              for (const p of draft.recipe.photos) {
                const b =
                  draft.blobs.find((b) => b.hash === p.hash) ||
                  (await getBlob(p.hash));
                if (!b)
                  throw Error(
                    "Фото черновика недоступно. Скопируйте текст перед выходом.",
                  );
                if (!blobs.some((x) => x.hash === b.hash))
                  blobs.push({
                    hash: b.hash,
                    mime: b.mime,
                    dataBase64: base64(b.bytes),
                  });
              }
              download(
                "multichef-draft.json",
                JSON.stringify(
                  {
                    kind: "recipe-draft",
                    schemaVersion: 1,
                    draft: { ...draft, blobs },
                  },
                  null,
                  2,
                ),
              );
            })
          }
        >
          Скачать черновик
        </button>
        <button
          className="text-button danger"
          onClick={() => {
            if (
              confirm(
                "Удалить черновик и закрыть редактор? Сохранённый рецепт останется прежним.",
              )
            )
              void run(async () => {
                await db.drafts.delete(draft.key);
                onClose();
              });
          }}
        >
          Удалить черновик
        </button>
      </div>
      {removeGroup && (
        <Modal
          title="Удаление группы"
          onClose={() => setRemoveGroup(undefined)}
        >
          <p>
            Можно сохранить элементы без группы или удалить их вместе с группой.
            Связанные зависимости удалённых шагов также будут убраны.
          </p>
          <div className="modal-actions">
            <button
              className="secondary"
              onClick={() => {
                patch((x) => {
                  x[removeGroup.kind] = x[removeGroup.kind].filter(
                    (g) => g.id !== removeGroup.id,
                  );
                  const items =
                    removeGroup.kind === "ingredientGroups"
                      ? x.ingredients
                      : x.actions;
                  items.forEach((v) => {
                    if (v.groupId === removeGroup.id) delete v.groupId;
                  });
                });
                setRemoveGroup(undefined);
              }}
            >
              Сохранить содержимое
            </button>
            <button
              className="secondary danger"
              onClick={() => {
                patch((x) => {
                  x[removeGroup.kind] = x[removeGroup.kind].filter(
                    (g) => g.id !== removeGroup.id,
                  );
                  if (removeGroup.kind === "ingredientGroups")
                    x.ingredients = x.ingredients.filter(
                      (i) => i.groupId !== removeGroup.id,
                    );
                  else {
                    const deleted = new Set(
                      x.actions
                        .filter((a) => a.groupId === removeGroup.id)
                        .map((a) => a.id),
                    );
                    x.actions = x.actions
                      .filter((a) => !deleted.has(a.id))
                      .map((a) => ({
                        ...a,
                        dependencies: a.dependencies?.filter(
                          (d) => !deleted.has(d.actionId),
                        ),
                      }));
                  }
                });
                setRemoveGroup(undefined);
              }}
            >
              Удалить с содержимым
            </button>
          </div>
        </Modal>
      )}
    </fieldset>
  );
}
export async function openDraft(recipe?: Recipe): Promise<Draft> {
  if (recipe) {
    const state = await db.state.get("root");
    if (
      state?.replica &&
      isConflict(heads(state.replica).get(`recipe:${recipe.id}`) || [])
    )
      throw Error("Сначала разрешите конфликт рецепта");
  }
  const key = recipe?.id || "new";
  const existing = await db.drafts.get(key);
  return (
    existing || {
      key,
      recipe: recipe ? structuredClone(recipe) : newRecipe(),
      blobs: [],
      baseRevision: recipe?.revision,
    }
  );
}
const NO_BLOBS: BlobRecord[] = [];
export function Photo({
  hash,
  mime,
  blobs = NO_BLOBS,
}: {
  hash: string;
  mime: string;
  blobs?: BlobRecord[];
}) {
  const [url, setUrl] = useState("");
  useEffect(() => {
    let objectUrl = "";
    const subscription = liveQuery(
      async () => blobs.find((b) => b.hash === hash) || (await getBlob(hash)),
    ).subscribe({
      next: (b) => {
        if (objectUrl) URL.revokeObjectURL(objectUrl);
        if (b) {
          objectUrl = URL.createObjectURL(
            new Blob([new Uint8Array(b.bytes).buffer], { type: mime }),
          );
          setUrl(objectUrl);
        } else setUrl("");
      },
      error: () => setUrl(""),
    });
    return () => {
      subscription.unsubscribe();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [hash, mime, blobs]);
  return url ? (
    <img src={url} alt="Фото блюда" />
  ) : (
    <div className="photo-missing">Фото недоступно</div>
  );
}
