import { Platform } from 'react-native';
import * as FileSystem from 'expo-file-system/legacy';
import * as Crypto from 'expo-crypto';
import { encryptFile } from '@/services/security/PrivateStorageCryptoService';
import { isPrivacySessionUnlocked } from '@/services/security/PrivacySession';
import { TicketIndex, TicketIndexItem, LocalTicket, LocalImage, LocalCollectionsData, LocalTagsData, DEFAULT_COLLECTIONS_DATA, DEFAULT_TAGS_DATA, normalizeLocalTicket } from './types';
import { mergeCustomValuesForUpdate, normalizeMoneyInput, validateCustomFieldValues } from '@/services/ticket-fields/ticketFields';
import { normalizeTagNames } from './tag-utils';
import { resolveTicketTagRefs } from './tag-refs';
import { TICKETS_DIR, IMAGES_DIR, META_FILE, COLLECTIONS_FILE, TAGS_FILE, PRIVATE_META_FILE, type PrivateMigration } from './storagePaths';
import { resolveTicketMoneyForUpdate } from './ticketIndexMapping';
import { LocalTicketThumbnailOperations } from './ticketThumbnailOperations';
import type { LocalTicketCreateInput, LocalTicketUpdateInput } from './serviceContracts';

export abstract class LocalTicketCrudOperations extends LocalTicketThumbnailOperations {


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
    includePrivatePlaceholders?: boolean;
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
      // 锁定态的私密占位项不可读取密文元数据（读取也会返回 null），避免无意义扫描。
      const metaTargets = options?.includePrivatePlaceholders && !isPrivacySessionUnlocked()
        ? tickets.filter(item => item.isPrivate !== true)
        : tickets;
      const metas = await Promise.all(metaTargets.map(item => this.getTicketInternal(item.id)));
      metas.forEach((meta, i) => {
        if (meta) metaById.set(metaTargets[i].id, meta);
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
      // 首页可显式请求保留私密占位项（仅含「私密票据」标题与锁标识，不含明文元数据）；
      // 其余调用方（备份、导出、搜索等）默认仍过滤，保持最小暴露面。
      tickets = options?.includePrivatePlaceholders
        ? tickets.filter(item => item.isPrivate !== undefined)
        : tickets.filter(item => item.isPrivate === false);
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
