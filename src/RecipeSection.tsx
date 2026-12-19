import { useId } from "react";
import type { ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { useLocalPreference } from "./preferences";
export function RecipeSection({
  title,
  preferenceKey,
  children,
  actions,
  className = "panel",
  id,
  level = 2,
}: {
  title: string;
  preferenceKey: string;
  children: ReactNode;
  actions?: ReactNode;
  className?: string;
  id?: string;
  level?: 2 | 3;
}) {
  const [open, setOpen] = useLocalPreference(preferenceKey, true, [
    true,
    false,
  ]);
  const contentId = useId();
  const Heading = level === 2 ? "h2" : "h3";
  return (
    <section className={`${className} recipe-section`} id={id}>
      <div className="section-heading">
        <Heading>
          <button
            type="button"
            className="section-toggle"
            aria-expanded={open}
            aria-controls={contentId}
            onClick={() => setOpen(!open)}
          >
            <ChevronDown size={19} aria-hidden="true" /> {title}
          </button>
        </Heading>
        {actions}
      </div>
      <div id={contentId} hidden={!open}>
        {children}
      </div>
    </section>
  );
}
export function RecipeDetails({
  summary,
  preferenceKey,
  children,
  className,
}: {
  summary: ReactNode;
  preferenceKey: string;
  children: ReactNode;
  className: string;
}) {
  const [open, setOpen] = useLocalPreference(preferenceKey, false, [
    true,
    false,
  ]);
  return (
    <details
      className={className}
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary
        onClick={(event) => {
          event.preventDefault();
          // Persist synchronously on activation; native toggle may arrive after navigation.
          setOpen(!open);
        }}
      >
        {summary}
      </summary>
      {children}
    </details>
  );
}
// Keep the original item order and step numbers, including interleaved groups.
export function RecipeGroups<T extends { id: string; groupId?: string }>({
  items,
  groups,
  preferenceKey,
  children,
}: {
  items: T[];
  groups: { id: string; title: string }[];
  preferenceKey: string;
  children: (item: T, index: number) => ReactNode;
}) {
  const segments: {
    key: string;
    groupId?: string;
    items: { item: T; index: number }[];
  }[] = [];
  items.forEach((item, index) => {
    let segment = segments.at(-1);
    if (!segment || segment.groupId !== item.groupId) {
      segment = { key: item.id, groupId: item.groupId, items: [] };
      segments.push(segment);
    }
    segment.items.push({ item, index });
  });
  return segments.map((segment) => {
    const title = groups.find((group) => group.id === segment.groupId)?.title;
    const content = segment.items.map(({ item, index }) => (
      <div key={item.id}>{children(item, index)}</div>
    ));
    return title ? (
      <RecipeSection
        key={segment.key}
        title={title}
        level={3}
        className="recipe-group"
        preferenceKey={`${preferenceKey}:group:${segment.key}`}
      >
        {content}
      </RecipeSection>
    ) : (
      <div key={segment.key}>{content}</div>
    );
  });
}
