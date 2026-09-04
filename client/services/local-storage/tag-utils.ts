/** Keep persisted ticket tags free of blank and duplicate values. */
export function normalizeTagNames(tagNames: readonly string[] | undefined): string[] {
  if (!tagNames) {
    return [];
  }

  return [...new Set(tagNames.map(tag => tag.trim()).filter(Boolean))];
}
