import { useState } from "react";
// Device-only presentation settings. Never part of recipes, backups or cloud history.
export function useLocalPreference<T extends string | boolean>(
  key: string,
  fallback: T,
  allowed: readonly T[],
) {
  const [value, setValue] = useState<T>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(key) || "null");
      return allowed.includes(saved) ? saved : fallback;
    } catch {
      return fallback;
    }
  });
  const change = (next: T) => {
    setValue(next);
    try {
      localStorage.setItem(key, JSON.stringify(next));
    } catch {
      // A presentation preference must remain usable when storage is unavailable.
    }
  };
  return [value, change] as const;
}
