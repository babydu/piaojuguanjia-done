/**
 * 数据库清理服务
 * 定期清理未使用的数据，保持数据库整洁
 * 支持分布式锁，确保多实例环境下只执行一次
 */

import { getSupabaseClient } from "../storage/database/supabase-client.js";
import { getPool } from "../storage/database/postgres-client.js";
import type { PoolClient } from "pg";

export interface CleanupResult {
  expiredTickets: number;
  orphanedImages: number;
  unusedTags: number;
  oldSessions: number;
  errors: string[];
}

// 分布式锁的锁ID（PostgreSQL advisory lock）
const CLEANUP_LOCK_ID = 'cleanup_lock_001';

/**
 * 尝试获取分布式锁
 * 使用 PostgreSQL advisory lock 确保多实例环境下只执行一次
 */
async function acquireCleanupLock(): Promise<PoolClient | null> {
  const client = await getPool().connect();
  
  try {
    // 使用 pg_try_advisory_lock 尝试获取锁（非阻塞）
    // 返回 true 表示获取成功，false 表示锁已被其他进程持有
    const result = await client.query(
      "SELECT pg_try_advisory_lock(hashtext($1)) AS acquired",
      [CLEANUP_LOCK_ID]
    );

    if (result.rows[0]?.acquired === true) {
      return client;
    }
    client.release();
    return null;
  } catch (error) {
    client.release();
    console.error("获取分布式锁失败:", error);
    return null;
  }
}

/**
 * 释放分布式锁
 */
async function releaseCleanupLock(client: PoolClient): Promise<void> {
  try {
    await client.query("SELECT pg_advisory_unlock(hashtext($1))", [CLEANUP_LOCK_ID]);
  } catch (error) {
    console.error("释放分布式锁失败:", error);
  } finally {
    client.release();
  }
}

/**
 * 清理回收站中超过指定天数的票据
 * @param days 过期天数，默认30天
 */
async function cleanupExpiredTickets(days: number = 30): Promise<number> {
  const client = getSupabaseClient();
  const cutoffDate = new Date();
  cutoffDate.setDate(cutoffDate.getDate() - days);

  // 获取过期的回收站记录
  const { data: expiredItems, error: fetchError } = await client
    .from("recycle_bin")
    .select("ticket_id, deleted_at")
    .lt("deleted_at", cutoffDate.toISOString());

  if (fetchError) {
    console.error("获取过期回收站记录失败:", fetchError);
    return 0;
  }

  if (!expiredItems || expiredItems.length === 0) {
    return 0;
  }

  const ticketIds = expiredItems.map((item: any) => item.ticket_id);
  console.log(`发现 ${ticketIds.length} 个过期票据待清理`);

  // 先从回收站删除
  const { error: recycleError } = await client
    .from("recycle_bin")
    .delete()
    .in("ticket_id", ticketIds);

  if (recycleError) {
    console.error("从回收站删除失败:", recycleError);
    return 0;
  }

  // 再彻底删除票据（会级联删除图片、标签关联等）
  const { error: ticketError } = await client
    .from("tickets")
    .delete()
    .in("id", ticketIds);

  if (ticketError) {
    console.error("删除票据失败:", ticketError);
    return 0;
  }

  return ticketIds.length;
}

/**
 * 清理孤立的图片记录（没有关联票据的图片）
 * 注意：通常外键约束会阻止这种情况，但作为安全措施仍然检查
 */
async function cleanupOrphanedImages(): Promise<number> {
  const client = getSupabaseClient();

  // 获取所有票据ID
  const { data: tickets } = await client.from("tickets").select("id");
  const ticketIds = (tickets || []).map((t: any) => t.id);

  if (ticketIds.length === 0) {
    // 如果没有票据，检查是否有孤立图片
    const { count } = await client
      .from("images")
      .select("id", { count: "exact", head: true });
    return count || 0;
  }

  // 查找不关联任何票据的图片
  const { data: orphanedImages, error: fetchError } = await client
    .from("images")
    .select("id")
    .not("ticket_id", "in", `(${ticketIds.join(",")})`);

  if (fetchError) {
    console.error("获取孤立图片失败:", fetchError);
    return 0;
  }

  if (!orphanedImages || orphanedImages.length === 0) {
    return 0;
  }

  const imageIds = orphanedImages.map((img: any) => img.id);
  console.log(`发现 ${imageIds.length} 个孤立图片待清理`);

  // 删除孤立图片
  const { error: deleteError } = await client
    .from("images")
    .delete()
    .in("id", imageIds);

  if (deleteError) {
    console.error("删除孤立图片失败:", deleteError);
    return 0;
  }

  return imageIds.length;
}

/**
 * 清理未使用的标签（没有任何票据关联的标签）
 */
async function cleanupUnusedTags(): Promise<number> {
  const client = getSupabaseClient();

  // 获取所有有关联的标签ID
  const { data: usedTagIds } = await client
    .from("ticket_tags")
    .select("tag_id");

  const usedTags = new Set((usedTagIds || []).map((t: any) => t.tag_id));

  // 获取所有标签
  const { data: allTags } = await client.from("tags").select("id");

  if (!allTags || allTags.length === 0) {
    return 0;
  }

  // 找出未使用的标签
  const unusedTagIds = (allTags || [])
    .filter((tag: any) => !usedTags.has(tag.id))
    .map((tag: any) => tag.id);

  if (unusedTagIds.length === 0) {
    return 0;
  }

  console.log(`发现 ${unusedTagIds.length} 个未使用标签待清理`);

  // 删除未使用的标签
  const { error: deleteError } = await client
    .from("tags")
    .delete()
    .in("id", unusedTagIds);

  if (deleteError) {
    console.error("删除未使用标签失败:", deleteError);
    return 0;
  }

  return unusedTagIds.length;
}

/**
 * 清理过期的会话记录（可选，取决于业务需求）
 */
async function cleanupOldSessions(): Promise<number> {
  // 当前没有会话表，返回0
  // 如果将来添加会话管理，可以在这里实现
  return 0;
}

/**
 * 执行完整的数据库清理（带分布式锁）
 * 使用 PostgreSQL advisory lock 确保多实例环境下只执行一次
 * @param options 清理选项
 */
export async function runDatabaseCleanup(options: {
  expireDays?: number;
  cleanOrphanedImages?: boolean;
  cleanUnusedTags?: boolean;
  cleanOldSessions?: boolean;
} = {}): Promise<CleanupResult> {
  // 尝试获取分布式锁
  const lockClient = await acquireCleanupLock();
  if (!lockClient) {
    console.log("[Cleanup] 分布式锁获取失败，跳过本次清理（可能已有其他实例在执行）");
    return {
      expiredTickets: 0,
      orphanedImages: 0,
      unusedTags: 0,
      oldSessions: 0,
      errors: ["分布式锁获取失败，跳过清理"],
    };
  }

  console.log("[Cleanup] 分布式锁获取成功，开始执行清理任务...");

  const result: CleanupResult = {
    expiredTickets: 0,
    orphanedImages: 0,
    unusedTags: 0,
    oldSessions: 0,
    errors: [],
  };

  try {
    console.log("开始数据库清理任务...");

    // 1. 清理过期票据
    result.expiredTickets = await cleanupExpiredTickets(options.expireDays || 30);
    console.log(`已清理 ${result.expiredTickets} 个过期票据`);

    if (options.cleanOrphanedImages !== false) {
      try {
        // 2. 清理孤立图片
        result.orphanedImages = await cleanupOrphanedImages();
        console.log(`已清理 ${result.orphanedImages} 个孤立图片`);
      } catch (error) {
        const errorMsg = `清理孤立图片失败: ${error}`;
        console.error(errorMsg);
        result.errors.push(errorMsg);
      }
    }

    if (options.cleanUnusedTags !== false) {
      try {
        // 3. 清理未使用标签
        result.unusedTags = await cleanupUnusedTags();
        console.log(`已清理 ${result.unusedTags} 个未使用标签`);
      } catch (error) {
        const errorMsg = `清理未使用标签失败: ${error}`;
        console.error(errorMsg);
        result.errors.push(errorMsg);
      }
    }

    if (options.cleanOldSessions) {
      try {
        // 4. 清理过期会话
        result.oldSessions = await cleanupOldSessions();
        console.log(`已清理 ${result.oldSessions} 个过期会话`);
      } catch (error) {
        const errorMsg = `清理过期会话失败: ${error}`;
        console.error(errorMsg);
        result.errors.push(errorMsg);
      }
    }

    console.log("数据库清理任务完成:", result);
    return result;
  } catch (error) {
    const errorMsg = `清理任务执行失败: ${error}`;
    console.error(errorMsg);
    result.errors.push(errorMsg);
    return result;
  } finally {
    // 确保释放分布式锁
    await releaseCleanupLock(lockClient);
    console.log("[Cleanup] 分布式锁已释放");
  }
}

/**
 * 获取待清理数据统计
 */
export async function getCleanupStats(): Promise<{
  expiredTickets: number;
  orphanedImages: number;
  unusedTags: number;
}> {
  const client = getSupabaseClient();
  const cutoffDate = new Date();
  cutoffDate.setDate(cutoffDate.getDate() - 30);

  // 统计过期票据
  const { count: expiredTickets } = await client
    .from("recycle_bin")
    .select("id", { count: "exact", head: true })
    .lt("deleted_at", cutoffDate.toISOString());

  // 统计孤立图片
  const { data: tickets } = await client.from("tickets").select("id");
  const ticketIds = (tickets || []).map((t: any) => t.id);

  let orphanedImages = 0;
  if (ticketIds.length === 0) {
    const { count } = await client
      .from("images")
      .select("id", { count: "exact", head: true });
    orphanedImages = count || 0;
  } else {
    const { count } = await client
      .from("images")
      .select("id", { count: "exact", head: true })
      .not("ticket_id", "in", `(${ticketIds.join(",")})`);
    orphanedImages = count || 0;
  }

  // 统计未使用标签
  const { data: usedTagIds } = await client
    .from("ticket_tags")
    .select("tag_id");
  const usedTags = new Set((usedTagIds || []).map((t: any) => t.tag_id));

  const { data: allTags } = await client.from("tags").select("id");
  const unusedTags = (allTags || []).filter(
    (tag: any) => !usedTags.has(tag.id)
  ).length;

  return {
    expiredTickets: expiredTickets || 0,
    orphanedImages,
    unusedTags,
  };
}
