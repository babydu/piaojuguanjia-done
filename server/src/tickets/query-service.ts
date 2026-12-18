import type { Request } from 'express';
import { getSupabaseClient } from '../storage/database/supabase-client.js';
import type { PostgresClient } from '../storage/database/postgres-client.js';
import { getUserPreferences } from '../middleware/auth.js';
import { hasValidPrivacyAccess } from '../services/privacy-access.js';
import { processImageUrls } from './images.js';
import {
  getCollectionNames,
  getImagesForTickets,
  getTagsForTickets,
  type ImageRelation,
} from './relations.js';
import {
  mapTicketBase,
  mapTicketCollection,
  rowString,
  TICKET_SELECT_COLUMNS,
  type SerializedTicket,
} from './serialization.js';
import {
  assertTicketRows,
  readRowValue,
  type TicketCollection,
  type TicketRow,
  type TicketTag,
} from './types.js';

import { buildKeywordCondition } from './search-conditions.js';

export interface TicketListFilters {
  tagId?: unknown;
  collectionId?: unknown;
  sort?: unknown;
  keyword?: unknown;
  mode: 'list' | 'search';
}

function queryString(value: unknown): string | undefined {
  return typeof value === 'string' && value ? value : undefined;
}

export async function serializeTicket(
  row: TicketRow,
  images: readonly ImageRelation[],
  tags: TicketTag[],
  collection: TicketCollection | null,
): Promise<SerializedTicket> {
  const processedImages = await processImageUrls(images.map((image) => ({
    id: image.id,
    ticket_id: image.ticketId,
    url: image.url,
    thumbnail_url: image.thumbnailUrl,
    thumbnailUrl: image.thumbnailUrl,
    sort_order: image.sortOrder,
    sortOrder: image.sortOrder,
  })));

  return {
    ...mapTicketBase(row),
    images: processedImages.map((image) => ({
      id: image.id,
      url: image.url,
      thumbnailUrl: image.thumbnailUrl,
      sortOrder: image.sortOrder,
    })),
    tags,
    collection,
  };
}

export async function listTickets(
  req: Request,
  userId: string,
  filters: TicketListFilters,
): Promise<SerializedTicket[]> {
  const client = getSupabaseClient();
  const preferences = await getUserPreferences(req, client);
  if (preferences.cloudBackup !== true) return [];

  const conditions = ['t.user_id = $1'];
  const params: unknown[] = [userId];
  let paramIndex = 2;
  conditions.push('t.id NOT IN (SELECT ticket_id FROM recycle_bin WHERE user_id = $1)');

  if (preferences.allowPrivateCloudStorage !== true || !hasValidPrivacyAccess(req)) {
    conditions.push('t.is_private = false');
  }

  const tagId = queryString(filters.tagId);
  const collectionId = queryString(filters.collectionId);
  if (tagId) {
    conditions.push(`t.id IN (SELECT ticket_id FROM ticket_tags WHERE tag_id = $${paramIndex})`);
    params.push(tagId);
    paramIndex += 1;
  }
  if (collectionId) {
    conditions.push(`t.collection_id = $${paramIndex}`);
    params.push(collectionId);
    paramIndex += 1;
  }

  if (filters.mode === 'search') {
    const keyword = queryString(filters.keyword)?.trim();
    if (keyword) {
      const condition = buildKeywordCondition(keyword, preferences, paramIndex);
      conditions.push(condition.sql);
      params.push(...condition.params);
      paramIndex += condition.params.length;
    }
  }

  const orderDirection = filters.sort === 'oldest' ? 'ASC' : 'DESC';
  const result = await client.raw(
    `SELECT ${TICKET_SELECT_COLUMNS}
     FROM tickets t
     LEFT JOIN collections c ON t.collection_id = c.id AND c.user_id = t.user_id
     WHERE ${conditions.join(' AND ')}
     ORDER BY t.created_at ${orderDirection}`,
    params,
  );
  const tickets = assertTicketRows(result.rows);
  if (tickets.length === 0) return [];

  const ids = tickets.map((ticket) => ticket.id);
  const [imagesMap, tagsMap] = await Promise.all([
    getImagesForTickets(client, ids),
    getTagsForTickets(client, ids),
  ]);

  return Promise.all(tickets.map((ticket) => {
    const collection = mapTicketCollection(ticket, { requireJoinedRow: filters.mode === 'list' });
    return serializeTicket(
      ticket,
      imagesMap.get(ticket.id) || [],
      tagsMap.get(ticket.id) || [],
      collection,
    );
  }));
}

export async function getTicketDetail(
  req: Request,
  userId: string,
  ticketId: string,
): Promise<{ ticket: SerializedTicket; isPrivate: boolean } | null> {
  const client = getSupabaseClient();
  const result = await client.raw(
    `SELECT ${TICKET_SELECT_COLUMNS}
     FROM tickets t
     LEFT JOIN collections c ON t.collection_id = c.id AND c.user_id = t.user_id
     WHERE t.id = $1 AND t.user_id = $2
       AND NOT EXISTS (
         SELECT 1 FROM recycle_bin rb
         WHERE rb.ticket_id = t.id AND rb.user_id = t.user_id
       )`,
    [ticketId, userId],
  );
  if (result.rows.length === 0) return null;
  const ticket = assertTicketRows(result.rows)[0]!;
  const isPrivate = readRowValue(ticket, 'is_private', 'isPrivate') === true;

  if (isPrivate) {
    if (!hasValidPrivacyAccess(req)) {
      throw new Error('PRIVACY_ACCESS_REQUIRED');
    }
    const preferences = await getUserPreferences(req, client);
    if (preferences.allowPrivateCloudStorage !== true) {
      throw new Error('PRIVATE_CLOUD_STORAGE_DISABLED');
    }
  }

  const [imagesMap, tagsMap] = await Promise.all([
    getImagesForTickets(client, [ticket.id]),
    getTagsForTickets(client, [ticket.id]),
  ]);
  const serialized = await serializeTicket(
    ticket,
    imagesMap.get(ticket.id) || [],
    tagsMap.get(ticket.id) || [],
    mapTicketCollection(ticket),
  );
  return { ticket: serialized, isPrivate };
}

function collectionIdFromRow(row: TicketRow): string | null {
  return rowString(row, 'collection_id', 'collectionId') ||
    rowString(row, 'ticket_collection_id', 'ticketCollectionId');
}

export async function listPrivacyBoxTickets(
  req: Request,
  userId: string,
  sort: unknown,
): Promise<SerializedTicket[]> {
  const client = getSupabaseClient();
  const preferences = await getUserPreferences(req, client);
  if (preferences.allowPrivateCloudStorage !== true) {
    throw new Error('PRIVATE_CLOUD_STORAGE_DISABLED');
  }

  const orderDirection = sort === 'oldest' ? 'asc' : 'desc';
  const { data: tickets, error: ticketsError } = await client
    .from('tickets')
    .select(`
      id, title, summary, ocr_text, collection_id, location, ticket_date,
      expiry_date, notes, is_private, device_id, is_cloud_synced, created_at,
      amount, currency, custom_fields, updated_at
    `)
    .eq('user_id', userId)
    .eq('is_private', true)
    .order('created_at', { ascending: orderDirection === 'asc' });

  if (ticketsError) throw ticketsError;

  const recycleResult = await client.raw(
    'SELECT ticket_id FROM recycle_bin WHERE user_id = $1',
    [userId],
  );
  const recycledIds = new Set(recycleResult.rows.flatMap((row) => {
    if (typeof row === 'object' && row !== null && !Array.isArray(row)) {
      const id = (row as Record<string, unknown>).ticket_id;
      return typeof id === 'string' ? [id] : [];
    }
    return [];
  }));

  const rows = assertTicketRows(tickets || []);
  const activeRows = rows.filter((ticket) => !recycledIds.has(ticket.id));
  if (activeRows.length === 0) return [];

  const ids = activeRows.map((ticket) => ticket.id);
  const collectionIds = [...new Set(activeRows.map(collectionIdFromRow).filter((id): id is string => Boolean(id)))];

  const [imagesMap, tagsMap, collectionNames] = await Promise.all([
    getImagesForTickets(client, ids),
    getTagsForTickets(client, ids),
    getCollectionNames(client, collectionIds, userId),
  ]);

  return Promise.all(activeRows.map((row) => {
    const collectionId = collectionIdFromRow(row);
    const collection = collectionId ? {
      id: collectionId,
      name: collectionNames.get(collectionId) ?? null,
    } : null;
    return serializeTicket(
      row,
      imagesMap.get(row.id) || [],
      tagsMap.get(row.id) || [],
      collection,
    );
  }));
}

/** 供写操作后的响应复用同一套关联查询。 */
export async function getTicketRelations(
  client: PostgresClient,
  ticketId: string,
): Promise<{ images: ImageRelation[]; tags: TicketTag[] }> {
  const [imagesMap, tagsMap] = await Promise.all([
    getImagesForTickets(client, [ticketId]),
    getTagsForTickets(client, [ticketId]),
  ]);
  return {
    images: imagesMap.get(ticketId) || [],
    tags: tagsMap.get(ticketId) || [],
  };
}
