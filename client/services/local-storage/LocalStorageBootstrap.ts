/**
 * 本地存储启动引导。
 * 负责目录创建、索引与原子文件中间态恢复、恢复日志/隐私迁移结算、索引自愈编排，
 * 以及数据文件首次初始化。所有读写能力由宿主注入，本模块不持有任何状态。
 */

import * as FileSystem from 'expo-file-system/legacy';

import {
  DEFAULT_COLLECTIONS_DATA,
  DEFAULT_LOCAL_SETTINGS,
  DEFAULT_TAGS_DATA,
  DEFAULT_TICKET_INDEX,
  type TicketIndex,
  type TicketIndexItem,
} from './types';
import { COLLECTIONS_FILE, INDEX_FILE, SETTINGS_FILE, TAGS_FILE, TICKETS_DIR, TRASH_DIR } from './storagePaths';

export interface LocalStorageBootstrapHost {
  baseDir: string;
  /** 初始化阶段内部使用的 JSON 写盘（不触发宿主初始化，避免递归）。 */
  writeJson: <T>(filePath: string, data: T) => Promise<void>;
  clearPrivateImageCache: () => Promise<void>;
  recoverIndexFile: () => Promise<void>;
  restoreCorruptIndexFromSqlite: () => Promise<void>;
  recoverAtomicFile: (filePath: string) => Promise<void>;
  recoverStagedRestores: () => Promise<string[] | null>;
  recoverPrivateMigrations: () => Promise<string[]>;
  cleanupOrphanTemporaryFiles: (allowRestoreStagingCleanup: boolean) => Promise<void>;
  repairIndexForTicketDirectory: (ticketId: string) => Promise<void>;
  migratePublicTicketTagRefs: () => Promise<void>;
  reconcileTicketIndex: () => Promise<void>;
  readIndexRaw: () => Promise<TicketIndex>;
  updateIndex: (index: TicketIndex) => Promise<void>;
  flushIndex: () => Promise<void>;
  createPrivateIndexPlaceholder: (ticketId: string) => TicketIndexItem;
}

export async function initializeLocalStorage(host: LocalStorageBootstrapHost): Promise<void> {
  // 创建基础目录
  const baseDirInfo = await FileSystem.getInfoAsync(host.baseDir);
  if (!baseDirInfo.exists) {
    await FileSystem.makeDirectoryAsync(host.baseDir, { intermediates: true });
  }

  // 创建票据目录
  const ticketsDir = `${host.baseDir}/${TICKETS_DIR}`;
  const ticketsDirInfo = await FileSystem.getInfoAsync(ticketsDir);
  if (!ticketsDirInfo.exists) {
    await FileSystem.makeDirectoryAsync(ticketsDir, { intermediates: true });
  }

  const trashDir = `${host.baseDir}/${TRASH_DIR}`;
  const trashDirInfo = await FileSystem.getInfoAsync(trashDir);
  if (!trashDirInfo.exists) {
    await FileSystem.makeDirectoryAsync(trashDir, { intermediates: true });
  }

  // 进程重启后隐私会话必然锁定，先清除上一进程可能遗留的明文图片/元数据缓存。
  await host.clearPrivateImageCache();

  // 先恢复可能残留的索引写入中间态；主 JSON 与备份都损坏时再尝试 SQLite 快照。
  await host.recoverIndexFile();
  await host.restoreCorruptIndexFromSqlite();
  await Promise.all([
    host.recoverAtomicFile(`${host.baseDir}/${COLLECTIONS_FILE}`),
    host.recoverAtomicFile(`${host.baseDir}/${TAGS_FILE}`),
    host.recoverAtomicFile(`${host.baseDir}/${SETTINGS_FILE}`),
  ]);

  // 初始化各数据文件
  await initializeJsonFile(`${ticketsDir}/${INDEX_FILE}`, DEFAULT_TICKET_INDEX, host);
  await initializeJsonFile(`${host.baseDir}/${COLLECTIONS_FILE}`, DEFAULT_COLLECTIONS_DATA, host);
  await initializeJsonFile(`${host.baseDir}/${TAGS_FILE}`, DEFAULT_TAGS_DATA, host);
  await initializeJsonFile(`${host.baseDir}/${SETTINGS_FILE}`, DEFAULT_LOCAL_SETTINGS, host);

  const recoveredRestoreTicketIds = await host.recoverStagedRestores();
  if (recoveredRestoreTicketIds === null) {
    throw new Error('检测到未完成的恢复且无法安全回滚，已保留现场，请勿清理应用数据并联系支持人员');
  }
  const [recoveredTicketIds] = await Promise.all([
    host.recoverPrivateMigrations(),
    host.cleanupOrphanTemporaryFiles(recoveredRestoreTicketIds !== null),
  ]);
  // 迁移或恢复崩溃可能使索引仍指向中间态；按恢复后的权威文件修复。
  for (const ticketId of [...recoveredTicketIds, ...(recoveredRestoreTicketIds ?? [])]) {
    try {
      await host.repairIndexForTicketDirectory(ticketId);
    } catch (error) {
      console.error('[LocalStorage] 隐私迁移后索引修复失败:', ticketId, error);
    }
  }
  await host.migratePublicTicketTagRefs();
  await host.reconcileTicketIndex();
  // 清理旧版本已经写入明文的私密索引字段；此后私密索引只保留标识和占位状态。
  const indexToSanitize = await host.readIndexRaw();
  let privateIndexSanitized = false;
  indexToSanitize.tickets = indexToSanitize.tickets.map(item => {
    if (!item.isPrivate) return item;
    const placeholder = host.createPrivateIndexPlaceholder(item.id);
    if (JSON.stringify(item) === JSON.stringify(placeholder)) return item;
    privateIndexSanitized = true;
    return placeholder;
  });
  if (privateIndexSanitized) await host.updateIndex(indexToSanitize);
  await host.flushIndex();
}

/** 数据文件缺失时写入默认内容；已存在的文件不覆盖。 */
async function initializeJsonFile<T>(
  filePath: string,
  defaultValue: T,
  host: LocalStorageBootstrapHost,
): Promise<void> {
  const fileInfo = await FileSystem.getInfoAsync(filePath);
  if (!fileInfo.exists) {
    await host.writeJson(filePath, defaultValue);
  }
}
