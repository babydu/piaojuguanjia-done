import { mapStoredCustomFields, mapStoredMoney } from '../services/ticket-fields.js';
import { readRowValue, readString, type TicketCollection, type TicketRow, type TicketTag } from './types.js';

export const TICKET_SELECT_COLUMNS = `
  t.id, t.title, t.summary, t.ocr_text,
  t.collection_id AS ticket_collection_id,
  t.location, t.ticket_date, t.expiry_date, t.notes,
  t.is_private, t.device_id, t.is_cloud_synced, t.created_at,
  t.amount, t.currency, t.custom_fields, t.updated_at,
  c.id AS collection_id, c.name AS collection_name
`;

export function rowString(row: TicketRow, snakeKey: string, camelKey = snakeKey): string | null {
  return readString(readRowValue(row, snakeKey, camelKey));
}

export function rowBoolean(row: TicketRow, snakeKey: string, camelKey = snakeKey): boolean {
  return readRowValue(row, snakeKey, camelKey) === true;
}

export interface TicketBase {
  id: string;
  title: string | null;
  summary: string | null;
  ocrText: string | null;
  collectionId: string | null;
  location: string | null;
  ticketDate: string | null;
  expiryDate: string | null;
  notes: string | null;
  amount: string | null;
  currency: string | null;
  customFields: Record<string, string>;
  isPrivate: boolean;
  deviceId: string | null;
  isCloudSynced: boolean;
  createdAt: unknown;
  updatedAt?: unknown;
}

export interface SerializedTicket extends TicketBase {
  images: unknown[];
  tags: TicketTag[];
  collection: TicketCollection | null;
  [key: string]: unknown;
}

/** 所有票据响应共用的字段白名单；不把数据库内部字段整体展开到响应中。 */
export function mapTicketBase(row: TicketRow): TicketBase {
  const money = mapStoredMoney(
    readRowValue(row, 'amount', 'amount'),
    readRowValue(row, 'currency', 'currency'),
  );
  const customFields = mapStoredCustomFields(readRowValue(row, 'custom_fields', 'customFields'));

  return {
    id: row.id,
    title: rowString(row, 'title'),
    summary: rowString(row, 'summary'),
    ocrText: rowString(row, 'ocr_text', 'ocrText'),
    collectionId: rowString(row, 'ticket_collection_id', 'collectionId') ||
      rowString(row, 'collection_id', 'collectionId'),
    location: rowString(row, 'location'),
    ticketDate: rowString(row, 'ticket_date', 'ticketDate'),
    expiryDate: rowString(row, 'expiry_date', 'expiryDate'),
    notes: rowString(row, 'notes'),
    amount: money.amount,
    currency: money.currency,
    customFields,
    isPrivate: rowBoolean(row, 'is_private', 'isPrivate'),
    deviceId: rowString(row, 'device_id', 'deviceId'),
    isCloudSynced: rowBoolean(row, 'is_cloud_synced', 'isCloudSynced'),
    createdAt: readRowValue(row, 'created_at', 'createdAt') ?? null,
    ...(readRowValue(row, 'updated_at', 'updatedAt') !== undefined
      ? { updatedAt: readRowValue(row, 'updated_at', 'updatedAt') ?? null }
      : {}),
  };
}

export function mapTicketCollection(
  row: TicketRow,
  options: { requireJoinedRow?: boolean } = {},
): TicketCollection | null {
  const collectionId = rowString(row, 'ticket_collection_id', 'collectionId') ||
    rowString(row, 'collection_id', 'collectionId');
  const joinedCollectionId = rowString(row, 'collection_id', 'collectionId');
  if (!collectionId) return null;
  if (options.requireJoinedRow && !joinedCollectionId) return null;
  return {
    // 搜索/详情旧实现即使关联缺失也返回 { id: null, name: null }；这里保留该形状。
    id: joinedCollectionId,
    name: rowString(row, 'collection_name', 'collectionName'),
  };
}
