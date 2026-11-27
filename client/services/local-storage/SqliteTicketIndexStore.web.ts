import type { TicketIndex } from './types';

/** Web 端不加载 expo-sqlite 的 WASM/Worker 实现；本地票据仓库本就仅支持移动端。 */
export class SqliteTicketIndexStore {
  constructor(_databasePath: string) {}

  async replaceAll(_index: TicketIndex): Promise<void> {
    throw new Error('Web 平台不支持本地 SQLite 索引');
  }

  async getAll(): Promise<TicketIndex> {
    throw new Error('Web 平台不支持本地 SQLite 索引');
  }

  async close(): Promise<void> {}
}
