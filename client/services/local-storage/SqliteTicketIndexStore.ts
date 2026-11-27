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
    };
  }

  /** 调用时立即冻结快照，确保后续内存索引变更不会混入本次数据库事务。 */
  replaceAll(index: TicketIndex): Promise<void> {
    const snapshot: TicketIndex = {
      tickets: index.tickets.map(item => SqliteTicketIndexStore.sanitizeItem(item)),
      lastUpdated: index.lastUpdated,
      version: index.version,
    };

    return this.enqueue(async () => {
      const database = await this.getDatabase();
      await database.withExclusiveTransactionAsync(async transaction => {
        await transaction.runAsync('DELETE FROM ticket_index');
        for (let offset = 0; offset < snapshot.tickets.length; offset += INSERT_BATCH_SIZE) {
          const batch = snapshot.tickets.slice(offset, offset + INSERT_BATCH_SIZE);
          const placeholders = batch.map(() => '(?, ?, ?)').join(', ');
          const parameters: (string | number)[] = [];
          for (const [position, item] of batch.entries()) {
            parameters.push(item.id, offset + position, JSON.stringify(item));
          }
          await transaction.runAsync(
            `INSERT INTO ticket_index (id, position, payload) VALUES ${placeholders}`,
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

  /** 仅供校验与后续查询迁移使用；当前业务读取仍以 JSON 为准。 */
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
