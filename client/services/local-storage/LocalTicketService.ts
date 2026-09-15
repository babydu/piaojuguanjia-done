/**
 * 本地票据存储服务
 * 负责管理本地文件系统中的票据数据
 */

import { Platform } from 'react-native';
// 使用legacy模块进行文件操作
import * as FileSystem from 'expo-file-system/legacy';
import * as Crypto from 'expo-crypto';
import * as ImageManipulator from 'expo-image-manipulator';
import { clearPrivateStorageKeyCache, decryptFile, encryptFile } from '@/services/security/PrivateStorageCryptoService';
import { isPrivacySessionUnlocked, lockPrivacySession } from '@/services/security/PrivacySession';

// documentDirectory 需要从 FileSystem 获取
const getBaseDirectory = (): string => {
  // Web平台暂不支持本地文件存储
  if (Platform.OS === 'web') {
    // 返回一个占位路径，Web平台会使用localStorage或IndexedDB
    console.warn('Web平台暂不支持本地文件存储，数据将仅保存在云端');
    return '/web-placeholder';
  }
  
  // @ts-ignore - documentDirectory 存在于 legacy 模块中
  const docDir = FileSystem.documentDirectory;
  if (!docDir) {
    throw new Error('无法获取文档目录');
  }
  // 移除尾部斜杠，在拼接时统一添加
  return docDir.endsWith('/') ? docDir.slice(0, -1) : docDir;
};
import {
  TicketIndex,
  TicketIndexItem,
  LocalTicket,
  LocalImage,
  LocalCollectionsData,
  LocalCollection,
  LocalTagsData,
  LocalTag,
  LocalSettings,
  SyncStatus,
  DEFAULT_TICKET_INDEX,
  DEFAULT_COLLECTIONS_DATA,
  DEFAULT_TAGS_DATA,
  DEFAULT_LOCAL_SETTINGS,
  DEFAULT_SYNC_STATUS,
  normalizeLocalSettings,
} from './types';
import { normalizeTagNames } from './tag-utils';

// 存储目录常量
const BASE_DIR = 'TicketManager';
const TICKETS_DIR = 'tickets';
const TRASH_DIR = 'trash';
const IMAGES_DIR = 'images';

// 文件名常量
const INDEX_FILE = 'index.json';
const META_FILE = 'meta.json';
const COLLECTIONS_FILE = 'collections.json';
const TAGS_FILE = 'tags.json';
const SETTINGS_FILE = 'settings.json';
const SYNC_STATUS_FILE = 'sync_status.json';
const PRIVATE_META_FILE = 'meta.enc';
const PRIVATE_MIGRATION_FILE = '.private-migration.json';

interface PrivateMigration {
  targetPrivate: boolean;
  sourcePaths: string[];
  preparedPaths: string[];
}

/**
 * 本地票据存储服务类
 */
export class LocalTicketService {
  private baseDir: string;
  private initialized: boolean = false;
  private currentOwnerId: string = 'guest'; // 默认为游客模式
  private cachedSettings: LocalSettings | null = null;
  // 票据索引内存缓存：读操作直接命中缓存，写操作更新缓存后防抖合并落盘，
  // 避免每次增删改都全量读+全量写 index.json（批量操作 O(N²) 写放大）
  private ticketIndexCache: TicketIndex | null = null;
  private indexFlushTimer: ReturnType<typeof setTimeout> | null = null;
  private indexWriteChain: Promise<void> = Promise.resolve();
  private static readonly INDEX_FLUSH_DEBOUNCE_MS = 150;
  // 索引 isPrivate 自愈是否已在本次会话完成（成功后置位，见 getTickets）
  private privateFlagRepairDone = false;

  private getPrivateCacheDir(): string {
    // @ts-ignore - cacheDirectory exists in the legacy module.
    return `${FileSystem.cacheDirectory}TicketManager-private/${this.currentOwnerId}`;
  }

  private async writeTicketMetadata(directory: string, ticket: LocalTicket): Promise<void> {
    if (!ticket.isPrivate) {
      await this.writeJsonFile(`${directory}/${META_FILE}`, ticket);
      await FileSystem.deleteAsync(`${directory}/${PRIVATE_META_FILE}`, { idempotent: true });
      return;
    }
    const temporaryPath = `${directory}/.${META_FILE}.plain`;
    try {
      await this.writeJsonFile(temporaryPath, ticket);
      await encryptFile(temporaryPath, `${directory}/${PRIVATE_META_FILE}`);
      await FileSystem.deleteAsync(`${directory}/${META_FILE}`, { idempotent: true });
    } finally {
      await FileSystem.deleteAsync(temporaryPath, { idempotent: true });
    }
  }

  async writeRestoredTicketMetadata(directory: string, ticket: LocalTicket): Promise<void> {
    await this.writeTicketMetadata(directory, ticket);
  }

  private async readTicketMetadata(directory: string): Promise<LocalTicket | null> {
    const encryptedPath = `${directory}/${PRIVATE_META_FILE}`;
    const encryptedInfo = await FileSystem.getInfoAsync(encryptedPath);
    if (encryptedInfo.exists) {
      // 私密票据元数据只在隐私会话解锁期间解密，始终不对外提供绕过开关
      if (!isPrivacySessionUnlocked()) return null;
      const temporaryPath = `${this.getPrivateCacheDir()}/metadata/${Crypto.randomUUID()}.json`;
      await FileSystem.makeDirectoryAsync(`${this.getPrivateCacheDir()}/metadata`, { intermediates: true });
      await decryptFile(encryptedPath, temporaryPath);
      try {
        return await this.readJsonFile<LocalTicket>(temporaryPath, null as any);
      } finally {
        await FileSystem.deleteAsync(temporaryPath, { idempotent: true });
      }
    }
    return this.readJsonFile<LocalTicket>(`${directory}/${META_FILE}`, null as any);
  }

  private async reconcileTicketIndex(): Promise<void> {
    const index = await this.readTicketIndexRaw();
    const indexedIds = new Set(index.tickets.map(t => t.id));
    const ticketsDir = `${this.baseDir}/${TICKETS_DIR}`;
    const entries = await FileSystem.readDirectoryAsync(ticketsDir);
    const missing = entries.filter(id => !id.startsWith('.') && id !== INDEX_FILE && !indexedIds.has(id));
    if (missing.length === 0) return;
    console.log('[LocalStorage] 索引缺少票据，尝试自愈:', missing.length);
    for (const ticketId of missing) {
      try {
        const ticket = await this.readTicketMetadata(`${ticketsDir}/${ticketId}`);
        if (ticket) {
          await this.addToIndex(ticket);
          console.log('[LocalStorage] 已自愈索引项:', ticketId);
        } else {
          console.warn('[LocalStorage] 票据元数据不可读，跳过自愈:', ticketId);
        }
      } catch (error) {
        console.error('[LocalStorage] 自愈失败:', ticketId, error);
      }
    }
  }

  private async cleanupOrphanTemporaryFiles(): Promise<void> {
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
          if (/^\..*\.plain$/.test(entry) || entry.endsWith('.migrating') || entry.endsWith('.migrating.enc')) {
            await FileSystem.deleteAsync(`${ticketDir}/${entry}`, { idempotent: true });
          }
        }
      }
    }
  }

  private async writePrivateMigration(directory: string, migration: PrivateMigration): Promise<void> {
    await this.writeJsonFile(`${directory}/${PRIVATE_MIGRATION_FILE}`, migration);
  }

  private async finalizePrivateMigration(directory: string, migration: PrivateMigration): Promise<void> {
    await Promise.all(migration.sourcePaths.map(path => FileSystem.deleteAsync(path, { idempotent: true })));
    await FileSystem.deleteAsync(`${directory}/${PRIVATE_MIGRATION_FILE}`, { idempotent: true });
  }

  private async recoverPrivateMigrations(): Promise<void> {
    const ticketsDir = `${this.baseDir}/${TICKETS_DIR}`;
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
    }
  }

  private isSafeRelativeImagePath(imagePath: string): boolean {
    return /^images\/[\w.-]+$/.test(imagePath) && !imagePath.includes('..');
  }

  private isSafeTicketId(ticketId: string): boolean {
    return /^[\w-]+$/.test(ticketId) && !ticketId.includes('..');
  }

  private async migratePrivateTicket(directory: string, ticket: LocalTicket): Promise<{ ticket: LocalTicket; migration: PrivateMigration }> {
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

  private async migratePublicTicket(directory: string, ticket: LocalTicket): Promise<{ ticket: LocalTicket; migration: PrivateMigration }> {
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
    const preparedPaths = sourcePaths.map(path => `${path.replace(/\.enc$/, '')}.migrating`);
    const migration: PrivateMigration = { targetPrivate: false, sourcePaths, preparedPaths };
    await this.writePrivateMigration(directory, migration);
    for (const image of ticket.images) {
      const nextImage = { ...image };
      if (image.localPath.endsWith('.enc') && this.isSafeRelativeImagePath(image.localPath)) {
        const sourcePath = `${directory}/${image.localPath}`;
        const targetPath = `${directory}/${image.localPath.replace(/\.enc$/, '')}`;
        const temporaryPath = `${targetPath}.migrating`;
        await decryptFile(sourcePath, temporaryPath);
        nextImage.localPath = image.localPath.replace(/\.enc$/, '');
      }
      if (image.thumbnailPath?.endsWith('.enc') && this.isSafeRelativeImagePath(image.thumbnailPath)) {
        const thumbSource = `${directory}/${image.thumbnailPath}`;
        const thumbTarget = `${directory}/${image.thumbnailPath.replace(/\.enc$/, '')}`;
        const thumbTemp = `${thumbTarget}.migrating`;
        await decryptFile(thumbSource, thumbTemp);
        nextImage.thumbnailPath = image.thumbnailPath.replace(/\.enc$/, '');
      } else if (image.thumbnailPath && !this.isSafeRelativeImagePath(image.thumbnailPath.replace(/\.enc$/, ''))) {
        nextImage.thumbnailPath = undefined;
      }
      images.push(nextImage);
    }
    for (const sourcePath of sourcePaths) {
      const temporaryPath = `${sourcePath.replace(/\.enc$/, '')}.migrating`;
      await FileSystem.moveAsync({ from: temporaryPath, to: temporaryPath.replace(/\.migrating$/, '') });
    }
    return { ticket: { ...ticket, images }, migration };
  }

  constructor() {
    // 使用应用的文档目录，确保路径正确拼接
    // getBaseDirectory() 返回不带尾部斜杠的路径，如 file:///data/.../files
    // BASE_DIR 是 TicketManager，所以需要添加斜杠
    this.baseDir = `${getBaseDirectory()}/${BASE_DIR}`;
  }

  /**
   * 设置当前用户标识（用于数据隔离）
   * 游客模式使用 'guest'，已登录用户使用 userId
   * 切换用户时会重新初始化目录结构
   */
  async setOwnerId(ownerId: string): Promise<void> {
    const nextBaseDir = ownerId === 'guest'
      ? `${getBaseDirectory()}/${BASE_DIR}`
      : `${getBaseDirectory()}/${BASE_DIR}/${ownerId}`;
    if (this.currentOwnerId === ownerId && this.baseDir === nextBaseDir) {
      if (!this.initialized) await this.initialize();
      return;
    }
    
    console.log('[LocalStorage] 切换用户:', this.currentOwnerId, '->', ownerId);
    lockPrivacySession();
    clearPrivateStorageKeyCache();
    await this.flushTicketIndex();
    await this.clearPrivateImageCache();
    this.currentOwnerId = ownerId;
    // 用户切换后设置与索引缓存必须失效，否则会读到上一用户的数据
    this.cachedSettings = null;
    this.ticketIndexCache = null;
    this.privateFlagRepairDone = false;
    this.initialized = false;
    
    this.baseDir = nextBaseDir;
    
    // 重新初始化目录结构
    await this.initialize();
  }

  /**
   * 获取当前用户标识
   */
  getOwnerId(): string {
    return this.currentOwnerId;
  }

  /**
   * 初始化存储目录结构
   */
  async initialize(): Promise<void> {
    if (this.initialized) return;

    // Web平台跳过本地存储初始化
    if (Platform.OS === 'web') {
      console.warn('Web平台跳过本地存储初始化');
      this.initialized = true;
      return;
    }

    try {
      // 创建基础目录
      const baseDirInfo = await FileSystem.getInfoAsync(this.baseDir);
      if (!baseDirInfo.exists) {
        await FileSystem.makeDirectoryAsync(this.baseDir, { intermediates: true });
      }

      // 创建票据目录
      const ticketsDir = `${this.baseDir}/${TICKETS_DIR}`;
      const ticketsDirInfo = await FileSystem.getInfoAsync(ticketsDir);
      if (!ticketsDirInfo.exists) {
        await FileSystem.makeDirectoryAsync(ticketsDir, { intermediates: true });
      }

      const trashDir = `${this.baseDir}/${TRASH_DIR}`;
      const trashDirInfo = await FileSystem.getInfoAsync(trashDir);
      if (!trashDirInfo.exists) {
        await FileSystem.makeDirectoryAsync(trashDir, { intermediates: true });
      }

      // 先恢复可能残留的索引写入中间态，再初始化索引文件
      await this.recoverIndexFile();

      // 初始化索引文件
      await this.initIndexFile();

      // 初始化合集文件
      await this.initCollectionsFile();

      // 初始化标签文件
      await this.initTagsFile();

      // 初始化设置文件
      await this.initSettingsFile();

      // 初始化同步状态文件
      await this.initSyncStatusFile();

      await Promise.all([
        this.recoverPrivateMigrations(),
        this.cleanupOrphanTemporaryFiles(),
      ]);
      await this.reconcileTicketIndex();
      await this.flushTicketIndex();

      this.initialized = true;
    } catch (error) {
      console.error('[LocalStorage] 初始化失败:', error);
      throw error;
    }
  }

  /**
   * 确保已初始化
   */
  private async ensureInitialized(): Promise<void> {
    if (!this.initialized) {
      await this.initialize();
    }
  }

  /**
   * 获取基础目录路径
   */
  getBaseDir(): string {
    return this.baseDir;
  }

  // ==================== 文件操作辅助方法 ====================

  /**
   * 读取JSON文件
   * Web平台直接返回默认值（不支持本地文件系统）
   */
  private async readJsonFile<T>(filePath: string, defaultValue: T): Promise<T> {
    // Web平台不支持文件系统，直接返回默认值
    if (Platform.OS === 'web') {
      return JSON.parse(JSON.stringify(defaultValue)) as T;
    }
    
    try {
      const fileInfo = await FileSystem.getInfoAsync(filePath);
      if (!fileInfo.exists) {
        return JSON.parse(JSON.stringify(defaultValue)) as T;
      }
      const content = await FileSystem.readAsStringAsync(filePath);
      return JSON.parse(content);
    } catch (error) {
      console.error(`[LocalStorage] 读取文件失败 ${filePath}:`, error);
      return JSON.parse(JSON.stringify(defaultValue)) as T;
    }
  }

  /**
   * 写入JSON文件
   * Web平台跳过写入操作（不支持本地文件系统）
   */
  private async writeJsonFile<T>(filePath: string, data: T, compact: boolean = false): Promise<void> {
    // Web平台不支持文件系统，跳过写入
    if (Platform.OS === 'web') {
      return;
    }

    try {
      // 索引文件可能很大，紧凑序列化减少写放大；其余文件保留缩进便于人工查看
      const payload = compact ? JSON.stringify(data) : JSON.stringify(data, null, 2);
      if (compact) {
        // 原子替换：先把旧文件移到 .bak，再把 .tmp 落为正式文件，
        // 任一时刻磁盘上至少存在一份完整副本（正式 / .bak / .tmp）。
        const temporaryPath = `${filePath}.tmp`;
        const backupPath = `${filePath}.bak`;
        await FileSystem.writeAsStringAsync(temporaryPath, payload);
        const existing = await FileSystem.getInfoAsync(filePath);
        await FileSystem.deleteAsync(backupPath, { idempotent: true });
        if (existing.exists) {
          await FileSystem.moveAsync({ from: filePath, to: backupPath });
        }
        try {
          await FileSystem.moveAsync({ from: temporaryPath, to: filePath });
        } catch (error) {
          if (existing.exists) {
            await FileSystem.moveAsync({ from: backupPath, to: filePath }).catch(() => undefined);
          }
          throw error;
        }
        await FileSystem.deleteAsync(backupPath, { idempotent: true });
        return;
      }
      await FileSystem.writeAsStringAsync(filePath, payload);
    } catch (error) {
      console.error(`[LocalStorage] 写入文件失败 ${filePath}:`, error);
      throw error;
    }
  }

  /**
   * 恢复索引写入中断留下的中间态。
   * 原子替换过程中崩溃可能只留下 .tmp（新内容）或 .bak（旧内容）而正式文件缺失：
   * 优先用 .tmp（更接近最新），其次回退 .bak；正式文件在位时清理残留副本。
   */
  private async recoverIndexFile(): Promise<void> {
    const indexPath = `${this.baseDir}/${TICKETS_DIR}/${INDEX_FILE}`;
    const temporaryPath = `${indexPath}.tmp`;
    const backupPath = `${indexPath}.bak`;
    const [indexInfo, temporaryInfo, backupInfo] = await Promise.all([
      FileSystem.getInfoAsync(indexPath),
      FileSystem.getInfoAsync(temporaryPath),
      FileSystem.getInfoAsync(backupPath),
    ]);

    if (indexInfo.exists) {
      if (temporaryInfo.exists) await FileSystem.deleteAsync(temporaryPath, { idempotent: true });
      if (backupInfo.exists) await FileSystem.deleteAsync(backupPath, { idempotent: true });
      return;
    }

    if (temporaryInfo.exists) {
      console.warn('[LocalStorage] 检测到索引写入中断，从临时文件恢复');
      await FileSystem.moveAsync({ from: temporaryPath, to: indexPath });
      if (backupInfo.exists) await FileSystem.deleteAsync(backupPath, { idempotent: true });
      return;
    }

    if (backupInfo.exists) {
      console.warn('[LocalStorage] 检测到索引文件缺失，从备份文件恢复');
      await FileSystem.moveAsync({ from: backupPath, to: indexPath });
    }
  }

  /**
   * 初始化索引文件
   */
  private async initIndexFile(): Promise<void> {
    const indexPath = `${this.baseDir}/${TICKETS_DIR}/${INDEX_FILE}`;
    const fileInfo = await FileSystem.getInfoAsync(indexPath);
    if (!fileInfo.exists) {
      await this.writeJsonFile(indexPath, DEFAULT_TICKET_INDEX);
    }
  }

  /**
   * 初始化合集文件
   */
  private async initCollectionsFile(): Promise<void> {
    const collectionsPath = `${this.baseDir}/${COLLECTIONS_FILE}`;
    const fileInfo = await FileSystem.getInfoAsync(collectionsPath);
    if (!fileInfo.exists) {
      await this.writeJsonFile(collectionsPath, DEFAULT_COLLECTIONS_DATA);
    }
  }

  /**
   * 初始化标签文件
   */
  private async initTagsFile(): Promise<void> {
    const tagsPath = `${this.baseDir}/${TAGS_FILE}`;
    const fileInfo = await FileSystem.getInfoAsync(tagsPath);
    if (!fileInfo.exists) {
      await this.writeJsonFile(tagsPath, DEFAULT_TAGS_DATA);
    }
  }

  /**
   * 初始化设置文件
   */
  private async initSettingsFile(): Promise<void> {
    const settingsPath = `${this.baseDir}/${SETTINGS_FILE}`;
    const fileInfo = await FileSystem.getInfoAsync(settingsPath);
    if (!fileInfo.exists) {
      await this.writeJsonFile(settingsPath, DEFAULT_LOCAL_SETTINGS);
    }
  }

  /**
   * 初始化同步状态文件
   */
  private async initSyncStatusFile(): Promise<void> {
    const syncStatusPath = `${this.baseDir}/${SYNC_STATUS_FILE}`;
    const fileInfo = await FileSystem.getInfoAsync(syncStatusPath);
    if (!fileInfo.exists) {
      await this.writeJsonFile(syncStatusPath, DEFAULT_SYNC_STATUS);
    }
  }

  // ==================== 票据索引操作 ====================

  /**
   * 获取票据索引
   */
  async getTicketIndex(): Promise<TicketIndex> {
    await this.ensureInitialized();
    return this.readTicketIndexRaw();
  }

  /**
   * 直接读取索引文件，不触发 ensureInitialized。
   * 优先命中内存缓存；仅用于初始化流程内部（reconcileTicketIndex/addToIndex），
   * 避免初始化完成前再次进入 initialize() 造成无限递归。
   */
  private async readTicketIndexRaw(): Promise<TicketIndex> {
    if (this.ticketIndexCache) {
      return this.ticketIndexCache;
    }
    const indexPath = `${this.baseDir}/${TICKETS_DIR}/${INDEX_FILE}`;
    const index = await this.readJsonFile<TicketIndex>(indexPath, DEFAULT_TICKET_INDEX);
    this.ticketIndexCache = index;
    return index;
  }

  /**
   * 更新票据索引：写入内存缓存并调度防抖落盘。
   * 落盘通过串行队列执行，保证并发写不会交叉导致文件损坏或丢失更新。
   * 需要立即持久化时调用 flushTicketIndex()。
   */
  async updateTicketIndex(index: TicketIndex): Promise<void> {
    index.lastUpdated = new Date().toISOString();
    this.ticketIndexCache = index;
    this.scheduleIndexFlush();
  }

  /**
   * 将内存中的索引缓存立即落盘，并等待排队的写任务完成。
   */
  async flushTicketIndex(): Promise<void> {
    if (this.indexFlushTimer !== null) {
      clearTimeout(this.indexFlushTimer);
      this.indexFlushTimer = null;
      this.indexWriteChain = this.indexWriteChain.then(() => this.flushTicketIndexNow());
    }
    await this.indexWriteChain;
  }

  private scheduleIndexFlush(): void {
    if (this.indexFlushTimer !== null) {
      clearTimeout(this.indexFlushTimer);
    }
    this.indexFlushTimer = setTimeout(() => {
      this.indexFlushTimer = null;
      this.indexWriteChain = this.indexWriteChain
        .then(() => this.flushTicketIndexNow())
        .catch(error => console.error('[LocalStorage] 索引落盘失败:', error));
    }, LocalTicketService.INDEX_FLUSH_DEBOUNCE_MS);
  }

  private async flushTicketIndexNow(): Promise<void> {
    const index = this.ticketIndexCache;
    if (!index) return;
    const indexPath = `${this.baseDir}/${TICKETS_DIR}/${INDEX_FILE}`;
    await this.writeJsonFile(indexPath, index, true);
  }

  /**
   * 增量恢复时添加/更新票据索引项
   * 用于备份恢复，不会覆盖较新的本地数据
   */
  async addToIndexAfterRestore(item: TicketIndexItem): Promise<void> {
    const index = await this.getTicketIndex();
    
    // 检查是否已存在
    const existingIndex = index.tickets.findIndex(t => t.id === item.id);
    
    if (existingIndex >= 0) {
      // 已存在，比较更新时间
      const existing = index.tickets[existingIndex];
      const existingTime = new Date(existing.updatedAt || existing.createdAt).getTime();
      const newItemTime = new Date(item.updatedAt || item.createdAt).getTime();
      
      // 只有当新数据更新时才替换
      if (newItemTime > existingTime) {
        index.tickets[existingIndex] = item;
        await this.updateTicketIndex(index);
      }
    } else {
      // 不存在，添加到最前面
      index.tickets.unshift(item);
      await this.updateTicketIndex(index);
    }
  }

  /**
   * 将已验证的备份票据从暂存目录发布到活动目录。
   * 文件发布和索引写入任一步失败时，恢复发布前的票据目录与索引快照。
   */
  async publishStagedRestores(stagingRoot: string, ticketIds: string[]): Promise<void> {
    await this.ensureInitialized();
    if (Platform.OS === 'web' || ticketIds.length === 0) return;

    const activeRoot = `${this.baseDir}/${TICKETS_DIR}`;
    const previousRoot = `${stagingRoot}/previous`;
    const originalIndex = await this.getTicketIndex();
    const nextIndex: TicketIndex = {
      ...originalIndex,
      tickets: [...originalIndex.tickets],
    };
    const replacedTicketIds = new Set<string>();
    const publishedTicketIds: string[] = [];

    await FileSystem.makeDirectoryAsync(previousRoot, { intermediates: true });
    try {
      for (const ticketId of ticketIds) {
        if (!this.isSafeTicketId(ticketId)) throw new Error(`票据标识无效: ${ticketId}`);
        const stagedDir = `${stagingRoot}/${ticketId}`;
        const activeDir = `${activeRoot}/${ticketId}`;
        const previousDir = `${previousRoot}/${ticketId}`;
        const stagedInfo = await FileSystem.getInfoAsync(stagedDir);
        if (!stagedInfo.exists) throw new Error(`暂存票据缺失: ${ticketId}`);

        const activeInfo = await FileSystem.getInfoAsync(activeDir);
        if (activeInfo.exists) {
          await FileSystem.moveAsync({ from: activeDir, to: previousDir });
          replacedTicketIds.add(ticketId);
        }
        await FileSystem.moveAsync({ from: stagedDir, to: activeDir });
        publishedTicketIds.push(ticketId);

        let ticket = await this.readTicketMetadata(activeDir);
        if (!ticket) throw new Error(`恢复票据元数据无效: ${ticketId}`);
        const normalizedTags = normalizeTagNames(ticket.tags);
        if (normalizedTags.join('\u0000') !== ticket.tags.join('\u0000')) {
          ticket.tags = normalizedTags;
          await this.writeTicketMetadata(activeDir, ticket);
        }
        ticket = await this.ensurePublicThumbnail(activeDir, ticket);
        const indexItem: TicketIndexItem = {
          id: ticket.id,
          title: ticket.title,
          ticketDate: ticket.ticketDate || null,
          createdAt: ticket.createdAt,
          updatedAt: ticket.updatedAt,
          isCloudSynced: false,
          isPrivate: ticket.isPrivate,
          collectionId: ticket.collectionId,
          thumbnailPath: (ticket.images[0]?.thumbnailPath && this.isSafeRelativeImagePath(ticket.images[0].thumbnailPath)
            ? ticket.images[0].thumbnailPath
            : undefined) || ticket.images[0]?.localPath,
          imageCount: ticket.images.length,
        };
        const existingIndex = nextIndex.tickets.findIndex(item => item.id === ticketId);
        if (existingIndex >= 0) nextIndex.tickets[existingIndex] = indexItem;
        else nextIndex.tickets.unshift(indexItem);
      }

      await this.updateTicketIndex(nextIndex);
      await this.rebuildTagCounts();
      await this.flushTicketIndex();
    } catch (error) {
      const rollbackIds = [...new Set([...publishedTicketIds, ...replacedTicketIds])].reverse();
      for (const ticketId of rollbackIds) {
        const activeDir = `${activeRoot}/${ticketId}`;
        const previousDir = `${previousRoot}/${ticketId}`;
        const activeInfo = await FileSystem.getInfoAsync(activeDir);
        if (activeInfo.exists) await FileSystem.deleteAsync(activeDir, { idempotent: true });
        if (replacedTicketIds.has(ticketId)) {
          const previousInfo = await FileSystem.getInfoAsync(previousDir);
          if (previousInfo.exists) await FileSystem.moveAsync({ from: previousDir, to: activeDir });
        }
      }
      await this.updateTicketIndex(originalIndex);
      await this.rebuildTagCounts();
      await this.flushTicketIndex();
      throw error;
    }
  }

  /**
   * 添加票据到索引
   */
  private async addToIndex(ticket: LocalTicket): Promise<void> {
    const index = await this.readTicketIndexRaw();
    
    // 缩略图路径：优先使用合法 thumbnailPath，否则使用 localPath
    const rawThumb = ticket.images[0]?.thumbnailPath;
    const thumbnailPath = (rawThumb && this.isSafeRelativeImagePath(rawThumb) ? rawThumb : undefined)
      || ticket.images[0]?.localPath;
    
    const indexItem: TicketIndexItem = {
      id: ticket.id,
      title: ticket.title,
      ticketDate: ticket.ticketDate || null,
      createdAt: ticket.createdAt,
      updatedAt: ticket.updatedAt,
      isCloudSynced: ticket.isCloudSynced,
      isPrivate: ticket.isPrivate,
      cloudId: ticket.cloudId,
      collectionId: ticket.collectionId,
      thumbnailPath: thumbnailPath,
      imageCount: ticket.images.length,
    };

    // 检查是否已存在
    const existingIndex = index.tickets.findIndex(t => t.id === ticket.id);
    if (existingIndex >= 0) {
      index.tickets[existingIndex] = indexItem;
    } else {
      index.tickets.unshift(indexItem); // 新票据放在最前面
    }

    await this.updateTicketIndex(index);
  }

  /**
   * 从索引中移除票据
   */
  private async removeFromIndex(ticketId: string): Promise<void> {
    const index = await this.getTicketIndex();
    index.tickets = index.tickets.filter(t => t.id !== ticketId);
    await this.updateTicketIndex(index);
  }

  // ==================== 票据CRUD操作 ====================

  /**
   * 创建票据
   * 图片和元数据先写入暂存目录，完成后再发布到正式目录。
   */
  async createTicket(
    data: {
      title: string;
      summary?: string;
      ocrText?: string;
      collectionId?: string;
      collectionName?: string;
      location?: string;
      ticketDate?: string;
      expiryDate?: string;
       notes?: string;
       isPrivate?: boolean;
       allowLlmProcessing?: boolean;
       tags?: string[];
    },
    imageUris: string[]
  ): Promise<LocalTicket> {
    await this.ensureInitialized();
    
    // Web平台不支持文件系统
    if (Platform.OS === 'web') {
      throw new Error('Web 平台尚未提供本地票据仓库，请使用移动端保存票据');
    }

    const ticketId = Crypto.randomUUID();
    const now = new Date().toISOString();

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
         isPrivate: data.isPrivate || false,
         allowLlmProcessing: data.isPrivate ? data.allowLlmProcessing === true : undefined,
         createdAt: now,
        updatedAt: now,
        images,
        tags: normalizeTagNames(data.tags),
        isCloudSynced: false,
        localPath: ticketDir,
      };

      await this.writeTicketMetadata(stagingDir, ticket);
      await FileSystem.moveAsync({ from: stagingDir, to: ticketDir });
    } catch (error) {
      await FileSystem.deleteAsync(stagingDir, { idempotent: true });
      throw error;
    }

    // 更新索引（使用第一张图片作为缩略图）
    const indexItem: TicketIndexItem = {
      id: ticket.id,
      title: ticket.title,
      ticketDate: ticket.ticketDate || null,
      createdAt: ticket.createdAt,
      updatedAt: ticket.updatedAt,
      isCloudSynced: ticket.isCloudSynced,
      isPrivate: ticket.isPrivate,
      cloudId: ticket.cloudId,
      collectionId: ticket.collectionId,
      thumbnailPath: ticket.images[0]?.thumbnailPath || ticket.images[0]?.localPath,
      imageCount: ticket.images.length,
    };

    const index = await this.getTicketIndex();
    index.tickets.unshift(indexItem);
    await this.updateTicketIndex(index);
    await this.flushTicketIndex();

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
  private async generateStagedThumbnail(stagingDir: string, imagesDir: string, fileName: string): Promise<string | null> {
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

  private async ensurePublicThumbnail(ticketDir: string, ticket: LocalTicket): Promise<LocalTicket> {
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

  /**
   * 获取票据详情
   * Web平台返回null（不支持本地文件系统）
   */
  async getTicket(ticketId: string, cachedIndex?: TicketIndex): Promise<LocalTicket | null> {
    await this.ensureInitialized();
    
    // Web平台不支持文件系统
    if (Platform.OS === 'web') {
      return null;
    }
    
    if (!this.isSafeTicketId(ticketId)) return null;
    const ticketDir = `${this.baseDir}/${TICKETS_DIR}/${ticketId}`;
    const ticketIndex = cachedIndex ?? await this.getTicketIndex();
    const indexItem = ticketIndex.tickets.find(item => item.id === ticketId);
    if (indexItem?.isPrivate && !isPrivacySessionUnlocked()) return null;
    const metaInfo = await FileSystem.getInfoAsync(`${ticketDir}/${META_FILE}`);
    const encryptedMetaInfo = await FileSystem.getInfoAsync(`${ticketDir}/${PRIVATE_META_FILE}`);
    if (!metaInfo.exists && !encryptedMetaInfo.exists) {
      return null;
    }

    const ticket = await this.readTicketMetadata(ticketDir);
    if (ticket) {
      let resolvedTicket = ticket;
      if (ticket.isPrivate && !encryptedMetaInfo.exists) {
        if (!isPrivacySessionUnlocked()) return null;
        const result = await this.migratePrivateTicket(ticketDir, ticket);
        await this.writeTicketMetadata(ticketDir, result.ticket);
        await this.finalizePrivateMigration(ticketDir, result.migration);
        resolvedTicket = result.ticket;
      }
      resolvedTicket.localPath = ticketDir;
      return resolvedTicket;
    }
    return ticket;
  }

  /**
   * 获取票据列表
   */
  async getTickets(options?: {
    sortBy?: 'newest' | 'oldest';
    tagFilter?: string;
    collectionFilter?: string;
  }): Promise<TicketIndexItem[]> {
    await this.ensureInitialized();
    
    const index = await this.getTicketIndex();
    let tickets = [...index.tickets];

    // 标签/合集过滤需要完整票据数据，批量读取元数据避免 N+1 查询
    const needMetaFilter = Boolean(options?.tagFilter || options?.collectionFilter);
    const metaById = new Map<string, LocalTicket>();
    if (needMetaFilter) {
      const metas = await Promise.all(tickets.map(item => this.getTicket(item.id)));
      metas.forEach((meta, i) => {
        if (meta) metaById.set(tickets[i].id, meta);
      });
    }

    // 标签过滤
    if (options?.tagFilter) {
      const tagsData = await this.getTags();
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
        const ticket = await this.getTicket(item.id);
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
        await this.updateTicketIndex(index);
      }
      const stillMissing = tickets.filter(t => t.isPrivate === undefined);
      this.privateFlagRepairDone = stillMissing.length === 0;
    }

    if (!isPrivacySessionUnlocked()) {
      tickets = tickets.filter(item => item.isPrivate === false);
    }

    return tickets;
  }

  /**
   * 更新票据
   */
  async updateTicket(
    ticketId: string,
    data: Partial<Omit<LocalTicket, 'id' | 'createdAt' | 'images'>>
  ): Promise<LocalTicket | null> {
    await this.ensureInitialized();
    
    const ticket = await this.getTicket(ticketId);
    if (!ticket) {
      return null;
    }

    // 保存原始的同步状态，用于返回给调用者判断是否需要同步
    const wasSynced = ticket.isCloudSynced;

    // 更新数据
    let updatedTicket: LocalTicket = {
      ...ticket,
      ...data,
      ...(data.tags ? { tags: normalizeTagNames(data.tags) } : {}),
      id: ticket.id,
      createdAt: ticket.createdAt,
      images: ticket.images,
      updatedAt: new Date().toISOString(),
      // 显式传入 isCloudSynced 时生效，否则保留原同步状态
      isCloudSynced: data.isCloudSynced ?? wasSynced,
    };

    const ticketDirectory = `${this.baseDir}/${TICKETS_DIR}/${ticketId}`;
    let migration: PrivateMigration | null = null;
    if (ticket.isPrivate !== updatedTicket.isPrivate) {
      const result = updatedTicket.isPrivate
        ? await this.migratePrivateTicket(ticketDirectory, updatedTicket)
        : await this.migratePublicTicket(ticketDirectory, updatedTicket);
      updatedTicket = result.ticket;
      migration = result.migration;
    }
    await this.writeTicketMetadata(ticketDirectory, updatedTicket);
    if (migration) await this.finalizePrivateMigration(ticketDirectory, migration);
    if (!updatedTicket.isPrivate) {
      updatedTicket = await this.ensurePublicThumbnail(ticketDirectory, updatedTicket);
    }

    // 更新索引
    await this.addToIndex(updatedTicket);
    await this.flushTicketIndex();

    if (data.tags) {
      await this.decrementTagCounts(ticket.tags);
      await this.incrementTagCounts(updatedTicket.tags);
    }

    console.log('[LocalStorage] 更新票据成功:', ticketId, '- isCloudSynced:', wasSynced);
    return updatedTicket;
  }

  /**
   * 删除票据
   * Web平台返回false（不支持本地文件系统）
   */
  async deleteTicket(ticketId: string): Promise<boolean> {
    await this.ensureInitialized();
    
    // Web平台不支持文件系统
    if (Platform.OS === 'web') {
      return false;
    }

    if (!this.isSafeTicketId(ticketId)) return false;
    const ticket = await this.getTicket(ticketId);
    if (!ticket) {
      return false;
    }

    // 将票据目录移动到回收站，保留图片和元数据以支持恢复。
    const ticketDir = `${this.baseDir}/${TICKETS_DIR}/${ticketId}`;
    const trashDir = `${this.baseDir}/${TRASH_DIR}/${ticketId}`;
    const existingTrash = await FileSystem.getInfoAsync(trashDir);
    if (existingTrash.exists) {
      await FileSystem.deleteAsync(trashDir, { idempotent: true });
    }
    await FileSystem.moveAsync({ from: ticketDir, to: trashDir });

    // 从索引中移除
    await this.removeFromIndex(ticketId);

    // 更新标签计数
    if (ticket.tags.length > 0) {
      await this.decrementTagCounts(ticket.tags);
    }

    const trashedTicket = { ...ticket, trashedAt: new Date().toISOString() };
    await this.writeTicketMetadata(trashDir, trashedTicket);
    await this.flushTicketIndex();
    console.log('[LocalStorage] 票据已移入回收站:', ticketId);
    return true;
  }

  /** 获取回收站中的票据。 */
  async getTrashedTickets(): Promise<LocalTicket[]> {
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
      return {
        id: ticketId,
        title: '私密票据',
        isPrivate: true,
        images: [],
        tags: [],
        createdAt: '',
        updatedAt: '',
        isCloudSynced: false,
        collectionId: undefined,
        trashedAt: undefined,
      };
    }));
    return tickets.filter((ticket): ticket is LocalTicket => ticket !== null)
      .sort((a, b) => new Date(b.trashedAt || 0).getTime() - new Date(a.trashedAt || 0).getTime());
  }

  /** 从回收站恢复票据，并重新加入列表和标签索引。 */
  async restoreTicket(ticketId: string): Promise<boolean> {
    await this.ensureInitialized();
    if (Platform.OS === 'web') return false;

    if (!this.isSafeTicketId(ticketId)) return false;
    const trashDir = `${this.baseDir}/${TRASH_DIR}/${ticketId}`;
    let ticket = await this.readTicketMetadata(trashDir);
    if (!ticket) return false;

    delete ticket.trashedAt;
    ticket.updatedAt = new Date().toISOString();
    const ticketDir = await this.allocateUniqueDir(`${this.baseDir}/${TICKETS_DIR}`, ticketId);
    const restoredId = ticketDir.split('/').pop() || ticketId;
    if (restoredId !== ticket.id) {
      ticket.id = restoredId;
    }
    await FileSystem.moveAsync({ from: trashDir, to: ticketDir });
    await this.writeTicketMetadata(ticketDir, ticket);
    if (!ticket.isPrivate) {
      ticket = await this.ensurePublicThumbnail(ticketDir, ticket);
    }
    await this.addToIndex(ticket);
    await this.incrementTagCounts(ticket.tags);
    await this.flushTicketIndex();
    return true;
  }

  private async allocateUniqueDir(parentDir: string, baseName: string): Promise<string> {
    let candidate = `${parentDir}/${baseName}`;
    let suffix = 0;
    while (true) {
      const info = await FileSystem.getInfoAsync(candidate);
      if (!info.exists) return candidate;
      suffix += 1;
      candidate = `${parentDir}/${baseName}_${suffix}`;
    }
  }

  /** 永久删除回收站中的票据及其附件。 */
  async permanentlyDeleteTicket(ticketId: string): Promise<boolean> {
    await this.ensureInitialized();
    if (Platform.OS === 'web') return false;
    if (!this.isSafeTicketId(ticketId)) return false;

    const trashDir = `${this.baseDir}/${TRASH_DIR}/${ticketId}`;
    const info = await FileSystem.getInfoAsync(trashDir);
    if (!info.exists) return false;

    await FileSystem.deleteAsync(trashDir, { idempotent: true });
    return true;
  }

  /** 清理超过保留期的回收站票据；失败项保留以供后续重试。 */
  async cleanExpiredTrash(retentionDays: number = 30): Promise<number> {
    await this.ensureInitialized();
    if (Platform.OS === 'web') return 0;
    const cutoff = Date.now() - retentionDays * 24 * 60 * 60 * 1000;
    let cleaned = 0;
    for (const ticket of await this.getTrashedTickets()) {
      const trashedAt = new Date(ticket.trashedAt || ticket.updatedAt).getTime();
      if (!Number.isNaN(trashedAt) && trashedAt <= cutoff && await this.permanentlyDeleteTicket(ticket.id)) cleaned += 1;
    }
    return cleaned;
  }

  /**
   * 获取票据图片的完整URI
   */
  getTicketImageUri(ticketId: string, imagePath: string, location: 'active' | 'trash' = 'active'): string {
    // imagePath 格式: images/original_0.jpg
    // 完整路径: baseDir/tickets/ticketId/images/original_0.jpg
    if (!this.isSafeTicketId(ticketId) || !this.isSafeRelativeImagePath(imagePath)) {
      throw new Error('图片路径无效');
    }
    const directory = location === 'trash' ? TRASH_DIR : TICKETS_DIR;
    const fullPath = `${this.baseDir}/${directory}/${ticketId}/${imagePath}`;
    return fullPath;
  }

  async resolveTicketImageUri(ticketId: string, imagePath: string, location: 'active' | 'trash' = 'active'): Promise<string> {
    const sourcePath = this.getTicketImageUri(ticketId, imagePath, location);
    if (!imagePath.endsWith('.enc')) return sourcePath;
    if (!isPrivacySessionUnlocked()) throw new Error('请先解锁隐私箱');
    const cacheDir = `${this.getPrivateCacheDir()}/${location}/${ticketId}`;
    await FileSystem.makeDirectoryAsync(cacheDir, { intermediates: true });
    const fileName = imagePath.split('/').pop()?.replace(/\.enc$/, '') || 'image.jpg';
    const targetPath = `${cacheDir}/${fileName}`;
    const targetInfo = await FileSystem.getInfoAsync(targetPath);
    if (!targetInfo.exists) await decryptFile(sourcePath, targetPath);
    return targetPath;
  }

  async clearPrivateImageCache(): Promise<void> {
    // @ts-ignore - cacheDirectory exists in the legacy module.
    await FileSystem.deleteAsync(this.getPrivateCacheDir(), { idempotent: true });
  }

  /**
   * 检查票据图片是否存在
   * Web平台返回false（不支持本地文件系统）
   */
  async checkImageExists(ticketId: string, imagePath: string): Promise<boolean> {
    // Web平台不支持文件系统
    if (Platform.OS === 'web') {
      return false;
    }
    
    const fullPath = this.getTicketImageUri(ticketId, imagePath);
    try {
      const info = await FileSystem.getInfoAsync(fullPath);
      if (!info.exists) {
        console.log(`[LocalStorage] 图片不存在: ${fullPath}`);
      }
      return info.exists;
    } catch (error) {
      console.error('[LocalStorage] checkImageExists error:', error, 'path:', fullPath);
      return false;
    }
  }

  /**
   * 添加图片到票据
   * Web平台返回null（不支持本地文件系统）
   */
  async addImageToTicket(ticketId: string, imageUri: string): Promise<LocalImage | null> {
    await this.ensureInitialized();
    
    // Web平台不支持文件系统
    if (Platform.OS === 'web') {
      return null;
    }
    
    const ticket = await this.getTicket(ticketId);
    if (!ticket) {
      return null;
    }

    const imagesDir = `${this.baseDir}/${TICKETS_DIR}/${ticketId}/${IMAGES_DIR}`;
    const ext = this.getFileExtension(imageUri) || 'jpg';
    const fileName = `original_${Crypto.randomUUID()}.${ext}`;
    const destPath = `${imagesDir}/${fileName}`;

    if (ticket.isPrivate) {
      const temporaryPath = `${imagesDir}/.${fileName}`;
      try {
        await FileSystem.copyAsync({ from: imageUri, to: temporaryPath });
        await encryptFile(temporaryPath, `${destPath}.enc`);
      } finally {
        await FileSystem.deleteAsync(temporaryPath, { idempotent: true });
      }
    } else {
      await FileSystem.copyAsync({ from: imageUri, to: destPath });
    }

    const newImage: LocalImage = {
      id: Crypto.randomUUID(),
      fileName,
      localPath: ticket.isPrivate ? `${IMAGES_DIR}/${fileName}.enc` : `${IMAGES_DIR}/${fileName}`,
      sortOrder: ticket.images.length,
    };

    ticket.images.push(newImage);
    ticket.updatedAt = new Date().toISOString();
    ticket.isCloudSynced = false;

    // 保存
    await this.writeTicketMetadata(`${this.baseDir}/${TICKETS_DIR}/${ticketId}`, ticket);

    // 更新索引
    await this.addToIndex(ticket);
    await this.flushTicketIndex();

    return newImage;
  }

  /**
   * 从票据中删除图片
   * Web平台返回false（不支持本地文件系统）
   */
  async removeImageFromTicket(ticketId: string, imageId: string): Promise<boolean> {
    await this.ensureInitialized();
    
    // Web平台不支持文件系统
    if (Platform.OS === 'web') {
      return false;
    }
    
    const ticket = await this.getTicket(ticketId);
    if (!ticket) {
      return false;
    }

    const imageIndex = ticket.images.findIndex(img => img.id === imageId);
    if (imageIndex < 0) {
      return false;
    }

    const image = ticket.images[imageIndex];
    
    // 删除图片文件
    if (this.isSafeRelativeImagePath(image.localPath)) {
      const imagePath = `${this.baseDir}/${TICKETS_DIR}/${ticketId}/${image.localPath}`;
      const fileInfo = await FileSystem.getInfoAsync(imagePath);
      if (fileInfo.exists) {
        await FileSystem.deleteAsync(imagePath, { idempotent: true });
      }
    }

    // 删除缩略图（如果有）
    if (image.thumbnailPath && this.isSafeRelativeImagePath(image.thumbnailPath)) {
      const thumbPath = `${this.baseDir}/${TICKETS_DIR}/${ticketId}/${image.thumbnailPath}`;
      const thumbInfo = await FileSystem.getInfoAsync(thumbPath);
      if (thumbInfo.exists) {
        await FileSystem.deleteAsync(thumbPath, { idempotent: true });
      }
    }

    // 更新票据
    ticket.images.splice(imageIndex, 1);
    ticket.images.forEach((img, idx) => { img.sortOrder = idx; });
    ticket.updatedAt = new Date().toISOString();
    ticket.isCloudSynced = false;

    // 保存
    await this.writeTicketMetadata(`${this.baseDir}/${TICKETS_DIR}/${ticketId}`, ticket);

    // 更新索引
    await this.addToIndex(ticket);
    await this.flushTicketIndex();

    return true;
  }

  // ==================== 合集操作 ====================

  /**
   * 获取所有合集
   */
  async getCollections(): Promise<Array<LocalCollection & { ticketCount: number }>> {
    await this.ensureInitialized();
    const collectionsPath = `${this.baseDir}/${COLLECTIONS_FILE}`;
    const data = await this.readJsonFile<LocalCollectionsData>(collectionsPath, DEFAULT_COLLECTIONS_DATA);
    const index = await this.getTicketIndex();
    const privacyUnlocked = isPrivacySessionUnlocked();
    const counts = new Map<string, number>();
    for (const item of index.tickets) {
      if (!item.collectionId) continue;
      if (!privacyUnlocked && item.isPrivate !== false) continue;
      counts.set(item.collectionId, (counts.get(item.collectionId) || 0) + 1);
    }
    return data.collections.map(collection => ({
      ...collection,
      ticketCount: counts.get(collection.id) || 0,
    }));
  }

  /**
   * 创建合集
   */
  async createCollection(name: string): Promise<LocalCollection> {
    await this.ensureInitialized();
    
    const collectionsPath = `${this.baseDir}/${COLLECTIONS_FILE}`;
    const data = await this.readJsonFile<LocalCollectionsData>(collectionsPath, DEFAULT_COLLECTIONS_DATA);

    const collection: LocalCollection = {
      id: Crypto.randomUUID(),
      name,
      createdAt: new Date().toISOString(),
      isCloudSynced: false,
    };

    data.collections.push(collection);
    data.lastUpdated = new Date().toISOString();
    await this.writeJsonFile(collectionsPath, data);

    return collection;
  }

  /**
   * 更新合集
   * @param collectionId 本地合集ID
   * @param name 新名称
   * @param cloudId 可选的云端ID（更新时传入以保持同步）
   */
  async updateCollection(collectionId: string, name: string, cloudId?: string): Promise<boolean> {
    await this.ensureInitialized();
    
    const collectionsPath = `${this.baseDir}/${COLLECTIONS_FILE}`;
    const data = await this.readJsonFile<LocalCollectionsData>(collectionsPath, DEFAULT_COLLECTIONS_DATA);

    const collection = data.collections.find(c => c.id === collectionId);
    if (!collection) {
      return false;
    }

    collection.name = name;
    // 如果传入了 cloudId，更新它
    if (cloudId !== undefined) {
      collection.cloudId = cloudId;
      collection.isCloudSynced = true;
    } else {
      // 名称变更，标记为未同步
      collection.isCloudSynced = false;
    }
    data.lastUpdated = new Date().toISOString();
    await this.writeJsonFile(collectionsPath, data);

    const ticketIndex = await this.getTicketIndex();
    for (const indexItem of ticketIndex.tickets) {
      const ticket = await this.getTicket(indexItem.id);
      if (ticket?.collectionId === collectionId) {
        ticket.collectionName = name;
        ticket.updatedAt = new Date().toISOString();
        await this.writeTicketMetadata(`${this.baseDir}/${TICKETS_DIR}/${ticket.id}`, ticket);
        await this.addToIndex(ticket);
      }
    }
    await this.flushTicketIndex();

    return true;
  }

  /**
   * 更新合集的云端ID（仅用于创建后同步）
   */
  async updateCollectionCloudId(collectionId: string, cloudId: string): Promise<boolean> {
    await this.ensureInitialized();
    
    const collectionsPath = `${this.baseDir}/${COLLECTIONS_FILE}`;
    const data = await this.readJsonFile<LocalCollectionsData>(collectionsPath, DEFAULT_COLLECTIONS_DATA);

    const collection = data.collections.find(c => c.id === collectionId);
    if (!collection) {
      return false;
    }

    collection.cloudId = cloudId;
    collection.isCloudSynced = true;
    data.lastUpdated = new Date().toISOString();
    await this.writeJsonFile(collectionsPath, data);

    return true;
  }

  /**
   * 删除合集
   */
  async deleteCollection(collectionId: string): Promise<boolean> {
    await this.ensureInitialized();
    
    const collectionsPath = `${this.baseDir}/${COLLECTIONS_FILE}`;
    const data = await this.readJsonFile<LocalCollectionsData>(collectionsPath, DEFAULT_COLLECTIONS_DATA);

    const index = data.collections.findIndex(c => c.id === collectionId);
    if (index < 0) {
      return false;
    }

    data.collections.splice(index, 1);
    data.lastUpdated = new Date().toISOString();
    await this.writeJsonFile(collectionsPath, data);

    for (const indexItem of (await this.getTicketIndex()).tickets) {
      const ticket = await this.getTicket(indexItem.id);
      if (ticket?.collectionId !== collectionId) continue;
      ticket.collectionId = undefined;
      ticket.collectionName = undefined;
      ticket.updatedAt = new Date().toISOString();
      ticket.isCloudSynced = false;
      await this.writeTicketMetadata(`${this.baseDir}/${TICKETS_DIR}/${ticket.id}`, ticket);
      await this.addToIndex(ticket);
    }
    await this.flushTicketIndex();

    return true;
  }

  // ==================== 标签操作 ====================

  /**
   * 获取所有标签
   */
  async getTags(): Promise<LocalTag[]> {
    await this.ensureInitialized();
    const tagsPath = `${this.baseDir}/${TAGS_FILE}`;
    const data = await this.readJsonFile<LocalTagsData>(tagsPath, DEFAULT_TAGS_DATA);
    return data.tags;
  }

  async createTag(name: string): Promise<LocalTag> {
    await this.ensureInitialized();
    const normalizedName = name.trim();
    if (!normalizedName) throw new Error('标签名称不能为空');
    const tagsPath = `${this.baseDir}/${TAGS_FILE}`;
    const data = await this.readJsonFile<LocalTagsData>(tagsPath, DEFAULT_TAGS_DATA);
    if (data.tags.some(tag => tag.name === normalizedName)) throw new Error('标签名称已存在');
    const tag: LocalTag = { id: Crypto.randomUUID(), name: normalizedName, count: 0, isCloudSynced: false };
    data.tags.push(tag);
    data.lastUpdated = new Date().toISOString();
    await this.writeJsonFile(tagsPath, data);
    return tag;
  }

  async renameTag(tagId: string, name: string): Promise<boolean> {
    await this.ensureInitialized();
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

  async deleteTag(tagId: string): Promise<boolean> {
    await this.ensureInitialized();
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

  async mergeTags(sourceTagIds: string[], targetTagId: string): Promise<boolean> {
    await this.ensureInitialized();
    const tagsPath = `${this.baseDir}/${TAGS_FILE}`;
    const data = await this.readJsonFile<LocalTagsData>(tagsPath, DEFAULT_TAGS_DATA);
    const target = data.tags.find(tag => tag.id === targetTagId);
    const sources = data.tags.filter(tag => sourceTagIds.includes(tag.id) && tag.id !== targetTagId);
    if (!target || sources.length !== sourceTagIds.filter(id => id !== targetTagId).length) return false;
    await this.replaceTicketTagNames(new Map(sources.map(tag => [tag.name, target.name])));
    data.tags = data.tags.filter(tag => !sourceTagIds.includes(tag.id) || tag.id === targetTagId);
    data.lastUpdated = new Date().toISOString();
    await this.writeJsonFile(tagsPath, data);
    await this.rebuildTagCounts();
    return true;
  }

  private async replaceTicketTagNames(replacements: Map<string, string>): Promise<void> {
    const index = await this.getTicketIndex();
    for (const item of index.tickets) {
      const ticket = await this.getTicket(item.id);
      if (!ticket) continue;
      const tags = normalizeTagNames(ticket.tags.map(tag => replacements.has(tag) ? replacements.get(tag)! : tag));
      if (tags.join('\u0000') !== ticket.tags.join('\u0000')) {
        const updated = { ...ticket, tags, updatedAt: new Date().toISOString() };
        const ticketDir = `${this.baseDir}/${TICKETS_DIR}/${ticket.id}`;
        await this.writeTicketMetadata(ticketDir, updated);
        await this.addToIndex(updated);
      }
    }
    await this.flushTicketIndex();
  }

  private async rebuildTagCounts(): Promise<void> {
    const tagsPath = `${this.baseDir}/${TAGS_FILE}`;
    const data = await this.readJsonFile<LocalTagsData>(tagsPath, DEFAULT_TAGS_DATA);
    const counts = new Map<string, number>();
    for (const item of (await this.getTicketIndex()).tickets) {
      const ticket = await this.getTicket(item.id);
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
  private async incrementTagCounts(tagNames: string[]): Promise<void> {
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
  private async decrementTagCounts(tagNames: string[]): Promise<void> {
    const tagsPath = `${this.baseDir}/${TAGS_FILE}`;
    const data = await this.readJsonFile<LocalTagsData>(tagsPath, DEFAULT_TAGS_DATA);

    for (const name of normalizeTagNames(tagNames)) {
      const existingTag = data.tags.find(t => t.name === name);
      if (existingTag) {
        existingTag.count = Math.max(0, existingTag.count - 1);
      }
    }

    // 移除计数为0的标签
    data.tags = data.tags.filter(t => t.count > 0);
    data.lastUpdated = new Date().toISOString();
    await this.writeJsonFile(tagsPath, data);
  }

  // ==================== 设置操作 ====================

  /**
   * 获取设置
   */
  async getSettings(): Promise<LocalSettings> {
    await this.ensureInitialized();
    if (this.cachedSettings) {
      return JSON.parse(JSON.stringify(this.cachedSettings));
    }
    const settingsPath = `${this.baseDir}/${SETTINGS_FILE}`;
    const settings = await this.readJsonFile<LocalSettings>(settingsPath, DEFAULT_LOCAL_SETTINGS);
    const normalizedSettings = normalizeLocalSettings(settings);
    
    // 本地个人版将历史云端模式统一收敛为本地模式。
    if (
      settings.storageMode !== normalizedSettings.storageMode ||
      settings.cloudBackup !== normalizedSettings.cloudBackup ||
      settings.allowPrivateCloudStorage !== normalizedSettings.allowPrivateCloudStorage
    ) {
      await this.writeJsonFile(settingsPath, normalizedSettings);
      console.log('[LocalStorage] 已迁移存储模式为: local-only');
    }
    this.cachedSettings = normalizedSettings;
    return JSON.parse(JSON.stringify(normalizedSettings));
  }

  /**
   * 更新设置
   */
  async updateSettings(settings: Partial<LocalSettings>): Promise<LocalSettings> {
    await this.ensureInitialized();
    
    const settingsPath = `${this.baseDir}/${SETTINGS_FILE}`;
    const currentSettings = await this.getSettings();
    
    const updatedSettings = normalizeLocalSettings({
      ...currentSettings,
      ...settings,
      lastUpdated: new Date().toISOString(),
    });

    await this.writeJsonFile(settingsPath, updatedSettings);
    this.cachedSettings = JSON.parse(JSON.stringify(updatedSettings));
    return updatedSettings;
  }

  // ==================== 同步状态操作 ====================

  /**
   * 获取同步状态
   */
  async getSyncStatus(): Promise<SyncStatus> {
    await this.ensureInitialized();
    const syncStatusPath = `${this.baseDir}/${SYNC_STATUS_FILE}`;
    return this.readJsonFile<SyncStatus>(syncStatusPath, DEFAULT_SYNC_STATUS);
  }

  /**
   * 添加待上传票据
   */
  async addToPendingUpload(ticketId: string): Promise<void> {
    const syncStatusPath = `${this.baseDir}/${SYNC_STATUS_FILE}`;
    const status = await this.getSyncStatus();
    
    if (!status.pendingUploads.includes(ticketId)) {
      status.pendingUploads.push(ticketId);
      await this.writeJsonFile(syncStatusPath, status);
    }
  }

  /**
   * 从待上传列表移除
   */
  async removeFromPendingUpload(ticketId: string): Promise<void> {
    const syncStatusPath = `${this.baseDir}/${SYNC_STATUS_FILE}`;
    const status = await this.getSyncStatus();
    
    status.pendingUploads = status.pendingUploads.filter(id => id !== ticketId);
    status.lastSyncAt = new Date().toISOString();
    await this.writeJsonFile(syncStatusPath, status);
  }

  /**
   * 标记票据需要再次同步，并保留其云端 ID 以便执行更新请求。
   */
  async markTicketPendingSync(ticketId: string): Promise<void> {
    await this.ensureInitialized();

    if (!this.isSafeTicketId(ticketId)) return;
    const ticket = await this.getTicket(ticketId);
    if (!ticket) {
      return;
    }

    ticket.isCloudSynced = false;
    await this.writeTicketMetadata(`${this.baseDir}/${TICKETS_DIR}/${ticketId}`, ticket);
    await this.addToIndex(ticket);
    await this.flushTicketIndex();
    await this.addToPendingUpload(ticketId);
  }

  /**
   * 持久化待删除的云端票据 ID，避免本地删除后丢失重试依据。
   */
  async addToPendingDelete(cloudId: string): Promise<void> {
    const syncStatusPath = `${this.baseDir}/${SYNC_STATUS_FILE}`;
    const status = await this.getSyncStatus();

    if (!status.pendingDeletes.includes(cloudId)) {
      status.pendingDeletes.push(cloudId);
      await this.writeJsonFile(syncStatusPath, status);
    }
  }

  /**
   * 云端删除成功后移除持久化墓碑。
   */
  async removeFromPendingDelete(cloudId: string): Promise<void> {
    const syncStatusPath = `${this.baseDir}/${SYNC_STATUS_FILE}`;
    const status = await this.getSyncStatus();
    status.pendingDeletes = status.pendingDeletes.filter(id => id !== cloudId);
    status.lastSyncAt = new Date().toISOString();
    await this.writeJsonFile(syncStatusPath, status);
  }

  /**
   * 标记票据已同步
   */
  async markTicketSynced(ticketId: string, cloudId: string, cloudThumbnailUrl?: string): Promise<void> {
    await this.ensureInitialized();
    
    // 更新票据
    const ticket = await this.getTicket(ticketId);
    if (ticket) {
      ticket.isCloudSynced = true;
      ticket.cloudId = cloudId;
      ticket.lastSyncAt = new Date().toISOString();
      
      // 更新图片的云端URL
      if (cloudThumbnailUrl && ticket.images.length > 0) {
        ticket.images[0].cloudUrl = cloudThumbnailUrl;
        ticket.images[0].cloudThumbnailUrl = cloudThumbnailUrl;
      }
      
      await this.writeTicketMetadata(`${this.baseDir}/${TICKETS_DIR}/${ticketId}`, ticket);
      
      // 更新索引（使用云端缩略图URL）
      const index = await this.getTicketIndex();
      const indexItem = index.tickets.find(t => t.id === ticketId);
      if (indexItem) {
        indexItem.isCloudSynced = true;
        indexItem.cloudId = cloudId;
        if (cloudThumbnailUrl) {
          indexItem.thumbnailPath = cloudThumbnailUrl;
        }
      }
      await this.updateTicketIndex(index);
      await this.flushTicketIndex();
    }

    // 从待上传列表移除
    await this.removeFromPendingUpload(ticketId);
  }

  // ==================== 搜索功能 ====================

  /**
   * 搜索票据
   */
  async searchTickets(keyword: string): Promise<TicketIndexItem[]> {
    await this.ensureInitialized();

    const keywordLower = keyword.trim().toLowerCase();
    if (!keywordLower) return [];

    const index = await this.getTicketIndex();
    const results: TicketIndexItem[] = [];

    // 隐私箱锁定态下，私密票据的标题与内容均不参与搜索，避免泄露存在性
    const privacyUnlocked = isPrivacySessionUnlocked();
    const candidates = privacyUnlocked
      ? index.tickets
      : index.tickets.filter(item => item.isPrivate === false);

    for (const item of candidates) {
      // 检查标题
      if (item.title.toLowerCase().includes(keywordLower)) {
        results.push(item);
        continue;
      }

      // 检查完整票据数据
      const ticket = await this.getTicket(item.id);
      if (ticket) {
        const searchFields = [
          ticket.summary,
          ticket.notes,
          ticket.location,
          ticket.ocrText,
          ...ticket.tags,
        ].filter(Boolean);

        if (searchFields.some(field =>
          field!.toLowerCase().includes(keywordLower)
        )) {
          results.push(item);
        }
      }
    }

    return results;
  }

  // ==================== 工具方法 ====================

  /**
   * 获取文件扩展名
   */
  private getFileExtension(uri: string): string | null {
    const match = uri.match(/\.(\w+)(?:\?|$)/);
    return match ? match[1].toLowerCase() : null;
  }

  /**
   * 获取存储统计信息
   */
  async getStorageStats(): Promise<{
    ticketCount: number;
    totalImages: number;
    estimatedSize: number;
  }> {
    await this.ensureInitialized();
    
    const index = await this.getTicketIndex();
    let totalImages = 0;
    let estimatedSize = 0;

    const stats = await Promise.all(index.tickets.map(async item => {
      const [ticket, size] = await Promise.all([
        this.getTicket(item.id),
        this.estimateImagesSize(`${this.baseDir}/${TICKETS_DIR}/${item.id}/${IMAGES_DIR}`),
      ]);
      return { imageCount: ticket?.images.length ?? 0, size };
    }));
    for (const stat of stats) {
      totalImages += stat.imageCount;
      estimatedSize += stat.size;
    }

    return {
      ticketCount: index.tickets.length,
      totalImages,
      estimatedSize,
    };
  }

  private async estimateImagesSize(imagesDir: string): Promise<number> {
    const dirInfo = await FileSystem.getInfoAsync(imagesDir);
    if (!dirInfo.exists) return 0;
    const files = await FileSystem.readDirectoryAsync(imagesDir);
    const sizes = await Promise.all(files.map(async fileName => {
      const fileInfo = await FileSystem.getInfoAsync(`${imagesDir}/${fileName}`);
      return fileInfo.exists && 'size' in fileInfo ? (fileInfo.size || 0) : 0;
    }));
    return sizes.reduce((sum, size) => sum + size, 0);
  }

  /**
   * 导出所有数据（用于备份）
   */
  async exportAllData(): Promise<string> {
    await this.ensureInitialized();
    
    const tickets = await this.getTickets();
    const collections = await this.getCollections();
    const tags = await this.getTags();
    const settings = await this.getSettings();

    const exportData = {
      version: 1,
      exportedAt: new Date().toISOString(),
      tickets: [],
      collections,
      tags,
      settings,
    };

    // 导出完整票据数据
    for (const item of tickets) {
      const ticket = await this.getTicket(item.id);
      if (ticket) {
        (exportData.tickets as any[]).push(ticket);
      }
    }

    return JSON.stringify(exportData, null, 2);
  }

  /**
   * 清空所有本地数据
   * Web平台跳过操作（不支持本地文件系统）
   */
  async clearAllData(): Promise<void> {
    await this.ensureInitialized();
    
    // Web平台不支持文件系统
    if (Platform.OS === 'web') {
      console.log('[LocalStorage] Web平台跳过清空本地数据');
      return;
    }
    
    // 删除整个基础目录
    const fileInfo = await FileSystem.getInfoAsync(this.baseDir);
    if (fileInfo.exists) {
      await FileSystem.deleteAsync(this.baseDir, { idempotent: true });
    }
    
    // 重新初始化
    this.initialized = false;
    this.cachedSettings = null;
    this.ticketIndexCache = null;
    await this.initialize();
    
    console.log('[LocalStorage] 已清空所有数据');
  }
}

// 导出单例
export const localTicketService = new LocalTicketService();
