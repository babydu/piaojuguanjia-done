/**
 * 整库数据操作：备份快照导出与清空重置。
 * 两者都只依赖宿主注入的读取、写链结算与初始化回调，
 * 不复制队列或缓存状态，也不改变既有落盘顺序。
 */

import { Platform } from 'react-native';
import * as FileSystem from 'expo-file-system/legacy';

import type { LocalCollection, LocalSettings, LocalTag, LocalTicket, TicketIndexItem } from './types';

export interface BackupSnapshotOptions {
  tickets: TicketIndexItem[];
  collections: Array<LocalCollection & { ticketCount: number }>;
  tags: LocalTag[];
  settings: LocalSettings;
  loadTicket: (ticketId: string) => Promise<LocalTicket | null>;
}

/** 组装备份快照：票据列表决定顺序，逐张读取完整元数据。 */
export async function serializeBackupSnapshot(options: BackupSnapshotOptions): Promise<string> {
  const { tickets, collections, tags, settings, loadTicket } = options;
  const exportData = {
    version: 1,
    exportedAt: new Date().toISOString(),
    tickets: [] as LocalTicket[],
    collections,
    tags,
    settings,
  };

  // 导出完整票据数据
  for (const item of tickets) {
    const ticket = await loadTicket(item.id);
    if (ticket) {
      exportData.tickets.push(ticket);
    }
  }

  return JSON.stringify(exportData, null, 2);
}

export interface LocalDataResetHost {
  baseDir: string;
  ensureInitialized: () => Promise<void>;
  /** 结算索引写链：取消防抖并等待排队写入，避免写入指向即将删除的目录。 */
  settleIndexWrites: () => Promise<void>;
  closeSqliteIndexStore: () => Promise<void>;
  clearPrivateImageCache: () => Promise<void>;
  invalidateCaches: () => void;
  markUninitialized: () => void;
  initialize: () => Promise<void>;
}

export async function resetLocalStorage(host: LocalDataResetHost): Promise<void> {
  await host.ensureInitialized();

  // Web平台不支持文件系统
  if (Platform.OS === 'web') {
    console.log('[LocalStorage] Web平台跳过清空本地数据');
    return;
  }

  // 先结算索引写链并关闭影子库，避免已打开连接指向即将删除的目录。
  await host.settleIndexWrites();
  await host.closeSqliteIndexStore();

  // 明文缓存位于系统 cacheDirectory，不在 baseDir 内，必须单独清除。
  await host.clearPrivateImageCache();

  // 删除整个基础目录
  const fileInfo = await FileSystem.getInfoAsync(host.baseDir);
  if (fileInfo.exists) {
    await FileSystem.deleteAsync(host.baseDir, { idempotent: true });
  }

  // 重新初始化
  host.markUninitialized();
  host.invalidateCaches();
  await host.initialize();

  console.log('[LocalStorage] 已清空所有数据');
}
