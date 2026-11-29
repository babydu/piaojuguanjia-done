import { randomUUID } from 'crypto';
import type { Pool, PoolClient } from 'pg';
import { globalStorage } from './global-storage.js';

const OUTBOX_BATCH_SIZE = 20;
const OUTBOX_LEASE_MS = 5 * 60 * 1000;
const STAGED_UPLOAD_GRACE_MS = 24 * 60 * 60 * 1000;

type StorageDeleteApi = {
  deleteFile?: (input: { fileKey: string }) => Promise<boolean>;
  deleteObject?: (input: { fileKey: string }) => Promise<boolean>;
};

export class StorageQuotaExceededError extends Error {
  constructor() {
    super('Storage quota exceeded');
    this.name = 'StorageQuotaExceededError';
  }
}

export async function recordUploadedObject(
  pool: Pool,
  userId: string,
  objectKey: string,
  byteSize: number,
  contentType: string,
): Promise<void> {
  if (!Number.isSafeInteger(byteSize) || byteSize < 0) throw new Error('Invalid object size');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // 串行化同一租户的上传配额检查，避免并发上传绕过限额。
    const { rows } = await client.query<{ storage_limit: string }>(
      'SELECT storage_limit FROM users WHERE id = $1 FOR UPDATE', [userId],
    );
    if (rows.length !== 1) throw new Error('User not found');
    await client.query(
      `INSERT INTO storage_objects (user_id, object_key, byte_size, content_type)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (user_id, object_key) DO UPDATE
         SET byte_size = EXCLUDED.byte_size,
             content_type = EXCLUDED.content_type`,
      [userId, objectKey, byteSize, contentType],
    );
    const { rows: usage } = await client.query<{ total: string }>(
      'SELECT COALESCE(SUM(byte_size), 0)::text AS total FROM storage_objects WHERE user_id = $1',
      [userId],
    );
    if (BigInt(usage[0].total) > BigInt(rows[0].storage_limit)) throw new StorageQuotaExceededError();
    // 同一 key 重新上传后，必须允许新的未引用对象再次进入清理队列。
    await client.query(
      `UPDATE storage_delete_outbox
       SET status = 'pending', attempts = 0, next_attempt_at = NOW() + $3::interval,
           last_error = NULL, completed_at = NULL, lease_token = NULL, lease_until = NULL
       WHERE user_id = $1 AND object_key = $2 AND status = 'completed'`,
      [userId, objectKey, `${STAGED_UPLOAD_GRACE_MS} milliseconds`],
    );
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function removeUploadedObject(
  pool: Pool,
  userId: string,
  objectKey: string,
): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      'DELETE FROM storage_delete_outbox WHERE user_id = $1 AND object_key = $2',
      [userId, objectKey],
    );
    await client.query(
      'DELETE FROM storage_objects WHERE user_id = $1 AND object_key = $2',
      [userId, objectKey],
    );
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function refreshUserStorageUsage(client: Pool | PoolClient, userId: string): Promise<void> {
  await client.query(
    `UPDATE users
     SET storage_used = COALESCE((
       SELECT SUM(so.byte_size)
       FROM storage_objects so
       WHERE so.user_id = $1
         AND EXISTS (
           SELECT 1 FROM ticket_storage_objects tso
           WHERE tso.storage_object_id = so.id
         )
     ), 0)
     WHERE id = $1`,
    [userId],
  );
}

/** 在调用方事务中锁住对象行，验证租户后建立票据引用。 */
export async function linkTicketStorageObjects(
  client: PoolClient,
  ticketId: string,
  userId: string,
  objectKeys: string[],
): Promise<void> {
  if (objectKeys.length === 0) return;
  const keys = [...new Set(objectKeys)].sort();
  const { rows: tickets } = await client.query(
    'SELECT 1 FROM tickets WHERE id = $1 AND user_id = $2 FOR UPDATE', [ticketId, userId],
  );
  if (tickets.length !== 1) throw new Error('Ticket not found');
  const { rows: objects } = await client.query<{ id: string }>(
    `SELECT id FROM storage_objects
     WHERE user_id = $1 AND object_key = ANY($2::text[])
     ORDER BY object_key FOR UPDATE`,
    [userId, keys],
  );
  if (objects.length !== keys.length) throw new Error('Image object not found or not owned');
  await client.query(
    `INSERT INTO ticket_storage_objects (ticket_id, storage_object_id, user_id)
     SELECT $1, id, $2::varchar FROM storage_objects
     WHERE user_id = $2 AND object_key = ANY($3::text[])
     ON CONFLICT DO NOTHING`,
    [ticketId, userId, keys],
  );
}

export async function enqueueUnreferencedStorageDeletes(pool: Pool): Promise<number> {
  const { rowCount } = await pool.query(
    `INSERT INTO storage_delete_outbox (user_id, object_key)
     SELECT so.user_id, so.object_key
     FROM storage_objects so
     WHERE so.created_at <= NOW() - $1::interval
       AND NOT EXISTS (
         SELECT 1 FROM ticket_storage_objects tso WHERE tso.storage_object_id = so.id
       )
     ON CONFLICT (user_id, object_key) DO NOTHING`,
    [`${STAGED_UPLOAD_GRACE_MS} milliseconds`],
  );
  return rowCount ?? 0;
}

async function deleteStoredObject(objectKey: string): Promise<void> {
  const storage = globalStorage as unknown as StorageDeleteApi;
  if (storage.deleteFile) {
    const deleted = await storage.deleteFile({ fileKey: objectKey });
    if (deleted === false) throw new Error('Object storage deletion was rejected');
    return;
  }
  if (storage.deleteObject) {
    const deleted = await storage.deleteObject({ fileKey: objectKey });
    if (deleted === false) throw new Error('Object storage deletion was rejected');
    return;
  }
  throw new Error('对象存储未提供删除方法');
}

interface OutboxRecord {
  id: string;
  user_id: string;
  object_key: string;
  lease_token: string;
  lease_until: Date;
}

class LostOutboxLeaseError extends Error {
  constructor() {
    super('Storage delete outbox lease was lost');
    this.name = 'LostOutboxLeaseError';
  }
}

async function claimDeleteOutbox(pool: Pool): Promise<OutboxRecord[]> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const leaseToken = randomUUID();
    const { rows } = await client.query<OutboxRecord>(
      `WITH claimed AS (
         SELECT id FROM storage_delete_outbox
         WHERE (
             status = 'pending' AND next_attempt_at <= NOW()
           ) OR (
             status = 'processing' AND (lease_until IS NULL OR lease_until <= NOW())
           )
         ORDER BY created_at
         FOR UPDATE SKIP LOCKED
         LIMIT $1
       )
       UPDATE storage_delete_outbox outbox
       SET status = 'processing',
           attempts = attempts + 1,
           lease_token = $2,
           lease_until = NOW() + $3::interval,
           claimed_at = NOW()
       FROM claimed
       WHERE outbox.id = claimed.id
       RETURNING outbox.id, outbox.user_id, outbox.object_key,
                 outbox.lease_token, outbox.lease_until`,
      [OUTBOX_BATCH_SIZE, leaseToken, `${OUTBOX_LEASE_MS} milliseconds`],
    );
    await client.query('COMMIT');
    return rows;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

async function rescheduleDeleteOutbox(pool: Pool, record: OutboxRecord): Promise<void> {
  await pool.query(
    `UPDATE storage_delete_outbox
     SET status = 'pending',
         last_error = '对象删除失败，将自动重试',
         next_attempt_at = NOW() + (LEAST(attempts, 8) * INTERVAL '5 minutes'),
         lease_token = NULL,
         lease_until = NULL
     WHERE id = $1 AND lease_token = $2 AND status = 'processing'`,
    [record.id, record.lease_token],
  );
}

/**
 * 对象删除与引用检查在同一事务中完成。S3 调用期间持有对象行锁，
 * 新引用必须等待；若对象已被删除，引用事务会失败而不是绑定已删除 key。
 */
async function processDeleteRecord(pool: Pool, record: OutboxRecord): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // 与上传配额使用一致的 user -> object -> outbox 加锁顺序，避免死锁。
    await client.query('SELECT 1 FROM users WHERE id = $1 FOR UPDATE', [record.user_id]);
    const { rows: leases } = await client.query(
      `SELECT lease_token FROM storage_delete_outbox
       WHERE id = $1 AND status = 'processing' AND lease_token = $2 FOR UPDATE`,
      [record.id, record.lease_token],
    );
    if (leases.length !== 1) throw new LostOutboxLeaseError();
    const { rows: objects } = await client.query<{ id: string }>(
      `SELECT so.id FROM storage_objects so
       WHERE so.user_id = $1 AND so.object_key = $2
       FOR UPDATE OF so`,
      [record.user_id, record.object_key],
    );
    if (objects.length === 1) {
      const { rowCount: references } = await client.query(
        'SELECT 1 FROM ticket_storage_objects WHERE storage_object_id = $1 LIMIT 1',
        [objects[0].id],
      );
      if (references === 0) {
        await deleteStoredObject(record.object_key);
        await client.query('DELETE FROM storage_objects WHERE id = $1', [objects[0].id]);
        await refreshUserStorageUsage(client, record.user_id);
      }
    }
    const { rowCount } = await client.query(
      `UPDATE storage_delete_outbox
       SET status = 'completed', completed_at = NOW(), last_error = NULL,
           lease_token = NULL, lease_until = NULL
       WHERE id = $1 AND lease_token = $2 AND status = 'processing'`,
      [record.id, record.lease_token],
    );
    if (rowCount !== 1) throw new LostOutboxLeaseError();
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function processStorageDeleteOutbox(pool: Pool): Promise<{ completed: number; failed: number }> {
  const records = await claimDeleteOutbox(pool);
  let completed = 0;
  let failed = 0;
  for (const record of records) {
    try {
      await processDeleteRecord(pool, record);
      completed += 1;
    } catch {
      await rescheduleDeleteOutbox(pool, record);
      failed += 1;
    }
  }
  return { completed, failed };
}
