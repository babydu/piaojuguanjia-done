/**
 * 票据元数据存储。
 * 负责明文/密文元数据的原子写入与读取，以及写盘前补齐稳定标签引用。
 * 目录与设置读取由宿主提供，本模块不持有账号或缓存状态。
 */

import * as FileSystem from 'expo-file-system/legacy';
import * as Crypto from 'expo-crypto';
import { decryptFile, encryptFile } from '@/services/security/PrivateStorageCryptoService';
import { isPrivacySessionUnlocked } from '@/services/security/PrivacySession';

import { type LocalSettings, type LocalTicket } from './types';
import { META_FILE, PRIVATE_META_FILE } from './storagePaths';
import { prepareTicketTagRefs, writeRestoredTicketMetadata } from './restoredTicketMetadata';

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
    return prepareTicketTagRefs(this.options, ticket, stagingRoot);
  }

  /** 恢复流程写元数据：先补齐标签引用，再按当前字段定义归一化。 */
  async writeRestored(directory: string, ticket: LocalTicket, stagingRoot?: string): Promise<void> {
    return writeRestoredTicketMetadata(this.options, directory, ticket, stagingRoot);
  }
}
