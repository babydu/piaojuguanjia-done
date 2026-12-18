import { Platform } from 'react-native';
import * as FileSystem from 'expo-file-system/legacy';
import * as Crypto from 'expo-crypto';
import { decryptFile, encryptFile } from '@/services/security/PrivateStorageCryptoService';
import { isPrivacySessionUnlocked } from '@/services/security/PrivacySession';
import { TicketIndex, LocalTicket, LocalImage, LocalCollectionsData, LocalTagsData, DEFAULT_COLLECTIONS_DATA, DEFAULT_TAGS_DATA } from './types';
import { normalizeTagNames } from './tag-utils';
import { TICKETS_DIR, TRASH_DIR, INDEX_FILE, COLLECTIONS_FILE, TAGS_FILE, PRIVATE_META_FILE, PRIVATE_MIGRATION_FILE, RESTORE_STAGING_DIR, RESTORE_JOURNAL_FILE, isSafeRelativeImagePath, isSafeRestoreStagingRoot, isSafeTicketId, type PrivateMigration, type StagedRestoreJournal } from './storagePaths';
import { createTicketIndexItem } from './ticketIndexMapping';
import { isStagedRestoreJournal, recoverAtomicFile } from './jsonFileStore';
import { LocalTicketStorageBase } from './LocalTicketStorageBase';
import { StagedRestoreRollbackError } from './StagedRestoreRollbackError';

export abstract class LocalTicketRestoreOperations extends LocalTicketStorageBase {


  protected isSafeRestoreStagingRoot(stagingRoot: string): boolean {
    return isSafeRestoreStagingRoot(this.baseDir, stagingRoot);
  }



  protected async beginStagedRestoreInternal(): Promise<string> {
    await this.ensureInitialized();
    const existingJournal = await this.readStagedRestoreJournal();
    if (existingJournal) {
      throw new Error('存在尚未结算的恢复日志，已拒绝开始新的恢复以保护回滚原件');
    }
    const stagingRoot = `${this.baseDir}/${RESTORE_STAGING_DIR}/${Crypto.randomUUID()}`;
    await FileSystem.makeDirectoryAsync(stagingRoot, { intermediates: true });
    await this.writeJsonFile(`${this.baseDir}/${RESTORE_JOURNAL_FILE}`, {
      version: 1,
      phase: 'staging',
      stagingRoot,
      tickets: [],
      createdCollectionIds: [],
      createdTagIds: [],
      updatedAt: new Date().toISOString(),
    } satisfies StagedRestoreJournal);
    return stagingRoot;
  }



  protected async readStagedRestoreJournal(): Promise<StagedRestoreJournal | null> {
    const journalPath = `${this.baseDir}/${RESTORE_JOURNAL_FILE}`;
    const journalInfo = await FileSystem.getInfoAsync(journalPath);
    if (!journalInfo.exists) return null;
    const journal = await this.readJsonFile<StagedRestoreJournal | null>(journalPath, null);
    if (!isStagedRestoreJournal(journal)
      || !this.isSafeRestoreStagingRoot(journal.stagingRoot)) {
      throw new Error('恢复日志损坏或路径无效，已保留现场');
    }
    return journal;
  }



  protected async recordStagedRestoreSideEffectsInternal(
    stagingRoot: string,
    collectionIds: string[],
    tagIds: string[],
  ): Promise<void> {
    const journal = await this.readStagedRestoreJournal();
    if (!journal || journal.stagingRoot !== stagingRoot || journal.phase !== 'staging') {
      throw new Error('恢复日志状态无效');
    }
    await this.writeJsonFile(`${this.baseDir}/${RESTORE_JOURNAL_FILE}`, {
      ...journal,
      createdCollectionIds: [...new Set([...journal.createdCollectionIds, ...collectionIds])],
      createdTagIds: [...new Set([...journal.createdTagIds, ...tagIds])],
      updatedAt: new Date().toISOString(),
    } satisfies StagedRestoreJournal);
  }



  protected async discardStagedRestoreInternal(stagingRoot: string): Promise<void> {
    if (!this.isSafeRestoreStagingRoot(stagingRoot)) throw new Error('恢复暂存目录无效');
    const journal = await this.readStagedRestoreJournal();
    if (journal && journal.stagingRoot !== stagingRoot) throw new Error('恢复日志与暂存目录不匹配');
    await FileSystem.deleteAsync(stagingRoot, { idempotent: true });
    await FileSystem.deleteAsync(`${this.baseDir}/${RESTORE_JOURNAL_FILE}`, { idempotent: true });
  }



  /** 普通恢复失败只移除本次新建的元数据 ID，绝不按名称修改其他票据。 */
  protected async rollbackStagedRestoreInternal(stagingRoot: string): Promise<void> {
    if (!this.isSafeRestoreStagingRoot(stagingRoot)) throw new Error('恢复暂存目录无效');
    const journal = await this.readStagedRestoreJournal();
    if (!journal) {
      const stagingInfo = await FileSystem.getInfoAsync(stagingRoot);
      if (!stagingInfo.exists) return;
      throw new Error('恢复日志缺失但暂存目录仍存在，已保留现场');
    }
    if (journal.stagingRoot !== stagingRoot) throw new Error('恢复日志与暂存目录不匹配');
    await this.removeStagedRestoreSideEffects(journal);
    await this.discardStagedRestoreInternal(stagingRoot);
  }



  protected async removeStagedRestoreSideEffects(journal: StagedRestoreJournal): Promise<void> {
    if (journal.createdCollectionIds.length > 0) {
      const path = `${this.baseDir}/${COLLECTIONS_FILE}`;
      const data = await this.readJsonFile<LocalCollectionsData>(path, DEFAULT_COLLECTIONS_DATA);
      const removedIds = new Set(journal.createdCollectionIds);
      const nextCollections = data.collections.filter(collection => !removedIds.has(collection.id));
      if (nextCollections.length !== data.collections.length) {
        await this.writeJsonFile(path, { ...data, collections: nextCollections, lastUpdated: new Date().toISOString() });
      }
    }
    if (journal.createdTagIds.length > 0) {
      const path = `${this.baseDir}/${TAGS_FILE}`;
      const data = await this.readJsonFile<LocalTagsData>(path, DEFAULT_TAGS_DATA);
      const removedIds = new Set(journal.createdTagIds);
      const nextTags = data.tags.filter(tag => !removedIds.has(tag.id));
      if (nextTags.length !== data.tags.length) {
        await this.writeJsonFile(path, { ...data, tags: nextTags, lastUpdated: new Date().toISOString() });
      }
    }
  }



  protected async recoverStagedRestores(): Promise<string[] | null> {
    const journalPath = `${this.baseDir}/${RESTORE_JOURNAL_FILE}`;
    const journalInfo = await FileSystem.getInfoAsync(journalPath);
    if (!journalInfo.exists) return [];
    try {
      const journal = await this.readStagedRestoreJournal();
      if (!journal) return [];
      const activeRoot = `${this.baseDir}/${TICKETS_DIR}`;
      const previousRoot = `${journal.stagingRoot}/previous`;
      const rollbackErrors: unknown[] = [];
      for (const entry of [...journal.tickets].reverse()) {
        if (!this.isSafeTicketId(entry.ticketId)) {
          rollbackErrors.push(new Error(`恢复日志票据标识无效: ${entry.ticketId}`));
          continue;
        }
        const activeDir = `${activeRoot}/${entry.ticketId}`;
        const previousDir = `${previousRoot}/${entry.ticketId}`;
        try {
          if (entry.hadPreviousTicket) {
            const previousInfo = await FileSystem.getInfoAsync(previousDir);
            if (!previousInfo.exists) {
              rollbackErrors.push(new Error(`启动回滚原始票据缺失: ${entry.ticketId}`));
              continue;
            }
            await FileSystem.deleteAsync(activeDir, { idempotent: true });
            await FileSystem.moveAsync({ from: previousDir, to: activeDir });
          } else {
            await FileSystem.deleteAsync(activeDir, { idempotent: true });
          }
          await this.enqueuePrivateImageCacheDeletion(`${this.getPrivateCacheDir()}/active/${entry.ticketId}`);
        } catch (error) {
          rollbackErrors.push(new Error(`启动回滚票据 ${entry.ticketId} 失败: ${String(error)}`));
        }
      }
      if (rollbackErrors.length > 0) {
        console.error('[LocalStorage] 启动恢复回滚未完成，保留现场:', rollbackErrors);
        return null;
      }
      await this.removeStagedRestoreSideEffects(journal);
      const unpublishedIds = new Set(
        journal.tickets.filter(entry => !entry.hadPreviousTicket).map(entry => entry.ticketId),
      );
      if (unpublishedIds.size > 0) {
        const index = JSON.parse(JSON.stringify(await this.readTicketIndexRaw())) as TicketIndex;
        const nextTickets = index.tickets.filter(item => !unpublishedIds.has(item.id));
        if (nextTickets.length !== index.tickets.length) {
          await this.updateTicketIndexInternal({ ...index, tickets: nextTickets });
        }
      }
      await FileSystem.deleteAsync(journal.stagingRoot, { idempotent: true });
      await FileSystem.deleteAsync(journalPath, { idempotent: true });
      console.log('[LocalStorage] 已回滚中断的恢复操作:', journal.tickets.length);
      return journal.tickets.filter(entry => entry.hadPreviousTicket).map(entry => entry.ticketId);
    } catch (error) {
      console.error('[LocalStorage] 恢复日志无法安全处理，保留现场:', error);
      return null;
    }
  }



  protected async cleanupOrphanTemporaryFiles(allowRestoreStagingCleanup: boolean): Promise<void> {
    for (const location of [TICKETS_DIR, TRASH_DIR]) {
      const directory = `${this.baseDir}/${location}`;
      const dirInfo = await FileSystem.getInfoAsync(directory);
      if (!dirInfo.exists) continue;
      const ticketIds = await FileSystem.readDirectoryAsync(directory);
      for (const ticketId of ticketIds) {
        if (ticketId === INDEX_FILE || ticketId.startsWith(`${INDEX_FILE}.`)) continue;
        if (ticketId.startsWith('.') && ticketId.endsWith('.creating')) {
          await FileSystem.deleteAsync(`${directory}/${ticketId}`, { idempotent: true });
          continue;
        }
        if (ticketId.startsWith('.')) continue;
        const ticketDir = `${directory}/${ticketId}`;
        const entries = await FileSystem.readDirectoryAsync(ticketDir).catch(() => []);
        for (const entry of entries) {
          if (/\.enc\.(?:tmp|bak)$/.test(entry)) {
            await this.recoverAtomicFile(`${ticketDir}/${entry.replace(/\.(?:tmp|bak)$/, '')}`);
            continue;
          }
          if (/^\..*\.plain$/.test(entry) || entry.endsWith('.migrating') || entry.endsWith('.migrating.enc')) {
            await FileSystem.deleteAsync(`${ticketDir}/${entry}`, { idempotent: true });
          }
        }
      }
    }
    if (!allowRestoreStagingCleanup) return;
    const stagingBase = `${this.baseDir}/${RESTORE_STAGING_DIR}`;
    const stagingInfo = await FileSystem.getInfoAsync(stagingBase);
    if (!stagingInfo.exists) return;
    for (const entry of await FileSystem.readDirectoryAsync(stagingBase)) {
      if (!/^[\w-]+$/.test(entry)) continue;
      await FileSystem.deleteAsync(`${stagingBase}/${entry}`, { idempotent: true });
    }
  }



  protected async writePrivateMigration(directory: string, migration: PrivateMigration): Promise<void> {
    await this.writeJsonFile(`${directory}/${PRIVATE_MIGRATION_FILE}`, migration);
  }



  protected async finalizePrivateMigration(directory: string, migration: PrivateMigration): Promise<void> {
    await Promise.all(migration.sourcePaths.map(path => FileSystem.deleteAsync(path, { idempotent: true })));
    await FileSystem.deleteAsync(`${directory}/${PRIVATE_MIGRATION_FILE}`, { idempotent: true });
  }



  protected async recoverPrivateMigrations(): Promise<string[]> {
    const ticketsDir = `${this.baseDir}/${TICKETS_DIR}`;
    const recoveredTicketIds: string[] = [];
    const ticketIds = await FileSystem.readDirectoryAsync(ticketsDir);
    for (const ticketId of ticketIds) {
      if (ticketId === INDEX_FILE || ticketId.startsWith('.')) continue;
      const directory = `${ticketsDir}/${ticketId}`;
      const migration = await this.readJsonFile<PrivateMigration | null>(`${directory}/${PRIVATE_MIGRATION_FILE}`, null);
      if (!migration) continue;

      const encryptedMeta = await FileSystem.getInfoAsync(`${directory}/${PRIVATE_META_FILE}`);
      const committed = migration.targetPrivate ? encryptedMeta.exists : !encryptedMeta.exists;
      // committed 时新状态已生效：preparedPaths 中的最终产物（.enc 密文等）是当前有效数据，
      // 只能清理 .migrating* 中间残留；未 committed 时旧态文件仍是权威，preparedPaths 全部可删。
      const paths = committed
        ? [
            ...migration.sourcePaths,
            ...migration.preparedPaths.filter(path => /\.migrating(?:\.enc)?$/.test(path)),
          ]
        : migration.preparedPaths;
      await Promise.all(paths.map(path => FileSystem.deleteAsync(path, { idempotent: true })));
      await FileSystem.deleteAsync(`${directory}/${PRIVATE_MIGRATION_FILE}`, { idempotent: true });
      recoveredTicketIds.push(ticketId);
    }
    return recoveredTicketIds;
  }



  protected async migratePrivateTicket(directory: string, ticket: LocalTicket): Promise<{ ticket: LocalTicket; migration: PrivateMigration }> {
    const images: LocalImage[] = [];
    const sourcePaths: string[] = [];
    for (const image of ticket.images) {
      if (!image.localPath.endsWith('.enc') && this.isSafeRelativeImagePath(image.localPath)) {
        sourcePaths.push(`${directory}/${image.localPath}`);
      }
      if (image.thumbnailPath && this.isSafeRelativeImagePath(image.thumbnailPath) && !image.thumbnailPath.endsWith('.enc')) {
        sourcePaths.push(`${directory}/${image.thumbnailPath}`);
      }
    }
    const preparedPaths = sourcePaths.flatMap(path => [`${path}.migrating.enc`, `${path}.enc`]);
    const migration: PrivateMigration = { targetPrivate: true, sourcePaths, preparedPaths };
    await this.writePrivateMigration(directory, migration);
    for (const image of ticket.images) {
      const nextImage = { ...image };
      if (!image.localPath.endsWith('.enc') && this.isSafeRelativeImagePath(image.localPath)) {
        const sourcePath = `${directory}/${image.localPath}`;
        const temporaryPath = `${sourcePath}.migrating.enc`;
        await encryptFile(sourcePath, temporaryPath);
        nextImage.localPath = `${image.localPath}.enc`;
      }
      if (image.thumbnailPath && this.isSafeRelativeImagePath(image.thumbnailPath) && !image.thumbnailPath.endsWith('.enc')) {
        const thumbSource = `${directory}/${image.thumbnailPath}`;
        const thumbTemp = `${thumbSource}.migrating.enc`;
        await encryptFile(thumbSource, thumbTemp);
        nextImage.thumbnailPath = `${image.thumbnailPath}.enc`;
      } else if (image.thumbnailPath && !this.isSafeRelativeImagePath(image.thumbnailPath)) {
        nextImage.thumbnailPath = undefined;
      }
      images.push(nextImage);
    }
    for (const sourcePath of sourcePaths) {
      const temporaryPath = `${sourcePath}.migrating.enc`;
      await FileSystem.moveAsync({ from: temporaryPath, to: temporaryPath.replace(/\.migrating\.enc$/, '.enc') });
    }
    return { ticket: { ...ticket, images }, migration };
  }



  protected async migratePublicTicket(directory: string, ticket: LocalTicket): Promise<{ ticket: LocalTicket; migration: PrivateMigration }> {
    if (!isPrivacySessionUnlocked()) {
      throw new Error('隐私会话已锁定，无法将私密票据转为公开');
    }
    const images: LocalImage[] = [];
    const sourcePaths: string[] = [];
    for (const image of ticket.images) {
      if (image.localPath.endsWith('.enc') && this.isSafeRelativeImagePath(image.localPath)) {
        sourcePaths.push(`${directory}/${image.localPath}`);
      }
      if (image.thumbnailPath?.endsWith('.enc') && this.isSafeRelativeImagePath(image.thumbnailPath)) {
        sourcePaths.push(`${directory}/${image.thumbnailPath}`);
      }
    }
    // 同时记录临时路径和最终明文路径：提交前崩溃或会话锁定时可彻底清理明文副本。
    const preparedPaths = sourcePaths.flatMap(path => {
      const targetPath = path.replace(/\.enc$/, '');
      return [`${targetPath}.migrating`, targetPath];
    });
    const migration: PrivateMigration = { targetPrivate: false, sourcePaths, preparedPaths };
    await this.writePrivateMigration(directory, migration);
    try {
      for (const image of ticket.images) {
        const nextImage = { ...image };
        if (image.localPath.endsWith('.enc') && this.isSafeRelativeImagePath(image.localPath)) {
          const sourcePath = `${directory}/${image.localPath}`;
          const targetPath = `${directory}/${image.localPath.replace(/\.enc$/, '')}`;
          const temporaryPath = `${targetPath}.migrating`;
          await decryptFile(sourcePath, temporaryPath);
          if (!isPrivacySessionUnlocked()) {
            throw new Error('隐私会话已锁定，已取消私密转公开操作');
          }
          nextImage.localPath = image.localPath.replace(/\.enc$/, '');
        }
        if (image.thumbnailPath?.endsWith('.enc') && this.isSafeRelativeImagePath(image.thumbnailPath)) {
          const thumbSource = `${directory}/${image.thumbnailPath}`;
          const thumbTarget = `${directory}/${image.thumbnailPath.replace(/\.enc$/, '')}`;
          const thumbTemp = `${thumbTarget}.migrating`;
          await decryptFile(thumbSource, thumbTemp);
          if (!isPrivacySessionUnlocked()) {
            throw new Error('隐私会话已锁定，已取消私密转公开操作');
          }
          nextImage.thumbnailPath = image.thumbnailPath.replace(/\.enc$/, '');
        } else if (image.thumbnailPath && !this.isSafeRelativeImagePath(image.thumbnailPath.replace(/\.enc$/, ''))) {
          nextImage.thumbnailPath = undefined;
        }
        images.push(nextImage);
      }
      for (const sourcePath of sourcePaths) {
        const temporaryPath = `${sourcePath.replace(/\.enc$/, '')}.migrating`;
        if (!isPrivacySessionUnlocked()) {
          throw new Error('隐私会话已锁定，已取消私密转公开操作');
        }
        await FileSystem.moveAsync({ from: temporaryPath, to: temporaryPath.replace(/\.migrating$/, '') });
      }
      if (!isPrivacySessionUnlocked()) {
        throw new Error('隐私会话已锁定，已取消私密转公开操作');
      }
      return { ticket: { ...ticket, images }, migration };
    } catch (error) {
      // 原始密文仍在 sourcePaths 中；删除所有未提交的明文临时/最终副本。
      await Promise.all(preparedPaths.map(path =>
        FileSystem.deleteAsync(path, { idempotent: true }).catch(cleanupError => {
          console.error('[LocalStorage] 清理未提交的私密转公开文件失败:', path, cleanupError);
        }),
      ));
      throw error;
    }
  }



  protected async publishStagedRestoresInternal(stagingRoot: string, ticketIds: string[]): Promise<void> {
    await this.ensureInitialized();
    if (Platform.OS === 'web') return;
    const journal = await this.readStagedRestoreJournal();
    if (journal && journal.stagingRoot !== stagingRoot) throw new Error('恢复日志与暂存目录不匹配');
    if (ticketIds.length === 0) {
      if (journal) await this.discardStagedRestoreInternal(stagingRoot);
      return;
    }

    const activeRoot = `${this.baseDir}/${TICKETS_DIR}`;
    const previousRoot = `${stagingRoot}/previous`;
    const originalIndex = JSON.parse(JSON.stringify(await this.getTicketIndexInternal())) as TicketIndex;
    const nextIndex = JSON.parse(JSON.stringify(originalIndex)) as TicketIndex;
    const replacedTicketIds = new Set<string>();
    const entries: StagedRestoreJournal['tickets'] = [];

    await FileSystem.makeDirectoryAsync(previousRoot, { intermediates: true });
    try {
      for (const ticketId of ticketIds) {
        if (!this.isSafeTicketId(ticketId)) throw new Error(`票据标识无效: ${ticketId}`);
        const stagedInfo = await FileSystem.getInfoAsync(`${stagingRoot}/${ticketId}`);
        if (!stagedInfo.exists) throw new Error(`暂存票据缺失: ${ticketId}`);
        const activeInfo = await FileSystem.getInfoAsync(`${activeRoot}/${ticketId}`);
        entries.push({ ticketId, hadPreviousTicket: activeInfo.exists });
      }
      if (journal) {
        await this.writeJsonFile(`${this.baseDir}/${RESTORE_JOURNAL_FILE}`, {
          ...journal,
          phase: 'publishing',
          tickets: entries,
          updatedAt: new Date().toISOString(),
        } satisfies StagedRestoreJournal);
      }

      for (const entry of entries) {
        const { ticketId, hadPreviousTicket } = entry;
        const stagedDir = `${stagingRoot}/${ticketId}`;
        const activeDir = `${activeRoot}/${ticketId}`;
        const previousDir = `${previousRoot}/${ticketId}`;
        if (hadPreviousTicket) {
          await FileSystem.moveAsync({ from: activeDir, to: previousDir });
          replacedTicketIds.add(ticketId);
        }
        await FileSystem.moveAsync({ from: stagedDir, to: activeDir });
        // 恢复可能覆盖同名密文图片；旧明文缓存必须失效，否则解锁态会展示恢复前图片。
        await this.enqueuePrivateImageCacheDeletion(`${this.getPrivateCacheDir()}/active/${ticketId}`);

        let ticket = await this.readTicketMetadata(activeDir);
        if (!ticket) throw new Error(`恢复票据元数据无效: ${ticketId}`);
        const normalizedTags = normalizeTagNames(ticket.tags);
        if (normalizedTags.join('\u0000') !== ticket.tags.join('\u0000')) {
          ticket.tags = normalizedTags;
          await this.writeTicketMetadata(activeDir, ticket);
        }
        ticket = await this.ensurePublicThumbnail(activeDir, ticket);
        const indexItem = this.createTicketIndexItem(ticket);
        const existingIndex = nextIndex.tickets.findIndex(item => item.id === ticketId);
        if (existingIndex >= 0) nextIndex.tickets[existingIndex] = indexItem;
        else nextIndex.tickets.unshift(indexItem);
      }

      await this.updateTicketIndexInternal(nextIndex);
      await this.rebuildTagCounts();
      await this.flushTicketIndexInternal();
      if (journal) await FileSystem.deleteAsync(`${this.baseDir}/${RESTORE_JOURNAL_FILE}`, { idempotent: true });
    } catch (error) {
      const rollbackErrors: unknown[] = [];
      // 使用本次发布实际写入的日志快照，不能使用发布前 tickets=[] 的旧 journal。
      const journalEntries = new Map(entries.map(entry => [entry.ticketId, entry]));
      const rollbackIds = entries.map(entry => entry.ticketId).reverse();
      for (const ticketId of rollbackIds) {
        const activeDir = `${activeRoot}/${ticketId}`;
        const previousDir = `${previousRoot}/${ticketId}`;
        const hadPreviousTicket = journalEntries.get(ticketId)?.hadPreviousTicket
          ?? replacedTicketIds.has(ticketId);
        try {
          if (hadPreviousTicket) {
            const previousInfo = await FileSystem.getInfoAsync(previousDir);
            if (!previousInfo.exists) {
              if (journalEntries.has(ticketId)) continue;
              throw new Error(`原始票据备份缺失: ${ticketId}`);
            }
            await FileSystem.deleteAsync(activeDir, { idempotent: true });
            await FileSystem.moveAsync({ from: previousDir, to: activeDir });
          } else {
            await FileSystem.deleteAsync(activeDir, { idempotent: true });
          }
          await this.enqueuePrivateImageCacheDeletion(`${this.getPrivateCacheDir()}/active/${ticketId}`);
        } catch (rollbackError) {
          rollbackErrors.push(new Error(`回滚票据 ${ticketId} 失败: ${String(rollbackError)}`));
          console.error('[LocalStorage] 恢复回滚失败:', ticketId, rollbackError);
        }
      }
      // 即使目录回滚失败，也继续尝试恢复索引；全部回滚成功后保留原始异常。
      try {
        await this.updateTicketIndexInternal(originalIndex);
        await this.rebuildTagCounts();
        await this.flushTicketIndexInternal();
        if (rollbackErrors.length === 0) {
          if (journal) await this.removeStagedRestoreSideEffects(journal);
          await FileSystem.deleteAsync(stagingRoot, { idempotent: true });
          if (journal) await FileSystem.deleteAsync(`${this.baseDir}/${RESTORE_JOURNAL_FILE}`, { idempotent: true });
        }
      } catch (rollbackError) {
        rollbackErrors.push(rollbackError);
        console.error('[LocalStorage] 恢复索引或副作用回滚失败:', rollbackError);
      }
      if (rollbackErrors.length > 0) {
        throw new StagedRestoreRollbackError(stagingRoot, error, rollbackErrors);
      }
      throw error;
    }
  }
}
