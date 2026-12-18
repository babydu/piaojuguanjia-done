/**
 * 票据索引维护。
 * 负责索引与票据目录的核对自愈、私密票据的索引遮蔽，以及历史标签引用的存量迁移。
 * 这些流程只通过显式注入的宿主能力读写数据，不持有任何缓存状态。
 */

import * as Crypto from 'expo-crypto';
import * as FileSystem from 'expo-file-system/legacy';

import {
  DEFAULT_TAGS_DATA,
  type LocalTagsData,
  type LocalTicket,
  type TicketIndex,
  type TicketIndexItem,
} from './types';
import { INDEX_FILE, PRIVATE_META_FILE, TAGS_FILE, TICKETS_DIR, TRASH_DIR } from './storagePaths';
import { resolveTicketTagRefs } from './tag-refs';

export interface TicketIndexMaintenanceOptions {
  getBaseDir: () => string;
  readJson: <T>(filePath: string, defaultValue: T) => Promise<T>;
  writeJson: <T>(filePath: string, data: T) => Promise<void>;
  readIndexRaw: () => Promise<TicketIndex>;
  updateIndex: (index: TicketIndex) => Promise<void>;
  flushIndex: () => Promise<void>;
  readTicketMetadata: (directory: string) => Promise<LocalTicket | null>;
  writeTicketMetadata: (directory: string, ticket: LocalTicket) => Promise<void>;
  addToIndex: (ticket: LocalTicket) => Promise<void>;
  repairIndexForTicketDirectory: (ticketId: string) => Promise<void>;
  createPrivateIndexPlaceholder: (ticketId: string) => TicketIndexItem;
  createTicketIndexItem: (ticket: LocalTicket) => TicketIndexItem;
}

export class TicketIndexMaintenance {
  private readonly options: TicketIndexMaintenanceOptions;

  constructor(options: TicketIndexMaintenanceOptions) {
    this.options = options;
  }

  /** 公开转私密提交前先遮蔽明文索引；后续迁移失败也不能泄露标题、日期或缩略图。 */
  async maskAsPrivate(ticketId: string): Promise<void> {
    const index = await this.options.readIndexRaw();
    const position = index.tickets.findIndex(item => item.id === ticketId);
    const placeholder = this.options.createPrivateIndexPlaceholder(ticketId);
    if (position >= 0) index.tickets[position] = placeholder;
    else index.tickets.unshift(placeholder);
    await this.options.updateIndex(index);
    await this.options.flushIndex();
  }

  /** 根据票据目录修复索引；私密票锁定态只写不泄露内容的占位项。 */
  async repairIndexForTicketDirectory(ticketId: string): Promise<void> {
    const ticketDir = `${this.options.getBaseDir()}/${TICKETS_DIR}/${ticketId}`;
    const ticket = await this.options.readTicketMetadata(ticketDir);
    if (ticket) {
      await this.options.addToIndex(ticket);
      return;
    }

    const encryptedMeta = await FileSystem.getInfoAsync(`${ticketDir}/${PRIVATE_META_FILE}`);
    if (!encryptedMeta.exists) {
      throw new Error('票据元数据不存在或不可读');
    }

    const index = await this.options.readIndexRaw();
    const existingIndex = index.tickets.findIndex(item => item.id === ticketId);
    const placeholder = this.options.createPrivateIndexPlaceholder(ticketId);
    if (existingIndex >= 0) {
      index.tickets[existingIndex] = placeholder;
    } else {
      index.tickets.unshift(placeholder);
    }
    await this.options.updateIndex(index);
  }

  async reconcileWithDirectory(): Promise<void> {
    const baseDir = this.options.getBaseDir();
    const index = await this.options.readIndexRaw();
    const indexedIds = new Set(index.tickets.map(t => t.id));
    const ticketsDir = `${baseDir}/${TICKETS_DIR}`;
    const entries = await FileSystem.readDirectoryAsync(ticketsDir);
    const activeIds = new Set(entries.filter(id => !id.startsWith('.') && id !== INDEX_FILE));
    const missing = [...activeIds].filter(id => !indexedIds.has(id));
    // 历史索引可能没有 isPrivate；启动阶段一并修复，避免并发统计把公共票据误判为不可见。
    const missingPrivateFlags = index.tickets
      .filter(item => item.isPrivate === undefined && activeIds.has(item.id))
      .map(item => item.id);
    const encryptedMetaIds = new Set<string>();
    for (const ticketId of activeIds) {
      const encryptedMeta = await FileSystem.getInfoAsync(`${ticketsDir}/${ticketId}/${PRIVATE_META_FILE}`);
      if (encryptedMeta.exists) encryptedMetaIds.add(ticketId);
    }
    const indexById = new Map(index.tickets.map(item => [item.id, item]));
    const privacyConflicts = [...activeIds].filter(ticketId => {
      const item = indexById.get(ticketId);
      return encryptedMetaIds.has(ticketId)
        ? !item?.isPrivate
        : item?.isPrivate === true;
    });
    const repairIds = [...new Set([...missing, ...missingPrivateFlags, ...privacyConflicts])];

    // 删除操作崩溃在“目录已移入回收站、索引尚未移除”之间时，清掉幽灵索引项。
    const staleIds = index.tickets
      .map(item => item.id)
      .filter(id => !activeIds.has(id));
    if (staleIds.length > 0) {
      const remaining: TicketIndexItem[] = [];
      for (const item of index.tickets) {
        if (activeIds.has(item.id)) {
          remaining.push(item);
          continue;
        }
        const trashInfo = await FileSystem.getInfoAsync(`${baseDir}/${TRASH_DIR}/${item.id}`);
        if (trashInfo.exists) {
          console.warn('[LocalStorage] 清理已移入回收站的幽灵索引项:', item.id);
        } else {
          console.error('[LocalStorage] 索引目录与活动目录均缺失，保留索引待人工恢复:', item.id);
          remaining.push(item);
        }
      }
      index.tickets = remaining;
      await this.options.updateIndex(index);
    }

    if (repairIds.length === 0) return;
    console.log('[LocalStorage] 索引缺少票据或隐私标记，尝试自愈:', repairIds.length);
    for (const ticketId of repairIds) {
      try {
        await this.options.repairIndexForTicketDirectory(ticketId);
        console.log('[LocalStorage] 已自愈索引项:', ticketId);
      } catch (error) {
        console.error('[LocalStorage] 自愈失败:', ticketId, error);
      }
    }
  }

  /** 一次性迁移公开票据的历史名称标签；私密元数据在解锁后的写路径中迁移。 */
  async migratePublicTicketTagRefs(): Promise<void> {
    const baseDir = this.options.getBaseDir();
    const index = await this.options.readIndexRaw();
    const tagsPath = `${baseDir}/${TAGS_FILE}`;
    const data = await this.options.readJson<LocalTagsData>(tagsPath, DEFAULT_TAGS_DATA);
    let tagsChanged = false;
    let indexChanged = false;
    for (const item of index.tickets) {
      if (item.isPrivate !== false) continue;
      const directory = `${baseDir}/${TICKETS_DIR}/${item.id}`;
      const ticket = await this.options.readTicketMetadata(directory);
      if (!ticket) continue;
      const { refs, changed } = resolveTicketTagRefs(ticket.tags, ticket.tagRefs, data.tags, () => Crypto.randomUUID());
      if (!changed) continue;
      for (const ref of refs) {
        if (!data.tags.some(tag => tag.id === ref.id || tag.name === ref.name)) {
          data.tags.push({ id: ref.id, name: ref.name, count: 0, isCloudSynced: false });
          tagsChanged = true;
        }
      }
      const migrated = { ...ticket, tags: refs.map(ref => ref.name), tagRefs: refs };
      await this.options.writeTicketMetadata(directory, migrated);
      const position = index.tickets.findIndex(candidate => candidate.id === item.id);
      if (position >= 0) index.tickets[position] = this.options.createTicketIndexItem(migrated);
      indexChanged = true;
    }
    if (tagsChanged) {
      data.lastUpdated = new Date().toISOString();
      await this.options.writeJson(tagsPath, data);
    }
    if (indexChanged) await this.options.updateIndex(index);
  }
}
