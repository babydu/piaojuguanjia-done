import type { TicketIndexItem } from './types';

export interface TicketFilterSelection {
  tagId?: string | null;
  collectionId?: string | null;
}

/** 标签与合集筛选的唯一口径；搜索结果与普通列表共用，避免两处行为漂移。 */
export function matchesTicketFilters(
  item: Pick<TicketIndexItem, 'tagRefs' | 'collectionId'>,
  filters: TicketFilterSelection,
): boolean {
  if (filters.tagId && !(item.tagRefs ?? []).some(ref => ref.id === filters.tagId)) {
    return false;
  }
  if (filters.collectionId && item.collectionId !== filters.collectionId) {
    return false;
  }
  return true;
}
