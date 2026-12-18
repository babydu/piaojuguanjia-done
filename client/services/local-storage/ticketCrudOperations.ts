import { Platform } from 'react-native';
import * as FileSystem from 'expo-file-system/legacy';
import * as Crypto from 'expo-crypto';
import * as ImageManipulator from 'expo-image-manipulator';
import { encryptFile } from '@/services/security/PrivateStorageCryptoService';
import { isPrivacySessionUnlocked } from '@/services/security/PrivacySession';
import { TicketIndex, TicketIndexItem, LocalTicket, LocalImage, LocalCollectionsData, LocalTagsData, DEFAULT_COLLECTIONS_DATA, DEFAULT_TAGS_DATA, normalizeLocalTicket } from './types';
import { mergeCustomValuesForUpdate, normalizeMoneyInput, validateCustomFieldValues } from '@/services/ticket-fields/ticketFields';
import { normalizeTagNames } from './tag-utils';
import { resolveTicketTagRefs } from './tag-refs';
import { TICKETS_DIR, TRASH_DIR, IMAGES_DIR, META_FILE, COLLECTIONS_FILE, TAGS_FILE, PRIVATE_META_FILE, getFileExtension, isSafeRelativeImagePath, isSafeTicketId, type PrivateMigration } from './storagePaths';
import { createTicketIndexItem, resolveTicketMoneyForUpdate } from './ticketIndexMapping';
import { LocalTicketCollectionOperations } from './collectionOperations';
import type { BatchDeleteResult, LocalTicketCreateInput, LocalTicketUpdateInput } from './serviceContracts';

export abstract class LocalTicketCrudOperations extends LocalTicketCollectionOperations {


  protected async createTicketInternal(
    data: LocalTicketCreateInput,
    imageUris: string[]
  ): Promise<LocalTicket> {
    await this.ensureInitialized();

    // Web平台不支持文件系统
    if (Platform.OS === 'web') {
      throw new Error('Web 平台尚未提供本地票据仓库，请使用移动端保存票据');
    }

    const ticketId = Crypto.randomUUID();
    const now = new Date().toISOString();
    const settings = await this.getSettingsInternal();
    const fieldDefinitions = settings.ticketFieldDefinitions ?? [];
    const money = normalizeMoneyInput(data.amount, data.currency);
    const customFields = validateCustomFieldValues(data.customFields, fieldDefinitions);

    // 创建票据目录
    const ticketsDir = `${this.baseDir}/${TICKETS_DIR}`;
    const ticketDir = `${ticketsDir}/${ticketId}`;
    const stagingDir = `${ticketsDir}/.${ticketId}.creating`;
    const imagesDir = `${stagingDir}/${IMAGES_DIR}`;
    await FileSystem.makeDirectoryAsync(imagesDir, { intermediates: true });

    let ticket: LocalTicket;
    try {
      const images: LocalImage[] = [];
      for (let i = 0; i < imageUris.length; i++) {
        const imageUri = imageUris[i];
        const ext = this.getFileExtension(imageUri) || 'jpg';
        const fileName = `original_${i}.${ext}`;
        const localPath = `${IMAGES_DIR}/${fileName}`;
        const destPath = `${stagingDir}/${localPath}`;

        if (data.isPrivate) {
          const plainPath = `${stagingDir}/${IMAGES_DIR}/.${fileName}`;
          try {
            await FileSystem.copyAsync({ from: imageUri, to: plainPath });
            await encryptFile(plainPath, `${stagingDir}/${IMAGES_DIR}/${fileName}.enc`);
          } finally {
            await FileSystem.deleteAsync(plainPath, { idempotent: true });
          }
        } else {
          await FileSystem.copyAsync({ from: imageUri, to: destPath });
        }
        const destInfo = await FileSystem.getInfoAsync(destPath);
        const encryptedDestInfo = data.isPrivate ? await FileSystem.getInfoAsync(`${stagingDir}/${IMAGES_DIR}/${fileName}.enc`) : destInfo;
        if (!encryptedDestInfo.exists) {
          throw new Error(`图片复制失败: ${imageUri}`);
        }

        // 为公开票据的首图生成列表缩略图（最长边约 400px），列表滚动不再解码原图；
        // 私密票据保持密文原图路径，走解锁后的解密展示链路
        let thumbnailPath: string | undefined;
        if (!data.isPrivate && i === 0) {
          thumbnailPath = (await this.generateStagedThumbnail(stagingDir, IMAGES_DIR, fileName)) || undefined;
        }

        images.push({
          id: Crypto.randomUUID(),
          fileName,
          localPath: data.isPrivate ? `${localPath}.enc` : localPath,
          thumbnailPath,
          sortOrder: i,
        });
      }

      ticket = {
        id: ticketId,
        title: data.title,
        summary: data.summary,
        ocrText: data.ocrText,
        collectionId: data.collectionId,
        collectionName: data.collectionName,
        location: data.location,
        ticketDate: data.ticketDate,
        expiryDate: data.expiryDate,
        notes: data.notes,
        ...money,
        ...(Object.keys(customFields).length > 0 ? { customFields } : {}),
        isPrivate: data.isPrivate || false,
         allowLlmProcessing: data.isPrivate ? data.allowLlmProcessing === true : undefined,
         createdAt: now,
        updatedAt: now,
        images,
        tags: normalizeTagNames(data.tags),
        isCloudSynced: false,
        localPath: ticketDir,
      };

      ticket = await this.prepareTicketTagRefs(ticket);
      await this.writeTicketMetadata(stagingDir, ticket);
      await FileSystem.moveAsync({ from: stagingDir, to: ticketDir });
    } catch (error) {
      await FileSystem.deleteAsync(stagingDir, { idempotent: true });
      throw error;
    }

    // 更新索引：私密票只持久化占位项，标题、日期、合集和图片路径不落明文索引。
    const indexItem = this.createTicketIndexItem(ticket);

    const index = await this.getTicketIndexInternal();
    index.tickets.unshift(indexItem);
    await this.updateTicketIndexInternal(index);
    await this.flushTicketIndexInternal();

    // 更新标签计数
    if (ticket.tags.length > 0) {
      await this.incrementTagCounts(ticket.tags);
    }

    return ticket;
  }



  /**
   * 在暂存阶段为图片生成列表缩略图（宽度 400px、JPEG 70%）。
   * 失败时返回 null，调用方回退到原图路径，不阻塞票据创建。
   */
  protected async generateStagedThumbnail(stagingDir: string, imagesDir: string, fileName: string): Promise<string | null> {
    try {
      const sourcePath = `${stagingDir}/${imagesDir}/${fileName}`;
      const thumbFileName = `thumb_${fileName.replace(/\.[^.]+$/, '')}.jpg`;
      const thumbRelative = `${imagesDir}/${thumbFileName}`;
      const manipulated = await ImageManipulator.manipulateAsync(
        sourcePath,
        [{ resize: { width: 400 } }],
        { compress: 0.7, format: ImageManipulator.SaveFormat.JPEG },
      );
      await FileSystem.moveAsync({ from: manipulated.uri, to: `${stagingDir}/${thumbRelative}` });
      return thumbRelative;
    } catch (error) {
      console.warn('[LocalStorage] 缩略图生成失败，缩略图将回退为原图:', error);
      return null;
    }
  }



  protected async ensurePublicThumbnail(ticketDir: string, ticket: LocalTicket): Promise<LocalTicket> {
    if (ticket.isPrivate || ticket.images.length === 0) return ticket;
    const first = ticket.images[0];
    if (first.thumbnailPath && this.isSafeRelativeImagePath(first.thumbnailPath)) {
      const existing = await FileSystem.getInfoAsync(`${ticketDir}/${first.thumbnailPath}`);
      if (existing.exists) return ticket;
    }
    if (!this.isSafeRelativeImagePath(first.localPath) || first.localPath.endsWith('.enc')) return ticket;
    const fileName = first.localPath.split('/').pop();
    if (!fileName) return ticket;
    const thumbRelative = await this.generateStagedThumbnail(ticketDir, IMAGES_DIR, fileName);
    if (!thumbRelative) return ticket;
    const images = ticket.images.map((image, index) => (
      index === 0 ? { ...image, thumbnailPath: thumbRelative } : image
    ));
    const updated = { ...ticket, images };
    await this.writeTicketMetadata(ticketDir, updated);
    return updated;
  }



  protected async getTicketInternal(
    ticketId: string,
    cachedIndex?: TicketIndex,
    allowLegacyPrivateMigration = true,
  ): Promise<LocalTicket | null> {
    await this.ensureInitialized();

    // Web平台不支持文件系统
    if (Platform.OS === 'web') {
      return null;
    }

    if (!this.isSafeTicketId(ticketId)) return null;
    const ticketDir = `${this.baseDir}/${TICKETS_DIR}/${ticketId}`;
    const ticketIndex = cachedIndex ?? await this.getTicketIndexInternal();
    const indexItem = ticketIndex.tickets.find(item => item.id === ticketId);
    if (indexItem?.isPrivate && !isPrivacySessionUnlocked()) return null;
    const metaInfo = await FileSystem.getInfoAsync(`${ticketDir}/${META_FILE}`);
    const encryptedMetaInfo = await FileSystem.getInfoAsync(`${ticketDir}/${PRIVATE_META_FILE}`);
    if (!metaInfo.exists && !encryptedMetaInfo.exists) {
      return null;
    }

    const storedTicket = await this.readTicketMetadata(ticketDir);
    if (storedTicket) {
      if (storedTicket.isPrivate && !isPrivacySessionUnlocked()) return null;
      const settings = await this.getSettingsInternal();
      const ticket = normalizeLocalTicket(storedTicket, settings.ticketFieldDefinitions ?? []);
      let resolvedTicket = ticket;
      if (ticket.isPrivate && !encryptedMetaInfo.exists && allowLegacyPrivateMigration) {
        if (!isPrivacySessionUnlocked()) return null;
        const result = await this.migratePrivateTicket(ticketDir, ticket);
        await this.writeTicketMetadata(ticketDir, result.ticket);
        await this.finalizePrivateMigration(ticketDir, result.migration);
        resolvedTicket = result.ticket;
      }
      resolvedTicket.localPath = ticketDir;
      if (resolvedTicket.collectionId) {
        const collections = await this.readJsonFile<LocalCollectionsData>(
          `${this.baseDir}/${COLLECTIONS_FILE}`,
          DEFAULT_COLLECTIONS_DATA,
        );
        // 合集以合集表为准：重命名同步名称；合集已删除时清除悬空关联。
        const collection = collections.collections.find(item => item.id === resolvedTicket.collectionId);
        resolvedTicket = collection
          ? { ...resolvedTicket, collectionName: collection.name }
          : { ...resolvedTicket, collectionId: undefined, collectionName: undefined };
      } else {
        resolvedTicket = { ...resolvedTicket, collectionName: undefined };
      }
      if (!resolvedTicket.tagRefs || resolvedTicket.tagRefs.length !== resolvedTicket.tags.length) {
        const tagsData = await this.readJsonFile<LocalTagsData>(
          `${this.baseDir}/${TAGS_FILE}`,
          DEFAULT_TAGS_DATA,
        );
        const { refs } = resolveTicketTagRefs(
          resolvedTicket.tags,
          resolvedTicket.tagRefs,
          tagsData.tags,
          () => Crypto.randomUUID(),
        );
        resolvedTicket = { ...resolvedTicket, tagRefs: refs };
      }
      return resolvedTicket;
    }
    return null;
  }



  protected async getTicketsInternal(options?: {
    sortBy?: 'newest' | 'oldest';
    tagFilter?: string;
    collectionFilter?: string;
  }): Promise<TicketIndexItem[]> {
    await this.ensureInitialized();

    const index = await this.getTicketIndexInternal();
    let tickets = index.tickets.map(item => ({ ...item }));

    // 解锁后仅在内存中补全私密项；明文索引始终不保存私密标题、日期、合集或缩略图。
    if (isPrivacySessionUnlocked()) {
      for (let i = 0; i < tickets.length; i += 1) {
        if (!tickets[i].isPrivate) continue;
        const ticket = await this.getTicketInternal(tickets[i].id);
        if (ticket?.isPrivate) tickets[i] = this.createTicketIndexItem(ticket, true);
      }
    }

    // 标签/合集过滤需要完整票据数据，批量读取元数据避免 N+1 查询
    const needMetaFilter = Boolean(options?.tagFilter || options?.collectionFilter);
    const metaById = new Map<string, LocalTicket>();
    if (needMetaFilter) {
      const metas = await Promise.all(tickets.map(item => this.getTicketInternal(item.id)));
      metas.forEach((meta, i) => {
        if (meta) metaById.set(tickets[i].id, meta);
      });
    }

    // 标签过滤
    if (options?.tagFilter) {
      const tagsData = await this.getTagsInternal();
      const tagIdToName = new Map(tagsData.map(t => [t.id, t.name]));
      const tagName = tagIdToName.get(options.tagFilter);

      if (tagName) {
        tickets = tickets.filter(item => {
          const meta = metaById.get(item.id);
          return Boolean(meta && meta.tags.includes(tagName));
        });
      } else {
        // 标签ID不存在，返回空列表
        tickets = [];
      }
    }

    // 合集过滤
    if (options?.collectionFilter) {
      tickets = tickets.filter(item => {
        const meta = metaById.get(item.id);
        return Boolean(meta && meta.collectionId === options.collectionFilter);
      });
    }

    // 排序
    if (options?.sortBy === 'oldest') {
      tickets.sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());
    } else {
      tickets.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
    }

    // 修复：如果索引项缺少 isPrivate 字段，从完整票据数据中补充。
    // 会话内只执行一次（成功后置位），避免每次查询都重复读元数据并全量重写索引；
    // 修复写盘失败时保持未置位，下次查询自动重试。
    const missingPrivate = tickets.filter(t => t.isPrivate === undefined);
    if (missingPrivate.length > 0 && !this.privateFlagRepairDone) {
      const resolutions = await Promise.all(missingPrivate.map(async item => {
        const ticket = await this.getTicketInternal(item.id);
        if (ticket) return ticket.isPrivate;
        // 锁定态无法解密私密票元数据，但存在密文元数据即可判定为私密；
        // 否则索引永远无法自愈，每次列表查询都会重复扫描这批票据
        const encryptedMetaInfo = await FileSystem.getInfoAsync(
          `${this.baseDir}/${TICKETS_DIR}/${item.id}/${PRIVATE_META_FILE}`,
        );
        return encryptedMetaInfo.exists ? true : null;
      }));
      let repaired = false;
      for (let i = 0; i < missingPrivate.length; i++) {
        const isPrivate = resolutions[i];
        if (isPrivate === null) continue;
        const idx = tickets.findIndex(t => t.id === missingPrivate[i].id);
        if (idx < 0) continue;
        tickets[idx] = { ...tickets[idx], isPrivate };
        const cacheItem = index.tickets.find(t => t.id === missingPrivate[i].id);
        if (cacheItem) cacheItem.isPrivate = isPrivate;
        repaired = true;
        console.log('[LocalStorage] 已修复票据索引的 isPrivate 字段:', tickets[idx].id, isPrivate);
      }
      if (repaired) {
        await this.updateTicketIndexInternal(index);
      }
      const stillMissing = tickets.filter(t => t.isPrivate === undefined);
      this.privateFlagRepairDone = stillMissing.length === 0;
    }

    if (!isPrivacySessionUnlocked()) {
      tickets = tickets.filter(item => item.isPrivate === false);
    }

    return tickets;
  }



  protected async updateTicketInternal(
    ticketId: string,
    data: LocalTicketUpdateInput
  ): Promise<LocalTicket | null> {
    await this.ensureInitialized();

    const ticket = await this.getTicketInternal(ticketId);
    if (!ticket) {
      return null;
    }

    // 保存原始的同步状态，用于返回给调用者判断是否需要同步
    const wasSynced = ticket.isCloudSynced;
    const settings = await this.getSettingsInternal();
    const fieldDefinitions = settings.ticketFieldDefinitions ?? [];
    const money = resolveTicketMoneyForUpdate(ticket, data, normalizeMoneyInput);
    const customFields = Object.prototype.hasOwnProperty.call(data, 'customFields')
      ? mergeCustomValuesForUpdate(data.customFields, fieldDefinitions, ticket.customFields)
      : ticket.customFields;

    // 更新数据
    let updatedTicket: LocalTicket = {
      ...ticket,
      ...data,
      ...money,
      // 显式覆盖，避免 ...data 中的 null/数字金额直接进入 LocalTicket。
      amount: money.amount,
      currency: money.currency,
      customFields,
      ...(data.tags ? { tags: normalizeTagNames(data.tags) } : {}),
      id: ticket.id,
      createdAt: ticket.createdAt,
      images: ticket.images,
      updatedAt: new Date().toISOString(),
      // 显式传入 isCloudSynced 时生效，否则保留原同步状态
      isCloudSynced: data.isCloudSynced ?? wasSynced,
    };
    // ...data 可能显式携带 null；以规范化结果为准，避免把空金额键写回元数据。
    if (money.amount === undefined) delete updatedTicket.amount;
    if (money.currency === undefined) delete updatedTicket.currency;

    updatedTicket = await this.prepareTicketTagRefs(updatedTicket);
    const ticketDirectory = `${this.baseDir}/${TICKETS_DIR}/${ticketId}`;
    let migration: PrivateMigration | null = null;
    if (ticket.isPrivate !== updatedTicket.isPrivate) {
      if (ticket.isPrivate && !isPrivacySessionUnlocked()) {
        throw new Error('隐私会话已锁定，无法修改私密票据');
      }
      const result = updatedTicket.isPrivate
        ? await (async () => {
            await this.maskTicketIndexAsPrivate(ticketId);
            return this.migratePrivateTicket(ticketDirectory, updatedTicket);
          })()
        : await this.migratePublicTicket(ticketDirectory, updatedTicket);
      // 私密转公开会落盘明文图片；解密后和最终提交前必须再次确认会话仍处于解锁状态。
      if (ticket.isPrivate && !updatedTicket.isPrivate && !isPrivacySessionUnlocked()) {
        throw new Error('隐私会话已锁定，已取消私密转公开操作');
      }
      updatedTicket = result.ticket;
      migration = result.migration;
    }
    if (ticket.isPrivate && !updatedTicket.isPrivate && !isPrivacySessionUnlocked()) {
      throw new Error('隐私会话已锁定，已取消私密转公开操作');
    }
    await this.writeTicketMetadata(ticketDirectory, updatedTicket);
    if (migration) await this.finalizePrivateMigration(ticketDirectory, migration);
    if (!updatedTicket.isPrivate) {
      updatedTicket = await this.ensurePublicThumbnail(ticketDirectory, updatedTicket);
    }

    // 更新索引
    await this.addToIndex(updatedTicket);
    await this.flushTicketIndexInternal();

    if (data.tags) {
      await this.decrementTagCounts(ticket.tags);
      await this.incrementTagCounts(updatedTicket.tags);
    }

    console.log('[LocalStorage] 更新票据成功:', ticketId, '- isCloudSynced:', wasSynced);
    return updatedTicket;
  }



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



  protected async addImageToTicketInternal(ticketId: string, imageUri: string): Promise<LocalImage | null> {
    await this.ensureInitialized();

    // Web平台不支持文件系统
    if (Platform.OS === 'web') {
      return null;
    }

    const ticket = await this.getTicketInternal(ticketId);
    if (!ticket) {
      return null;
    }

    const imagesDir = `${this.baseDir}/${TICKETS_DIR}/${ticketId}/${IMAGES_DIR}`;
    const ext = this.getFileExtension(imageUri) || 'jpg';
    const fileName = `original_${Crypto.randomUUID()}.${ext}`;

    const localPath = ticket.isPrivate ? `${IMAGES_DIR}/${fileName}.enc` : `${IMAGES_DIR}/${fileName}`;
    const storedPath = `${imagesDir}/${fileName}${ticket.isPrivate ? '.enc' : ''}`;
    let metadataCommitted = false;
    try {
      if (ticket.isPrivate) {
        const temporaryPath = `${imagesDir}/.${fileName}-${Crypto.randomUUID()}.plain`;
        try {
          await FileSystem.copyAsync({ from: imageUri, to: temporaryPath });
          await encryptFile(temporaryPath, storedPath);
        } finally {
          await FileSystem.deleteAsync(temporaryPath, { idempotent: true });
        }
      } else {
        await FileSystem.copyAsync({ from: imageUri, to: storedPath });
      }

      const newImage: LocalImage = {
        id: Crypto.randomUUID(),
        fileName,
        localPath,
        sortOrder: ticket.images.length,
      };

      ticket.images.push(newImage);
      ticket.updatedAt = new Date().toISOString();

      await this.writeTicketMetadata(`${this.baseDir}/${TICKETS_DIR}/${ticketId}`, ticket);
      metadataCommitted = true;
      await this.addToIndex(ticket);
      await this.flushTicketIndexInternal();
      return newImage;
    } catch (error) {
      // 元数据尚未提交时删除孤立图片；已提交时保留文件，避免制造缺图票据。
      if (!metadataCommitted) {
        await FileSystem.deleteAsync(storedPath, { idempotent: true });
      }
      throw error;
    }
  }



  protected async removeImageFromTicketInternal(ticketId: string, imageId: string): Promise<boolean> {
    await this.ensureInitialized();

    // Web平台不支持文件系统
    if (Platform.OS === 'web') {
      return false;
    }

    let ticket = await this.getTicketInternal(ticketId);
    if (!ticket) {
      return false;
    }

    const imageIndex = ticket.images.findIndex(img => img.id === imageId);
    if (imageIndex < 0) {
      return false;
    }

    const image = ticket.images[imageIndex];

    // 先提交不包含该图片的元数据，再清理文件；写元数据失败时图片仍然可用。
    ticket.images.splice(imageIndex, 1);
    ticket.images.forEach((img, idx) => { img.sortOrder = idx; });
    ticket.updatedAt = new Date().toISOString();
    if (!ticket.isPrivate) {
      ticket = await this.ensurePublicThumbnail(`${this.baseDir}/${TICKETS_DIR}/${ticketId}`, ticket);
    }
    await this.writeTicketMetadata(`${this.baseDir}/${TICKETS_DIR}/${ticketId}`, ticket);

    // 文件清理失败只会留下无用文件，不能反向破坏已提交的票据元数据。
    const obsoletePaths = [image.localPath, image.thumbnailPath].filter(
      (path): path is string => Boolean(path && this.isSafeRelativeImagePath(path)),
    );
    await Promise.all(obsoletePaths.map(path =>
      FileSystem.deleteAsync(`${this.baseDir}/${TICKETS_DIR}/${ticketId}/${path}`, { idempotent: true })
        .catch(error => console.error('[LocalStorage] 清理已移除图片失败:', path, error)),
    ));

    // 更新索引
    await this.addToIndex(ticket);
    await this.flushTicketIndexInternal();

    return true;
  }
}
