import { ChevronDown, Plus } from "lucide-react";
import type { Ingredient } from "./domain";
import { quantityText } from "./domain";

export function IngredientRow({
  ingredient,
  onAdd,
}: {
  ingredient: Ingredient;
  onAdd: () => void;
}) {
  const content = (
    <>
      <span className="ingredient-name">
        <strong>{ingredient.name}</strong>
        {ingredient.detail && <ChevronDown size={14} aria-hidden="true" />}
      </span>
      {ingredient.quantity && (
        <span className="ingredient-quantity">
          {quantityText(ingredient.quantity)}
        </span>
      )}
    </>
  );
  return (
    <div className="ingredient-row">
      {ingredient.detail ? (
        <details className="ingredient-copy">
          <summary aria-label={`Уточнение: ${ingredient.name}`}>
            {content}
          </summary>
          <p className="ingredient-note">{ingredient.detail}</p>
        </details>
      ) : (
        <div className="ingredient-copy ingredient-summary">{content}</div>
      )}
      <button
        type="button"
        className="add-circle"
        aria-label={`В покупки: ${ingredient.name}`}
        onClick={onAdd}
      >
        <Plus size={17} aria-hidden="true" />
      </button>
    </div>
  );
}
