
import * as Crypto from 'expo-crypto';
import { isPrivacySessionUnlocked } from '@/services/security/PrivacySession';
import { LocalCollectionsData, LocalCollection, LocalTagsData, LocalTag, DEFAULT_COLLECTIONS_DATA, DEFAULT_TAGS_DATA } from './types';
import { normalizeTagNames } from './tag-utils';
import { TICKETS_DIR, COLLECTIONS_FILE, TAGS_FILE, type LocalTicketLegacyCloudFields } from './storagePaths';
import { createTicketIndexItem } from './ticketIndexMapping';
import { LocalTicketRestoreOperations } from './restoreOperations';

export abstract class LocalTicketCollectionOperations extends LocalTicketRestoreOperations {


  protected async getCollectionsInternal(): Promise<Array<LocalCollection & { ticketCount: number }>> {
    await this.ensureInitialized();
    const collectionsPath = `${this.baseDir}/${COLLECTIONS_FILE}`;
    const data = await this.readJsonFile<LocalCollectionsData>(collectionsPath, DEFAULT_COLLECTIONS_DATA);
    const index = await this.getTicketIndexInternal();
    const privacyUnlocked = isPrivacySessionUnlocked();
    const counts = new Map<string, number>();
    for (const item of index.tickets) {
      if (!item.collectionId) continue;
      if (!privacyUnlocked && item.isPrivate !== false) continue;
      counts.set(item.collectionId, (counts.get(item.collectionId) || 0) + 1);
    }
    // 锁定态只返回公共票据实际引用的合集，避免私密合集名称通过列表或明文备份泄露。
    const visibleCollections = privacyUnlocked
      ? data.collections
      : data.collections.filter(collection => counts.has(collection.id));
    return visibleCollections.map(collection => ({
      ...collection,
      ticketCount: counts.get(collection.id) || 0,
    }));
  }



  protected async createCollectionInternal(
    name: string,
    legacyCloud?: LocalTicketLegacyCloudFields,
    stagingRoot?: string,
    preferredId?: string,
  ): Promise<LocalCollection> {
    await this.ensureInitialized();

    const collectionsPath = `${this.baseDir}/${COLLECTIONS_FILE}`;
    const data = await this.readJsonFile<LocalCollectionsData>(collectionsPath, DEFAULT_COLLECTIONS_DATA);

    const collection: LocalCollection = {
      id: preferredId || Crypto.randomUUID(),
      name,
      createdAt: new Date().toISOString(),
      isCloudSynced: legacyCloud?.isCloudSynced === true,
      ...(typeof legacyCloud?.cloudId === 'string' && legacyCloud.cloudId.length > 0 && legacyCloud.cloudId.length <= 512
        ? { cloudId: legacyCloud.cloudId }
        : {}),
    };

    if (stagingRoot) {
      await this.recordStagedRestoreSideEffectsInternal(stagingRoot, [collection.id], []);
    }
    data.collections.push(collection);
    data.lastUpdated = new Date().toISOString();
    await this.writeJsonFile(collectionsPath, data);

    return collection;
  }



  protected async updateCollectionInternal(collectionId: string, name: string): Promise<boolean> {
    await this.ensureInitialized();

    const collectionsPath = `${this.baseDir}/${COLLECTIONS_FILE}`;
    const data = await this.readJsonFile<LocalCollectionsData>(collectionsPath, DEFAULT_COLLECTIONS_DATA);

    const collection = data.collections.find(c => c.id === collectionId);
    if (!collection) {
      return false;
    }

    collection.name = name;
    data.lastUpdated = new Date().toISOString();
    await this.writeJsonFile(collectionsPath, data);

    const ticketIndex = await this.getTicketIndexInternal();
    for (const indexItem of ticketIndex.tickets) {
      const ticket = await this.getTicketInternal(indexItem.id);
      if (ticket?.collectionId === collectionId) {
        ticket.collectionName = name;
        ticket.updatedAt = new Date().toISOString();
        await this.writeTicketMetadata(`${this.baseDir}/${TICKETS_DIR}/${ticket.id}`, ticket);
        await this.addToIndex(ticket);
      }
    }
    await this.flushTicketIndexInternal();

    return true;
  }



  protected async deleteCollectionInternal(collectionId: string): Promise<boolean> {
    await this.ensureInitialized();

    const collectionsPath = `${this.baseDir}/${COLLECTIONS_FILE}`;
    const data = await this.readJsonFile<LocalCollectionsData>(collectionsPath, DEFAULT_COLLECTIONS_DATA);

    const collectionIndex = data.collections.findIndex(c => c.id === collectionId);
    if (collectionIndex < 0) {
      return false;
    }

    data.collections.splice(collectionIndex, 1);
    data.lastUpdated = new Date().toISOString();
    await this.writeJsonFile(collectionsPath, data);

    const ticketIndex = await this.getTicketIndexInternal();
    const now = new Date().toISOString();
    const privacyUnlocked = isPrivacySessionUnlocked();
    let indexChanged = false;
    for (const [position, indexItem] of ticketIndex.tickets.entries()) {
      // 索引无需解密即可解绑；私密占位项本身不含合集字段，公共索引可在这里直接清理。
      if (indexItem.collectionId === collectionId) {
        indexItem.collectionId = undefined;
        indexItem.collectionName = undefined;
        indexItem.updatedAt = now;
        indexChanged = true;
      }
      if (indexItem.isPrivate && !privacyUnlocked) continue;
      // 必须读原始元数据：getTicketInternal 会因合集表已删除而提前清空关联，
      // 导致这里无法判断是否需要把解绑结果写回票据文件。
      const ticket = await this.readTicketMetadata(`${this.baseDir}/${TICKETS_DIR}/${indexItem.id}`);
      if (!ticket || ticket.collectionId !== collectionId) continue;
      ticket.collectionId = undefined;
      ticket.collectionName = undefined;
      ticket.updatedAt = now;
      await this.writeTicketMetadata(`${this.baseDir}/${TICKETS_DIR}/${ticket.id}`, ticket);
      if (!indexItem.isPrivate) {
        ticketIndex.tickets[position] = this.createTicketIndexItem(ticket);
        indexChanged = true;
      }
    }
    if (indexChanged) await this.updateTicketIndexInternal(ticketIndex);
    await this.flushTicketIndexInternal();

    return true;
  }



  protected async getTagsInternal(): Promise<LocalTag[]> {
    await this.ensureInitialized();
    const tagsPath = `${this.baseDir}/${TAGS_FILE}`;
    const data = await this.readJsonFile<LocalTagsData>(tagsPath, DEFAULT_TAGS_DATA);
    if (isPrivacySessionUnlocked()) return data.tags.filter(tag => tag.count > 0);

    // 锁定态不通过持久化 count 泄露私密票据所属的标签使用次数。
    const index = await this.getTicketIndexInternal();
    const publicTagCounts = new Map<string, number>();
    for (const item of index.tickets) {
      if (item.isPrivate !== false) continue;
      if (item.tagRefs) {
        // 公开票据索引已带稳定标签引用，直接计数，避免每张票据一次磁盘读取。
        item.tagRefs.forEach(ref => publicTagCounts.set(ref.name, (publicTagCounts.get(ref.name) || 0) + 1));
        continue;
      }
      // 旧索引缺少 tagRefs 时才按票读取元数据，以获得权威标签统计。
      const ticket = await this.getTicketInternal(item.id);
      ticket?.tags.forEach(name => publicTagCounts.set(name, (publicTagCounts.get(name) || 0) + 1));
    }
    // 锁定态只返回公共票据实际使用的标签，避免私密标签名称通过列表或明文备份泄露。
    return data.tags
      .filter(tag => publicTagCounts.has(tag.name))
      .map(tag => ({ ...tag, count: publicTagCounts.get(tag.name) || 0 }));
  }



  protected async createTagInternal(
    name: string,
    legacyCloud?: LocalTicketLegacyCloudFields,
    preferredId?: string,
  ): Promise<LocalTag> {
    await this.ensureInitialized();
    const normalizedName = name.trim();
    if (!normalizedName) throw new Error('标签名称不能为空');
    const tagsPath = `${this.baseDir}/${TAGS_FILE}`;
    const data = await this.readJsonFile<LocalTagsData>(tagsPath, DEFAULT_TAGS_DATA);
    if (data.tags.some(tag => tag.name === normalizedName)) throw new Error('标签名称已存在');
    const tag: LocalTag = {
      id: preferredId || Crypto.randomUUID(),
      name: normalizedName,
      count: 0,
      isCloudSynced: legacyCloud?.isCloudSynced === true,
      ...(typeof legacyCloud?.cloudId === 'string' && legacyCloud.cloudId.length > 0 && legacyCloud.cloudId.length <= 512
        ? { cloudId: legacyCloud.cloudId }
        : {}),
    };
    data.tags.push(tag);
    data.lastUpdated = new Date().toISOString();
    await this.writeJsonFile(tagsPath, data);
    return tag;
  }



  /** 恢复时按名称复用完整标签表中的 ID，包括列表已隐藏的零计数标签。 */
  protected async ensureTagForRestoreInternal(
    name: string,
    legacyCloud?: LocalTicketLegacyCloudFields,
    stagingRoot?: string,
    preferredId?: string,
  ): Promise<{ tag: LocalTag; created: boolean }> {
    await this.ensureInitialized();
    const normalizedName = name.trim();
    if (!normalizedName || normalizedName.length > 200) throw new Error('标签名称无效');
    const tagsPath = `${this.baseDir}/${TAGS_FILE}`;
    const data = await this.readJsonFile<LocalTagsData>(tagsPath, DEFAULT_TAGS_DATA);
    const existing = data.tags.find(tag => tag.name === normalizedName);
    if (existing) return { tag: existing, created: false };
    const tagId = preferredId || Crypto.randomUUID();
    if (stagingRoot) {
      await this.recordStagedRestoreSideEffectsInternal(stagingRoot, [], [tagId]);
    }
    const tag = await this.createTagInternal(normalizedName, legacyCloud, tagId);
    return { tag, created: true };
  }



  /** 标签结构变更必须覆盖私密票据，锁定态禁止跳过无法读取的票。 */
  protected async requireUnlockedForPrivateTagChanges(): Promise<void> {
    await this.ensureInitialized();
    const index = await this.getTicketIndexInternal();
    if (index.tickets.some(item => item.isPrivate !== false) && !isPrivacySessionUnlocked()) {
      throw new Error('存在私密票据，请先解锁隐私箱再修改标签');
    }
  }



  protected async renameTagInternal(tagId: string, name: string): Promise<boolean> {
    await this.requireUnlockedForPrivateTagChanges();
    const normalizedName = name.trim();
    if (!normalizedName) throw new Error('标签名称不能为空');
    const tagsPath = `${this.baseDir}/${TAGS_FILE}`;
    const data = await this.readJsonFile<LocalTagsData>(tagsPath, DEFAULT_TAGS_DATA);
    const tag = data.tags.find(item => item.id === tagId);
    if (!tag) return false;
    if (data.tags.some(item => item.id !== tagId && item.name === normalizedName)) throw new Error('标签名称已存在');
    const previousName = tag.name;
    tag.name = normalizedName;
    data.lastUpdated = new Date().toISOString();
    await this.writeJsonFile(tagsPath, data);
    await this.replaceTicketTagNames(new Map([[previousName, normalizedName]]));
    await this.rebuildTagCounts();
    return true;
  }



  protected async deleteTagInternal(tagId: string): Promise<boolean> {
    await this.requireUnlockedForPrivateTagChanges();
    const tagsPath = `${this.baseDir}/${TAGS_FILE}`;
    const data = await this.readJsonFile<LocalTagsData>(tagsPath, DEFAULT_TAGS_DATA);
    const tag = data.tags.find(item => item.id === tagId);
    if (!tag) return false;
    data.tags = data.tags.filter(item => item.id !== tagId);
    data.lastUpdated = new Date().toISOString();
    await this.writeJsonFile(tagsPath, data);
    await this.replaceTicketTagNames(new Map([[tag.name, '']]));
    await this.rebuildTagCounts();
    return true;
  }



  protected async mergeTagsInternal(sourceTagIds: string[], targetTagId: string): Promise<boolean> {
    await this.requireUnlockedForPrivateTagChanges();
    const tagsPath = `${this.baseDir}/${TAGS_FILE}`;
    const data = await this.readJsonFile<LocalTagsData>(tagsPath, DEFAULT_TAGS_DATA);
    const target = data.tags.find(tag => tag.id === targetTagId);
    const sources = data.tags.filter(tag => sourceTagIds.includes(tag.id) && tag.id !== targetTagId);
    if (!target || sources.length !== sourceTagIds.filter(id => id !== targetTagId).length) return false;
    await this.replaceTicketTagNames(
      new Map(sources.map(tag => [tag.name, target.name])),
      new Map(sources.map(tag => [tag.id, target.id])),
    );
    data.tags = data.tags.filter(tag => !sourceTagIds.includes(tag.id) || tag.id === targetTagId);
    data.lastUpdated = new Date().toISOString();
    await this.writeJsonFile(tagsPath, data);
    await this.rebuildTagCounts();
    return true;
  }



  protected async replaceTicketTagNames(
    replacements: Map<string, string>,
    idReplacements?: Map<string, string>,
  ): Promise<void> {
    const index = await this.getTicketIndexInternal();
    for (const item of index.tickets) {
      const ticket = await this.getTicketInternal(item.id);
      if (!ticket) continue;
      const tags = normalizeTagNames(ticket.tags.map(tag => replacements.has(tag) ? replacements.get(tag)! : tag));
      const tagRefs = ticket.tagRefs?.flatMap(ref => {
        const replacement = replacements.get(ref.name);
        if (replacement === '') return [];
        return [{
          id: idReplacements?.get(ref.id) || ref.id,
          name: replacement ?? ref.name,
        }];
      });
      if (
        tags.join('\u0000') !== ticket.tags.join('\u0000')
        || JSON.stringify(tagRefs) !== JSON.stringify(ticket.tagRefs)
      ) {
        const updated = await this.prepareTicketTagRefs({
          ...ticket,
          tags,
          ...(tagRefs ? { tagRefs } : {}),
          updatedAt: new Date().toISOString(),
        });
        const ticketDir = `${this.baseDir}/${TICKETS_DIR}/${ticket.id}`;
        await this.writeTicketMetadata(ticketDir, updated);
        await this.addToIndex(updated);
      }
    }
    await this.flushTicketIndexInternal();
  }



  protected async rebuildTagCounts(): Promise<void> {
    const tagsPath = `${this.baseDir}/${TAGS_FILE}`;
    const data = await this.readJsonFile<LocalTagsData>(tagsPath, DEFAULT_TAGS_DATA);
    const counts = new Map<string, number>();
    for (const item of (await this.getTicketIndexInternal()).tickets) {
      const ticket = await this.getTicketInternal(item.id);
      ticket?.tags.forEach(tag => counts.set(tag, (counts.get(tag) || 0) + 1));
    }
    for (const [name, count] of counts) {
      if (!data.tags.some(tag => tag.name === name)) {
        data.tags.push({ id: Crypto.randomUUID(), name, count, isCloudSynced: false });
      }
    }
    data.tags.forEach(tag => { tag.count = counts.get(tag.name) || 0; });
    data.lastUpdated = new Date().toISOString();
    await this.writeJsonFile(tagsPath, data);
  }



  /**
   * 增加标签计数
   */
  protected async incrementTagCounts(tagNames: string[]): Promise<void> {
    const tagsPath = `${this.baseDir}/${TAGS_FILE}`;
    const data = await this.readJsonFile<LocalTagsData>(tagsPath, DEFAULT_TAGS_DATA);

    for (const name of normalizeTagNames(tagNames)) {
      const existingTag = data.tags.find(t => t.name === name);
      if (existingTag) {
        existingTag.count += 1;
      } else {
        data.tags.push({
          id: Crypto.randomUUID(),
          name,
          count: 1,
          isCloudSynced: false,
        });
      }
    }

    data.lastUpdated = new Date().toISOString();
    await this.writeJsonFile(tagsPath, data);
  }



  /**
   * 减少标签计数
   */
  protected async decrementTagCounts(tagNames: string[]): Promise<void> {
    const tagsPath = `${this.baseDir}/${TAGS_FILE}`;
    const data = await this.readJsonFile<LocalTagsData>(tagsPath, DEFAULT_TAGS_DATA);

    for (const name of normalizeTagNames(tagNames)) {
      const existingTag = data.tags.find(t => t.name === name);
      if (existingTag) {
        existingTag.count = Math.max(0, existingTag.count - 1);
      }
    }

    // 保留零计数标签以维持稳定 ID；列表查询会过滤未使用标签。
    data.lastUpdated = new Date().toISOString();
    await this.writeJsonFile(tagsPath, data);
  }
}
