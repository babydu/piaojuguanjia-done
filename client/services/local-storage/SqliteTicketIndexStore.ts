import { openDatabaseAsync, type SQLiteDatabase } from 'expo-sqlite';

import type { TicketIndex, TicketIndexItem } from './types';

const DATABASE_FILE = 'ticket-index.sqlite';
const SCHEMA_VERSION = 2;
const INSERT_BATCH_SIZE = 100;
/** 搜索文本按 ID 批量读取的分片大小，避免超过 SQLite 变量上限。 */
const SEARCH_TEXT_BATCH_SIZE = 100;

interface IndexMetaRow {
  key: string;
  value: string;
}

interface TicketIndexRow {
  id?: string;
  position?: number;
  payload: string;
}

interface SearchTextRowRecord {
  id: string;
  updated_at: string;
  definitions_hash: string;
}

interface SearchTextRecord {
  id: string;
  text: string;
}

/** 需要写入搜索表的一条票据正文搜索文本。 */
export interface SearchTextEntry {
  id: string;
  updatedAt: string;
  definitionsHash: string;
  text: string;
}

/** 搜索文本的版本信息；与索引项、字段定义哈希一起判断是否仍可复用。 */
export interface SearchTextRow {
  updatedAt: string;
  definitionsHash: string;
}

/** 搜索文本仓库：公开票据正文搜索文本的持久化读写，供搜索服务做 SQL 预筛。 */
export interface SearchTextRepository {
  searchIds(keyword: string): Promise<string[]>;
  getSearchRows(): Promise<Map<string, SearchTextRow>>;
  getSearchTexts(ids: readonly string[]): Promise<Map<string, string>>;
  upsertSearchTexts(entries: readonly SearchTextEntry[]): Promise<void>;
  deleteSearchTexts(ids: readonly string[]): Promise<void>;
  clearSearchTexts(): Promise<void>;
}

/** LIKE 通配符必须转义，否则关键词里的 % 与 _ 会匹配到无关票据。 */
function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, match => `\\${match}`);
}

/**
 * SQLite 影子索引。
 *
 * 第一阶段只保存与 index.json 相同的脱敏索引字段，JSON 仍是唯一权威数据源。
 * 每次替换都在一个事务内完成，避免查询方看到半新半旧的索引。
 */
export class SqliteTicketIndexStore {
  private databasePromise: Promise<SQLiteDatabase> | null = null;
  private operationTail: Promise<void> = Promise.resolve();

  constructor(private readonly databaseDirectory: string) {}

  private async getDatabase(): Promise<SQLiteDatabase> {
    if (!this.databasePromise) {
      const pending = openDatabaseAsync(DATABASE_FILE, undefined, this.databaseDirectory).then(async database => {
        try {
          await this.ensureSchema(database);
          return database;
        } catch (error) {
          await database.closeAsync().catch(() => undefined);
          throw error;
        }
      });
      this.databasePromise = pending;
      void pending.catch(() => {
        if (this.databasePromise === pending) this.databasePromise = null;
      });
    }
    return this.databasePromise;
  }

  /**
   * 建表语句保持幂等，供首次启动与重建共用。
   * JSON 索引始终是权威数据源，影子库任何时候都可以整库丢弃重建。
   */
  private static async applySchema(database: SQLiteDatabase): Promise<void> {
    await database.execAsync(`
      CREATE TABLE IF NOT EXISTS ticket_index (
        id TEXT PRIMARY KEY NOT NULL,
        position INTEGER NOT NULL,
        payload TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS ticket_index_position
        ON ticket_index(position);
      CREATE TABLE IF NOT EXISTS index_meta (
        key TEXT PRIMARY KEY NOT NULL,
        value TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS ticket_search (
        id TEXT PRIMARY KEY NOT NULL,
        updated_at TEXT NOT NULL,
        definitions_hash TEXT NOT NULL,
        text TEXT NOT NULL
      );
    `);
  }

  private static async dropSchema(database: SQLiteDatabase): Promise<void> {
    await database.runAsync('DROP TABLE IF EXISTS ticket_index');
    await database.runAsync('DROP TABLE IF EXISTS ticket_search');
    await database.runAsync('DROP TABLE IF EXISTS index_meta');
  }

  /**
   * 结构版本检查：`PRAGMA user_version` 记录当前结构版本。
   * - 旧版本（含此前未写入版本号的库）：补建表并标记为当前版本，数据原样保留；
   * - 更高版本（用户降级安装）：影子库可直接丢弃重建，等待下一次索引同步回填。
   */
  private async ensureSchema(database: SQLiteDatabase): Promise<void> {
    const current = await SqliteTicketIndexStore.readVersion(database);
    if (current > SCHEMA_VERSION) {
      await SqliteTicketIndexStore.dropSchema(database);
    }
    await SqliteTicketIndexStore.applySchema(database);
    if (current !== SCHEMA_VERSION) {
      await SqliteTicketIndexStore.writeVersion(database, SCHEMA_VERSION);
    }
  }

  private static async readVersion(database: SQLiteDatabase): Promise<number> {
    const rows = await database.getAllAsync<{ user_version?: number }>('PRAGMA user_version');
    const value = rows[0]?.user_version;
    return typeof value === 'number' && Number.isFinite(value) ? value : 0;
  }

  private static async writeVersion(database: SQLiteDatabase, version: number): Promise<void> {
    await database.runAsync(`PRAGMA user_version = ${version}`);
  }

  /** 重建开关：清空影子索引并按当前结构重建，供索引损坏或结构升级失败时手动调用。 */
  rebuildSchema(): Promise<void> {
    return this.enqueue(async () => {
      const database = await this.getDatabase();
      await SqliteTicketIndexStore.dropSchema(database);
      await SqliteTicketIndexStore.applySchema(database);
      await SqliteTicketIndexStore.writeVersion(database, SCHEMA_VERSION);
    });
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.operationTail.then(operation);
    this.operationTail = result.then(() => undefined, () => undefined);
    return result;
  }

  /** 私密字段在存储边界再次脱敏，防止未来调用方误写入明文标题或缩略图。 */
  private static sanitizeItem(item: TicketIndexItem): TicketIndexItem {
    if (!item.isPrivate) return { ...item };
    return {
      id: item.id,
      title: '私密票据',
      ticketDate: null,
      createdAt: new Date(0).toISOString(),
      updatedAt: new Date(0).toISOString(),
      isCloudSynced: false,
      isPrivate: true,
      imageCount: 0,
      metadataPending: true,
      // amount/currency 与标题、日期一样属于私密元数据，禁止写入影子索引。
    };
  }

  /**
   * 与上一份快照做差分，只删除消失项、写入新增/位置或内容变化项。
   * 仍在同一事务内完成；调用时冻结快照，避免后续内存变更混入本次写入。
   */
  replaceAll(index: TicketIndex): Promise<void> {
    const snapshot: TicketIndex = {
      tickets: index.tickets.map(item => SqliteTicketIndexStore.sanitizeItem(item)),
      lastUpdated: index.lastUpdated,
      version: index.version,
    };

    return this.enqueue(async () => {
      const database = await this.getDatabase();
      await database.withExclusiveTransactionAsync(async transaction => {
        const existingRows = await transaction.getAllAsync<TicketIndexRow>(
          'SELECT id, position, payload FROM ticket_index',
        );
        const existing = new Map(existingRows.map(row => [String(row.id), row]));
        const nextIds = new Set(snapshot.tickets.map(item => item.id));

        for (const id of existing.keys()) {
          if (!nextIds.has(id)) {
            await transaction.runAsync('DELETE FROM ticket_index WHERE id = ?', [id]);
            // 同时清理搜索文本，避免被删除的票据继续出现在 SQL 预筛结果里。
            await transaction.runAsync('DELETE FROM ticket_search WHERE id = ?', [id]);
          }
        }

        const changed: Array<{ id: string; position: number; payload: string }> = [];
        for (const [position, item] of snapshot.tickets.entries()) {
          const payload = JSON.stringify(item);
          const previous = existing.get(item.id);
          if (previous?.position === position && previous.payload === payload) continue;
          changed.push({ id: item.id, position, payload });
        }

        for (let offset = 0; offset < changed.length; offset += INSERT_BATCH_SIZE) {
          const batch = changed.slice(offset, offset + INSERT_BATCH_SIZE);
          const placeholders = batch.map(() => '(?, ?, ?)').join(', ');
          const parameters: (string | number)[] = [];
          for (const item of batch) parameters.push(item.id, item.position, item.payload);
          await transaction.runAsync(
            `INSERT INTO ticket_index (id, position, payload) VALUES ${placeholders}
             ON CONFLICT(id) DO UPDATE SET position = excluded.position, payload = excluded.payload`,
            parameters,
          );
        }
        await transaction.runAsync(
          'INSERT INTO index_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
          ['lastUpdated', snapshot.lastUpdated],
        );
        await transaction.runAsync(
          'INSERT INTO index_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
          ['version', String(snapshot.version)],
        );
        await transaction.runAsync(
          'INSERT INTO index_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
          ['schemaVersion', String(SCHEMA_VERSION)],
        );
      });
    });
  }

  /** 返回最近一次成功写入的脱敏快照；仅用于 JSON 主索引损坏后的恢复与测试校验。 */
  getAll(): Promise<TicketIndex> {
    return this.enqueue(async () => {
      const database = await this.getDatabase();
      let snapshot!: TicketIndex;
      await database.withExclusiveTransactionAsync(async transaction => {
        const [rows, metaRows] = await Promise.all([
          transaction.getAllAsync<TicketIndexRow>(
            'SELECT payload FROM ticket_index ORDER BY position ASC',
          ),
          transaction.getAllAsync<IndexMetaRow>('SELECT key, value FROM index_meta'),
        ]);
        const meta = new Map(metaRows.map(row => [row.key, row.value]));
        snapshot = {
          tickets: rows.map(row => JSON.parse(row.payload) as TicketIndexItem),
          lastUpdated: meta.get('lastUpdated') ?? new Date(0).toISOString(),
          version: Number(meta.get('version') ?? 1),
        };
      });
      return snapshot;
    });
  }

  /**
   * SQL 预筛：返回正文搜索文本包含关键词的票据 ID。
   * keyword 由调用方统一转小写，这里只负责 LIKE 通配符转义。
   */
  searchIds(keyword: string): Promise<string[]> {
    return this.enqueue(async () => {
      const database = await this.getDatabase();
      const rows = await database.getAllAsync<SearchTextRecord>(
        "SELECT id FROM ticket_search WHERE text LIKE ? ESCAPE '\\'",
        [`%${escapeLikePattern(keyword)}%`],
      );
      return rows.map(row => String(row.id));
    });
  }

  /** 一次取回所有搜索文本的版本信息，用于批量判断是否仍可复用。 */
  getSearchRows(): Promise<Map<string, SearchTextRow>> {
    return this.enqueue(async () => {
      const database = await this.getDatabase();
      const rows = await database.getAllAsync<SearchTextRowRecord>(
        'SELECT id, updated_at, definitions_hash FROM ticket_search',
      );
      return new Map(rows.map(row => [
        String(row.id),
        { updatedAt: row.updated_at, definitionsHash: row.definitions_hash },
      ]));
    });
  }

  /** 按 ID 批量读取正文搜索文本；只对命中集合调用，避免搬运全表。 */
  getSearchTexts(ids: readonly string[]): Promise<Map<string, string>> {
    const uniqueIds = [...new Set(ids)];
    return this.enqueue(async () => {
      const database = await this.getDatabase();
      const texts = new Map<string, string>();
      for (let offset = 0; offset < uniqueIds.length; offset += SEARCH_TEXT_BATCH_SIZE) {
        const batch = uniqueIds.slice(offset, offset + SEARCH_TEXT_BATCH_SIZE);
        const placeholders = batch.map(() => '?').join(', ');
        const rows = await database.getAllAsync<SearchTextRecord>(
          `SELECT id, text FROM ticket_search WHERE id IN (${placeholders})`,
          batch,
        );
        for (const row of rows) texts.set(String(row.id), row.text);
      }
      return texts;
    });
  }

  /** 写入/覆盖搜索文本；单条 upsert 循环包在一个事务里，避免半新半旧。 */
  upsertSearchTexts(entries: readonly SearchTextEntry[]): Promise<void> {
    if (entries.length === 0) return Promise.resolve();
    return this.enqueue(async () => {
      const database = await this.getDatabase();
      await database.withExclusiveTransactionAsync(async transaction => {
        for (const entry of entries) {
          await transaction.runAsync(
            `INSERT INTO ticket_search (id, updated_at, definitions_hash, text) VALUES (?, ?, ?, ?)
             ON CONFLICT(id) DO UPDATE SET updated_at = excluded.updated_at,
               definitions_hash = excluded.definitions_hash, text = excluded.text`,
            [entry.id, entry.updatedAt, entry.definitionsHash, entry.text],
          );
        }
      });
    });
  }

  deleteSearchTexts(ids: readonly string[]): Promise<void> {
    return this.enqueue(async () => {
      const database = await this.getDatabase();
      for (const id of ids) {
        await database.runAsync('DELETE FROM ticket_search WHERE id = ?', [id]);
      }
    });
  }

  clearSearchTexts(): Promise<void> {
    return this.enqueue(async () => {
      const database = await this.getDatabase();
      await database.runAsync('DELETE FROM ticket_search');
    });
  }

  /** 等待已排队的写入后关闭连接；关闭失败不影响 JSON 主存储。 */
  async close(): Promise<void> {
    await this.operationTail;
    const pending = this.databasePromise;
    this.databasePromise = null;
    if (!pending) return;
    try {
      const database = await pending;
      await database.closeAsync();
    } catch {
      // 数据库不可用时无需阻止用户切换或应用继续运行。
    }
  }
}
