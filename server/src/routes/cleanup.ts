/**
 * 数据库清理路由
 * 提供清理统计查询（仅供监控使用）
 * 定时清理任务在 index.ts 中统一调度
 */

import express, { type Request, type Response } from "express";
import { authMiddleware, adminMiddleware } from "../middleware/auth.js";
import { runDatabaseCleanup, getCleanupStats } from "../services/cleanup.js";
import { getPool } from '../storage/database/postgres-client.js';
import { enqueueUnreferencedStorageDeletes, processStorageDeleteOutbox } from '../storage/object-lifecycle.js';

const router = express.Router();

/**
 * 获取待清理数据统计
 * GET /api/v1/cleanup/stats
 * 管理员接口，用于查看当前有多少待清理的数据
 */
router.get("/stats", authMiddleware, adminMiddleware, async (req: Request, res: Response) => {
  try {
    const stats = await getCleanupStats();

    res.json({
      success: true,
      stats: {
        expiredTickets: stats.expiredTickets,
        orphanedImages: stats.orphanedImages,
        unusedTags: stats.unusedTags,
        description: {
          expiredTickets: "回收站中超过30天的票据",
          orphanedImages: "没有关联票据的孤立图片",
          unusedTags: "没有任何票据关联的标签",
        },
      },
    });
  } catch (error) {
    console.error("获取清理统计失败:", error);
    res.status(500).json({ error: "获取清理统计失败" });
  }
});

/**
 * 定时清理任务（供 index.ts 调用）
 * 每天凌晨3点执行一次
 */
export async function scheduleCleanup(): Promise<void> {
  console.log("执行定时清理任务...");
  try {
    const result = await runDatabaseCleanup({
      expireDays: 30,
      cleanOrphanedImages: true,
      cleanUnusedTags: true,
    });
    const pool = getPool();
    const enqueuedObjectDeletes = await enqueueUnreferencedStorageDeletes(pool);
    const outbox = await processStorageDeleteOutbox(pool);
    console.log("定时清理任务完成:", { ...result, enqueuedObjectDeletes, outbox });
  } catch (error) {
    console.error("定时清理任务失败:", error);
  }
}

export default router;
