export interface CategoryUpdateResult {
  categories: string[];
  changed: boolean;
}

export function addCategoryToList(
  existing: string[],
  category: string
): CategoryUpdateResult {
  const trimmed = (category || '').trim();
  if (!trimmed || existing.includes(trimmed)) {
    return { categories: existing, changed: false };
  }
  return { categories: [...existing, trimmed], changed: true };
}

export function renameCategoryInList<T extends { category?: string }>(
  existing: string[],
  oldCategory: string,
  newCategory: string,
  items?: T[]
): CategoryUpdateResult {
  const trimmedNew = (newCategory || '').trim();
  if (!trimmedNew) {
    return { categories: existing, changed: false };
  }
  const idx = existing.indexOf(oldCategory);
  if (idx < 0) {
    return { categories: existing, changed: false };
  }
  const next = [...existing];
  next[idx] = trimmedNew;
  if (items) {
    for (const item of items) {
      if (item.category === oldCategory) {
        item.category = trimmedNew;
      }
    }
  }
  return { categories: next, changed: true };
}

export function removeCategoryFromList(
  existing: string[],
  category: string
): CategoryUpdateResult {
  const next = existing.filter(c => c !== category);
  return { categories: next, changed: next.length !== existing.length };
}
