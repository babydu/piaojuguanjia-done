/**
 * 票据元数据存储。
 * 负责明文/密文元数据的原子写入与读取，以及写盘前补齐稳定标签引用。
 * 目录与设置读取由宿主提供，本模块不持有账号或缓存状态。
 */

import * as FileSystem from 'expo-file-system/legacy';
import * as Crypto from 'expo-crypto';
import { decryptFile, encryptFile } from '@/services/security/PrivateStorageCryptoService';
import { isPrivacySessionUnlocked } from '@/services/security/PrivacySession';

import {
  DEFAULT_TAGS_DATA,
  normalizeLocalTicket,
  type LocalSettings,
  type LocalTagsData,
  type LocalTicket,
} from './types';
import { META_FILE, PRIVATE_META_FILE, TAGS_FILE } from './storagePaths';
import { resolveTicketTagRefs } from './tag-refs';

export interface TicketMetadataStoreOptions {
  getBaseDir: () => string;
  getPrivateCacheDir: () => string;
  readJson: <T>(filePath: string, defaultValue: T) => Promise<T>;
  writeJson: <T>(filePath: string, data: T) => Promise<void>;
  /** 真正的元数据写入实现；保留宿主覆写以支持故障注入。 */
  writeMetadata: (directory: string, ticket: LocalTicket) => Promise<void>;
  /** 标签引用补齐实现；保留宿主覆写以支持故障注入。 */
  prepareTagRefs: (ticket: LocalTicket, stagingRoot?: string) => Promise<LocalTicket>;
  getSettings: () => Promise<LocalSettings>;
  /** 暂存恢复期间隐式新建的标签需要先登记副作用，供回滚撤销。 */
  recordStagedRestoreSideEffects: (
    stagingRoot: string,
    collectionIds: string[],
    tagIds: string[],
  ) => Promise<void>;
}

export class TicketMetadataStore {
  private readonly options: TicketMetadataStoreOptions;

  constructor(options: TicketMetadataStoreOptions) {
    this.options = options;
  }

  async write(directory: string, ticket: LocalTicket): Promise<void> {
    if (!ticket.isPrivate) {
      await this.options.writeJson(`${directory}/${META_FILE}`, ticket);
      await FileSystem.deleteAsync(`${directory}/${PRIVATE_META_FILE}`, { idempotent: true });
      return;
    }
    const temporaryPath = `${directory}/.${META_FILE}-${Crypto.randomUUID()}.plain`;
    try {
      await this.options.writeJson(temporaryPath, ticket);
      await encryptFile(temporaryPath, `${directory}/${PRIVATE_META_FILE}`);
      await FileSystem.deleteAsync(`${directory}/${META_FILE}`, { idempotent: true });
    } finally {
      await FileSystem.deleteAsync(temporaryPath, { idempotent: true });
    }
  }

  async read(directory: string): Promise<LocalTicket | null> {
    const encryptedPath = `${directory}/${PRIVATE_META_FILE}`;
    const encryptedInfo = await FileSystem.getInfoAsync(encryptedPath);
    if (encryptedInfo.exists) {
      // 私密票据元数据只在隐私会话解锁期间解密，始终不对外提供绕过开关
      if (!isPrivacySessionUnlocked()) return null;
      const cacheDir = this.options.getPrivateCacheDir();
      const temporaryPath = `${cacheDir}/metadata/${Crypto.randomUUID()}.json`;
      await FileSystem.makeDirectoryAsync(`${cacheDir}/metadata`, { intermediates: true });
      await decryptFile(encryptedPath, temporaryPath);
      try {
        return await this.options.readJson<LocalTicket | null>(temporaryPath, null);
      } finally {
        await FileSystem.deleteAsync(temporaryPath, { idempotent: true });
      }
    }
    return this.options.readJson<LocalTicket | null>(`${directory}/${META_FILE}`, null);
  }

  /** 写元数据前补齐稳定标签引用，并保留标签表中零计数标签的 ID。 */
  async prepareTagRefs(ticket: LocalTicket, stagingRoot?: string): Promise<LocalTicket> {
    const tagsPath = `${this.options.getBaseDir()}/${TAGS_FILE}`;
    const data = await this.options.readJson<LocalTagsData>(tagsPath, DEFAULT_TAGS_DATA);
    const { refs } = resolveTicketTagRefs(ticket.tags, ticket.tagRefs, data.tags, () => Crypto.randomUUID());
    const createdTagIds: string[] = [];
    for (const ref of refs) {
      if (!data.tags.some(tag => tag.id === ref.id || tag.name === ref.name)) {
        data.tags.push({ id: ref.id, name: ref.name, count: 0, isCloudSynced: false });
        createdTagIds.push(ref.id);
      }
    }
    // 与显式恢复标签相同：先落日志再写活动标签表，确保发布回滚能撤销这些隐式新建项。
    if (stagingRoot && createdTagIds.length > 0) {
      await this.options.recordStagedRestoreSideEffects(stagingRoot, [], createdTagIds);
    }
    if (createdTagIds.length > 0) {
      data.lastUpdated = new Date().toISOString();
      await this.options.writeJson(tagsPath, data);
    }
    return { ...ticket, tags: refs.map(ref => ref.name), tagRefs: refs };
  }

  /** 恢复流程写元数据：先补齐标签引用，再按当前字段定义归一化。 */
  async writeRestored(directory: string, ticket: LocalTicket, stagingRoot?: string): Promise<void> {
    const prepared = await this.options.prepareTagRefs(ticket, stagingRoot);
    const settings = await this.options.getSettings();
    const normalized = normalizeLocalTicket(prepared, settings.ticketFieldDefinitions ?? []);
    await this.options.writeMetadata(directory, normalized);
  }
}
