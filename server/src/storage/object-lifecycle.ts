import type { Pool, PoolClient } from 'pg';
import { globalStorage } from './global-storage.js';

const OUTBOX_BATCH_SIZE = 20;

type StorageDeleteApi = {
  deleteFile?: (input: { key: string }) => Promise<void>;
  deleteObject?: (input: { key: string }) => Promise<void>;
};

export async function recordUploadedObject(
  pool: Pool,
  userId: string,
  objectKey: string,
  byteSize: number,
  contentType: string,
): Promise<void> {
  await pool.query(
    `INSERT INTO storage_objects (user_id, object_key, byte_size, content_type)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (user_id, object_key) DO UPDATE
       SET byte_size = EXCLUDED.byte_size,
           content_type = EXCLUDED.content_type`,
    [userId, objectKey, byteSize, contentType],
  );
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

export async function enqueueUnreferencedStorageDeletes(pool: Pool): Promise<number> {
  const { rowCount } = await pool.query(
    `INSERT INTO storage_delete_outbox (user_id, object_key)
     SELECT so.user_id, so.object_key
     FROM storage_objects so
     WHERE NOT EXISTS (
       SELECT 1 FROM ticket_storage_objects tso WHERE tso.storage_object_id = so.id
     )
     ON CONFLICT (user_id, object_key) DO NOTHING`,
  );
  return rowCount ?? 0;
}

async function deleteStoredObject(objectKey: string): Promise<void> {
  const storage = globalStorage as unknown as StorageDeleteApi;
  if (storage.deleteFile) {
    await storage.deleteFile({ key: objectKey });
    return;
  }
  if (storage.deleteObject) {
    await storage.deleteObject({ key: objectKey });
    return;
  }
  throw new Error('对象存储未提供删除方法');
}

interface OutboxRecord {
  id: string;
  user_id: string;
  object_key: string;
}

async function claimDeleteOutbox(pool: Pool): Promise<OutboxRecord[]> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query<OutboxRecord>(
      `WITH claimed AS (
         SELECT id FROM storage_delete_outbox
         WHERE status = 'pending' AND next_attempt_at <= NOW()
         ORDER BY created_at
         FOR UPDATE SKIP LOCKED
         LIMIT $1
       )
       UPDATE storage_delete_outbox outbox
       SET status = 'processing', attempts = attempts + 1
       FROM claimed
       WHERE outbox.id = claimed.id
       RETURNING outbox.id, outbox.user_id, outbox.object_key`,
      [OUTBOX_BATCH_SIZE],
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

async function completeDeleteOutbox(pool: Pool, record: OutboxRecord): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `DELETE FROM storage_objects so
       WHERE so.user_id = $1 AND so.object_key = $2
         AND NOT EXISTS (
           SELECT 1 FROM ticket_storage_objects tso WHERE tso.storage_object_id = so.id
         )`,
      [record.user_id, record.object_key],
    );
    await refreshUserStorageUsage(client, record.user_id);
    await client.query(
      `UPDATE storage_delete_outbox
       SET status = 'completed', completed_at = NOW(), last_error = NULL
       WHERE id = $1`,
      [record.id],
    );
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

async function isObjectUnreferenced(pool: Pool, record: OutboxRecord): Promise<boolean> {
  const { rowCount } = await pool.query(
    `SELECT 1
     FROM storage_objects so
     WHERE so.user_id = $1 AND so.object_key = $2
       AND EXISTS (
         SELECT 1 FROM ticket_storage_objects tso WHERE tso.storage_object_id = so.id
       )`,
    [record.user_id, record.object_key],
  );
  return rowCount === 0;
}

async function rescheduleDeleteOutbox(pool: Pool, record: OutboxRecord): Promise<void> {
  await pool.query(
    `UPDATE storage_delete_outbox
     SET status = 'pending',
         last_error = '对象删除失败，将自动重试',
         next_attempt_at = NOW() + (LEAST(attempts, 8) * INTERVAL '5 minutes')
     WHERE id = $1`,
    [record.id],
  );
}

export async function processStorageDeleteOutbox(pool: Pool): Promise<{ completed: number; failed: number }> {
  const records = await claimDeleteOutbox(pool);
  let completed = 0;
  let failed = 0;
  for (const record of records) {
    try {
      if (!(await isObjectUnreferenced(pool, record))) {
        await completeDeleteOutbox(pool, record);
        completed += 1;
        continue;
      }
      await deleteStoredObject(record.object_key);
      await completeDeleteOutbox(pool, record);
      completed += 1;
    } catch {
      await rescheduleDeleteOutbox(pool, record);
      failed += 1;
    }
  }
  return { completed, failed };
}
