import { openDatabaseAsync, type SQLiteDatabase } from 'expo-sqlite';

import type { TicketIndex, TicketIndexItem } from './types';

const DATABASE_FILE = 'ticket-index.sqlite';
const SCHEMA_VERSION = 1;
const INSERT_BATCH_SIZE = 100;

interface IndexMetaRow {
  key: string;
  value: string;
}

interface TicketIndexRow {
  id?: string;
  position?: number;
  payload: string;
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
          `);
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
