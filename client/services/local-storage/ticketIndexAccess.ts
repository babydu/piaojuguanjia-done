/**
 * 票据索引项访问辅助。
 * 负责单条票据/恢复项与索引快照的合并规则，索引的缓存、失效与落盘时机仍由宿主决定。
 */

import type { LocalTicket, TicketIndex, TicketIndexItem } from './types';

export interface TicketIndexAccessOptions {
  /** 带初始化保证的索引读取（宿主 getTicketIndexInternal）。 */
  readIndex: () => Promise<TicketIndex>;
  /** 跳过初始化、优先命中内存缓存的索引读取（宿主 readTicketIndexRaw）。 */
  readRawIndex: () => Promise<TicketIndex>;
  /** 由完整票据生成索引项；私密票只生成占位项。 */
  createIndexItem: (ticket: LocalTicket) => TicketIndexItem;
  /** 私密票据的索引占位项，不包含标题、日期或缩略图。 */
  createPrivatePlaceholder: (ticketId: string) => TicketIndexItem;
  /** 提交一次索引变更（写内存缓存并调度落盘）。 */
  updateIndex: (index: TicketIndex) => Promise<void>;
}

/**
 * 增量恢复时添加/更新票据索引项
 * 用于备份恢复，不会覆盖较新的本地数据
 */
export async function mergeRestoredTicketIndexItem(
  options: TicketIndexAccessOptions,
  item: TicketIndexItem,
): Promise<void> {
  item = item.isPrivate ? options.createPrivatePlaceholder(item.id) : item;
  const index = await options.readIndex();

  // 检查是否已存在
  const existingIndex = index.tickets.findIndex(t => t.id === item.id);

  if (existingIndex >= 0) {
    // 已存在，比较更新时间
    const existing = index.tickets[existingIndex];
    const existingTime = new Date(existing.updatedAt || existing.createdAt).getTime();
    const newItemTime = new Date(item.updatedAt || item.createdAt).getTime();

    // 只有当新数据更新时才替换
    if (newItemTime > existingTime) {
      index.tickets[existingIndex] = item;
      await options.updateIndex(index);
    }
  } else {
    // 不存在，添加到最前面
    index.tickets.unshift(item);
    await options.updateIndex(index);
  }
}

/** 添加票据到索引：已存在则原位替换，新票据放在最前面。 */
export async function upsertTicketIndexItem(
  options: TicketIndexAccessOptions,
  ticket: LocalTicket,
): Promise<void> {
  const index = await options.readRawIndex();
  const indexItem = options.createIndexItem(ticket);

  // 检查是否已存在
  const existingIndex = index.tickets.findIndex(t => t.id === ticket.id);
  if (existingIndex >= 0) {
    index.tickets[existingIndex] = indexItem;
  } else {
    index.tickets.unshift(indexItem); // 新票据放在最前面
  }

  await options.updateIndex(index);
}

/** 从索引中移除票据。 */
export async function dropTicketIndexItem(
  options: TicketIndexAccessOptions,
  ticketId: string,
): Promise<void> {
  const index = await options.readIndex();
  index.tickets = index.tickets.filter(t => t.id !== ticketId);
  await options.updateIndex(index);
}
