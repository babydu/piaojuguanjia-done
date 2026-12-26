import { Platform } from 'react-native';
import * as FileSystem from 'expo-file-system/legacy';
import * as Crypto from 'expo-crypto';
import { LocalTicket } from './types';
import { TICKETS_DIR, TRASH_DIR, META_FILE, PRIVATE_META_FILE } from './storagePaths';
import { LocalTicketCrudOperations } from './ticketCrudOperations';
import type { BatchDeleteResult } from './serviceContracts';

export abstract class LocalTicketTrashOperations extends LocalTicketCrudOperations {


  protected async deleteTicketInternal(ticketId: string): Promise<boolean> {
    await this.ensureInitialized();

    // Web平台不支持文件系统
    if (Platform.OS === 'web') {
      return false;
    }

    if (!this.isSafeTicketId(ticketId)) return false;
    const ticket = await this.getTicketInternal(ticketId);
    if (!ticket) {
      return false;
    }

    // 将票据目录移动到回收站，保留图片和元数据以支持恢复。
    const ticketDir = `${this.baseDir}/${TICKETS_DIR}/${ticketId}`;
    const trashDir = `${this.baseDir}/${TRASH_DIR}/${ticketId}`;
    const existingTrash = await FileSystem.getInfoAsync(trashDir);
    // 先提交完整的回收站元数据，再移动目录；崩溃时不会产生没有 trashedAt 的回收站项。
    const trashedTicket = { ...ticket, trashedAt: new Date().toISOString() };
    await this.writeTicketMetadata(ticketDir, trashedTicket);
    if (existingTrash.exists) {
      await FileSystem.deleteAsync(trashDir, { idempotent: true });
    }
    await FileSystem.moveAsync({ from: ticketDir, to: trashDir });

    // 目录移动是删除的提交点。此后索引/标签刷新失败不能把已删除票据误报为失败，
    // 也不能让用户重试后看到“不存在”；内存索引优先修正，磁盘刷新交给后续操作自愈。
    try {
      await this.removeFromIndex(ticketId);
      if (ticket.tags.length > 0) {
        await this.decrementTagCounts(ticket.tags);
      }
      await this.flushTicketIndexInternal();
    } catch (error) {
      if (this.ticketIndexCache) {
        this.ticketIndexCache.tickets = this.ticketIndexCache.tickets.filter(item => item.id !== ticketId);
      }
      console.error('[LocalStorage] 票据已移入回收站，但索引或标签刷新未完成:', ticketId, error);
    }
    console.log('[LocalStorage] 票据已移入回收站:', ticketId);
    return true;
  }



  /** 批量删除逐项尝试；单项失败不会阻断其余票据，也不会被误报为成功。 */
  protected async deleteTicketsInternal(ticketIds: readonly string[]): Promise<BatchDeleteResult> {
    const result: BatchDeleteResult = { succeeded: [], failed: [] };
    for (const id of new Set(ticketIds)) {
      try {
        const deleted = await this.deleteTicketInternal(id);
        if (deleted) result.succeeded.push(id);
        else result.failed.push({ id, reason: '票据不存在、无权读取或当前平台不支持删除' });
      } catch (error) {
        result.failed.push({
          id,
          reason: error instanceof Error ? error.message.slice(0, 200) : '删除失败，请重试',
        });
      }
    }
    try {
      await this.flushTicketIndexInternal();
    } catch (error) {
      console.error('[LocalStorage] 批量删除后的索引刷新未完成，内存索引已更新:', error);
    }
    return result;
  }



  protected async getTrashedTicketsInternal(): Promise<LocalTicket[]> {
    await this.ensureInitialized();
    if (Platform.OS === 'web') return [];

    const trashDir = `${this.baseDir}/${TRASH_DIR}`;
    const entries = await FileSystem.readDirectoryAsync(trashDir);
    const tickets: Array<LocalTicket | null> = await Promise.all(entries.map(async ticketId => {
      const ticketDir = `${trashDir}/${ticketId}`;
      const ticket = await this.readTicketMetadata(ticketDir);
      if (ticket) return { ...ticket, localPath: ticketDir };
      // 未解锁的私密票据：返回不泄露内容的占位，让用户知道回收站中存在私密票据
      const [encryptedMeta, plainMeta] = await Promise.all([
        FileSystem.getInfoAsync(`${ticketDir}/${PRIVATE_META_FILE}`),
        FileSystem.getInfoAsync(`${ticketDir}/${META_FILE}`),
      ]);
      if (!encryptedMeta.exists && !plainMeta.exists) return null;
      // 锁定态无法解密 trashedAt，使用元数据文件的修改时间作为保守清理依据。
      const modificationTime = 'modificationTime' in encryptedMeta ? encryptedMeta.modificationTime : undefined;
      const modifiedAt = typeof modificationTime === 'number'
        ? new Date(modificationTime).toISOString()
        : undefined;
      return {
        id: ticketId,
        title: '私密票据',
        isPrivate: true,
        images: [],
        tags: [],
        createdAt: modifiedAt || '',
        updatedAt: modifiedAt || '',
        isCloudSynced: false,
        collectionId: undefined,
        trashedAt: modifiedAt,
      };
    }));
    return tickets.filter((ticket): ticket is LocalTicket => ticket !== null)
      .sort((a, b) => new Date(b.trashedAt || 0).getTime() - new Date(a.trashedAt || 0).getTime());
  }



  protected async restoreTicketInternal(ticketId: string): Promise<boolean> {
    await this.ensureInitialized();
    if (Platform.OS === 'web') return false;

    if (!this.isSafeTicketId(ticketId)) return false;
    const trashDir = `${this.baseDir}/${TRASH_DIR}/${ticketId}`;
    const originalTicket = await this.readTicketMetadata(trashDir);
    if (!originalTicket) return false;

    const ticketDir = await this.allocateRestoredTicketDir(`${this.baseDir}/${TICKETS_DIR}`, ticketId);
    const restoredId = ticketDir.split('/').pop() || ticketId;
    let ticket: LocalTicket = {
      ...originalTicket,
      id: restoredId,
      updatedAt: new Date().toISOString(),
    };
    delete ticket.trashedAt;
    // 先提交最终 ID，再原子移动目录，消除“已移动但元数据仍是旧 ID”的崩溃窗口。
    await this.writeTicketMetadata(trashDir, ticket);
    try {
      await FileSystem.moveAsync({ from: trashDir, to: ticketDir });
    } catch (error) {
      // 移动失败时恢复回收站元数据，避免目录与元数据 ID 不一致；原件数据始终保留。
      await this.writeTicketMetadata(trashDir, originalTicket).catch(rollbackError => {
        console.error('[LocalStorage] 回收站恢复移动失败后元数据复原失败:', ticketId, rollbackError);
      });
      throw error;
    }
    if (!ticket.isPrivate) {
      ticket = await this.ensurePublicThumbnail(ticketDir, ticket);
    }
    await this.addToIndex(ticket);
    await this.incrementTagCounts(ticket.tags);
    await this.flushTicketIndexInternal();
    return true;
  }



  /** 回收站 ID 与活动票据冲突时生成新 UUID，避免 *_1 路径无法被备份/PDF 入口接受。 */
  protected async allocateRestoredTicketDir(parentDir: string, ticketId: string): Promise<string> {
    const original = `${parentDir}/${ticketId}`;
    const info = await FileSystem.getInfoAsync(original);
    if (!info.exists) return original;
    let candidate = `${parentDir}/${Crypto.randomUUID()}`;
    while ((await FileSystem.getInfoAsync(candidate)).exists) {
      candidate = `${parentDir}/${Crypto.randomUUID()}`;
    }
    return candidate;
  }



  protected async permanentlyDeleteTicketInternal(ticketId: string): Promise<boolean> {
    await this.ensureInitialized();
    if (Platform.OS === 'web') return false;
    if (!this.isSafeTicketId(ticketId)) return false;

    const trashDir = `${this.baseDir}/${TRASH_DIR}/${ticketId}`;
    const info = await FileSystem.getInfoAsync(trashDir);
    if (!info.exists) return false;

    await FileSystem.deleteAsync(trashDir, { idempotent: true });
    await this.enqueuePrivateImageCacheDeletion(`${this.getPrivateCacheDir()}/trash/${ticketId}`);
    await this.enqueuePrivateImageCacheDeletion(`${this.getPrivateCacheDir()}/active/${ticketId}`);
    return true;
  }



  protected async cleanExpiredTrashInternal(retentionDays: number = 30): Promise<number> {
    await this.ensureInitialized();
    if (Platform.OS === 'web') return 0;
    const cutoff = Date.now() - retentionDays * 24 * 60 * 60 * 1000;
    let cleaned = 0;
    for (const ticket of await this.getTrashedTicketsInternal()) {
      const trashedAt = new Date(ticket.trashedAt || ticket.updatedAt).getTime();
      if (!Number.isNaN(trashedAt) && trashedAt <= cutoff && await this.permanentlyDeleteTicketInternal(ticket.id)) cleaned += 1;
    }
    return cleaned;
  }
}
