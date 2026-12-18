import type { TicketTag, RawDatabaseClient, UnknownRecord } from './types.js';

export interface ImageRelation {
  id?: unknown;
  ticketId: string;
  url: string;
  thumbnailUrl: string;
  sortOrder?: unknown;
}

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function placeholders(ticketIds: readonly string[]): string {
  return ticketIds.map((_id, index) => `$${index + 1}`).join(',');
}

export async function getImagesForTickets(
  client: RawDatabaseClient,
  ticketIds: readonly string[],
): Promise<Map<string, ImageRelation[]>> {
  const result = new Map<string, ImageRelation[]>();
  if (ticketIds.length === 0) return result;

  const { rows } = await client.raw(
    `SELECT id, ticket_id, url, thumbnail_url, sort_order FROM images i
     JOIN tickets t ON t.id = i.ticket_id AND t.user_id = i.user_id
     WHERE i.ticket_id IN (${placeholders(ticketIds)})
     ORDER BY ticket_id, sort_order`,
    ticketIds,
  );

  for (const row of rows) {
    if (!isRecord(row) || typeof row.ticket_id !== 'string' || typeof row.url !== 'string') continue;
    const thumbnailUrl = typeof row.thumbnail_url === 'string' && row.thumbnail_url
      ? row.thumbnail_url
      : row.url;
    const image: ImageRelation = {
      id: row.id,
      ticketId: row.ticket_id,
      url: row.url,
      thumbnailUrl,
      sortOrder: row.sort_order,
    };
    const list = result.get(image.ticketId) || [];
    list.push(image);
    result.set(image.ticketId, list);
  }
  return result;
}

export async function getTagsForTickets(
  client: RawDatabaseClient,
  ticketIds: readonly string[],
): Promise<Map<string, TicketTag[]>> {
  const result = new Map<string, TicketTag[]>();
  if (ticketIds.length === 0) return result;

  const { rows } = await client.raw(
    `SELECT tt.ticket_id, tt.tag_id, tg.name AS tag_name
     FROM ticket_tags tt
     JOIN tags tg ON tt.tag_id = tg.id AND tg.user_id = tt.user_id
     JOIN tickets t ON t.id = tt.ticket_id AND t.user_id = tt.user_id
     WHERE tt.ticket_id IN (${placeholders(ticketIds)})`,
    ticketIds,
  );

  for (const row of rows) {
    if (!isRecord(row) || typeof row.ticket_id !== 'string') continue;
    if (typeof row.tag_id !== 'string' || typeof row.tag_name !== 'string') continue;
    const list = result.get(row.ticket_id) || [];
    list.push({ id: row.tag_id, name: row.tag_name });
    result.set(row.ticket_id, list);
  }
  return result;
}

export async function getCollectionNames(
  client: RawDatabaseClient,
  collectionIds: readonly string[],
  userId: string,
): Promise<Map<string, string | null>> {
  const names = new Map<string, string | null>();
  if (collectionIds.length === 0) return names;
  const ids = [...new Set(collectionIds)];
  const result = await client.raw(
    `SELECT id, name FROM collections
     WHERE id IN (${ids.map((_id, index) => `$${index + 1}`).join(', ')})
       AND user_id = $${ids.length + 1}`,
    [...ids, userId],
  );
  for (const row of result.rows) {
    if (isRecord(row) && typeof row.id === 'string') {
      names.set(row.id, typeof row.name === 'string' ? row.name : null);
    }
  }
  return names;
}
