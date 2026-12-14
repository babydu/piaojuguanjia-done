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
import { isPrivacySessionUnlocked, lockPrivacySession, registerPrivacyCacheCleanup, getNativeExportPrivacySession, getPrivacySessionGeneration } from '@/services/security/PrivacySession';
import { exportBridge, type ExportRegistration } from '@/services/export/NativeExport';
import type { ExportGroup, ExportFormat } from '@/services/export/exportModel';

// documentDirectory 需要从 FileSystem 获取
const getBaseDirectory = (): string => {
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
  TicketTagRef,
  DEFAULT_TICKET_INDEX,
  DEFAULT_COLLECTIONS_DATA,
  DEFAULT_TAGS_DATA,
  DEFAULT_LOCAL_SETTINGS,
  normalizeLocalSettings,
} from './types';
import { normalizeTagNames } from './tag-utils';
import { resolveTicketTagRefs } from './tag-refs';
import { SqliteTicketIndexStore } from './SqliteTicketIndexStore';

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
const PRIVATE_META_FILE = 'meta.enc';
const PRIVATE_MIGRATION_FILE = '.private-migration.json';
const RESTORE_STAGING_DIR = 'import-staging';
const RESTORE_JOURNAL_FILE = '.restore-journal.json';

interface PrivateMigration {
  targetPrivate: boolean;
  sourcePaths: string[];
  preparedPaths: string[];
}

interface StagedRestoreJournal {
  version: 1;
  phase: 'staging' | 'publishing';
  stagingRoot: string;
  tickets: Array<{ ticketId: string; hadPreviousTicket: boolean }>;
  createdCollectionIds: string[];
  createdTagIds: string[];
  updatedAt: string;
}

/** 旧备份中的历史云标记，仅用于恢复兼容，不触发任何云端行为。 */
export interface LocalTicketLegacyCloudFields {
  isCloudSynced?: boolean;
  cloudId?: string;
}

export interface BatchDeleteResult {
  succeeded: string[];
  failed: Array<{ id: string; reason: string }>;
}

/** 独占操作内部使用的写入口；直接复用已持有的串行队列，避免重入死锁。 */
export interface LocalTicketMutationContext {
  getTicket(ticketId: string, cachedIndex?: TicketIndex): Promise<LocalTicket | null>;
  /** Export must not migrate or rewrite archived metadata/images as a side effect of reading. */
  getTicketForExport(ticketId: string): Promise<LocalTicket | null>;
  registerExportSelection(groups: readonly ExportGroup[], format: ExportFormat, configuration: string): Promise<ExportRegistration>;
  getTicketIndex(): Promise<TicketIndex>;
  getTickets(options?: {
    sortBy?: 'newest' | 'oldest';
    tagFilter?: string;
    collectionFilter?: string;
  }): Promise<TicketIndexItem[]>;
  getCollections(): Promise<Array<LocalCollection & { ticketCount: number }>>;
  getTags(): Promise<LocalTag[]>;
  getSettings(): Promise<LocalSettings>;
  createCollection(
    name: string,
    legacyCloud?: LocalTicketLegacyCloudFields,
    stagingRoot?: string,
    preferredId?: string,
  ): Promise<LocalCollection>;
  deleteCollection(collectionId: string): Promise<boolean>;
  createTag(name: string, legacyCloud?: LocalTicketLegacyCloudFields): Promise<LocalTag>;
  ensureTagForRestore(
    name: string,
    legacyCloud?: LocalTicketLegacyCloudFields,
    stagingRoot?: string,
    preferredId?: string,
  ): Promise<{ tag: LocalTag; created: boolean }>;
  deleteTag(tagId: string): Promise<boolean>;
  deleteTickets(ticketIds: readonly string[]): Promise<BatchDeleteResult>;
  updateSettings(settings: Partial<LocalSettings>): Promise<LocalSettings>;
  beginStagedRestore(): Promise<string>;
  recordStagedRestoreSideEffects(
    stagingRoot: string,
    collectionIds: string[],
    tagIds: string[],
  ): Promise<void>;
  discardStagedRestore(stagingRoot: string): Promise<void>;
  rollbackStagedRestore(stagingRoot: string): Promise<void>;
  writeRestoredTicketMetadata(directory: string, ticket: LocalTicket, stagingRoot?: string): Promise<void>;
  publishStagedRestores(stagingRoot: string, ticketIds: string[]): Promise<void>;
}

/** 恢复发布回滚未完成：暂存目录中的原始票据必须保留用于人工恢复。 */
export class StagedRestoreRollbackError extends Error {
  constructor(
    readonly stagingRoot: string,
    readonly originalError: unknown,
    readonly rollbackErrors: readonly unknown[],
  ) {
    super('恢复失败且自动回滚未完成，原始恢复副本已保留，请勿删除应用数据并联系支持人员');
    this.name = 'StagedRestoreRollbackError';
  }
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
  /** 非私密票据的正文搜索缓存；以 updatedAt 为版本，索引变更/切换账号时整体失效。 */
  private ticketSearchCache = new Map<string, { updatedAt: string; haystack: string }>();
  private ticketSearchCacheChars = 0;
  private static readonly SEARCH_CACHE_MAX_CHARS = 4_000_000;
  private indexFlushTimer: ReturnType<typeof setTimeout> | null = null;
  private indexWriteChain: Promise<void> = Promise.resolve();
  private static readonly INDEX_FLUSH_DEBOUNCE_MS = 150;
  // 所有数据写操作共用串行队列。公共写方法一律入队；队列内部只调用显式 Internal 方法，
  // 避免独占操作期间其他功能提交的写请求绕过队列。
  private mutationTail: Promise<void> = Promise.resolve();
  private activeReadCount = 0;
  private readIdleBarrier: Promise<void> = Promise.resolve();
  private releaseReadIdleBarrier: (() => void) | null = null;
  private exclusiveReadBarrier: Promise<void> | null = null;
  private privateImageCacheTail: Promise<void> = Promise.resolve();
  private privateImageCacheLeases = 0;
  private initializationPromise: Promise<void> | null = null;
  // SQLite 仅作为 JSON 索引的影子副本；任何故障都不能阻断票据主流程。
  private sqliteIndexStore: SqliteTicketIndexStore | null = null;
  private sqliteIndexDisabled = false;
  private sqliteIndexFailureLogged = false;
  // 索引 isPrivate 自愈是否已在本次会话完成（成功后置位，见 getTickets）
  private privateFlagRepairDone = false;

  private getPrivateCacheDir(): string {
    return `${FileSystem.cacheDirectory}TicketManager-private/${this.currentOwnerId}`;
  }

  private async writeTicketMetadata(directory: string, ticket: LocalTicket): Promise<void> {
    if (!ticket.isPrivate) {
      await this.writeJsonFile(`${directory}/${META_FILE}`, ticket);
      await FileSystem.deleteAsync(`${directory}/${PRIVATE_META_FILE}`, { idempotent: true });
      return;
    }
    const temporaryPath = `${directory}/.${META_FILE}-${Crypto.randomUUID()}.plain`;
    try {
      await this.writeJsonFile(temporaryPath, ticket);
      await encryptFile(temporaryPath, `${directory}/${PRIVATE_META_FILE}`);
      await FileSystem.deleteAsync(`${directory}/${META_FILE}`, { idempotent: true });
    } finally {
      await FileSystem.deleteAsync(temporaryPath, { idempotent: true });
    }
  }

  async writeRestoredTicketMetadata(directory: string, ticket: LocalTicket, stagingRoot?: string): Promise<void> {
    return this.withMutation(() => this.writeRestoredTicketMetadataInternal(directory, ticket, stagingRoot));
  }

  private async writeRestoredTicketMetadataInternal(
    directory: string,
    ticket: LocalTicket,
    stagingRoot?: string,
  ): Promise<void> {
    const prepared = await this.prepareTicketTagRefs(ticket, stagingRoot);
    await this.writeTicketMetadata(directory, prepared);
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
        return await this.readJsonFile<LocalTicket | null>(temporaryPath, null);
      } finally {
        await FileSystem.deleteAsync(temporaryPath, { idempotent: true });
      }
    }
    return this.readJsonFile<LocalTicket | null>(`${directory}/${META_FILE}`, null);
  }

  /** 写元数据前补齐稳定标签引用，并保留标签表中零计数标签的 ID。 */
  private async prepareTicketTagRefs(ticket: LocalTicket, stagingRoot?: string): Promise<LocalTicket> {
    const tagsPath = `${this.baseDir}/${TAGS_FILE}`;
    const data = await this.readJsonFile<LocalTagsData>(tagsPath, DEFAULT_TAGS_DATA);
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
      await this.recordStagedRestoreSideEffectsInternal(stagingRoot, [], createdTagIds);
    }
    if (createdTagIds.length > 0) {
      data.lastUpdated = new Date().toISOString();
      await this.writeJsonFile(tagsPath, data);
    }
    return { ...ticket, tags: refs.map(ref => ref.name), tagRefs: refs };
  }

  /** 一次性迁移公开票据的历史名称标签；私密元数据在解锁后的写路径中迁移。 */
  private async migratePublicTicketTagRefs(): Promise<void> {
    const index = await this.readTicketIndexRaw();
    const tagsPath = `${this.baseDir}/${TAGS_FILE}`;
    const data = await this.readJsonFile<LocalTagsData>(tagsPath, DEFAULT_TAGS_DATA);
    let tagsChanged = false;
    let indexChanged = false;
    for (const item of index.tickets) {
      if (item.isPrivate !== false) continue;
      const ticket = await this.readTicketMetadata(`${this.baseDir}/${TICKETS_DIR}/${item.id}`);
      if (!ticket) continue;
      const { refs, changed } = resolveTicketTagRefs(ticket.tags, ticket.tagRefs, data.tags, () => Crypto.randomUUID());
      if (!changed) continue;
      for (const ref of refs) {
        if (!data.tags.some(tag => tag.id === ref.id || tag.name === ref.name)) {
          data.tags.push({ id: ref.id, name: ref.name, count: 0, isCloudSynced: false });
          tagsChanged = true;
        }
      }
      const migrated = { ...ticket, tags: refs.map(ref => ref.name), tagRefs: refs };
      await this.writeTicketMetadata(`${this.baseDir}/${TICKETS_DIR}/${item.id}`, migrated);
      const position = index.tickets.findIndex(candidate => candidate.id === item.id);
      if (position >= 0) index.tickets[position] = this.createTicketIndexItem(migrated);
      indexChanged = true;
    }
    if (tagsChanged) {
      data.lastUpdated = new Date().toISOString();
      await this.writeJsonFile(tagsPath, data);
    }
    if (indexChanged) await this.updateTicketIndexInternal(index);
  }

  private createPrivateIndexPlaceholder(ticketId: string): TicketIndexItem {
    return {
      id: ticketId,
      title: '私密票据',
      ticketDate: null,
      createdAt: new Date(0).toISOString(),
      updatedAt: new Date(0).toISOString(),
      isCloudSynced: false,
      isPrivate: true,
      imageCount: 0,
      metadataPending: true,
    };
  }

  /** 私密票据的标题、日期、合集和缩略图绝不写入明文索引。 */
  private createTicketIndexItem(ticket: LocalTicket, includePrivateMetadata = false): TicketIndexItem {
    if (ticket.isPrivate && !includePrivateMetadata) return this.createPrivateIndexPlaceholder(ticket.id);
    const rawThumb = ticket.images[0]?.thumbnailPath;
    const thumbnailPath = (rawThumb && this.isSafeRelativeImagePath(rawThumb) ? rawThumb : undefined)
      || ticket.images[0]?.localPath;
    return {
      id: ticket.id,
      title: ticket.title,
      ticketDate: ticket.ticketDate || null,
      createdAt: ticket.createdAt,
      updatedAt: ticket.updatedAt,
      isCloudSynced: ticket.isCloudSynced,
      isPrivate: ticket.isPrivate,
      cloudId: ticket.cloudId,
      collectionId: ticket.collectionId,
      collectionName: ticket.collectionName,
      tagRefs: ticket.tagRefs?.map(ref => ({ ...ref })),
      hasOcr: Boolean(ticket.ocrText?.trim()),
      thumbnailPath,
      imageCount: ticket.images.length,
    };
  }

  /** 公开转私密提交前先遮蔽明文索引；后续迁移失败也不能泄露标题、日期或缩略图。 */
  private async maskTicketIndexAsPrivate(ticketId: string): Promise<void> {
    const index = await this.readTicketIndexRaw();
    const position = index.tickets.findIndex(item => item.id === ticketId);
    const placeholder = this.createPrivateIndexPlaceholder(ticketId);
    if (position >= 0) index.tickets[position] = placeholder;
    else index.tickets.unshift(placeholder);
    await this.updateTicketIndexInternal(index);
    await this.flushTicketIndexInternal();
  }

  /** 根据票据目录修复索引；私密票锁定态只写不泄露内容的占位项。 */
  private async repairIndexForTicketDirectory(ticketId: string): Promise<void> {
    const ticketDir = `${this.baseDir}/${TICKETS_DIR}/${ticketId}`;
    const ticket = await this.readTicketMetadata(ticketDir);
    if (ticket) {
      await this.addToIndex(ticket);
      return;
    }

    const encryptedMeta = await FileSystem.getInfoAsync(`${ticketDir}/${PRIVATE_META_FILE}`);
    if (!encryptedMeta.exists) {
      throw new Error('票据元数据不存在或不可读');
    }

    const index = await this.readTicketIndexRaw();
    const existingIndex = index.tickets.findIndex(item => item.id === ticketId);
    const placeholder = this.createPrivateIndexPlaceholder(ticketId);
    if (existingIndex >= 0) {
      index.tickets[existingIndex] = placeholder;
    } else {
      index.tickets.unshift(placeholder);
    }
    await this.updateTicketIndexInternal(index);
  }

  private async reconcileTicketIndex(): Promise<void> {
    const index = await this.readTicketIndexRaw();
    const indexedIds = new Set(index.tickets.map(t => t.id));
    const ticketsDir = `${this.baseDir}/${TICKETS_DIR}`;
    const entries = await FileSystem.readDirectoryAsync(ticketsDir);
    const activeIds = new Set(entries.filter(id => !id.startsWith('.') && id !== INDEX_FILE));
    const missing = [...activeIds].filter(id => !indexedIds.has(id));
    // 历史索引可能没有 isPrivate；启动阶段一并修复，避免并发统计把公共票据误判为不可见。
    const missingPrivateFlags = index.tickets
      .filter(item => item.isPrivate === undefined && activeIds.has(item.id))
      .map(item => item.id);
    const encryptedMetaIds = new Set<string>();
    for (const ticketId of activeIds) {
      const encryptedMeta = await FileSystem.getInfoAsync(`${ticketsDir}/${ticketId}/${PRIVATE_META_FILE}`);
      if (encryptedMeta.exists) encryptedMetaIds.add(ticketId);
    }
    const indexById = new Map(index.tickets.map(item => [item.id, item]));
    const privacyConflicts = [...activeIds].filter(ticketId => {
      const item = indexById.get(ticketId);
      return encryptedMetaIds.has(ticketId)
        ? !item?.isPrivate
        : item?.isPrivate === true;
    });
    const repairIds = [...new Set([...missing, ...missingPrivateFlags, ...privacyConflicts])];

    // 删除操作崩溃在“目录已移入回收站、索引尚未移除”之间时，清掉幽灵索引项。
    const staleIds = index.tickets
      .map(item => item.id)
      .filter(id => !activeIds.has(id));
    if (staleIds.length > 0) {
      const remaining: TicketIndexItem[] = [];
      for (const item of index.tickets) {
        if (activeIds.has(item.id)) {
          remaining.push(item);
          continue;
        }
        const trashInfo = await FileSystem.getInfoAsync(`${this.baseDir}/${TRASH_DIR}/${item.id}`);
        if (trashInfo.exists) {
          console.warn('[LocalStorage] 清理已移入回收站的幽灵索引项:', item.id);
        } else {
          console.error('[LocalStorage] 索引目录与活动目录均缺失，保留索引待人工恢复:', item.id);
          remaining.push(item);
        }
      }
      index.tickets = remaining;
      await this.updateTicketIndexInternal(index);
    }

    if (repairIds.length === 0) return;
    console.log('[LocalStorage] 索引缺少票据或隐私标记，尝试自愈:', repairIds.length);
    for (const ticketId of repairIds) {
      try {
        await this.repairIndexForTicketDirectory(ticketId);
        console.log('[LocalStorage] 已自愈索引项:', ticketId);
      } catch (error) {
        console.error('[LocalStorage] 自愈失败:', ticketId, error);
      }
    }
  }

  private isSafeRestoreStagingRoot(stagingRoot: string): boolean {
    const prefix = `${this.baseDir}/${RESTORE_STAGING_DIR}/`;
    return stagingRoot.startsWith(prefix)
      && /^[\w-]+$/.test(stagingRoot.slice(prefix.length));
  }

  private async beginStagedRestoreInternal(): Promise<string> {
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

  private async readStagedRestoreJournal(): Promise<StagedRestoreJournal | null> {
    const journalPath = `${this.baseDir}/${RESTORE_JOURNAL_FILE}`;
    const journalInfo = await FileSystem.getInfoAsync(journalPath);
    if (!journalInfo.exists) return null;
    const journal = await this.readJsonFile<StagedRestoreJournal | null>(journalPath, null);
    if (!journal
      || journal.version !== 1
      || (journal.phase !== 'staging' && journal.phase !== 'publishing')
      || !this.isSafeRestoreStagingRoot(journal.stagingRoot)
      || !Array.isArray(journal.tickets)
      || !Array.isArray(journal.createdCollectionIds)
      || !Array.isArray(journal.createdTagIds)) {
      throw new Error('恢复日志损坏或路径无效，已保留现场');
    }
    return journal;
  }

  private async recordStagedRestoreSideEffectsInternal(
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

  private async discardStagedRestoreInternal(stagingRoot: string): Promise<void> {
    if (!this.isSafeRestoreStagingRoot(stagingRoot)) throw new Error('恢复暂存目录无效');
    const journal = await this.readStagedRestoreJournal();
    if (journal && journal.stagingRoot !== stagingRoot) throw new Error('恢复日志与暂存目录不匹配');
    await FileSystem.deleteAsync(stagingRoot, { idempotent: true });
    await FileSystem.deleteAsync(`${this.baseDir}/${RESTORE_JOURNAL_FILE}`, { idempotent: true });
  }

  /** 普通恢复失败只移除本次新建的元数据 ID，绝不按名称修改其他票据。 */
  private async rollbackStagedRestoreInternal(stagingRoot: string): Promise<void> {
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

  private async removeStagedRestoreSideEffects(journal: StagedRestoreJournal): Promise<void> {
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

  private async recoverStagedRestores(): Promise<string[] | null> {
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

  private async cleanupOrphanTemporaryFiles(allowRestoreStagingCleanup: boolean): Promise<void> {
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

  private async writePrivateMigration(directory: string, migration: PrivateMigration): Promise<void> {
    await this.writeJsonFile(`${directory}/${PRIVATE_MIGRATION_FILE}`, migration);
  }

  private async finalizePrivateMigration(directory: string, migration: PrivateMigration): Promise<void> {
    await Promise.all(migration.sourcePaths.map(path => FileSystem.deleteAsync(path, { idempotent: true })));
    await FileSystem.deleteAsync(`${directory}/${PRIVATE_MIGRATION_FILE}`, { idempotent: true });
  }

  private async recoverPrivateMigrations(): Promise<string[]> {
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

  constructor() {
    // 使用应用的文档目录，确保路径正确拼接
    // getBaseDirectory() 返回不带尾部斜杠的路径，如 file:///data/.../files
    // BASE_DIR 是 TicketManager，所以需要添加斜杠
    this.baseDir = `${getBaseDirectory()}/${BASE_DIR}`;
    registerPrivacyCacheCleanup(() => this.clearPrivateImageCache());
  }

  /**
   * 串行化所有数据写操作。公共写方法必须走该队列；
   * 队列内部通过显式 Internal 方法复用当前任务，避免重入死锁。
   */
  private withMutation<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.mutationTail.then(operation);
    this.mutationTail = result.then(() => undefined, () => undefined);
    return result;
  }

  private async acquirePublicRead(): Promise<() => void> {
    while (this.exclusiveReadBarrier) {
      await this.exclusiveReadBarrier;
    }
    this.activeReadCount += 1;
    if (this.activeReadCount === 1) {
      this.readIdleBarrier = new Promise<void>(resolve => {
        this.releaseReadIdleBarrier = resolve;
      });
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.activeReadCount -= 1;
      if (this.activeReadCount === 0) {
        const release = this.releaseReadIdleBarrier;
        this.releaseReadIdleBarrier = null;
        this.readIdleBarrier = Promise.resolve();
        release?.();
      }
    };
  }

  /**
   * 备份/恢复等独占操作：执行前等待并落盘已有写操作，执行期间其他写操作全部排队，
   * 结束后再允许后续写入。界面层还提供全局遮罩，防止用户操作其他功能。
   */
  async runExclusiveOperation<T>(
    label: string,
    operation: (mutation: LocalTicketMutationContext) => Promise<T>,
  ): Promise<T> {
    const previousBarrier = this.exclusiveReadBarrier;
    let releaseCurrentBarrier!: () => void;
    const currentBarrier = new Promise<void>(resolve => {
      releaseCurrentBarrier = resolve;
    });
    const combinedBarrier = previousBarrier
      ? Promise.all([previousBarrier, currentBarrier]).then(() => undefined)
      : currentBarrier;
    this.exclusiveReadBarrier = combinedBarrier;
    return this.withMutation(async () => {
      try {
        await this.readIdleBarrier;
        console.log('[LocalStorage] 开始独占操作:', label);
        await this.flushTicketIndexInternal();
        const mutation: LocalTicketMutationContext = {
          getTicket: ticketId => this.getTicketInternal(ticketId),
          getTicketForExport: ticketId => this.getTicketInternal(ticketId, undefined, false),
          registerExportSelection: async (groups, format, configuration) => {
            const generation = getPrivacySessionGeneration();
            const selections = [];
            for (const group of groups) {
              const ticket = await this.getTicketInternal(group.ticketId, undefined, false);
              if (!ticket || ticket.trashedAt || ticket.id !== group.ticketId) throw new Error('导出选择已失效，请重新选择');
              for (const id of group.imageIds) if (ticket.images.filter(image => image.id === id).length !== 1) throw new Error('导出选择已失效，请重新选择');
              selections.push({ ticketId: ticket.id, imageIds: group.imageIds, updatedAt: ticket.updatedAt, metadata: { id: ticket.id, updatedAt: ticket.updatedAt, isPrivate: ticket.isPrivate, images: ticket.images.map(image => ({ id: image.id, localPath: image.localPath })) } });
            }
            const token = await getNativeExportPrivacySession();
            if (generation !== getPrivacySessionGeneration()) throw new Error('隐私会话已失效，请重新解锁并预览');
            return exportBridge().registerSelection(this.currentOwnerId, JSON.stringify(selections), format, configuration, token);
          },
          getTicketIndex: () => this.getTicketIndexInternal(),
          getTickets: options => this.getTicketsInternal(options),
          getCollections: () => this.getCollectionsInternal(),
          getTags: () => this.getTagsInternal(),
          getSettings: () => this.getSettingsInternal(),
          createCollection: (name, legacyCloud, stagingRoot, preferredId) =>
            this.createCollectionInternal(name, legacyCloud, stagingRoot, preferredId),
          deleteCollection: collectionId => this.deleteCollectionInternal(collectionId),
          createTag: (name, legacyCloud) => this.createTagInternal(name, legacyCloud),
          ensureTagForRestore: (name, legacyCloud, stagingRoot, preferredId) =>
            this.ensureTagForRestoreInternal(name, legacyCloud, stagingRoot, preferredId),
          deleteTag: tagId => this.deleteTagInternal(tagId),
          deleteTickets: ticketIds => this.deleteTicketsInternal(ticketIds),
          updateSettings: settings => this.updateSettingsInternal(settings),
          beginStagedRestore: () => this.beginStagedRestoreInternal(),
          recordStagedRestoreSideEffects: (stagingRoot, collectionIds, tagIds) =>
            this.recordStagedRestoreSideEffectsInternal(stagingRoot, collectionIds, tagIds),
          discardStagedRestore: stagingRoot => this.discardStagedRestoreInternal(stagingRoot),
          rollbackStagedRestore: stagingRoot => this.rollbackStagedRestoreInternal(stagingRoot),
          writeRestoredTicketMetadata: (directory, ticket, stagingRoot) =>
            this.writeRestoredTicketMetadataInternal(directory, ticket, stagingRoot),
          publishStagedRestores: (stagingRoot, ticketIds) =>
            this.publishStagedRestoresInternal(stagingRoot, ticketIds),
        };
        try {
          return await operation(mutation);
        } finally {
          await this.flushTicketIndexInternal();
        }
      } finally {
        releaseCurrentBarrier();
        if (this.exclusiveReadBarrier === combinedBarrier) this.exclusiveReadBarrier = null;
      }
    });
  }

  /**
   * 设置当前用户标识（用于数据隔离）
   * 游客模式使用 'guest'，已登录用户使用 userId
   * 切换用户时会重新初始化目录结构
   */
  async setOwnerId(ownerId: string): Promise<void> {
    return this.runExclusiveOperation('切换用户', async () => {
      await this.setOwnerIdInternal(ownerId);
    });
  }

  private async setOwnerIdInternal(ownerId: string): Promise<void> {
    if (this.initializationPromise) {
      await this.initializationPromise;
    }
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
    await this.flushTicketIndexInternal();
    await this.closeSqliteIndexStore();
    await this.clearPrivateImageCache();
    this.currentOwnerId = ownerId;
    // 用户切换后设置与索引缓存必须失效，否则会读到上一用户的数据
    this.cachedSettings = null;
    this.ticketIndexCache = null;
    this.clearTicketSearchCache();
    this.sqliteIndexDisabled = false;
    this.sqliteIndexFailureLogged = false;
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
    if (this.initializationPromise) return this.initializationPromise;

    const promise = this.initializeInternal();
    this.initializationPromise = promise;
    try {
      await promise;
    } finally {
      if (this.initializationPromise === promise) {
        this.initializationPromise = null;
      }
    }
  }

  private async initializeInternal(): Promise<void> {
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

      // 进程重启后隐私会话必然锁定，先清除上一进程可能遗留的明文图片/元数据缓存。
      await this.clearPrivateImageCache();

      // 先恢复可能残留的索引写入中间态；主 JSON 与备份都损坏时再尝试 SQLite 快照。
      await this.recoverIndexFile();
      await this.restoreCorruptIndexFromSqlite();
      await Promise.all([
        this.recoverAtomicFile(`${this.baseDir}/${COLLECTIONS_FILE}`),
        this.recoverAtomicFile(`${this.baseDir}/${TAGS_FILE}`),
        this.recoverAtomicFile(`${this.baseDir}/${SETTINGS_FILE}`),
      ]);

      // 初始化索引文件
      await this.initIndexFile();

      // 初始化合集文件
      await this.initCollectionsFile();

      // 初始化标签文件
      await this.initTagsFile();

      // 初始化设置文件
      await this.initSettingsFile();

      const recoveredRestoreTicketIds = await this.recoverStagedRestores();
      if (recoveredRestoreTicketIds === null) {
        throw new Error('检测到未完成的恢复且无法安全回滚，已保留现场，请勿清理应用数据并联系支持人员');
      }
      const [recoveredTicketIds] = await Promise.all([
        this.recoverPrivateMigrations(),
        this.cleanupOrphanTemporaryFiles(recoveredRestoreTicketIds !== null),
      ]);
      // 迁移或恢复崩溃可能使索引仍指向中间态；按恢复后的权威文件修复。
      for (const ticketId of [...recoveredTicketIds, ...(recoveredRestoreTicketIds ?? [])]) {
        try {
          await this.repairIndexForTicketDirectory(ticketId);
        } catch (error) {
          console.error('[LocalStorage] 隐私迁移后索引修复失败:', ticketId, error);
        }
      }
      await this.migratePublicTicketTagRefs();
      await this.reconcileTicketIndex();
      // 清理旧版本已经写入明文的私密索引字段；此后私密索引只保留标识和占位状态。
      const indexToSanitize = await this.readTicketIndexRaw();
      let privateIndexSanitized = false;
      indexToSanitize.tickets = indexToSanitize.tickets.map(item => {
        if (!item.isPrivate) return item;
        const placeholder = this.createPrivateIndexPlaceholder(item.id);
        if (JSON.stringify(item) === JSON.stringify(placeholder)) return item;
        privateIndexSanitized = true;
        return placeholder;
      });
      if (privateIndexSanitized) await this.updateTicketIndexInternal(indexToSanitize);
      await this.flushTicketIndexInternal();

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
   * 读取 JSON 文件。文件不存在时返回默认值；已存在但读取/解析失败必须抛错，
   * 不能把损坏数据静默当成空数据，否则会造成设置重置或票据“消失”。
   */
  private async readJsonFile<T>(filePath: string, defaultValue: T): Promise<T> {
    if (Platform.OS === 'web') {
      return JSON.parse(JSON.stringify(defaultValue)) as T;
    }

    const fileInfo = await FileSystem.getInfoAsync(filePath);
    if (!fileInfo.exists) {
      return JSON.parse(JSON.stringify(defaultValue)) as T;
    }

    try {
      const content = await FileSystem.readAsStringAsync(filePath);
      return JSON.parse(content) as T;
    } catch {
      // Parser errors may echo decrypted OCR/text; never log file paths or exception payloads.
      console.error('[LocalStorage] JSON 文件读取失败');
      throw new Error('本地数据文件损坏');
    }
  }

  /**
   * 所有 JSON 文件统一使用临时文件 + 备份文件 + rename 的原子替换流程。
   * compact 只控制格式，不再决定是否具备崩溃一致性。
   */
  private async writeJsonFile<T>(filePath: string, data: T, compact: boolean = false): Promise<void> {
    if (Platform.OS === 'web') return;

    const temporaryPath = `${filePath}.tmp`;
    const backupPath = `${filePath}.bak`;
    const payload = compact ? JSON.stringify(data) : JSON.stringify(data, null, 2);

    try {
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
    } catch (error) {
      console.error(`[LocalStorage] 写入文件失败 ${filePath}:`, error);
      throw error;
    }
  }

  /** 恢复任意原子 JSON 写入中断后留下的 .tmp/.bak 文件。 */
  private async recoverAtomicFile(filePath: string): Promise<void> {
    const temporaryPath = `${filePath}.tmp`;
    const backupPath = `${filePath}.bak`;
    const [fileInfo, temporaryInfo, backupInfo] = await Promise.all([
      FileSystem.getInfoAsync(filePath),
      FileSystem.getInfoAsync(temporaryPath),
      FileSystem.getInfoAsync(backupPath),
    ]);

    if (fileInfo.exists) {
      if (temporaryInfo.exists) await FileSystem.deleteAsync(temporaryPath, { idempotent: true });
      if (backupInfo.exists) await FileSystem.deleteAsync(backupPath, { idempotent: true });
      return;
    }
    if (temporaryInfo.exists) {
      await FileSystem.moveAsync({ from: temporaryPath, to: filePath });
      if (backupInfo.exists) await FileSystem.deleteAsync(backupPath, { idempotent: true });
      return;
    }
    if (backupInfo.exists) {
      await FileSystem.moveAsync({ from: backupPath, to: filePath });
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

  // ==================== 票据索引操作 ====================

  /**
   * 获取票据索引
   */
  async getTicketIndex(): Promise<TicketIndex> {
    const release = await this.acquirePublicRead();
    try {
      return await this.getTicketIndexInternal();
    } finally {
      release();
    }
  }

  private async getTicketIndexInternal(): Promise<TicketIndex> {
    await this.ensureInitialized();
    return this.readTicketIndexRaw();
  }

  private static isTicketIndexSnapshot(value: unknown): value is TicketIndex {
    if (!value || typeof value !== 'object') return false;
    const snapshot = value as Partial<TicketIndex>;
    return Array.isArray(snapshot.tickets)
      && snapshot.tickets.every(item => item && typeof item.id === 'string' && typeof item.title === 'string');
  }

  /**
   * 仅在 index.json 已存在但无法解析时，使用最近一次成功写入的 SQLite 快照。
   * 正常缺失/空库不读取旧副本；恢复项必须对应仍存在的票据目录，避免复活永久删除的数据。
   */
  private async restoreCorruptIndexFromSqlite(): Promise<void> {
    if (Platform.OS === 'web' || this.sqliteIndexDisabled) return;
    const indexPath = `${this.baseDir}/${TICKETS_DIR}/${INDEX_FILE}`;
    const info = await FileSystem.getInfoAsync(indexPath);
    if (!info.exists) return;

    let content: string;
    try {
      content = await FileSystem.readAsStringAsync(indexPath);
    } catch {
      // IO 读取失败不等于 JSON 损坏，保留原错误语义，避免用旧快照掩盖存储故障。
      return;
    }
    try {
      JSON.parse(content);
      return;
    } catch {
      // 只有解析失败才进入快照恢复。
    }

    try {
      if (!this.sqliteIndexStore) this.sqliteIndexStore = new SqliteTicketIndexStore(this.baseDir);
      const snapshot = await this.sqliteIndexStore.getAll();
      if (!LocalTicketService.isTicketIndexSnapshot(snapshot)) {
        throw new Error('SQLite 索引快照无效');
      }
      const ticketsDir = `${this.baseDir}/${TICKETS_DIR}`;
      const entries = await FileSystem.readDirectoryAsync(ticketsDir);
      const activeIds = new Set(entries.filter(id => !id.startsWith('.') && id !== INDEX_FILE));
      const restored: TicketIndex = {
        ...snapshot,
        tickets: snapshot.tickets.filter(item => activeIds.has(item.id)),
        lastUpdated: new Date().toISOString(),
      };
      // 保留原损坏文件供人工排查；原子写回会把它移动为 .bak，因此先复制到独立现场文件。
      // 点开头的现场文件会被票据目录扫描忽略，避免被 reconciliation 当成异常票据。
      const quarantinePath = `${this.baseDir}/${TICKETS_DIR}/.index-corrupt-${Date.now()}`;
      await FileSystem.copyAsync({ from: indexPath, to: quarantinePath }).catch(() => undefined);
      await this.writeJsonFile(indexPath, restored, true);
      this.ticketIndexCache = restored;
      console.warn('[LocalStorage] 已从 SQLite 快照恢复损坏的 JSON 索引');
    } catch (error) {
      this.sqliteIndexDisabled = true;
      await this.closeSqliteIndexStore();
      console.error('[LocalStorage] SQLite 索引恢复失败，保留损坏现场:', error);
    }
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
    return this.withMutation(() => this.updateTicketIndexInternal(index));
  }

  private clearTicketSearchCache(): void {
    this.ticketSearchCache.clear();
    this.ticketSearchCacheChars = 0;
  }

  private cacheTicketSearchText(ticket: LocalTicket, haystack: string): string {
    const previous = this.ticketSearchCache.get(ticket.id);
    if (previous) this.ticketSearchCacheChars -= previous.haystack.length;
    this.ticketSearchCache.set(ticket.id, { updatedAt: ticket.updatedAt, haystack });
    this.ticketSearchCacheChars += haystack.length;
    while (this.ticketSearchCacheChars > LocalTicketService.SEARCH_CACHE_MAX_CHARS && this.ticketSearchCache.size > 0) {
      const oldestKey = this.ticketSearchCache.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = this.ticketSearchCache.get(oldestKey);
      if (oldest) this.ticketSearchCacheChars -= oldest.haystack.length;
      this.ticketSearchCache.delete(oldestKey);
    }
    return haystack;
  }

  private async getTicketSearchData(
    item: TicketIndexItem,
  ): Promise<{ haystack: string; ticket?: LocalTicket } | null> {
    const cached = this.ticketSearchCache.get(item.id);
    if (cached && cached.updatedAt === item.updatedAt) return { haystack: cached.haystack };
    const ticket = await this.getTicketInternal(item.id);
    if (!ticket) return null;
    const haystack = [
      ticket.summary,
      ticket.notes,
      ticket.location,
      ticket.ocrText,
      ...ticket.tags,
    ].filter(Boolean).join('\n').toLowerCase();
    this.cacheTicketSearchText(ticket, haystack);
    return { haystack, ticket };
  }

  private async updateTicketIndexInternal(index: TicketIndex): Promise<void> {
    index.lastUpdated = new Date().toISOString();
    this.ticketIndexCache = index;
    this.clearTicketSearchCache();
    this.scheduleIndexFlush();
  }

  /**
   * 将内存中的索引缓存立即落盘，并等待排队的写任务完成。
   */
  async flushTicketIndex(): Promise<void> {
    return this.withMutation(() => this.flushTicketIndexInternal());
  }

  private async flushTicketIndexInternal(): Promise<void> {
    if (this.indexFlushTimer !== null) {
      clearTimeout(this.indexFlushTimer);
      this.indexFlushTimer = null;
    }
    // 即使没有待执行的防抖任务，也要显式刷新：启动恢复和用户切换都依赖此入口
    // 把已经加载的 JSON 索引同步到影子数据库。
    // 写链自身必须从失败中恢复，否则一次磁盘故障会让后续所有刷新永久拒绝执行。
    const write = this.indexWriteChain.then(() => this.flushTicketIndexNow());
    this.indexWriteChain = write.catch(() => undefined);
    await write;
  }

  private scheduleIndexFlush(): void {
    if (this.indexFlushTimer !== null) {
      clearTimeout(this.indexFlushTimer);
    }
    this.indexFlushTimer = setTimeout(() => {
      this.indexFlushTimer = null;
      void this.flushTicketIndex().catch(error => console.error('[LocalStorage] 索引落盘失败:', error));
    }, LocalTicketService.INDEX_FLUSH_DEBOUNCE_MS);
  }

  private async syncSqliteTicketIndex(snapshot: TicketIndex): Promise<void> {
    if (Platform.OS === 'web' || this.sqliteIndexDisabled) return;
    try {
      if (!this.sqliteIndexStore) {
        this.sqliteIndexStore = new SqliteTicketIndexStore(this.baseDir);
      }
      await this.sqliteIndexStore.replaceAll(snapshot);
      this.sqliteIndexFailureLogged = false;
    } catch (error) {
      // JSON 已成功落盘，影子索引失败只记录并降级，绝不能把用户操作变成失败。
      this.sqliteIndexDisabled = true;
      if (!this.sqliteIndexFailureLogged) {
        console.warn('[LocalStorage] SQLite 影子索引不可用，继续使用 JSON 主存储:', error);
        this.sqliteIndexFailureLogged = true;
      }
      await this.closeSqliteIndexStore();
    }
  }

  private async closeSqliteIndexStore(): Promise<void> {
    const store = this.sqliteIndexStore;
    this.sqliteIndexStore = null;
    await store?.close();
  }

  private async flushTicketIndexNow(): Promise<void> {
    const index = this.ticketIndexCache;
    if (!index) return;
    const indexPath = `${this.baseDir}/${TICKETS_DIR}/${INDEX_FILE}`;
    // 冻结本次实际写入 JSON 的快照；等待文件写入期间发生的新索引变更
    // 会排入下一次串行刷新，不能被提前写入 SQLite。
    const snapshot = JSON.parse(JSON.stringify(index)) as TicketIndex;
    await this.writeJsonFile(indexPath, snapshot, true);
    await this.syncSqliteTicketIndex(snapshot);
  }

  /**
   * 增量恢复时添加/更新票据索引项
   * 用于备份恢复，不会覆盖较新的本地数据
   */
  async addToIndexAfterRestore(item: TicketIndexItem): Promise<void> {
    return this.withMutation(() => this.addToIndexAfterRestoreInternal(item));
  }

  private async addToIndexAfterRestoreInternal(item: TicketIndexItem): Promise<void> {
    item = item.isPrivate ? this.createPrivateIndexPlaceholder(item.id) : item;
    const index = await this.getTicketIndexInternal();
    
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
        await this.updateTicketIndexInternal(index);
      }
    } else {
      // 不存在，添加到最前面
      index.tickets.unshift(item);
      await this.updateTicketIndexInternal(index);
    }
  }

  /**
   * 将已验证的备份票据从暂存目录发布到活动目录。
   * 文件发布和索引写入任一步失败时，恢复发布前的票据目录与索引快照。
   */
  async publishStagedRestores(stagingRoot: string, ticketIds: string[]): Promise<void> {
    return this.withMutation(() => this.publishStagedRestoresInternal(stagingRoot, ticketIds));
  }

  private async publishStagedRestoresInternal(stagingRoot: string, ticketIds: string[]): Promise<void> {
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

  /**
   * 添加票据到索引
   */
  private async addToIndex(ticket: LocalTicket): Promise<void> {
    const index = await this.readTicketIndexRaw();
    const indexItem = this.createTicketIndexItem(ticket);

    // 检查是否已存在
    const existingIndex = index.tickets.findIndex(t => t.id === ticket.id);
    if (existingIndex >= 0) {
      index.tickets[existingIndex] = indexItem;
    } else {
      index.tickets.unshift(indexItem); // 新票据放在最前面
    }

    await this.updateTicketIndexInternal(index);
  }

  /**
   * 从索引中移除票据
   */
  private async removeFromIndex(ticketId: string): Promise<void> {
    const index = await this.getTicketIndexInternal();
    index.tickets = index.tickets.filter(t => t.id !== ticketId);
    await this.updateTicketIndexInternal(index);
  }

  // ==================== 票据CRUD操作 ====================

  /**
   * 创建票据
   * 图片和元数据先写入暂存目录，完成后再发布到正式目录。
   */
  async createTicket(data: {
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
    }, imageUris: string[]): Promise<LocalTicket> {
    return this.withMutation(() => this.createTicketInternal(data, imageUris));
  }

  private async createTicketInternal(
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
    const release = await this.acquirePublicRead();
    try {
      const ticket = await this.getTicketInternal(ticketId, cachedIndex, false);
      if (ticket?.isPrivate) {
        const encryptedMeta = await FileSystem.getInfoAsync(
          `${this.baseDir}/${TICKETS_DIR}/${ticketId}/${PRIVATE_META_FILE}`,
        );
        if (!encryptedMeta.exists) {
          // 历史私密票首次读取需要迁移文件；先释放读屏障，再排队写，避免与编辑/删除并发。
          release();
          return this.withMutation(async () => {
            await this.maskTicketIndexAsPrivate(ticketId);
            return this.getTicketInternal(ticketId);
          });
        }
      }
      return ticket;
    } finally {
      release();
    }
  }

  private async getTicketInternal(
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

    const ticket = await this.readTicketMetadata(ticketDir);
    if (ticket) {
      if (ticket.isPrivate && !isPrivacySessionUnlocked()) return null;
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
    const release = await this.acquirePublicRead();
    try {
      return await this.getTicketsInternal(options);
    } finally {
      release();
    }
  }

  private async getTicketsInternal(options?: {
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

  /**
   * 更新票据
   */
  async updateTicket(ticketId: string, data: Partial<Omit<LocalTicket, 'id' | 'createdAt' | 'images'>>): Promise<LocalTicket | null> {
    return this.withMutation(() => this.updateTicketInternal(ticketId, data));
  }

  private async updateTicketInternal(
    ticketId: string,
    data: Partial<Omit<LocalTicket, 'id' | 'createdAt' | 'images'>>
  ): Promise<LocalTicket | null> {
    await this.ensureInitialized();
    
    const ticket = await this.getTicketInternal(ticketId);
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

  /**
   * 删除票据
   * Web平台返回false（不支持本地文件系统）
   */
  async deleteTicket(ticketId: string): Promise<boolean> {
    return this.withMutation(() => this.deleteTicketInternal(ticketId));
  }

  private async deleteTicketInternal(ticketId: string): Promise<boolean> {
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

  async deleteTickets(ticketIds: readonly string[]): Promise<BatchDeleteResult> {
    return this.withMutation(() => this.deleteTicketsInternal(ticketIds));
  }

  /** 批量删除逐项尝试；单项失败不会阻断其余票据，也不会被误报为成功。 */
  private async deleteTicketsInternal(ticketIds: readonly string[]): Promise<BatchDeleteResult> {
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

  /** 获取回收站中的票据。 */
  async getTrashedTickets(): Promise<LocalTicket[]> {
    const release = await this.acquirePublicRead();
    try {
      return await this.getTrashedTicketsInternal();
    } finally {
      release();
    }
  }

  private async getTrashedTicketsInternal(): Promise<LocalTicket[]> {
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

  /** 从回收站恢复票据，并重新加入列表和标签索引。 */
  async restoreTicket(ticketId: string): Promise<boolean> {
    return this.withMutation(() => this.restoreTicketInternal(ticketId));
  }

  private async restoreTicketInternal(ticketId: string): Promise<boolean> {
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
  private async allocateRestoredTicketDir(parentDir: string, ticketId: string): Promise<string> {
    const original = `${parentDir}/${ticketId}`;
    const info = await FileSystem.getInfoAsync(original);
    if (!info.exists) return original;
    let candidate = `${parentDir}/${Crypto.randomUUID()}`;
    while ((await FileSystem.getInfoAsync(candidate)).exists) {
      candidate = `${parentDir}/${Crypto.randomUUID()}`;
    }
    return candidate;
  }

  /** 永久删除回收站中的票据及其附件。 */
  async permanentlyDeleteTicket(ticketId: string): Promise<boolean> {
    return this.withMutation(() => this.permanentlyDeleteTicketInternal(ticketId));
  }

  private async permanentlyDeleteTicketInternal(ticketId: string): Promise<boolean> {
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

  /** 清理超过保留期的回收站票据；失败项保留以供后续重试。 */
  async cleanExpiredTrash(retentionDays: number = 30): Promise<number> {
    return this.withMutation(() => this.cleanExpiredTrashInternal(retentionDays));
  }

  private async cleanExpiredTrashInternal(retentionDays: number = 30): Promise<number> {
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

    // 解密与缓存清理串行：锁定发生在解密过程中时，清理会等待解密结束后删除明文。
    const operation = this.privateImageCacheTail.then(async () => {
      if (!isPrivacySessionUnlocked()) throw new Error('请先解锁隐私箱');
      const cacheDir = `${this.getPrivateCacheDir()}/${location}/${ticketId}`;
      await FileSystem.makeDirectoryAsync(cacheDir, { intermediates: true });
      const fileName = imagePath.split('/').pop()?.replace(/\.enc$/, '') || 'image.jpg';
      const targetPath = `${cacheDir}/${fileName}`;
      const targetInfo = await FileSystem.getInfoAsync(targetPath);
      if (!targetInfo.exists) await decryptFile(sourcePath, targetPath);
      if (!isPrivacySessionUnlocked()) throw new Error('隐私会话已锁定');
      return targetPath;
    });
    this.privateImageCacheTail = operation.then(() => undefined, () => undefined);
    return operation;
  }

  /** PDF 原生写入期间持有私密明文缓存租约，避免隐私锁提前删除正在读取的图片。 */
  retainPrivateImageCache(): void {
    this.privateImageCacheLeases += 1;
  }

  async releasePrivateImageCache(): Promise<void> {
    if (this.privateImageCacheLeases === 0) return;
    this.privateImageCacheLeases -= 1;
    if (this.privateImageCacheLeases === 0) {
      await this.clearPrivateImageCache();
    }
  }

  private enqueuePrivateImageCacheDeletion(path: string): Promise<void> {
    const cleanup = this.privateImageCacheTail.then(async () => {
      await FileSystem.deleteAsync(path, { idempotent: true });
    });
    this.privateImageCacheTail = cleanup.catch(() => undefined);
    return cleanup;
  }

  async clearPrivateImageCache(): Promise<void> {
    if (this.privateImageCacheLeases > 0) return;
    const cleanup = this.privateImageCacheTail.then(async () => {
      await FileSystem.deleteAsync(this.getPrivateCacheDir(), { idempotent: true });
    });
    this.privateImageCacheTail = cleanup.catch(() => undefined);
    return cleanup;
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
    return this.withMutation(() => this.addImageToTicketInternal(ticketId, imageUri));
  }

  private async addImageToTicketInternal(ticketId: string, imageUri: string): Promise<LocalImage | null> {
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

  /**
   * 从票据中删除图片
   * Web平台返回false（不支持本地文件系统）
   */
  async removeImageFromTicket(ticketId: string, imageId: string): Promise<boolean> {
    return this.withMutation(() => this.removeImageFromTicketInternal(ticketId, imageId));
  }

  private async removeImageFromTicketInternal(ticketId: string, imageId: string): Promise<boolean> {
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

  // ==================== 合集操作 ====================

  /**
   * 获取所有合集
   */
  async getCollections(): Promise<Array<LocalCollection & { ticketCount: number }>> {
    const release = await this.acquirePublicRead();
    try {
      return await this.getCollectionsInternal();
    } finally {
      release();
    }
  }

  private async getCollectionsInternal(): Promise<Array<LocalCollection & { ticketCount: number }>> {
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

  /**
   * 创建合集
   */
  async createCollection(name: string): Promise<LocalCollection> {
    return this.withMutation(() => this.createCollectionInternal(name));
  }

  private async createCollectionInternal(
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

  /**
   * 更新合集名称。历史云字段仅用于旧数据兼容，本地编辑不改变其值。
   */
  async updateCollection(collectionId: string, name: string): Promise<boolean> {
    return this.withMutation(() => this.updateCollectionInternal(collectionId, name));
  }

  private async updateCollectionInternal(collectionId: string, name: string): Promise<boolean> {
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

  /**
   * 删除合集
   */
  async deleteCollection(collectionId: string): Promise<boolean> {
    return this.withMutation(() => this.deleteCollectionInternal(collectionId));
  }

  private async deleteCollectionInternal(collectionId: string): Promise<boolean> {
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

  // ==================== 标签操作 ====================

  /**
   * 获取所有标签
   */
  async getTags(): Promise<LocalTag[]> {
    const release = await this.acquirePublicRead();
    try {
      return await this.getTagsInternal();
    } finally {
      release();
    }
  }

  private async getTagsInternal(): Promise<LocalTag[]> {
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

  async createTag(name: string): Promise<LocalTag> {
    return this.withMutation(() => this.createTagInternal(name));
  }

  private async createTagInternal(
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
  private async ensureTagForRestoreInternal(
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

  async renameTag(tagId: string, name: string): Promise<boolean> {
    return this.withMutation(() => this.renameTagInternal(tagId, name));
  }

  /** 标签结构变更必须覆盖私密票据，锁定态禁止跳过无法读取的票。 */
  private async requireUnlockedForPrivateTagChanges(): Promise<void> {
    await this.ensureInitialized();
    const index = await this.getTicketIndexInternal();
    if (index.tickets.some(item => item.isPrivate !== false) && !isPrivacySessionUnlocked()) {
      throw new Error('存在私密票据，请先解锁隐私箱再修改标签');
    }
  }

  private async renameTagInternal(tagId: string, name: string): Promise<boolean> {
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

  async deleteTag(tagId: string): Promise<boolean> {
    return this.withMutation(() => this.deleteTagInternal(tagId));
  }

  private async deleteTagInternal(tagId: string): Promise<boolean> {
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

  async mergeTags(sourceTagIds: string[], targetTagId: string): Promise<boolean> {
    return this.withMutation(() => this.mergeTagsInternal(sourceTagIds, targetTagId));
  }

  private async mergeTagsInternal(sourceTagIds: string[], targetTagId: string): Promise<boolean> {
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

  private async replaceTicketTagNames(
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

  private async rebuildTagCounts(): Promise<void> {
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

    // 保留零计数标签以维持稳定 ID；列表查询会过滤未使用标签。
    data.lastUpdated = new Date().toISOString();
    await this.writeJsonFile(tagsPath, data);
  }

  // ==================== 设置操作 ====================

  /**
   * 获取设置
   */
  async getSettings(): Promise<LocalSettings> {
    // 历史设置归一化可能写盘，必须与编辑/恢复共用写队列，不能持读屏障写文件。
    return this.withMutation(() => this.getSettingsInternal());
  }

  private async getSettingsInternal(): Promise<LocalSettings> {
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
    return this.withMutation(() => this.updateSettingsInternal(settings));
  }

  private async updateSettingsInternal(settings: Partial<LocalSettings>): Promise<LocalSettings> {
    await this.ensureInitialized();
    
    const settingsPath = `${this.baseDir}/${SETTINGS_FILE}`;
    const currentSettings = await this.getSettingsInternal();
    
    const updatedSettings = normalizeLocalSettings({
      ...currentSettings,
      ...settings,
      lastUpdated: new Date().toISOString(),
    });

    await this.writeJsonFile(settingsPath, updatedSettings);
    this.cachedSettings = JSON.parse(JSON.stringify(updatedSettings));
    return updatedSettings;
  }

  // ==================== 搜索功能 ====================

  /**
   * 搜索票据
   */
  async searchTickets(keyword: string): Promise<TicketIndexItem[]> {
    const release = await this.acquirePublicRead();
    try {
      return await this.searchTicketsInternal(keyword);
    } finally {
      release();
    }
  }

  private async searchTicketsInternal(keyword: string): Promise<TicketIndexItem[]> {
    await this.ensureInitialized();

    const keywordLower = keyword.trim().toLowerCase();
    if (!keywordLower) return [];

    const index = await this.getTicketIndexInternal();
    const results: TicketIndexItem[] = [];

    // 隐私箱锁定态下，私密票据的标题与内容均不参与搜索，避免泄露存在性
    const privacyUnlocked = isPrivacySessionUnlocked();
    const candidates = privacyUnlocked
      ? index.tickets
      : index.tickets.filter(item => item.isPrivate === false);

    const matched = new Array<TicketIndexItem | null>(candidates.length).fill(null);
    const inspect = async (item: TicketIndexItem, candidateIndex: number): Promise<void> => {
      // 标题和索引内的标签名可直接命中，避免为常见关键词读取票据元数据。
      const indexedHit = item.title.toLowerCase().includes(keywordLower)
        || (item.tagRefs ?? []).some(ref => ref.name.toLowerCase().includes(keywordLower));

      if (indexedHit && !item.isPrivate) {
        matched[candidateIndex] = item;
        return;
      }

      // 私密票据不缓存正文，且命中索引后仍以解密元数据为准。
      if (item.isPrivate) {
        const privateTicket = await this.getTicketInternal(item.id);
        if (!privateTicket) return;
        if (!indexedHit) {
          const searchFields = [
            privateTicket.summary,
            privateTicket.notes,
            privateTicket.location,
            privateTicket.ocrText,
            ...privateTicket.tags,
          ].filter(Boolean);
          if (!searchFields.some(field => field!.toLowerCase().includes(keywordLower))) return;
        }
        matched[candidateIndex] = this.createTicketIndexItem(privateTicket, true);
        return;
      }

      const data = await this.getTicketSearchData(item);
      if (data?.haystack.includes(keywordLower)) {
        matched[candidateIndex] = data.ticket
          ? this.createTicketIndexItem(data.ticket, true)
          : item;
      }
    };

    // 有界并发读取，避免上千张票串行 IO；同时防止一次性打开全部文件造成内存峰值。
    let nextIndex = 0;
    const failures: unknown[] = [];
    const workerCount = Math.min(6, candidates.length);
    await Promise.all(Array.from({ length: workerCount }, async () => {
      // 失败后不再派发新候选，但每个 worker 都必须等当前 inspect 结束。
      // 否则 Promise.all 提前 reject 会让外层读屏障在其余 IO 仍在途时释放。
      while (nextIndex < candidates.length && failures.length === 0) {
        const candidateIndex = nextIndex++;
        const item = candidates[candidateIndex];
        try {
          await inspect(item, candidateIndex);
        } catch (error) {
          failures.push(error);
          return;
        }
      }
    }));
    if (failures.length > 0) throw failures[0];
    for (const item of matched) {
      if (item) results.push(item);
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
    const release = await this.acquirePublicRead();
    try {
      return await this.getStorageStatsInternal();
    } finally {
      release();
    }
  }

  private async getStorageStatsInternal(): Promise<{
    ticketCount: number;
    totalImages: number;
    estimatedSize: number;
  }> {
    await this.ensureInitialized();
    
    const index = await this.getTicketIndexInternal();
    const visibleTickets = isPrivacySessionUnlocked()
      ? index.tickets
      : index.tickets.filter(item => item.isPrivate === false);
    let totalImages = 0;
    let estimatedSize = 0;

    const stats = await Promise.all(visibleTickets.map(async item => {
      const [ticket, size] = await Promise.all([
        this.getTicketInternal(item.id),
        this.estimateImagesSize(`${this.baseDir}/${TICKETS_DIR}/${item.id}/${IMAGES_DIR}`),
      ]);
      return { imageCount: ticket?.images.length ?? 0, size };
    }));
    for (const stat of stats) {
      totalImages += stat.imageCount;
      estimatedSize += stat.size;
    }

    return {
      ticketCount: visibleTickets.length,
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
    const release = await this.acquirePublicRead();
    try {
      return await this.exportAllDataInternal();
    } finally {
      release();
    }
  }

  private async exportAllDataInternal(): Promise<string> {
    await this.ensureInitialized();
    
    const tickets = await this.getTicketsInternal();
    const collections = await this.getCollectionsInternal();
    const tags = await this.getTagsInternal();
    const settings = await this.getSettingsInternal();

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
      const ticket = await this.getTicketInternal(item.id);
      if (ticket) {
        exportData.tickets.push(ticket);
      }
    }

    return JSON.stringify(exportData, null, 2);
  }

  /**
   * 清空所有本地数据
   * Web平台跳过操作（不支持本地文件系统）
   */
  async clearAllData(): Promise<void> {
    return this.withMutation(() => this.clearAllDataInternal());
  }

  private async clearAllDataInternal(): Promise<void> {
    await this.ensureInitialized();
    
    // Web平台不支持文件系统
    if (Platform.OS === 'web') {
      console.log('[LocalStorage] Web平台跳过清空本地数据');
      return;
    }
    
    // 先结算索引写链并关闭影子库，避免已打开连接指向即将删除的目录。
    if (this.indexFlushTimer !== null) {
      clearTimeout(this.indexFlushTimer);
      this.indexFlushTimer = null;
    }
    await this.indexWriteChain;
    await this.closeSqliteIndexStore();

    // 明文缓存位于系统 cacheDirectory，不在 baseDir 内，必须单独清除。
    await this.clearPrivateImageCache();

    // 删除整个基础目录
    const fileInfo = await FileSystem.getInfoAsync(this.baseDir);
    if (fileInfo.exists) {
      await FileSystem.deleteAsync(this.baseDir, { idempotent: true });
    }
    
    // 重新初始化
    this.initialized = false;
    this.cachedSettings = null;
    this.ticketIndexCache = null;
    this.clearTicketSearchCache();
    await this.initialize();
    
    console.log('[LocalStorage] 已清空所有数据');
  }
}

// 导出单例
export const localTicketService = new LocalTicketService();
