/** 本地票据存储的路径、文件名与旧恢复日志模型。 */

import { Platform } from 'react-native';
import * as FileSystem from 'expo-file-system/legacy';

export const BASE_DIR = 'TicketManager';
export const TICKETS_DIR = 'tickets';
export const TRASH_DIR = 'trash';
export const IMAGES_DIR = 'images';

export const INDEX_FILE = 'index.json';
export const META_FILE = 'meta.json';
export const COLLECTIONS_FILE = 'collections.json';
export const TAGS_FILE = 'tags.json';
export const SETTINGS_FILE = 'settings.json';
export const PRIVATE_META_FILE = 'meta.enc';
export const PRIVATE_MIGRATION_FILE = '.private-migration.json';
export const RESTORE_STAGING_DIR = 'import-staging';
export const RESTORE_JOURNAL_FILE = '.restore-journal.json';

/** 旧备份中的历史云标记，仅用于恢复兼容，不触发任何云端行为。 */
export interface LocalTicketLegacyCloudFields {
  isCloudSynced?: boolean;
  cloudId?: string;
}

export interface PrivateMigration {
  targetPrivate: boolean;
  sourcePaths: string[];
  preparedPaths: string[];
}

export interface StagedRestoreJournal {
  version: 1;
  phase: 'staging' | 'publishing';
  stagingRoot: string;
  tickets: Array<{ ticketId: string; hadPreviousTicket: boolean }>;
  createdCollectionIds: string[];
  createdTagIds: string[];
  updatedAt: string;
}

// documentDirectory 需要从 FileSystem 获取
export const getBaseDirectory = (): string => {
  // Web平台暂不支持本地文件存储
  if (Platform.OS === 'web') {
    // 返回一个占位路径，Web平台会使用localStorage或IndexedDB
    console.warn('Web平台暂不支持本地文件存储，数据将仅保存在云端');
    return '/web-placeholder';
  }

  const docDir = FileSystem.documentDirectory;
  if (!docDir) {
    throw new Error('无法获取文档目录');
  }
  // 移除尾部斜杠，在拼接时统一添加
  return docDir.endsWith('/') ? docDir.slice(0, -1) : docDir;
};

export function isSafeRelativeImagePath(imagePath: string): boolean {
  return /^images\/[\w.-]+$/.test(imagePath) && !imagePath.includes('..');
}

export function isSafeTicketId(ticketId: string): boolean {
  return /^[\w-]+$/.test(ticketId) && !ticketId.includes('..');
}

export function isSafeRestoreStagingRoot(baseDir: string, stagingRoot: string): boolean {
  const prefix = `${baseDir}/${RESTORE_STAGING_DIR}/`;
  return stagingRoot.startsWith(prefix)
    && /^[\w-]+$/.test(stagingRoot.slice(prefix.length));
}

export function getFileExtension(uri: string): string | null {
  const match = uri.match(/\.(\w+)(?:\?|$)/);
  return match ? match[1].toLowerCase() : null;
}
