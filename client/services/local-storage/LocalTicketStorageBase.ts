/**
 * 本地票据存储服务
 * 负责管理本地文件系统中的票据数据
 */

import { Platform } from 'react-native';
// 使用legacy模块进行文件操作
import * as FileSystem from 'expo-file-system/legacy';
import { clearPrivateStorageKeyCache } from '@/services/security/PrivateStorageCryptoService';
import { lockPrivacySession, registerPrivacyCacheCleanup, getNativeExportPrivacySession, getPrivacySessionGeneration } from '@/services/security/PrivacySession';
import { exportBridge } from '@/services/export/NativeExport';

import { TicketIndex, TicketIndexItem, LocalTicket, LocalImage, LocalCollection, LocalTag, LocalSettings } from './types';
import { type TicketFieldDefinition } from '@/services/ticket-fields/ticketFields';
import type { BatchDeleteResult, LocalTicketCreateInput, LocalTicketMutationContext, LocalTicketUpdateInput } from './serviceContracts';
import { BASE_DIR, TICKETS_DIR, TRASH_DIR, PRIVATE_META_FILE, getBaseDirectory, getFileExtension, isSafeRelativeImagePath, isSafeTicketId, type LocalTicketLegacyCloudFields, type PrivateMigration, type StagedRestoreJournal } from './storagePaths';
import { buildTicketSearchHaystack, createPrivateIndexPlaceholder, createTicketIndexItem, isTicketIndexSnapshot } from './ticketIndexMapping';
import { readLocalJsonFile, recoverAtomicFile, recoverIndexFile, writeLocalJsonFile } from './jsonFileStore';
import { TicketIndexCacheController } from './TicketIndexCacheController';
import { MutationQueue } from './MutationQueue';
import { TicketSearchService } from './TicketSearchService';
import { PrivateImageCacheController } from './PrivateImageCacheController';
import { LocalSettingsStore } from './LocalSettingsStore';
import { TicketIndexMaintenance } from './TicketIndexMaintenance';
import { initializeLocalStorage } from './LocalStorageBootstrap';
import { TicketMetadataStore } from './TicketMetadataStore';
import { collectStorageStats, estimateImagesSize } from './storageStats';
import { resetLocalStorage, serializeBackupSnapshot } from './localDataOperations';

export type { LocalTicketLegacyCloudFields } from './storagePaths';

/**
 * 本地票据存储服务类
 */
export abstract class LocalTicketStorageBase {
  protected abstract isSafeRestoreStagingRoot(stagingRoot: string): boolean;

  protected abstract beginStagedRestoreInternal(): Promise<string>;

  protected abstract readStagedRestoreJournal(): Promise<StagedRestoreJournal | null>;

  protected abstract recordStagedRestoreSideEffectsInternal(
    stagingRoot: string,
    collectionIds: string[],
    tagIds: string[],
  ): Promise<void>;

  protected abstract discardStagedRestoreInternal(stagingRoot: string): Promise<void>;

  protected abstract rollbackStagedRestoreInternal(stagingRoot: string): Promise<void>;

  protected abstract removeStagedRestoreSideEffects(journal: StagedRestoreJournal): Promise<void>;

  protected abstract recoverStagedRestores(): Promise<string[] | null>;

  protected abstract cleanupOrphanTemporaryFiles(allowRestoreStagingCleanup: boolean): Promise<void>;

  protected abstract writePrivateMigration(directory: string, migration: PrivateMigration): Promise<void>;

  protected abstract finalizePrivateMigration(directory: string, migration: PrivateMigration): Promise<void>;

  protected abstract recoverPrivateMigrations(): Promise<string[]>;

  protected abstract migratePrivateTicket(directory: string, ticket: LocalTicket): Promise<{ ticket: LocalTicket; migration: PrivateMigration }>;

  protected abstract migratePublicTicket(directory: string, ticket: LocalTicket): Promise<{ ticket: LocalTicket; migration: PrivateMigration }>;

  protected abstract publishStagedRestoresInternal(stagingRoot: string, ticketIds: string[]): Promise<void>;

  protected abstract getCollectionsInternal(): Promise<Array<LocalCollection & { ticketCount: number }>>;

  protected abstract createCollectionInternal(
    name: string,
    legacyCloud?: LocalTicketLegacyCloudFields,
    stagingRoot?: string,
    preferredId?: string,
  ): Promise<LocalCollection>;

  protected abstract updateCollectionInternal(collectionId: string, name: string): Promise<boolean>;

  protected abstract deleteCollectionInternal(collectionId: string): Promise<boolean>;

  protected abstract getTagsInternal(): Promise<LocalTag[]>;

  protected abstract createTagInternal(
    name: string,
    legacyCloud?: LocalTicketLegacyCloudFields,
    preferredId?: string,
  ): Promise<LocalTag>;

  protected abstract ensureTagForRestoreInternal(
    name: string,
    legacyCloud?: LocalTicketLegacyCloudFields,
    stagingRoot?: string,
    preferredId?: string,
  ): Promise<{ tag: LocalTag; created: boolean }>;

  protected abstract requireUnlockedForPrivateTagChanges(): Promise<void>;

  protected abstract renameTagInternal(tagId: string, name: string): Promise<boolean>;

  protected abstract deleteTagInternal(tagId: string): Promise<boolean>;

  protected abstract mergeTagsInternal(sourceTagIds: string[], targetTagId: string): Promise<boolean>;

  protected abstract replaceTicketTagNames(
    replacements: Map<string, string>,
    idReplacements?: Map<string, string>,
  ): Promise<void>;

  protected abstract rebuildTagCounts(): Promise<void>;

  protected abstract incrementTagCounts(tagNames: string[]): Promise<void>;

  protected abstract decrementTagCounts(tagNames: string[]): Promise<void>;

  protected abstract createTicketInternal(
    data: LocalTicketCreateInput,
    imageUris: string[]
  ): Promise<LocalTicket>;

  protected abstract generateStagedThumbnail(stagingDir: string, imagesDir: string, fileName: string): Promise<string | null>;

  protected abstract ensurePublicThumbnail(ticketDir: string, ticket: LocalTicket): Promise<LocalTicket>;

  protected abstract getTicketInternal(
    ticketId: string,
    cachedIndex?: TicketIndex,
    allowLegacyPrivateMigration?: boolean,
  ): Promise<LocalTicket | null>;

  protected abstract getTicketsInternal(options?: {
    sortBy?: 'newest' | 'oldest';
    tagFilter?: string;
    collectionFilter?: string;
  }): Promise<TicketIndexItem[]>;

  protected abstract updateTicketInternal(
    ticketId: string,
    data: LocalTicketUpdateInput
  ): Promise<LocalTicket | null>;

  protected abstract deleteTicketInternal(ticketId: string): Promise<boolean>;

  protected abstract deleteTicketsInternal(ticketIds: readonly string[]): Promise<BatchDeleteResult>;

  protected abstract getTrashedTicketsInternal(): Promise<LocalTicket[]>;

  protected abstract restoreTicketInternal(ticketId: string): Promise<boolean>;

  protected abstract allocateRestoredTicketDir(parentDir: string, ticketId: string): Promise<string>;

  protected abstract permanentlyDeleteTicketInternal(ticketId: string): Promise<boolean>;

  protected abstract cleanExpiredTrashInternal(retentionDays: number): Promise<number>;

  protected abstract addImageToTicketInternal(ticketId: string, imageUri: string): Promise<LocalImage | null>;

  protected abstract removeImageFromTicketInternal(ticketId: string, imageId: string): Promise<boolean>;

  protected baseDir: string;
  protected initialized: boolean = false;
  protected currentOwnerId: string = 'guest'; // 默认为游客模式
  protected initializationPromise: Promise<void> | null = null;
  // 索引 isPrivate 自愈是否已在本次会话完成（成功后置位，见 getTickets）
  protected privateFlagRepairDone = false;

  // 以下协作组件按单一职责拆分，避免基类同时持有队列、缓存与文件格式细节。
  private readonly mutationQueue = new MutationQueue();
  private readonly indexCacheController: TicketIndexCacheController;
  private readonly ticketSearch: TicketSearchService;
  private readonly privateImageCache: PrivateImageCacheController;
  private readonly settingsStore: LocalSettingsStore;
  private readonly indexMaintenance: TicketIndexMaintenance;
  private readonly metadataStore: TicketMetadataStore;

  constructor() {
    // 使用应用的文档目录，确保路径正确拼接
    // getBaseDirectory() 返回不带尾部斜杠的路径，如 file:///data/.../files
    // BASE_DIR 是 TicketManager，所以需要添加斜杠
    this.baseDir = `${getBaseDirectory()}/${BASE_DIR}`;
    this.ticketSearch = new TicketSearchService({
      ensureInitialized: () => this.ensureInitialized(),
      getSettings: () => this.getSettingsInternal(),
      getIndex: () => this.getTicketIndexInternal(),
      loadTicket: ticketId => this.getTicketInternal(ticketId),
    });
    this.indexCacheController = new TicketIndexCacheController({
      getBaseDir: () => this.baseDir,
      readJson: <T>(filePath: string, defaultValue: T) => this.readJsonFile<T>(filePath, defaultValue),
      writeJson: <T>(filePath: string, data: T, compact?: boolean) => this.writeJsonFile<T>(filePath, data, compact),
      flushWithMutation: () => this.flushTicketIndex(),
      flushNow: () => this.flushTicketIndexNow(),
      onIndexChanged: () => this.clearTicketSearchCache(),
    });
    this.settingsStore = new LocalSettingsStore({
      ensureInitialized: () => this.ensureInitialized(),
      getBaseDir: () => this.baseDir,
      readJson: <T>(filePath: string, defaultValue: T) => this.readJsonFile<T>(filePath, defaultValue),
      writeJson: <T>(filePath: string, data: T) => this.writeJsonFile<T>(filePath, data),
      onFieldDefinitionsChanged: () => this.clearTicketSearchCache(),
    });
    this.privateImageCache = new PrivateImageCacheController({
      getCacheDir: () => this.getPrivateCacheDir(),
    });
    this.metadataStore = new TicketMetadataStore({
      getBaseDir: () => this.baseDir,
      getPrivateCacheDir: () => this.getPrivateCacheDir(),
      readJson: <T>(filePath: string, defaultValue: T) => this.readJsonFile<T>(filePath, defaultValue),
      writeJson: <T>(filePath: string, data: T) => this.writeJsonFile<T>(filePath, data),
      writeMetadata: (directory, ticket) => this.writeTicketMetadata(directory, ticket),
      prepareTagRefs: (ticket, stagingRoot) => this.prepareTicketTagRefs(ticket, stagingRoot),
      getSettings: () => this.getSettingsInternal(),
      recordStagedRestoreSideEffects: (stagingRoot, collectionIds, tagIds) =>
        this.recordStagedRestoreSideEffectsInternal(stagingRoot, collectionIds, tagIds),
    });
    this.indexMaintenance = new TicketIndexMaintenance({
      getBaseDir: () => this.baseDir,
      readJson: <T>(filePath: string, defaultValue: T) => this.readJsonFile<T>(filePath, defaultValue),
      writeJson: <T>(filePath: string, data: T) => this.writeJsonFile<T>(filePath, data),
      readIndexRaw: () => this.readTicketIndexRaw(),
      updateIndex: index => this.updateTicketIndexInternal(index),
      flushIndex: () => this.flushTicketIndexInternal(),
      readTicketMetadata: directory => this.readTicketMetadata(directory),
      writeTicketMetadata: (directory, ticket) => this.writeTicketMetadata(directory, ticket),
      addToIndex: ticket => this.addToIndex(ticket),
      repairIndexForTicketDirectory: ticketId => this.repairIndexForTicketDirectory(ticketId),
      createPrivateIndexPlaceholder: ticketId => this.createPrivateIndexPlaceholder(ticketId),
      createTicketIndexItem: ticket => this.createTicketIndexItem(ticket),
    });
    registerPrivacyCacheCleanup(() => this.clearPrivateImageCache());
  }

  /** 索引内存快照入口；子类做内存级修正时仍需读写同一份缓存。 */
  protected get ticketIndexCache(): TicketIndex | null {
    return this.indexCacheController.cachedIndex;
  }

  protected set ticketIndexCache(index: TicketIndex | null) {
    this.indexCacheController.cachedIndex = index;
  }

  /** 设置内存快照入口；切换账号或清空数据时置空。 */
  protected get cachedSettings(): LocalSettings | null {
    return this.settingsStore.cachedSettings;
  }

  protected set cachedSettings(settings: LocalSettings | null) {
    this.settingsStore.cachedSettings = settings;
  }

  protected getPrivateCacheDir(): string {
    return `${FileSystem.cacheDirectory}TicketManager-private/${this.currentOwnerId}`;
  }

  protected async writeTicketMetadata(directory: string, ticket: LocalTicket): Promise<void> {
    return this.metadataStore.write(directory, ticket);
  }

  async writeRestoredTicketMetadata(directory: string, ticket: LocalTicket, stagingRoot?: string): Promise<void> {
    return this.withMutation(() => this.writeRestoredTicketMetadataInternal(directory, ticket, stagingRoot));
  }

  protected async writeRestoredTicketMetadataInternal(
    directory: string,
    ticket: LocalTicket,
    stagingRoot?: string,
  ): Promise<void> {
    return this.metadataStore.writeRestored(directory, ticket, stagingRoot);
  }

  protected async readTicketMetadata(directory: string): Promise<LocalTicket | null> {
    return this.metadataStore.read(directory);
  }

  /** 写元数据前补齐稳定标签引用，并保留标签表中零计数标签的 ID。 */
  protected async prepareTicketTagRefs(ticket: LocalTicket, stagingRoot?: string): Promise<LocalTicket> {
    return this.metadataStore.prepareTagRefs(ticket, stagingRoot);
  }

  /** 一次性迁移公开票据的历史名称标签；私密元数据在解锁后的写路径中迁移。 */
  protected async migratePublicTicketTagRefs(): Promise<void> {
    return this.indexMaintenance.migratePublicTicketTagRefs();
  }

  protected createPrivateIndexPlaceholder(ticketId: string): TicketIndexItem {
    return createPrivateIndexPlaceholder(ticketId);
  }

  protected createTicketIndexItem(ticket: LocalTicket, includePrivateMetadata = false): TicketIndexItem {
    return createTicketIndexItem(ticket, includePrivateMetadata);
  }

  /** 公开转私密提交前先遮蔽明文索引；后续迁移失败也不能泄露标题、日期或缩略图。 */
  protected async maskTicketIndexAsPrivate(ticketId: string): Promise<void> {
    return this.indexMaintenance.maskAsPrivate(ticketId);
  }

  /** 根据票据目录修复索引；私密票锁定态只写不泄露内容的占位项。 */
  protected async repairIndexForTicketDirectory(ticketId: string): Promise<void> {
    return this.indexMaintenance.repairIndexForTicketDirectory(ticketId);
  }

  protected async reconcileTicketIndex(): Promise<void> {
    return this.indexMaintenance.reconcileWithDirectory();
  }

  protected isSafeRelativeImagePath(imagePath: string): boolean {
    return isSafeRelativeImagePath(imagePath);
  }

  protected isSafeTicketId(ticketId: string): boolean {
    return isSafeTicketId(ticketId);
  }

  /** 当前写队列尾；等待它即可让已入队的写操作全部结算。 */
  protected get mutationTail(): Promise<void> {
    return this.mutationQueue.currentTail;
  }

  /** 索引防抖定时器句柄；供子类/测试在收尾时取消待执行落盘。 */
  protected get indexFlushTimer(): ReturnType<typeof setTimeout> | null {
    return this.indexCacheController.pendingFlushTimer;
  }

  /** 索引写链；供子类/测试等待排队的索引写入结算。 */
  protected get indexWriteChain(): Promise<void> {
    return this.indexCacheController.pendingWriteChain;
  }

  /**
   * 串行化所有数据写操作。公共写方法必须走该队列；
   * 队列内部通过显式 Internal 方法复用当前任务，避免重入死锁。
   */
  protected withMutation<T>(operation: () => Promise<T>): Promise<T> {
    return this.mutationQueue.withMutation(operation);
  }

  protected async acquirePublicRead(): Promise<() => void> {
    return this.mutationQueue.acquirePublicRead();
  }

  /**
   * 备份/恢复等独占操作：执行前等待并落盘已有写操作，执行期间其他写操作全部排队，
   * 结束后再允许后续写入。界面层还提供全局遮罩，防止用户操作其他功能。
   */
  async runExclusiveOperation<T>(
    label: string,
    operation: (mutation: LocalTicketMutationContext) => Promise<T>,
  ): Promise<T> {
    const releaseExclusive = this.mutationQueue.enterExclusive();
    return this.withMutation(async () => {
      try {
        await this.mutationQueue.waitForReadIdle();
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
        releaseExclusive();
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

  protected async setOwnerIdInternal(ownerId: string): Promise<void> {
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
    this.indexCacheController.resetForNewOwner();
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

  protected async initializeInternal(): Promise<void> {
    if (this.initialized) return;

    // Web平台跳过本地存储初始化
    if (Platform.OS === 'web') {
      console.warn('Web平台跳过本地存储初始化');
      this.initialized = true;
      return;
    }

    try {
      // 目录创建、中间态恢复与索引自愈的编排集中在启动引导模块，此处只维护初始化标志。
      await initializeLocalStorage({
        baseDir: this.baseDir,
        writeJson: <T>(filePath: string, data: T) => this.writeJsonFile<T>(filePath, data),
        clearPrivateImageCache: () => this.clearPrivateImageCache(),
        recoverIndexFile: () => this.recoverIndexFile(),
        restoreCorruptIndexFromSqlite: () => this.restoreCorruptIndexFromSqlite(),
        recoverAtomicFile: filePath => this.recoverAtomicFile(filePath),
        recoverStagedRestores: () => this.recoverStagedRestores(),
        recoverPrivateMigrations: () => this.recoverPrivateMigrations(),
        cleanupOrphanTemporaryFiles: allowRestoreStagingCleanup =>
          this.cleanupOrphanTemporaryFiles(allowRestoreStagingCleanup),
        repairIndexForTicketDirectory: ticketId => this.repairIndexForTicketDirectory(ticketId),
        migratePublicTicketTagRefs: () => this.migratePublicTicketTagRefs(),
        reconcileTicketIndex: () => this.reconcileTicketIndex(),
        readIndexRaw: () => this.readTicketIndexRaw(),
        updateIndex: index => this.updateTicketIndexInternal(index),
        flushIndex: () => this.flushTicketIndexInternal(),
        createPrivateIndexPlaceholder: ticketId => this.createPrivateIndexPlaceholder(ticketId),
      });

      this.initialized = true;
    } catch (error) {
      console.error('[LocalStorage] 初始化失败:', error);
      throw error;
    }
  }

  /**
   * 确保已初始化
   */
  protected async ensureInitialized(): Promise<void> {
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
  protected async readJsonFile<T>(filePath: string, defaultValue: T): Promise<T> {
    return readLocalJsonFile(filePath, defaultValue);
  }

  /**
   * 所有 JSON 文件统一使用临时文件 + 备份文件 + rename 的原子替换流程。
   * compact 只控制格式，不再决定是否具备崩溃一致性。
   */
  protected async writeJsonFile<T>(filePath: string, data: T, compact: boolean = false): Promise<void> {
    return writeLocalJsonFile(filePath, data, compact);
  }

  /** 恢复任意原子 JSON 写入中断后留下的 .tmp/.bak 文件。 */
  protected async recoverAtomicFile(filePath: string): Promise<void> {
    return recoverAtomicFile(filePath);
  }

  /**
   * 恢复索引写入中断留下的中间态。
   * 原子替换过程中崩溃可能只留下 .tmp（新内容）或 .bak（旧内容）而正式文件缺失：
   * 优先用 .tmp（更接近最新），其次回退 .bak；正式文件在位时清理残留副本。
   */
  protected async recoverIndexFile(): Promise<void> {
    return recoverIndexFile(this.baseDir);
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

  protected async getTicketIndexInternal(): Promise<TicketIndex> {
    await this.ensureInitialized();
    return this.readTicketIndexRaw();
  }

  protected static isTicketIndexSnapshot(value: unknown): value is TicketIndex {
    return isTicketIndexSnapshot(value);
  }

  /**
   * 仅在 index.json 已存在但无法解析时，使用最近一次成功写入的 SQLite 快照。
   * 正常缺失/空库不读取旧副本；恢复项必须对应仍存在的票据目录，避免复活永久删除的数据。
   */
  protected async restoreCorruptIndexFromSqlite(): Promise<void> {
    return this.indexCacheController.restoreCorruptIndexFromSqlite();
  }

  /**
   * 直接读取索引文件，不触发 ensureInitialized。
   * 优先命中内存缓存；仅用于初始化流程内部（reconcileTicketIndex/addToIndex），
   * 避免初始化完成前再次进入 initialize() 造成无限递归。
   */
  protected async readTicketIndexRaw(): Promise<TicketIndex> {
    return this.indexCacheController.readRaw();
  }

  /**
   * 更新票据索引：写入内存缓存并调度防抖落盘。
   * 落盘通过串行队列执行，保证并发写不会交叉导致文件损坏或丢失更新。
   * 需要立即持久化时调用 flushTicketIndex()。
   */
  async updateTicketIndex(index: TicketIndex): Promise<void> {
    return this.withMutation(() => this.updateTicketIndexInternal(index));
  }

  protected clearTicketSearchCache(): void {
    this.ticketSearch.clear();
  }

  protected cacheTicketSearchText(ticket: LocalTicket, haystack: string): string {
    return this.ticketSearch.cacheHaystack(ticket, haystack);
  }

  protected buildTicketSearchHaystack(
    ticket: LocalTicket,
    definitions: readonly TicketFieldDefinition[],
  ): string {
    return buildTicketSearchHaystack(ticket, definitions);
  }

  protected async getTicketSearchData(
    item: TicketIndexItem,
    definitions: readonly TicketFieldDefinition[],
  ): Promise<{ haystack: string; ticket?: LocalTicket } | null> {
    return this.ticketSearch.getSearchData(item, definitions);
  }

  protected async updateTicketIndexInternal(index: TicketIndex): Promise<void> {
    this.indexCacheController.apply(index);
  }

  /**
   * 将内存中的索引缓存立即落盘，并等待排队的写任务完成。
   */
  async flushTicketIndex(): Promise<void> {
    return this.withMutation(() => this.flushTicketIndexInternal());
  }

  protected async flushTicketIndexInternal(): Promise<void> {
    return this.indexCacheController.flushInternal();
  }

  protected async closeSqliteIndexStore(): Promise<void> {
    return this.indexCacheController.closeSqliteStore();
  }

  protected async flushTicketIndexNow(): Promise<void> {
    return this.indexCacheController.flushNow();
  }

  /**
   * 增量恢复时添加/更新票据索引项
   * 用于备份恢复，不会覆盖较新的本地数据
   */
  async addToIndexAfterRestore(item: TicketIndexItem): Promise<void> {
    return this.withMutation(() => this.addToIndexAfterRestoreInternal(item));
  }

  protected async addToIndexAfterRestoreInternal(item: TicketIndexItem): Promise<void> {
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

  /**
   * 添加票据到索引
   */
  protected async addToIndex(ticket: LocalTicket): Promise<void> {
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
  protected async removeFromIndex(ticketId: string): Promise<void> {
    const index = await this.getTicketIndexInternal();
    index.tickets = index.tickets.filter(t => t.id !== ticketId);
    await this.updateTicketIndexInternal(index);
  }

  // ==================== 票据CRUD操作 ====================

  /**
   * 创建票据
   * 图片和元数据先写入暂存目录，完成后再发布到正式目录。
   */
  async createTicket(data: LocalTicketCreateInput, imageUris: string[]): Promise<LocalTicket> {
    return this.withMutation(() => this.createTicketInternal(data, imageUris));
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

  /**
   * 更新票据
   */
  async updateTicket(ticketId: string, data: LocalTicketUpdateInput): Promise<LocalTicket | null> {
    return this.withMutation(() => this.updateTicketInternal(ticketId, data));
  }

  /**
   * 删除票据
   * Web平台返回false（不支持本地文件系统）
   */
  async deleteTicket(ticketId: string): Promise<boolean> {
    return this.withMutation(() => this.deleteTicketInternal(ticketId));
  }

  async deleteTickets(ticketIds: readonly string[]): Promise<BatchDeleteResult> {
    return this.withMutation(() => this.deleteTicketsInternal(ticketIds));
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

  /** 从回收站恢复票据，并重新加入列表和标签索引。 */
  async restoreTicket(ticketId: string): Promise<boolean> {
    return this.withMutation(() => this.restoreTicketInternal(ticketId));
  }

  /** 永久删除回收站中的票据及其附件。 */
  async permanentlyDeleteTicket(ticketId: string): Promise<boolean> {
    return this.withMutation(() => this.permanentlyDeleteTicketInternal(ticketId));
  }

  /** 清理超过保留期的回收站票据；失败项保留以供后续重试。 */
  async cleanExpiredTrash(retentionDays: number = 30): Promise<number> {
    return this.withMutation(() => this.cleanExpiredTrashInternal(retentionDays));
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
    return this.privateImageCache.resolveCachedImage(sourcePath, imagePath, location, ticketId);
  }

  /** PDF 原生写入期间持有私密明文缓存租约，避免隐私锁提前删除正在读取的图片。 */
  retainPrivateImageCache(): void {
    this.privateImageCache.retain();
  }

  async releasePrivateImageCache(): Promise<void> {
    return this.privateImageCache.release();
  }

  protected enqueuePrivateImageCacheDeletion(path: string): Promise<void> {
    return this.privateImageCache.enqueueDeletion(path);
  }

  async clearPrivateImageCache(): Promise<void> {
    return this.privateImageCache.clear();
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

  /**
   * 从票据中删除图片
   * Web平台返回false（不支持本地文件系统）
   */
  async removeImageFromTicket(ticketId: string, imageId: string): Promise<boolean> {
    return this.withMutation(() => this.removeImageFromTicketInternal(ticketId, imageId));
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

  /**
   * 创建合集
   */
  async createCollection(name: string): Promise<LocalCollection> {
    return this.withMutation(() => this.createCollectionInternal(name));
  }

  /**
   * 更新合集名称。历史云字段仅用于旧数据兼容，本地编辑不改变其值。
   */
  async updateCollection(collectionId: string, name: string): Promise<boolean> {
    return this.withMutation(() => this.updateCollectionInternal(collectionId, name));
  }

  /**
   * 删除合集
   */
  async deleteCollection(collectionId: string): Promise<boolean> {
    return this.withMutation(() => this.deleteCollectionInternal(collectionId));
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

  async createTag(name: string): Promise<LocalTag> {
    return this.withMutation(() => this.createTagInternal(name));
  }

  async renameTag(tagId: string, name: string): Promise<boolean> {
    return this.withMutation(() => this.renameTagInternal(tagId, name));
  }

  async deleteTag(tagId: string): Promise<boolean> {
    return this.withMutation(() => this.deleteTagInternal(tagId));
  }

  async mergeTags(sourceTagIds: string[], targetTagId: string): Promise<boolean> {
    return this.withMutation(() => this.mergeTagsInternal(sourceTagIds, targetTagId));
  }

  // ==================== 设置操作 ====================

  /**
   * 获取设置
   */
  async getSettings(): Promise<LocalSettings> {
    // 历史设置归一化可能写盘，必须与编辑/恢复共用写队列，不能持读屏障写文件。
    return this.withMutation(() => this.getSettingsInternal());
  }

  protected async getSettingsInternal(): Promise<LocalSettings> {
    return this.settingsStore.read();
  }

  /**
   * 更新设置
   */
  async updateSettings(settings: Partial<LocalSettings>): Promise<LocalSettings> {
    return this.withMutation(() => this.updateSettingsInternal(settings));
  }

  protected async updateSettingsInternal(settings: Partial<LocalSettings>): Promise<LocalSettings> {
    return this.settingsStore.update(settings, () => this.getSettingsInternal());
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

  protected async searchTicketsInternal(keyword: string): Promise<TicketIndexItem[]> {
    return this.ticketSearch.search(keyword);
  }

  // ==================== 工具方法 ====================

  /**
   * 获取文件扩展名
   */
  protected getFileExtension(uri: string): string | null {
    return getFileExtension(uri);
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

  protected async getStorageStatsInternal(): Promise<{
    ticketCount: number;
    totalImages: number;
    estimatedSize: number;
  }> {
    await this.ensureInitialized();
    return collectStorageStats({
      baseDir: this.baseDir,
      index: await this.getTicketIndexInternal(),
      loadTicket: ticketId => this.getTicketInternal(ticketId),
    });
  }

  protected async estimateImagesSize(imagesDir: string): Promise<number> {
    return estimateImagesSize(imagesDir);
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

  protected async exportAllDataInternal(): Promise<string> {
    await this.ensureInitialized();

    return serializeBackupSnapshot({
      tickets: await this.getTicketsInternal(),
      collections: await this.getCollectionsInternal(),
      tags: await this.getTagsInternal(),
      settings: await this.getSettingsInternal(),
      loadTicket: ticketId => this.getTicketInternal(ticketId),
    });
  }

  /**
   * 清空所有本地数据
   * Web平台跳过操作（不支持本地文件系统）
   */
  async clearAllData(): Promise<void> {
    return this.withMutation(() => this.clearAllDataInternal());
  }

  protected async clearAllDataInternal(): Promise<void> {
    return resetLocalStorage({
      baseDir: this.baseDir,
      ensureInitialized: () => this.ensureInitialized(),
      settleIndexWrites: () => this.indexCacheController.settlePendingWrites(),
      closeSqliteIndexStore: () => this.closeSqliteIndexStore(),
      clearPrivateImageCache: () => this.clearPrivateImageCache(),
      invalidateCaches: () => {
        this.cachedSettings = null;
        this.ticketIndexCache = null;
        this.clearTicketSearchCache();
      },
      markUninitialized: () => {
        this.initialized = false;
      },
      initialize: () => this.initialize(),
    });
  }
}
