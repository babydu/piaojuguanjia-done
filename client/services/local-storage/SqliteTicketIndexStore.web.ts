import type { SearchTextEntry, SearchTextRow, SearchTextRepository } from './SqliteTicketIndexStore';
import type { TicketIndex } from './types';

/** Web 端不加载 expo-sqlite 的 WASM/Worker 实现；本地票据仓库本就仅支持移动端。 */
export class SqliteTicketIndexStore implements SearchTextRepository {
  constructor(_databasePath: string) {}

  async replaceAll(_index: TicketIndex): Promise<void> {
    throw new Error('Web 平台不支持本地 SQLite 索引');
  }

  async getAll(): Promise<TicketIndex> {
    throw new Error('Web 平台不支持本地 SQLite 索引');
  }

  async searchIds(_keyword: string): Promise<string[]> {
    throw new Error('Web 平台不支持本地 SQLite 索引');
  }

  async getSearchRows(): Promise<Map<string, SearchTextRow>> {
    throw new Error('Web 平台不支持本地 SQLite 索引');
  }

  async getSearchTexts(_ids: readonly string[]): Promise<Map<string, string>> {
    throw new Error('Web 平台不支持本地 SQLite 索引');
  }

  async upsertSearchTexts(_entries: readonly SearchTextEntry[]): Promise<void> {
    throw new Error('Web 平台不支持本地 SQLite 索引');
  }

  async deleteSearchTexts(_ids: readonly string[]): Promise<void> {
    throw new Error('Web 平台不支持本地 SQLite 索引');
  }

  async clearSearchTexts(): Promise<void> {
    throw new Error('Web 平台不支持本地 SQLite 索引');
  }

  async close(): Promise<void> {}
}
