import type { LocalCollection, LocalTag, LocalTicket, TicketIndex } from '@/services/local-storage';

export type BackupTimeRange = 'all' | 'week' | 'month' | 'quarter' | 'halfyear' | 'selected';

const BACKUP_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** 解析首页批量备份入口的明确票据 ID；格式无效时不能退化为全量备份。 */
export function parseSelectedBackupTicketIds(value: string | string[] | undefined): string[] | null {
  const raw = Array.isArray(value) ? value.join(',') : value;
  if (!raw) return null;
  const ids = [...new Set(raw.split(',').map(id => id.trim()).filter(Boolean))];
  return ids.length > 0 && ids.every(id => BACKUP_ID_PATTERN.test(id)) ? ids : null;
}

/** 按明确 ID 取票，保持用户选择顺序；缺失或不可读时必须报错而非静默漏票。 */
export function selectTicketsForBackup<T extends { id: string }>(
  items: readonly T[],
  selectedIds: readonly string[] | null,
): T[] {
  if (!selectedIds || selectedIds.length === 0) throw new Error('所选票据已失效，请返回首页重新选择');
  const byId = new Map(items.map(item => [item.id, item]));
  return selectedIds.map(id => {
    const item = byId.get(id);
    if (!item) throw new Error(`无法读取所选票据: ${id}`);
    return item;
  });
}

/**
 * 恢复范围内的票据逐一读取真实元数据，避免陈旧索引时间覆盖较新的本地数据。
 * 范围外票据仍只使用索引；串行读取可避免批量解密私密票造成内存峰值。
 */
export async function buildExistingTicketTimestampMap(
  index: TicketIndex,
  restoredIds: readonly string[],
  getTicket: (id: string) => Promise<{ updatedAt: string } | null>,
): Promise<Map<string, { updatedAt: string }>> {
  const restoredIdSet = new Set(restoredIds);
  const result = new Map<string, { updatedAt: string }>();
  for (const item of index.tickets) {
    if (!restoredIdSet.has(item.id)) {
      result.set(item.id, { updatedAt: item.updatedAt || item.createdAt });
      continue;
    }
    const existingTicket = await getTicket(item.id);
    if (!existingTicket) {
      throw new Error(item.isPrivate
        ? `无法读取现有私密票据: ${item.id}`
        : `无法读取现有票据: ${item.id}`);
    }
    result.set(item.id, { updatedAt: existingTicket.updatedAt || item.updatedAt || item.createdAt });
  }
  return result;
}

/** 明文备份只携带所选票据实际引用的合集和标签，避免范围外私密名称泄露。 */
export function scopeBackupMetadata(
  tickets: readonly LocalTicket[],
  collections: readonly LocalCollection[],
  tags: readonly LocalTag[],
): { collections: LocalCollection[]; tags: LocalTag[] } {
  const collectionIds = new Set(tickets.flatMap(ticket => ticket.collectionId ? [ticket.collectionId] : []));
  const tagNames = new Set(tickets.flatMap(ticket => ticket.tags));
  return {
    collections: collections.filter(collection => collectionIds.has(collection.id)),
    tags: tags.filter(tag => tagNames.has(tag.name)),
  };
}
