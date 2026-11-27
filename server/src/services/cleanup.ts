/** 有界批量数据库清理；每批独立事务，分布式锁避免重复执行。 */
import { getPool } from "../storage/database/postgres-client.js";
import type { PoolClient } from "pg";

export interface CleanupResult {
  expiredTickets: number;
  orphanedImages: number;
  unusedTags: number;
  oldSessions: number;
  errors: string[];
}

const CLEANUP_LOCK_ID = 'cleanup_lock_001';
const CLEANUP_BATCH_SIZE = 100;

async function acquireCleanupLock(): Promise<PoolClient | null> {
  const client = await getPool().connect();
  try {
    const result = await client.query("SELECT pg_try_advisory_lock(hashtext($1)) AS acquired", [CLEANUP_LOCK_ID]);
    if (result.rows[0]?.acquired === true) return client;
    client.release();
    return null;
  } catch (error) {
    client.release();
    console.error("获取分布式锁失败:", error);
    return null;
  }
}

async function releaseCleanupLock(client: PoolClient): Promise<void> {
  try {
    await client.query("SELECT pg_advisory_unlock(hashtext($1))", [CLEANUP_LOCK_ID]);
  } catch (error) {
    console.error("释放分布式锁失败:", error);
  } finally {
    client.release();
  }
}

async function cleanupExpiredTickets(days = 30): Promise<number> {
  const cutoffDate = new Date();
  cutoffDate.setDate(cutoffDate.getDate() - Math.max(1, Math.floor(days)));
  const pool = getPool();
  let total = 0;
  while (true) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const { rows } = await client.query<{ ticket_id: string }>(
        `SELECT rb.ticket_id FROM recycle_bin rb
         JOIN tickets t ON t.id = rb.ticket_id AND t.user_id = rb.user_id
         WHERE rb.deleted_at < $1 ORDER BY rb.deleted_at
         FOR UPDATE OF rb, t SKIP LOCKED LIMIT $2`,
        [cutoffDate.toISOString(), CLEANUP_BATCH_SIZE],
      );
      const ids = rows.map((row) => row.ticket_id);
      if (ids.length === 0) {
        await client.query('COMMIT');
        return total;
      }
      await client.query(
        `INSERT INTO storage_delete_outbox (user_id, object_key)
         SELECT DISTINCT so.user_id, so.object_key FROM ticket_storage_objects tso
         JOIN storage_objects so ON so.id = tso.storage_object_id AND so.user_id = tso.user_id
         WHERE tso.ticket_id = ANY($1::text[])
           AND NOT EXISTS (SELECT 1 FROM ticket_storage_objects other
             WHERE other.storage_object_id = tso.storage_object_id
               AND NOT (other.ticket_id = ANY($1::text[])))
         ON CONFLICT (user_id, object_key) DO UPDATE
           SET status = 'pending', attempts = 0, next_attempt_at = NOW(), last_error = NULL,
               completed_at = NULL, lease_token = NULL, lease_until = NULL`,
        [ids],
      );
      await client.query('DELETE FROM recycle_bin WHERE ticket_id = ANY($1::text[])', [ids]);
      const { rowCount } = await client.query('DELETE FROM tickets WHERE id = ANY($1::text[])', [ids]);
      await client.query('COMMIT');
      total += rowCount || 0;
      if (ids.length < CLEANUP_BATCH_SIZE) return total;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }
}

async function cleanupOrphanedImages(): Promise<number> {
  const { rowCount } = await getPool().query(
    `DELETE FROM images i WHERE NOT EXISTS (SELECT 1 FROM tickets t WHERE t.id = i.ticket_id)`,
  );
  return rowCount || 0;
}

async function cleanupUnusedTags(): Promise<number> {
  const { rowCount } = await getPool().query(
    `DELETE FROM tags g WHERE NOT EXISTS (SELECT 1 FROM ticket_tags tt WHERE tt.tag_id = g.id)`,
  );
  return rowCount || 0;
}

async function cleanupOldSessions(): Promise<number> {
  return 0;
}

export async function runDatabaseCleanup(options: {
  expireDays?: number;
  cleanOrphanedImages?: boolean;
  cleanUnusedTags?: boolean;
  cleanOldSessions?: boolean;
} = {}): Promise<CleanupResult> {
  const lockClient = await acquireCleanupLock();
  if (!lockClient) {
    return { expiredTickets: 0, orphanedImages: 0, unusedTags: 0, oldSessions: 0, errors: ["分布式锁获取失败，跳过清理"] };
  }
  const result: CleanupResult = { expiredTickets: 0, orphanedImages: 0, unusedTags: 0, oldSessions: 0, errors: [] };
  try {
    result.expiredTickets = await cleanupExpiredTickets(options.expireDays || 30);
    if (options.cleanOrphanedImages !== false) result.orphanedImages = await cleanupOrphanedImages();
    if (options.cleanUnusedTags !== false) result.unusedTags = await cleanupUnusedTags();
    if (options.cleanOldSessions) result.oldSessions = await cleanupOldSessions();
    return result;
  } catch (error) {
    result.errors.push(`清理任务执行失败: ${error}`);
    return result;
  } finally {
    await releaseCleanupLock(lockClient);
  }
}

export async function getCleanupStats(): Promise<{ expiredTickets: number; orphanedImages: number; unusedTags: number }> {
  const cutoffDate = new Date();
  cutoffDate.setDate(cutoffDate.getDate() - 30);
  const { rows } = await getPool().query(
    `SELECT
       (SELECT COUNT(*)::int FROM recycle_bin WHERE deleted_at < $1) AS expired_tickets,
       (SELECT COUNT(*)::int FROM images i WHERE NOT EXISTS (SELECT 1 FROM tickets t WHERE t.id = i.ticket_id)) AS orphaned_images,
       (SELECT COUNT(*)::int FROM tags g WHERE NOT EXISTS (SELECT 1 FROM ticket_tags tt WHERE tt.tag_id = g.id)) AS unused_tags`,
    [cutoffDate.toISOString()],
  );
  return {
    expiredTickets: rows[0].expired_tickets,
    orphanedImages: rows[0].orphaned_images,
    unusedTags: rows[0].unused_tags,
  };
}
