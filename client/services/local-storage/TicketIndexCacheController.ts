/**
 * 票据索引缓存控制器。
 * 负责索引内存快照、防抖落盘写链、SQLite 影子副本以及损坏索引的快照恢复。
 * 索引项的自愈与核对编排留在宿主（LocalTicketStorageBase），避免本控制器继续膨胀。
 */

import { Platform } from 'react-native';
import * as FileSystem from 'expo-file-system/legacy';

import { DEFAULT_TICKET_INDEX, type TicketIndex } from './types';
import { INDEX_FILE, TICKETS_DIR } from './storagePaths';
import { isTicketIndexSnapshot } from './ticketIndexMapping';
import { SqliteTicketIndexStore } from './SqliteTicketIndexStore';

/** 防抖间隔：批量增删改合并为一次索引写盘，避免 O(N²) 写放大。 */
const INDEX_FLUSH_DEBOUNCE_MS = 150;

export interface TicketIndexCacheControllerOptions {
  /** 当前账号的数据目录；切换账号后必须返回新目录。 */
  getBaseDir: () => string;
  readJson: <T>(filePath: string, defaultValue: T) => Promise<T>;
  writeJson: <T>(filePath: string, data: T, compact?: boolean) => Promise<void>;
  /** 带写队列的立即落盘入口（宿主 flushTicketIndex），供防抖任务使用。 */
  flushWithMutation: () => Promise<void>;
  /** 真正的索引写盘实现；写链必须经过宿主方法，保留子类的故障注入能力。 */
  flushNow: () => Promise<void>;
  /** 索引变更后失效依赖索引的派生缓存（票据正文搜索缓存）。 */
  onIndexChanged: () => void;
}

export class TicketIndexCacheController {
  private indexCache: TicketIndex | null = null;
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private writeChain: Promise<void> = Promise.resolve();
  // SQLite 仅作为 JSON 索引的影子副本；任何故障都不能阻断票据主流程。
  private sqliteStore: SqliteTicketIndexStore | null = null;
  private sqliteDisabled = false;
  private sqliteFailureLogged = false;
  private readonly options: TicketIndexCacheControllerOptions;

  constructor(options: TicketIndexCacheControllerOptions) {
    this.options = options;
  }

  /** 内存索引快照；子类做内存级修正时仍可通过该入口访问。 */
  get cachedIndex(): TicketIndex | null {
    return this.indexCache;
  }

  set cachedIndex(index: TicketIndex | null) {
    this.indexCache = index;
  }

  /** 待执行的防抖落盘定时器；null 表示没有挂起的落盘任务。 */
  get pendingFlushTimer(): ReturnType<typeof setTimeout> | null {
    return this.flushTimer;
  }

  /** 索引写链；等待它即可让已排队的索引写入结算。 */
  get pendingWriteChain(): Promise<void> {
    return this.writeChain;
  }

  /**
   * 直接读取索引文件，不触发宿主初始化。
   * 优先命中内存缓存；仅用于初始化流程内部，避免初始化完成前再次进入 initialize() 造成递归。
   */
  async readRaw(): Promise<TicketIndex> {
    if (this.indexCache) {
      return this.indexCache;
    }
    const indexPath = `${this.options.getBaseDir()}/${TICKETS_DIR}/${INDEX_FILE}`;
    const index = await this.options.readJson<TicketIndex>(indexPath, DEFAULT_TICKET_INDEX);
    this.indexCache = index;
    return index;
  }

  /** 应用一次索引变更：刷新版本、失效派生缓存并调度防抖落盘。 */
  apply(index: TicketIndex): void {
    index.lastUpdated = new Date().toISOString();
    this.indexCache = index;
    this.options.onIndexChanged();
    this.scheduleFlush();
  }

  /**
   * 将内存中的索引缓存立即落盘，并等待排队的写任务完成。
   * 即使没有待执行的防抖任务也要显式刷新：启动恢复和用户切换都依赖此入口
   * 把已经加载的 JSON 索引同步到影子数据库。
   */
  async flushInternal(): Promise<void> {
    if (this.flushTimer !== null) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    // 写链自身必须从失败中恢复，否则一次磁盘故障会让后续所有刷新永久拒绝执行。
    const write = this.writeChain.then(() => this.options.flushNow());
    this.writeChain = write.catch(() => undefined);
    await write;
  }

  /**
   * 取消防抖任务并等待已排队的写入结束。
   * 清空数据等破坏性流程必须先结算写链，避免写入指向即将删除的目录。
   */
  async settlePendingWrites(): Promise<void> {
    if (this.flushTimer !== null) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    await this.writeChain;
  }

  /** 切换账号：索引缓存与影子库开关必须整体失效。 */
  resetForNewOwner(): void {
    this.indexCache = null;
    this.sqliteDisabled = false;
    this.sqliteFailureLogged = false;
  }

  async closeSqliteStore(): Promise<void> {
    const store = this.sqliteStore;
    this.sqliteStore = null;
    await store?.close();
  }

  /**
   * 搜索文本仓库；Web 端或影子索引已降级时返回 null，调用方必须回退到逐张读取。
   * 与索引同步共用同一个连接，避免为搜索再打开第二个数据库句柄。
   */
  getSearchTextStore(): SqliteTicketIndexStore | null {
    if (Platform.OS === 'web' || this.sqliteDisabled) return null;
    return this.ensureSqliteStore();
  }

  async flushNow(): Promise<void> {
    const index = this.indexCache;
    if (!index) return;
    const indexPath = `${this.options.getBaseDir()}/${TICKETS_DIR}/${INDEX_FILE}`;
    // 冻结本次实际写入 JSON 的快照；等待文件写入期间发生的新索引变更
    // 会排入下一次串行刷新，不能被提前写入 SQLite。
    const snapshot = JSON.parse(JSON.stringify(index)) as TicketIndex;
    await this.options.writeJson(indexPath, snapshot, true);
    await this.syncSqlite(snapshot);
  }

  /**
   * 仅在 index.json 已存在但无法解析时，使用最近一次成功写入的 SQLite 快照。
   * 正常缺失/空库不读取旧副本；恢复项必须对应仍存在的票据目录，避免复活永久删除的数据。
   */
  async restoreCorruptIndexFromSqlite(): Promise<void> {
    if (Platform.OS === 'web' || this.sqliteDisabled) return;
    const baseDir = this.options.getBaseDir();
    const indexPath = `${baseDir}/${TICKETS_DIR}/${INDEX_FILE}`;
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
      const store = this.ensureSqliteStore();
      const snapshot = await store.getAll();
      if (!isTicketIndexSnapshot(snapshot)) {
        throw new Error('SQLite 索引快照无效');
      }
      const ticketsDir = `${baseDir}/${TICKETS_DIR}`;
      const entries = await FileSystem.readDirectoryAsync(ticketsDir);
      const activeIds = new Set(entries.filter(id => !id.startsWith('.') && id !== INDEX_FILE));
      const restored: TicketIndex = {
        ...snapshot,
        tickets: snapshot.tickets.filter(item => activeIds.has(item.id)),
        lastUpdated: new Date().toISOString(),
      };
      // 保留原损坏文件供人工排查；原子写回会把它移动为 .bak，因此先复制到独立现场文件。
      // 点开头的现场文件会被票据目录扫描忽略，避免被 reconciliation 当成异常票据。
      const quarantinePath = `${baseDir}/${TICKETS_DIR}/.index-corrupt-${Date.now()}`;
      await FileSystem.copyAsync({ from: indexPath, to: quarantinePath }).catch(() => undefined);
      await this.options.writeJson(indexPath, restored, true);
      this.indexCache = restored;
      console.warn('[LocalStorage] 已从 SQLite 快照恢复损坏的 JSON 索引');
    } catch (error) {
      this.sqliteDisabled = true;
      await this.closeSqliteStore();
      console.error('[LocalStorage] SQLite 索引恢复失败，保留损坏现场:', error);
    }
  }

  private ensureSqliteStore(): SqliteTicketIndexStore {
    if (!this.sqliteStore) {
      this.sqliteStore = new SqliteTicketIndexStore(this.options.getBaseDir());
    }
    return this.sqliteStore;
  }

  private scheduleFlush(): void {
    if (this.flushTimer !== null) {
      clearTimeout(this.flushTimer);
    }
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      void this.options.flushWithMutation()
        .catch(error => console.error('[LocalStorage] 索引落盘失败:', error));
    }, INDEX_FLUSH_DEBOUNCE_MS);
  }

  private async syncSqlite(snapshot: TicketIndex): Promise<void> {
    if (Platform.OS === 'web' || this.sqliteDisabled) return;
    try {
      await this.ensureSqliteStore().replaceAll(snapshot);
      this.sqliteFailureLogged = false;
    } catch (error) {
      // JSON 已成功落盘，影子索引失败只记录并降级，绝不能把用户操作变成失败。
      this.sqliteDisabled = true;
      if (!this.sqliteFailureLogged) {
        console.warn('[LocalStorage] SQLite 影子索引不可用，继续使用 JSON 主存储:', error);
        this.sqliteFailureLogged = true;
      }
      await this.closeSqliteStore();
    }
  }
}
