import type { PoolClient } from 'pg';
import type { Request } from 'express';
import { getPool } from '../storage/database/postgres-client.js';
import { getSupabaseClient } from '../storage/database/supabase-client.js';
import { hasValidPrivacyAccess } from '../services/privacy-access.js';
import {
  linkTicketStorageObjects,
  refreshUserStorageUsage,
} from '../storage/object-lifecycle.js';
import { getConfiguredStorageKey } from '../storage/storage-key.js';
import {
  validateCreateTicketInput,
  validateUpdateTicketInput,
  RequestValidationError,
  type TicketInput,
  type TicketUpdateInput,
} from './validation.js';
import { assertTicketRow, type UnknownRecord } from './types.js';
import { mapTicketCollection, TICKET_SELECT_COLUMNS } from './serialization.js';
import { getTicketRelations, serializeTicket } from './query-service.js';

interface UserQuotaRow extends UnknownRecord {
  preferences?: unknown;
  ticket_limit?: unknown;
}

interface TicketPrivacyRow extends UnknownRecord {
  is_private?: unknown;
  isPrivate?: unknown;
  amount?: unknown;
  currency?: unknown;
  custom_fields?: unknown;
  preferences?: unknown;
}

function record(value: unknown): UnknownRecord {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {};
  return value as UnknownRecord;
}

function preferencesOf(value: unknown): UnknownRecord {
  const preferences = record(value);
  return record(preferences.preferences ?? value);
}

function isPrivateRow(row: UnknownRecord): boolean {
  return row.is_private === true || row.isPrivate === true;
}

async function rollback(transaction: PoolClient): Promise<void> {
  await transaction.query('ROLLBACK').catch(() => undefined);
}

function normalizeImageKeys(input: TicketInput, userId: string): string[] {
  const imageKeys = input.imageKeys.map(getConfiguredStorageKey);
  if (imageKeys.some((key) => key === null)) {
    throw new RequestValidationError('请至少上传一张图片');
  }
  const normalized = imageKeys.filter((key): key is string => key !== null);
  const ownedPrefixes = [`tickets/${userId}/`, `processed/${userId}/`, `transformed/${userId}/`];
  if (normalized.some((key) => !ownedPrefixes.some((prefix) => key.startsWith(prefix)))) {
    throw new TicketImageOwnershipError('图片归属与当前用户不匹配');
  }
  return normalized;
}

function updateMoneyColumns(input: TicketUpdateInput): Array<{ column: string; value: unknown }> {
  const updates: Array<{ column: string; value: unknown }> = [];
  if (input.money.amount !== undefined) {
    updates.push({ column: 'amount', value: input.money.amount });
    updates.push({ column: 'currency', value: input.money.currency ?? null });
  } else if (input.money.currency !== undefined) {
    updates.push({ column: 'currency', value: input.money.currency });
  }
  if (input.customFields !== undefined) {
    updates.push({ column: 'custom_fields', value: JSON.stringify(input.customFields) });
  }
  return updates;
}

export class TicketImageOwnershipError extends RequestValidationError {}

export interface MutationContext {
  req: Request;
  userId: string;
}

export type MutationResult =
  | { kind: 'created'; ticketId: string }
  | { kind: 'updated'; ticketId: string }
  | { kind: 'deleted' }
  | { kind: 'restored' }
  | { kind: 'permanent' }
  | { kind: 'error'; status: number; body: Record<string, unknown> };

export async function createTicket(
  context: MutationContext,
  body: unknown,
): Promise<MutationResult> {
  const { req, userId } = context;
  let input = validateCreateTicketInput(body);
  const imageKeys = normalizeImageKeys(input, userId);

  const transaction = await getPool().connect();
  let ticketId = '';
  try {
    await transaction.query('BEGIN');
    const { rows: quotas } = await transaction.query(
      'SELECT preferences, ticket_limit FROM users WHERE id = $1 FOR UPDATE',
      [userId],
    );
    if (quotas.length !== 1) {
      await rollback(transaction);
      return { kind: 'error', status: 401, body: { error: '用户不存在' } };
    }
    const quota = quotas[0] as UserQuotaRow;
    const preferences = preferencesOf(quota);
    input = validateCreateTicketInput(body, { preferences });
    if (preferences.cloudBackup !== true) {
      await rollback(transaction);
      return { kind: 'error', status: 403, body: { error: '请先在设置中开启云端备份后再保存到云端' } };
    }
    if (input.isPrivate && !hasValidPrivacyAccess(req)) {
      await rollback(transaction);
      return {
        kind: 'error', status: 403,
        body: { error: '请先验证隐私箱密码', code: 'PRIVACY_ACCESS_REQUIRED' },
      };
    }
    if (input.isPrivate && preferences.allowPrivateCloudStorage !== true) {
      await rollback(transaction);
      return { kind: 'error', status: 403, body: { error: '私密票据的云端存储尚未获得授权' } };
    }

    const { rows: counts } = await transaction.query(
      'SELECT COUNT(*)::int AS count FROM tickets WHERE user_id = $1',
      [userId],
    );
    const ticketLimit = Number(quota.ticket_limit);
    const countRecord = record(counts[0]);
    const count = Number(countRecord.count ?? 0);
    if (Number.isFinite(ticketLimit) && ticketLimit >= 0 && count >= ticketLimit) {
      await rollback(transaction);
      return { kind: 'error', status: 403, body: { error: '已达到当前会员等级的票据数量上限' } };
    }
    if (input.collectionId) {
      const { rowCount } = await transaction.query(
        'SELECT 1 FROM collections WHERE id = $1 AND user_id = $2',
        [input.collectionId, userId],
      );
      if (rowCount !== 1) {
        await rollback(transaction);
        return { kind: 'error', status: 400, body: { error: '所选合集不存在或无权访问' } };
      }
    }
    if (input.tagIds.length > 0) {
      const { rowCount } = await transaction.query(
        'SELECT 1 FROM tags WHERE user_id = $1 AND id = ANY($2::text[])',
        [userId, input.tagIds],
      );
      if (rowCount !== input.tagIds.length) {
        await rollback(transaction);
        return { kind: 'error', status: 400, body: { error: '标签不存在或无权访问' } };
      }
    }

    const { rows: inserted } = await transaction.query(
      `INSERT INTO tickets
         (title, summary, ocr_text, collection_id, location, ticket_date, expiry_date,
          notes, is_private, device_id, is_cloud_synced, user_id,
          amount, currency, custom_fields)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,true,$11,$12,$13,$14::jsonb)
       RETURNING *`,
      [
        input.title, input.summary, input.ocrText, input.collectionId, input.location,
        input.ticketDate, input.expiryDate, input.notes, input.isPrivate, input.deviceId,
        userId, input.money.amount ?? null, input.money.currency ?? null,
        JSON.stringify(input.customFields),
      ],
    );
    const ticket = assertTicketRow(inserted[0]);
    ticketId = ticket.id;

    const imageRecords = imageKeys.map((url, index) => ({
      ticket_id: ticket.id,
      url,
      thumbnail_url: url,
      sort_order: index,
    }));
    await transaction.query(
      `INSERT INTO images (ticket_id, user_id, url, thumbnail_url, sort_order)
       SELECT ticket_id, $2::varchar, url, thumbnail_url, sort_order FROM jsonb_to_recordset($1::jsonb)
         AS record(ticket_id text, url text, thumbnail_url text, sort_order int)`,
      [JSON.stringify(imageRecords), userId],
    );
    await linkTicketStorageObjects(transaction, ticket.id, userId, imageKeys);

    const finalTagIds = [...input.tagIds];
    for (const name of input.tagNames) {
      const { rows: tags } = await transaction.query(
        `INSERT INTO tags (name, user_id) VALUES ($1, $2)
         ON CONFLICT (user_id, name) DO UPDATE SET name = EXCLUDED.name RETURNING id`,
        [name, userId],
      );
      const tagId = record(tags[0]).id;
      if (typeof tagId === 'string' && !finalTagIds.includes(tagId)) finalTagIds.push(tagId);
    }
    if (finalTagIds.length > 20) throw new Error('标签数量超出限制');
    if (finalTagIds.length > 0) {
      await transaction.query(
        `INSERT INTO ticket_tags (ticket_id, tag_id, user_id)
         SELECT $1, id, $2::varchar FROM tags WHERE id = ANY($3::text[]) AND user_id = $2
         ON CONFLICT DO NOTHING`,
        [ticket.id, userId, finalTagIds],
      );
    }
    await refreshUserStorageUsage(transaction, userId);
    await transaction.query('COMMIT');
    return { kind: 'created', ticketId };
  } catch (error) {
    await rollback(transaction);
    throw error;
  } finally {
    transaction.release();
  }
}

export async function updateTicket(
  context: MutationContext,
  ticketId: string,
  body: unknown,
): Promise<MutationResult> {
  const { req, userId } = context;
  // 预校验只用于隐私判断；customFields/金额需要事务内的数据库现状，交给下方二次校验。
  const preliminary = validateUpdateTicketInput(body, { deferCustomFields: true });

  const transaction = await getPool().connect();
  try {
    await transaction.query('BEGIN');
    const { rows: users } = await transaction.query(
      'SELECT preferences FROM users WHERE id = $1 FOR UPDATE',
      [userId],
    );
    const { rows: tickets } = await transaction.query(
      `SELECT id, is_private, amount, currency, custom_fields FROM tickets t WHERE id = $1 AND user_id = $2
       AND NOT EXISTS (SELECT 1 FROM recycle_bin rb WHERE rb.ticket_id = t.id AND rb.user_id = t.user_id)
       FOR UPDATE OF t`,
      [ticketId, userId],
    );
    if (users.length !== 1 || tickets.length !== 1) {
      await rollback(transaction);
      return { kind: 'error', status: 404, body: { error: '票据不存在' } };
    }

    const preferences = preferencesOf(users[0]);
    const ticket = tickets[0] as TicketPrivacyRow;
    if (preferences.cloudBackup !== true) {
      await rollback(transaction);
      return { kind: 'error', status: 403, body: { error: '请先在设置中开启云端备份后再更新云端票据' } };
    }
    if ((isPrivateRow(ticket) || preliminary.isPrivate === true) && !hasValidPrivacyAccess(req)) {
      await rollback(transaction);
      return {
        kind: 'error', status: 403,
        body: { error: '请先验证隐私箱密码', code: 'PRIVACY_ACCESS_REQUIRED' },
      };
    }
    if ((isPrivateRow(ticket) || preliminary.isPrivate === true) &&
      preferences.allowPrivateCloudStorage !== true) {
      await rollback(transaction);
      return { kind: 'error', status: 403, body: { error: '私密票据的云端存储尚未获得授权' } };
    }

    const input = validateUpdateTicketInput(body, {
      preferences,
      currentMoney: { amount: ticket.amount, currency: ticket.currency },
      currentCustomFields: ticket.custom_fields,
    });

    if (input.collectionWasUpdated && input.collectionId) {
      const { rowCount } = await transaction.query(
        'SELECT 1 FROM collections WHERE id = $1 AND user_id = $2',
        [input.collectionId, userId],
      );
      if (rowCount !== 1) {
        await rollback(transaction);
        return { kind: 'error', status: 400, body: { error: '所选合集不存在或无权访问' } };
      }
    }
    if (input.tagIds.length > 0) {
      const { rowCount } = await transaction.query(
        'SELECT 1 FROM tags WHERE user_id = $1 AND id = ANY($2::text[])',
        [userId, input.tagIds],
      );
      if (rowCount !== input.tagIds.length) {
        await rollback(transaction);
        return { kind: 'error', status: 400, body: { error: '标签不存在或无权访问' } };
      }
    }

    const assignments: string[] = ['updated_at = NOW()'];
    const values: unknown[] = [];
    const add = (column: string, value: unknown): void => {
      assignments.push(`${column} = $${values.length + 1}`);
      values.push(value);
    };
    if (input.title !== undefined) add('title', input.title);
    if (input.summary !== undefined) add('summary', input.summary);
    if (input.ocrText !== undefined) add('ocr_text', input.ocrText);
    if (input.collectionWasUpdated) add('collection_id', input.collectionId);
    if (input.location !== undefined) add('location', input.location);
    if (input.ticketDate !== undefined) add('ticket_date', input.ticketDate);
    if (input.expiryDate !== undefined) add('expiry_date', input.expiryDate);
    if (input.notes !== undefined) add('notes', input.notes);
    if (input.isPrivate !== undefined) add('is_private', input.isPrivate);
    for (const update of updateMoneyColumns(input)) {
      const parameter = values.length + 1;
      assignments.push(update.column === 'custom_fields'
        ? `custom_fields = $${parameter}::jsonb`
        : `${update.column} = $${parameter}`);
      values.push(update.value);
    }
    await transaction.query(
      `UPDATE tickets SET ${assignments.join(', ')}
       WHERE id = $${values.length + 1} AND user_id = $${values.length + 2}`,
      [...values, ticketId, userId],
    );

    if (input.tagsWereUpdated) {
      const finalTagIds = [...input.tagIds];
      for (const name of input.tagNames) {
        const { rows } = await transaction.query(
          `INSERT INTO tags (name, user_id) VALUES ($1, $2)
           ON CONFLICT (user_id, name) DO UPDATE SET name = EXCLUDED.name RETURNING id`,
          [name, userId],
        );
        const tagId = record(rows[0]).id;
        if (typeof tagId === 'string' && !finalTagIds.includes(tagId)) finalTagIds.push(tagId);
      }
      if (finalTagIds.length > 20) throw new Error('标签数量超出限制');
      await transaction.query('DELETE FROM ticket_tags WHERE ticket_id = $1 AND user_id = $2', [ticketId, userId]);
      if (finalTagIds.length > 0) {
        await transaction.query(
          `INSERT INTO ticket_tags (ticket_id, tag_id, user_id)
           SELECT $1, id, $2::varchar FROM tags WHERE id = ANY($3::text[]) AND user_id = $2`,
          [ticketId, userId, finalTagIds],
        );
      }
    }

    await transaction.query('COMMIT');
    return { kind: 'updated', ticketId };
  } catch (error) {
    await rollback(transaction);
    throw error;
  } finally {
    transaction.release();
  }
}

export async function getSerializedTicket(
  userId: string,
  ticketId: string,
): Promise<UnknownRecord | null> {
  const client = getSupabaseClient();
  const result = await client.raw(
    `SELECT ${TICKET_SELECT_COLUMNS}
     FROM tickets t
     LEFT JOIN collections c ON t.collection_id = c.id AND c.user_id = t.user_id
     WHERE t.id = $1 AND t.user_id = $2`,
    [ticketId, userId],
  );
  if (result.rows.length === 0) return null;
  const row = assertTicketRow(result.rows[0]);
  const relations = await getTicketRelations(client, ticketId);
  const ticket = await serializeTicket(
    row,
    relations.images,
    relations.tags,
    mapTicketCollection(row),
  );
  return ticket;
}

export async function deleteTicket(context: MutationContext, ticketId: string): Promise<MutationResult> {
  const { req, userId } = context;
  const transaction = await getPool().connect();
  try {
    await transaction.query('BEGIN');
    const { rows: users } = await transaction.query(
      'SELECT preferences FROM users WHERE id = $1 FOR UPDATE',
      [userId],
    );
    const { rows } = await transaction.query(
      'SELECT is_private FROM tickets WHERE id = $1 AND user_id = $2 FOR UPDATE',
      [ticketId, userId],
    );
    if (users.length !== 1) {
      await rollback(transaction);
      return { kind: 'error', status: 401, body: { error: '用户不存在' } };
    }
    if (rows.length !== 1) {
      await rollback(transaction);
      return { kind: 'error', status: 404, body: { error: '票据不存在' } };
    }
    if (isPrivateRow(rows[0]) && !hasValidPrivacyAccess(req)) {
      await rollback(transaction);
      return {
        kind: 'error', status: 403,
        body: { error: '请先验证隐私箱密码', code: 'PRIVACY_ACCESS_REQUIRED' },
      };
    }
    const preferences = preferencesOf(users[0]);
    if (isPrivateRow(rows[0]) && preferences.allowPrivateCloudStorage !== true) {
      await rollback(transaction);
      return { kind: 'error', status: 403, body: { error: '私密票据的云端存储尚未获得授权' } };
    }
    const { rowCount } = await transaction.query(
      `INSERT INTO recycle_bin (ticket_id, user_id) VALUES ($1, $2)
       ON CONFLICT (ticket_id) DO NOTHING`,
      [ticketId, userId],
    );
    await transaction.query('COMMIT');
    if (rowCount !== 1) {
      return { kind: 'error', status: 400, body: { error: '票据已在回收站中' } };
    }
    return { kind: 'deleted' };
  } catch (error) {
    await rollback(transaction);
    throw error;
  } finally {
    transaction.release();
  }
}

export async function restoreTicket(context: MutationContext, ticketId: string): Promise<MutationResult> {
  const { req, userId } = context;
  const transaction = await getPool().connect();
  try {
    await transaction.query('BEGIN');
    const { rows: users } = await transaction.query(
      'SELECT preferences FROM users WHERE id = $1 FOR UPDATE',
      [userId],
    );
    const { rows } = await transaction.query(
      `SELECT t.is_private FROM recycle_bin rb JOIN tickets t ON t.id = rb.ticket_id
       WHERE rb.ticket_id = $1 AND rb.user_id = $2 AND t.user_id = rb.user_id
       FOR UPDATE OF t, rb`,
      [ticketId, userId],
    );
    if (users.length !== 1) {
      await rollback(transaction);
      return { kind: 'error', status: 401, body: { error: '用户不存在' } };
    }
    if (rows.length !== 1) {
      await rollback(transaction);
      return { kind: 'error', status: 404, body: { error: '票据不在回收站中' } };
    }
    if (isPrivateRow(rows[0]) && !hasValidPrivacyAccess(req)) {
      await rollback(transaction);
      return {
        kind: 'error', status: 403,
        body: { error: '请先验证隐私箱密码', code: 'PRIVACY_ACCESS_REQUIRED' },
      };
    }
    const preferences = preferencesOf(users[0]);
    if (isPrivateRow(rows[0]) && preferences.allowPrivateCloudStorage !== true) {
      await rollback(transaction);
      return { kind: 'error', status: 403, body: { error: '私密票据的云端存储尚未获得授权' } };
    }
    await transaction.query('DELETE FROM recycle_bin WHERE ticket_id = $1 AND user_id = $2', [ticketId, userId]);
    await transaction.query('COMMIT');
    return { kind: 'restored' };
  } catch (error) {
    await rollback(transaction);
    throw error;
  } finally {
    transaction.release();
  }
}

export async function permanentlyDeleteTicket(
  context: MutationContext,
  ticketId: string,
): Promise<MutationResult> {
  const { req, userId } = context;
  let transaction: PoolClient | undefined;
  try {
    transaction = await getPool().connect();
    await transaction.query('BEGIN');
    const { rows: tickets } = await transaction.query(
      `SELECT t.is_private, u.preferences
       FROM tickets t
       JOIN recycle_bin rb ON rb.ticket_id = t.id AND rb.user_id = t.user_id
       JOIN users u ON u.id = t.user_id
       WHERE t.id = $1 AND t.user_id = $2
       FOR UPDATE OF t, rb, u`,
      [ticketId, userId],
    );
    if (tickets.length !== 1) {
      await rollback(transaction);
      return { kind: 'error', status: 404, body: { error: '票据不在回收站中或无权删除' } };
    }
    if (isPrivateRow(tickets[0]) && !hasValidPrivacyAccess(req)) {
      await rollback(transaction);
      return {
        kind: 'error', status: 403,
        body: { error: '请先验证隐私箱密码', code: 'PRIVACY_ACCESS_REQUIRED' },
      };
    }
    const preferences = preferencesOf(tickets[0]);
    if (isPrivateRow(tickets[0]) && preferences.allowPrivateCloudStorage !== true) {
      await rollback(transaction);
      return { kind: 'error', status: 403, body: { error: '私密票据的云端存储尚未获得授权' } };
    }

    await transaction.query(
      `INSERT INTO storage_delete_outbox (user_id, object_key)
       SELECT so.user_id, so.object_key
       FROM ticket_storage_objects tso
       JOIN storage_objects so ON so.id = tso.storage_object_id
       WHERE tso.ticket_id = $1 AND tso.user_id = $2
         AND NOT EXISTS (
           SELECT 1 FROM ticket_storage_objects other
           WHERE other.storage_object_id = tso.storage_object_id
             AND other.ticket_id <> $1
         )
       ON CONFLICT (user_id, object_key) DO UPDATE
         SET status = 'pending', attempts = 0, next_attempt_at = NOW(), last_error = NULL,
             completed_at = NULL, lease_token = NULL, lease_until = NULL`,
      [ticketId, userId],
    );
    await transaction.query('DELETE FROM recycle_bin WHERE ticket_id = $1 AND user_id = $2', [ticketId, userId]);
    await transaction.query('DELETE FROM tickets WHERE id = $1 AND user_id = $2', [ticketId, userId]);
    await transaction.query('COMMIT');
    return { kind: 'permanent' };
  } catch (error) {
    if (transaction) await rollback(transaction);
    throw error;
  } finally {
    transaction?.release();
  }
}
