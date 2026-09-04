export const MAX_SUGGESTED_TAGS = 5;

const ASCII_WORD_PATTERN = /^[a-z0-9]+$/;

function tagMatchScore(text: string, tag: string): number {
  const tagLower = tag.toLowerCase();
  if (ASCII_WORD_PATTERN.test(tagLower)) {
    const escaped = tagLower.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const pattern = new RegExp(`(^|[^a-z0-9])${escaped}($|[^a-z0-9])`, 'i');
    if (!pattern.test(text)) return 0;
  } else if (!text.includes(tagLower)) {
    return 0;
  }
  return tag.length;
}

export function suggestTagsFromText(
  text: string,
  existingTags: string[],
  excludedTags: string[] = [],
  limit: number = MAX_SUGGESTED_TAGS,
): string[] {
  const normalizedText = text.toLowerCase();
  const excluded = new Set(excludedTags.map(tag => tag.trim().toLowerCase()));
  const scored: Array<{ name: string; score: number }> = [];
  for (const raw of existingTags) {
    const name = raw.trim();
    if (!name || name.length < 2 || excluded.has(name.toLowerCase())) continue;
    const score = tagMatchScore(normalizedText, name);
    if (score > 0) scored.push({ name, score });
  }
  scored.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name, 'zh'));
  return [...new Set(scored.slice(0, limit).map(item => item.name))];
}
