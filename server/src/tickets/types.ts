export type UnknownRecord = Record<string, unknown>;

/** 原生 SQL 行保留 snake_case；query builder 可能已转换为 camelCase。 */
export interface TicketRow extends UnknownRecord {
  id: string;
}

export interface ImageRow extends UnknownRecord {
  id?: unknown;
  ticket_id?: unknown;
  url?: unknown;
  thumbnail_url?: unknown;
  sort_order?: unknown;
}

export interface TicketTag {
  id: string;
  name: string;
}

export interface TicketCollection {
  id: string | null;
  name: string | null;
}

export interface TicketImage {
  id?: unknown;
  url: string;
  thumbnailUrl: string;
  sortOrder?: unknown;
  [key: string]: unknown;
}

export interface RawDatabaseClient {
  raw(sql: string, params?: readonly unknown[]): Promise<{ rows: unknown[]; rowCount?: number }>;
}

export function isUnknownRecord(value: unknown): value is UnknownRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function assertTicketRow(value: unknown): TicketRow {
  if (!isUnknownRecord(value) || typeof value.id !== 'string' || !value.id) {
    throw new Error('票据数据库行缺少有效 id');
  }
  return { ...value, id: value.id };
}

export function assertTicketRows(values: readonly unknown[]): TicketRow[] {
  return values.map(assertTicketRow);
}

export function readRowValue(row: UnknownRecord, snakeKey: string, camelKey: string): unknown {
  return row[snakeKey] !== undefined ? row[snakeKey] : row[camelKey];
}

export function readString(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

export function readBoolean(value: unknown): boolean | null {
  return typeof value === 'boolean' ? value : null;
}
