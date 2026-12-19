/**
 * 票据搜索的相关度评分。
 *
 * 纯函数、无 IO，便于在搜索服务与测试中复用。标题命中权重最高，其次标签、
 * 合集，最后才是正文/OCR/备注/自定义字段等全文命中；同分时由调用方按
 * updatedAt 倒序稳定排序。
 */

const TITLE_EXACT = 120;
const TITLE_PREFIX = 80;
const TITLE_CONTAINS = 60;
const TAG_EXACT = 45;
const TAG_PREFIX = 30;
const TAG_CONTAINS = 20;
const COLLECTION_CONTAINS = 15;
const HAYSTACK_CONTAINS = 10;

function normalize(value: string): string {
  return value.trim().toLowerCase();
}

function countOccurrences(text: string, needle: string): number {
  if (!needle) return 0;
  let count = 0;
  let cursor = text.indexOf(needle);
  while (cursor !== -1) {
    count += 1;
    cursor = text.indexOf(needle, cursor + needle.length);
  }
  return count;
}

export interface RelevanceSignals {
  keyword: string;
  title: string;
  tagNames: readonly string[];
  collectionName?: string | null;
  /** 标题/标签之外的可搜索文本；索引直接命中时可传 null。 */
  haystack?: string | null;
}

export function scoreTicketRelevance(signals: RelevanceSignals): number {
  const keyword = normalize(signals.keyword);
  if (!keyword) return 0;

  const title = normalize(signals.title);
  let score = 0;
  if (title === keyword) {
    score += TITLE_EXACT;
  } else if (title.startsWith(keyword)) {
    score += TITLE_PREFIX;
  } else if (title.includes(keyword)) {
    score += TITLE_CONTAINS;
  }
  const titleOccurrences = countOccurrences(title, keyword);
  if (titleOccurrences > 1) score += Math.min(titleOccurrences - 1, 3) * 3;

  let tagScore = 0;
  for (const name of signals.tagNames) {
    const tag = normalize(name);
    if (tag === keyword) tagScore = Math.max(tagScore, TAG_EXACT);
    else if (tag.startsWith(keyword)) tagScore = Math.max(tagScore, TAG_PREFIX);
    else if (tag.includes(keyword)) tagScore = Math.max(tagScore, TAG_CONTAINS);
  }
  score += tagScore;

  const collection = normalize(signals.collectionName ?? '');
  if (collection && collection.includes(keyword)) score += COLLECTION_CONTAINS;

  if (signals.haystack && signals.haystack.includes(keyword)) score += HAYSTACK_CONTAINS;
  return score;
}
